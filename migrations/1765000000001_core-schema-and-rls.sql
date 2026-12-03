-- Up Migration

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- The application never touches data as the owner. Every tenant-scoped transaction runs
-- `SET LOCAL ROLE tf_app`, a role that has NO BYPASSRLS, so Row-Level Security always applies.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tf_app') THEN
    CREATE ROLE tf_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
  EXECUTE format('GRANT tf_app TO %I', current_user);
END
$$;

GRANT USAGE ON SCHEMA public TO tf_app;

-- Tenant / actor context travels in transaction-local settings (SET LOCAL semantics via set_config(..., true)).
-- Unset or empty => NULL => every policy evaluates to NULL => zero rows (fail closed).
CREATE FUNCTION current_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE FUNCTION current_actor_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

-- ---------------------------------------------------------------- tenants
CREATE TABLE tenants (
  id          uuid PRIMARY KEY,
  slug        text        NOT NULL,
  name        text        NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenants_slug_format CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  CONSTRAINT tenants_name_not_blank CHECK (length(btrim(name)) > 0)
);
CREATE UNIQUE INDEX tenants_slug_key ON tenants (slug);

-- Login starts with a slug, before any tenant context exists. This is the ONLY way for the
-- application role to look a tenant up by something other than its own id.
CREATE FUNCTION tenant_id_by_slug(p_slug text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT id FROM tenants WHERE slug = p_slug $$;
REVOKE ALL ON FUNCTION tenant_id_by_slug(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenant_id_by_slug(text) TO tf_app;

-- ---------------------------------------------------------------- RBAC
-- Global catalog of permissions (not tenant data, so no RLS). Roles grant subsets of it.
CREATE TABLE permissions (
  code        text PRIMARY KEY,
  description text NOT NULL
);
INSERT INTO permissions (code, description) VALUES
  ('customers:read',    'View customers'),
  ('customers:write',   'Create and edit customers'),
  ('customers:delete',  'Delete customers'),
  ('customers:history', 'View customer history and time-travel'),
  ('users:read',        'View users'),
  ('users:write',       'Invite, edit and deactivate users'),
  ('roles:read',        'View roles and the permission matrix'),
  ('roles:write',       'Create roles and change their permissions'),
  ('audit:read',        'Read the audit log');

CREATE TABLE users (
  id            uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id     uuid        NOT NULL REFERENCES tenants (id),
  email         text        NOT NULL,
  password_hash text        NOT NULL,
  display_name  text        NOT NULL,
  is_active     boolean     NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  -- target of composite FKs below: a child row can only point at a parent of the SAME tenant
  CONSTRAINT users_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT users_email_normalised CHECK (email = lower(btrim(email)) AND position('@' IN email) > 1)
);
CREATE UNIQUE INDEX users_tenant_email_key ON users (tenant_id, email);

CREATE TABLE roles (
  id          uuid    NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id   uuid    NOT NULL REFERENCES tenants (id),
  name        text    NOT NULL,
  description text    NOT NULL DEFAULT '',
  is_system   boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT roles_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT roles_tenant_name_key UNIQUE (tenant_id, name),
  CONSTRAINT roles_name_not_blank CHECK (length(btrim(name)) > 0)
);

CREATE TABLE role_permissions (
  tenant_id  uuid NOT NULL,
  role_id    uuid NOT NULL,
  permission text NOT NULL REFERENCES permissions (code),
  PRIMARY KEY (role_id, permission),
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE user_roles (
  tenant_id uuid NOT NULL,
  user_id   uuid NOT NULL,
  role_id   uuid NOT NULL,
  PRIMARY KEY (user_id, role_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX user_roles_role_idx ON user_roles (role_id);

-- ---------------------------------------------------------------- refresh tokens (rotation)
CREATE TABLE refresh_tokens (
  id          uuid        PRIMARY KEY,
  tenant_id   uuid        NOT NULL,
  user_id     uuid        NOT NULL,
  family_id   uuid        NOT NULL,          -- all tokens descended from one login
  token_hash  text        NOT NULL,          -- sha-256 of the secret; the secret itself is never stored
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  replaced_by uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX refresh_tokens_family_idx ON refresh_tokens (family_id);
-- live tokens only: tiny index for "revoke everything this user has"
CREATE INDEX refresh_tokens_live_user_idx ON refresh_tokens (user_id) WHERE revoked_at IS NULL;

-- ---------------------------------------------------------------- ERP entity: customers
CREATE TABLE customers (
  id           uuid          NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id    uuid          NOT NULL REFERENCES tenants (id),
  name         text          NOT NULL,
  email        text,
  tax_no       text,
  credit_limit numeric(20,4) NOT NULL DEFAULT 0,
  status       text          NOT NULL DEFAULT 'active',
  attributes   jsonb         NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz   NOT NULL DEFAULT now(),
  updated_at   timestamptz   NOT NULL DEFAULT now(),
  sys_from     timestamptz   NOT NULL DEFAULT now(),   -- start of the current version (see temporal history)
  CONSTRAINT customers_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT customers_credit_limit_non_negative CHECK (credit_limit >= 0),
  CONSTRAINT customers_status_valid CHECK (status IN ('active', 'blocked', 'archived')),
  CONSTRAINT customers_name_not_blank CHECK (length(btrim(name)) > 0),
  CONSTRAINT customers_attributes_is_object CHECK (jsonb_typeof(attributes) = 'object')
);
-- a tax number identifies one customer per tenant; customers without one are not constrained
CREATE UNIQUE INDEX customers_tenant_tax_no_key ON customers (tenant_id, tax_no) WHERE tax_no IS NOT NULL;
CREATE INDEX customers_tenant_name_idx ON customers (tenant_id, lower(name) text_pattern_ops);

-- ---------------------------------------------------------------- Row-Level Security
ALTER TABLE tenants          ENABLE ROW LEVEL SECURITY;
ALTER TABLE users            ENABLE ROW LEVEL SECURITY;
ALTER TABLE roles            ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_roles       ENABLE ROW LEVEL SECURITY;
ALTER TABLE refresh_tokens   ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers        ENABLE ROW LEVEL SECURITY;

-- A tenant may see (and, at sign-up, create) exactly its own row.
CREATE POLICY tenant_isolation ON tenants FOR ALL TO tf_app
  USING (id = current_tenant_id()) WITH CHECK (id = current_tenant_id());

CREATE POLICY tenant_isolation ON users            FOR ALL TO tf_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
CREATE POLICY tenant_isolation ON roles            FOR ALL TO tf_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
CREATE POLICY tenant_isolation ON role_permissions FOR ALL TO tf_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
CREATE POLICY tenant_isolation ON user_roles       FOR ALL TO tf_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
CREATE POLICY tenant_isolation ON refresh_tokens   FOR ALL TO tf_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
CREATE POLICY tenant_isolation ON customers        FOR ALL TO tf_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

-- Least privilege on top of RLS: no DELETE on users/tenants (deactivate instead), tokens are never deleted.
GRANT SELECT, INSERT                 ON tenants          TO tf_app;
GRANT SELECT                         ON permissions      TO tf_app;
GRANT SELECT, INSERT, UPDATE         ON users            TO tf_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON roles            TO tf_app;
GRANT SELECT, INSERT, DELETE         ON role_permissions TO tf_app;
GRANT SELECT, INSERT, DELETE         ON user_roles       TO tf_app;
GRANT SELECT, INSERT, UPDATE         ON refresh_tokens   TO tf_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON customers        TO tf_app;

-- Down Migration

DROP TABLE IF EXISTS customers, refresh_tokens, user_roles, role_permissions, roles, users, permissions, tenants CASCADE;
DROP FUNCTION IF EXISTS tenant_id_by_slug(text), current_actor_id(), current_tenant_id();
