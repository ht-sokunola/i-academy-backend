# Architecture decisions

Short records of the choices that shape this backend. Each can be revisited; say so here when one is.

## 1. Same database, same migrations

The API uses the portal's existing PostgreSQL database. The portal's 29 migrations are copied
unchanged, so `prisma migrate deploy` sees them as already applied in every environment. New
migrations only add (tables, nullable columns) until the old API is switched off.

*Why:* no data migration, and the old and new API can run side by side during cutover.

## 2. Same paths and success envelope

Routes stay under `/api/v1/...` and successful responses stay `{ success: true, data }` (lists
add `pagination`, some add `counts`). A global interceptor wraps handlers' return values.

*Why:* the frontend's ~300 pages keep working; only the base URL and token handling change.

Errors gain fields: `{ success: false, statusCode, code, message, field?, details?, requestId }`.
`code` is a stable machine-readable value; `message` is safe to show to the user.

## 3. ES256 access tokens and rotating refresh sessions

Access tokens are 15-minute ES256 JWTs carrying only `sub`, `role` and `sid`. The public key is
served at `/.well-known/jwks.json`. Refresh tokens are random, stored hashed in `auth_sessions`,
rotated on every use, and replaying an old one ends the whole session family.

*Why:* the old HS256 secret was shared between the API and Next.js; a leak of either forged
tokens for both. Sessions in the database can be ended (logout, deactivation, password change).

*Consequence:* tokens issued by the old API are not accepted. Each environment cuts over at once
and users sign in again.

## 4. Passwords: argon2id, with bcrypt accepted once

New hashes are argon2id. A bcrypt hash from the old API still verifies and is replaced on that
sign-in. The portal's password rule is kept and a breached-password check (HIBP, k-anonymity) is
added when a password is set.

## 5. Lockout only counts against active accounts

Five wrong passwords lock an account until a password reset, as before. Failures are only counted
for `ACTIVE` accounts, and the "not active / not enrolled" answer is only given after a correct
password.

*Why:* in the old API a pending applicant could be locked and then "unlocked" into an active
account by resetting the password.

## 6. Deny by default

A route with no access decorator is super-admin only. In the old API an unlisted route was open
to any signed-in user, which left avatar changes and invitation emails open to everyone.

Tightened while porting `users`:

| Route | Old | New |
| --- | --- | --- |
| `POST/DELETE /users/:id/avatar` | any signed-in user, any target | yourself, or an admin |
| `POST /users/:id/resend-invitation` | any signed-in user | admins, 5 per user per hour |
| `PATCH /users/:id/status` | admin could change anyone | admin cannot change admins, the super admin or themselves |
| own role / status | changeable | never changeable by yourself |

## 7. Email through a transactional outbox

Emails are rows in `email_outbox` (payload encrypted), written in the same transaction as the
change, sent by the worker with retries, and swept if a job is lost. Templates are the portal's
HTML files; values are HTML-escaped when rendered.

## 8. Files: private S3, base64 in JSON kept for now

Files go to a private bucket and are only read through signed links (15 minutes for personal
files, 12 hours for course material). Uploads keep the portal's `{ fileName, contentType,
base64Data }` body so the frontend does not change; only upload routes accept a body over 1 MB.
Type, size (5 MB) and the file's own signature are checked on the server.

*Revisit:* direct-to-S3 uploads with presigned POSTs once the frontend is on the typed client.

## 9. Request audit

Every write request (and sign-in) adds a row to the existing `audit_logs` table after the
response is sent: who, route, status, duration. Never bodies.

## 10. Accepted dependency advisory: cron-parser (GHSA-r9w7-75q6-r884)

BullMQ 5 pins `cron-parser` 4.9.0, which has a moderate advisory (a crafted cron expression
uses unbounded memory). This service schedules its one repeating job with a fixed interval
(`every: 60_000`) and never parses a cron expression, let alone one from a user, so the flaw is
not reachable. The fix is BullMQ 6; the advisory is ignored in `pnpm audit` and in
`osv-scanner.toml` until that upgrade. The OSV-Scanner exception expires on 2027-03-31, so the
scan fails again then and forces a fresh look.

*Revisit:* when moving to BullMQ 6, or before adding any schedule a user can type.
