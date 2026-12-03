# ADR-002 — Short-lived JWT access tokens + rotating, single-use refresh tokens

**Status:** accepted · **Date:** 2026-12-03

## Context
Stateless JWTs scale well but cannot be revoked. Long-lived bearer tokens in a browser are a liability: if one is stolen, the attacker has access until it expires.

## Decision
- **Access token:** JWT (HS256, algorithm pinned on verify), 15 min, claims `sub` (user) and `tid` (tenant). Permissions are *not* embedded: the guard re-reads them (and the user's `is_active`) per request inside the tenant transaction, so deactivating a user or editing a role takes effect immediately instead of after token expiry.
- **Refresh token:** opaque `tenantId.tokenId.secret`. Only `sha256(secret)` is stored. The tenant id inside the token lets the server open the correct RLS context before the row can be looked up.
- **Rotation:** every refresh marks the used token revoked (`replaced_by` → new id) and issues a new one in the same `family_id`.
- **Reuse detection:** presenting an already-used token means it was copied. The server revokes the *whole family* (all descendants) and answers `401 TOKEN_REUSE_DETECTED`; the revocation is committed first, the error is thrown after the transaction (otherwise the rollback would undo it). Other logins of the same user (other families) are untouched.
- Login errors are identical for unknown tenant / unknown user / wrong password, and a dummy scrypt verification equalises timing.
- Passwords: scrypt (memory-hard, built into Node, no native add-on), per-hash random salt, parameters stored in the hash for future upgrades.

## Consequences
+ A stolen refresh token is usable at most once before the legitimate client's next refresh trips the alarm.
+ Immediate revocation without a token blacklist for access tokens (the 15 min window is closed by the per-request permission lookup).
− One extra indexed query per authenticated request (cheap, and it replaces trusting stale claims).
− Rotation needs the client to serialise refreshes: the admin UI uses a single-flight refresh so parallel 401s don't trip reuse detection.

## Alternatives considered
- Long-lived JWTs — rejected (no revocation).
- Server-side sessions only — fine, but ties the API to a session store and complicates non-browser clients.
- Embedding roles/permissions in the JWT — rejected: stale for up to 15 minutes after a role change.
