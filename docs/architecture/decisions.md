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

## 11. Short hold on a dependency advisory: minimatch (GHSA-p9q2-3w37-w9wr)

`minimatch` 11.0.10 has a moderate advisory (a crafted glob pattern stalls the event loop while
it compiles). It reaches this repository only through build and lint tooling (`glob`, pulled in
by `@nestjs/cli` and similar); `pnpm why minimatch --prod` is empty, so it is not in the runtime
image and never sees a pattern from a user. The fix is 11.0.25, published on 2026-12-25, which
the 7-day release cooldown in `.npmrc` blocks until 2027-01-01. Rather than punch a hole in the
cooldown for a flaw that is not reachable, the advisory is ignored in `osv-scanner.toml` until
2027-01-02, when the scan fails again.

*Revisit:* on or after 2027-01-02: raise the `minimatch` override in `package.json` to
`^11.0.25`, run `pnpm install`, and delete the `osv-scanner.toml` entry.

## 12. Semgrep skips the two super-admin seed migrations

`20251110071000_seed_super_admin` shipped a hardcoded bcrypt hash, and
`20260710120000_lock_seeded_super_admin` has to repeat that hash to find and lock any account
still carrying it. Semgrep's secrets rule flags both. The hash is already neutralised by the
second migration, and applied migrations are not edited (same database, same migrations:
decision 1), so the CI Semgrep step excludes exactly those two files. Every other migration is
still scanned.

*Revisit:* never widen the exclusion to the whole `prisma/migrations` folder; a new hash in a
new migration should fail the scan.

## 13. Assessments are built in, not bought in

The old portal relayed assessment calls to an outside service (`ASSESSMENT_URL`) that generated
questions, held attempts and marked them. That service is not part of the new design: the
`assessments` module does all of it against this database, so there is one place to secure,
back up and reason about.

- **Same contract.** Paths, snake_case fields and the list shape are the ones the screens'
  hooks and types already use, wrapped in the usual envelope. The differences are listed in
  `endpoint-inventory.md`.
- **Questions are written by Claude, in the worker.** `POST /assessments/generate` records the
  request and returns a task id; the worker calls the Anthropic API (`ASSESSMENT_AI_MODEL`,
  default `claude-opus-5-6`) with a JSON schema for the output, checks every question can be
  marked, and stores them. A failure that may pass is retried three times; a lasting one is
  recorded on the task. `ASSESSMENT_GENERATOR=fake` swaps in canned questions for tests and for
  local runs without a key, and is refused in production.
- **The answer key never leaves the server for a taker.** The old service returned right
  answers to anyone who asked for an assessment, and the page stripped them in the browser. Here
  only staff receive answers and explanations; a taker gets the questions from their session.
- **Applicants have no account, so they prove themselves once.** Starting needs the application
  id and the email it was made with (the same check the old API used for applicant actions).
  After that the session id, which is random, is the proof. This is what lets attempts be
  limited and results be tied to an application.
- **Marking is immediate and exact.** Answers are compared with the stored key in the same
  transaction that closes the attempt, moves the assignment on and, for an applicant, moves the
  application to `ASSESSMENT_SUBMITTED`. Publishing and marking still hand back a `task_id`,
  already finished, because the screens expect one.
- **Time.** An attempt ends at its time limit or at the end of the distribution's window,
  whichever is first. A submission up to 60 seconds late is taken; later than that the attempt
  is `EXPIRED`, unmarked, and still counts as an attempt.
- **Proctoring.** The server decides what is a violation (leaving the tab or window, copying,
  pasting, screenshots, leaving full screen). The integrity score is 100 less ten per violation.

*Revisit:* if generation volume grows, move the model call to the Message Batches API (half the
price, no need for an answer within a minute). Opus 5.6 requires 30-day data retention on the
Anthropic account; an account on zero data retention must set `ASSESSMENT_AI_MODEL` to a model
it is allowed to use.
