-- Up Migration

-- ---------------------------------------------------------------- JSONB diff helper
-- {"name": {"old": "A", "new": "B"}} for every top-level key whose value differs.
CREATE FUNCTION jsonb_diff(old_j jsonb, new_j jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS
$$
  SELECT COALESCE(jsonb_object_agg(k, jsonb_build_object('old', old_j -> k, 'new', new_j -> k)), '{}'::jsonb)
    FROM jsonb_object_keys(COALESCE(old_j, '{}'::jsonb) || COALESCE(new_j, '{}'::jsonb)) AS k
   WHERE (old_j -> k) IS DISTINCT FROM (new_j -> k)
$$;

-- ---------------------------------------------------------------- partitioned, append-only audit log
CREATE TABLE audit_log (
  id          bigint      GENERATED ALWAYS AS IDENTITY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  tenant_id   uuid        NOT NULL,
  table_name  text        NOT NULL,
  record_id   uuid        NOT NULL,
  operation   text        NOT NULL CHECK (operation IN ('INSERT', 'UPDATE', 'DELETE')),
  actor_id    uuid,
  old_data    jsonb,
  new_data    jsonb,
  diff        jsonb,
  PRIMARY KEY (occurred_at, id)             -- the partition key must be part of the primary key
) PARTITION BY RANGE (occurred_at);

CREATE INDEX audit_log_record_idx ON audit_log (tenant_id, table_name, record_id, occurred_at DESC);
CREATE INDEX audit_log_tenant_time_idx ON audit_log (tenant_id, occurred_at DESC);

-- Safety net: a row outside every monthly partition lands here instead of failing the business transaction.
CREATE TABLE audit_log_default PARTITION OF audit_log DEFAULT;

-- Creates audit_log_YYYY_MM for the month containing p_month (UTC). Idempotent; run by the app at start-up
-- and by cron/pg_cron in production. Old months are retired with DETACH PARTITION + archive/DROP.
CREATE FUNCTION ensure_audit_partition(p_month date) RETURNS text LANGUAGE plpgsql AS
$$
DECLARE
  month_start date := date_trunc('month', p_month)::date;
  month_end   date := (date_trunc('month', p_month) + interval '1 month')::date;
  part_name   text := format('audit_log_%s', to_char(month_start, 'YYYY_MM'));
BEGIN
  IF to_regclass(format('public.%I', part_name)) IS NULL THEN
    EXECUTE format(
      'CREATE TABLE %I PARTITION OF audit_log FOR VALUES FROM (%L) TO (%L)',
      part_name,
      month_start::timestamp AT TIME ZONE 'UTC',
      month_end::timestamp AT TIME ZONE 'UTC');
  END IF;
  RETURN part_name;
END
$$;

SELECT ensure_audit_partition(((now() AT TIME ZONE 'UTC')::date + make_interval(months => m))::date) FROM generate_series(-1, 3) AS m;

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY audit_select ON audit_log FOR SELECT TO tf_app USING (tenant_id = current_tenant_id());
CREATE POLICY audit_insert ON audit_log FOR INSERT TO tf_app WITH CHECK (tenant_id = current_tenant_id());
GRANT SELECT, INSERT ON audit_log TO tf_app;      -- no UPDATE / DELETE privilege: append-only for the app

-- Belt and braces: even the table owner cannot rewrite history row by row.
CREATE FUNCTION audit_log_reject_change() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN RAISE EXCEPTION 'audit_log is append-only' USING ERRCODE = '23001'; END $$;
CREATE TRIGGER audit_log_immutable BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_reject_change();

-- ---------------------------------------------------------------- generic audit trigger
-- Usage: EXECUTE FUNCTION audit_row_change('column_to_redact', ...)
CREATE FUNCTION audit_row_change() RETURNS trigger LANGUAGE plpgsql AS
$$
DECLARE
  old_j jsonb;
  new_j jsonb;
  diff_j jsonb;
  noise constant text[] := ARRAY['updated_at', 'sys_from'];
  col text;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN old_j := to_jsonb(OLD); END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN new_j := to_jsonb(NEW); END IF;

  IF TG_OP = 'UPDATE' THEN
    diff_j := jsonb_diff(old_j - noise, new_j - noise);
    IF diff_j = '{}'::jsonb THEN RETURN NULL; END IF;     -- no-op update: do not pollute the log
  END IF;

  -- secrets are never copied into the log (diff keeps the fact that the value changed)
  FOREACH col IN ARRAY COALESCE(TG_ARGV, '{}'::text[]) LOOP
    IF old_j ? col THEN old_j := jsonb_set(old_j, ARRAY[col], '"[REDACTED]"'); END IF;
    IF new_j ? col THEN new_j := jsonb_set(new_j, ARRAY[col], '"[REDACTED]"'); END IF;
    IF diff_j ? col THEN diff_j := jsonb_set(diff_j, ARRAY[col], '{"old":"[REDACTED]","new":"[REDACTED]"}'); END IF;
  END LOOP;

  INSERT INTO audit_log (tenant_id, table_name, record_id, operation, actor_id, old_data, new_data, diff)
  VALUES ((COALESCE(new_j, old_j) ->> 'tenant_id')::uuid,
          TG_TABLE_NAME,
          (COALESCE(new_j, old_j) ->> 'id')::uuid,
          TG_OP, current_actor_id(), old_j, new_j, diff_j);
  RETURN NULL;
END
$$;

CREATE TRIGGER users_audit     AFTER INSERT OR UPDATE OR DELETE ON users     FOR EACH ROW EXECUTE FUNCTION audit_row_change('password_hash');
CREATE TRIGGER roles_audit     AFTER INSERT OR UPDATE OR DELETE ON roles     FOR EACH ROW EXECUTE FUNCTION audit_row_change();
CREATE TRIGGER customers_audit AFTER INSERT OR UPDATE OR DELETE ON customers FOR EACH ROW EXECUTE FUNCTION audit_row_change();

-- ---------------------------------------------------------------- temporal (system-versioned) history
-- Each superseded version of a row is kept with the period during which it was current.
-- "What did this record look like 3 days ago?" = the version whose sys_period contains that instant.
CREATE TABLE record_history (
  id         bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id  uuid        NOT NULL,
  table_name text        NOT NULL,
  record_id  uuid        NOT NULL,
  sys_period tstzrange   NOT NULL,
  operation  text        NOT NULL CHECK (operation IN ('UPDATE', 'DELETE')),
  changed_by uuid,
  data       jsonb       NOT NULL,
  CONSTRAINT record_history_period_not_empty CHECK (NOT isempty(sys_period)),
  -- the database guarantees one record cannot have two versions valid at the same instant
  CONSTRAINT record_history_no_overlap EXCLUDE USING gist (table_name WITH =, record_id WITH =, sys_period WITH &&)
);
CREATE INDEX record_history_lookup_idx ON record_history (tenant_id, table_name, record_id);

ALTER TABLE record_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY history_select ON record_history FOR SELECT TO tf_app USING (tenant_id = current_tenant_id());
CREATE POLICY history_insert ON record_history FOR INSERT TO tf_app WITH CHECK (tenant_id = current_tenant_id());
GRANT SELECT, INSERT ON record_history TO tf_app;

CREATE FUNCTION record_history_versioning() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  -- a version created and replaced inside the same transaction never existed for anyone else: skip it
  IF OLD.sys_from < now() THEN
    INSERT INTO record_history (tenant_id, table_name, record_id, sys_period, operation, changed_by, data)
    VALUES (OLD.tenant_id, TG_TABLE_NAME, OLD.id, tstzrange(OLD.sys_from, now(), '[)'), TG_OP, current_actor_id(), to_jsonb(OLD));
  END IF;
  IF TG_OP = 'UPDATE' THEN
    NEW.sys_from := now();
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  RETURN OLD;
END
$$;

CREATE TRIGGER customers_versioning BEFORE UPDATE OR DELETE ON customers
  FOR EACH ROW EXECUTE FUNCTION record_history_versioning();

-- Down Migration

DROP TRIGGER IF EXISTS customers_versioning ON customers;
DROP TRIGGER IF EXISTS customers_audit ON customers;
DROP TRIGGER IF EXISTS roles_audit ON roles;
DROP TRIGGER IF EXISTS users_audit ON users;
DROP TABLE IF EXISTS record_history, audit_log CASCADE;
DROP FUNCTION IF EXISTS record_history_versioning(), audit_row_change(), audit_log_reject_change(), ensure_audit_partition(date), jsonb_diff(jsonb, jsonb);
