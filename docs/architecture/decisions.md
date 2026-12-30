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

## 14. Entry tests for an active cohort are kept open by a repeatable check

When a cohort becomes active, each of its tracks needs an entry test open to applicants. The
old API did this with one long job per cohort that called the outside service and polled it.
Here `AssessmentProvisioningService` looks at what exists for each track and does only the
missing step: ask for an assessment, or, once it has questions, create the distribution and
publish it. It holds no state of its own, so running it twice changes nothing.

- **When it runs.** After a cohort is activated or the tracks of an active cohort change; as
  soon as a generation it asked for finishes; and every ten minutes across all active cohorts,
  which repairs anything the first two missed.
- **One at a time per cohort.** A Postgres advisory lock stops two runs both deciding a track
  has nothing and generating twice.
- **What counts as covered.** An open distribution of an `application` assessment for the
  cohort and that track (or for no track, which covers them all).
- **It does not overtake a person.** If someone has a draft entry test for the track, it is
  left for them to publish. This differs from the old job, which published any draft.
- **It gives up for a day.** Three failed generations for one track within 24 hours stop
  further attempts until the oldest is a day old, so a broken key cannot burn money in a loop.
- **Settings.** `ASSESSMENT_AUTOGEN_*` carry the same defaults as the old API (20 multiple
  choice questions, 30 minutes, pass mark 50, one attempt, proctored).
  `ASSESSMENT_AUTOGEN_ENABLED=false` turns the whole thing off.
- **Who an entry test is for.** Publishing one no longer assigns it to the cohort's enrolled
  students; applicants are assigned as they start. Anyone may still start one they are
  eligible for by its id, so a test made with the wrong variant is not locked away.

Activation itself follows the old rule that one cohort is active at a time: activating one
completes the others and stops their applications, now inside one transaction behind a lock.

*Revisit:* if the academy runs several cohorts at once, drop the single-active rule in
`CohortsService.completeOtherActiveCohorts`; nothing else depends on it.

## 15. An applicant proves an application is theirs with its email; applying needs the emailed link

The old API let anyone who knew an application's id read all of it (personal details, answers
and links to identity documents), and "proved" the applicant on the other public routes with
an email that the same public read had just handed over (audit finding B1.3). It also let
anyone file an application under any email, with a `userId` of their choosing in `metadata`.

- **Applying.** `POST /applications` takes the one-time token from the emailed application
  link (`nonceToken`). The link says whose application it is and for which cohort and form, and
  it is used up in the same transaction, so a double submit cannot make two applications. An
  admin may apply for someone by email instead. `POST /applications/upload-file` needs a live
  link too.
- **Reading.** `GET /applications/:id` answers by who is asking: an admin gets everything; the
  applicant, who sends the application's email in `X-Applicant-Email`, gets their own
  application without the reviewers' notes; anyone else gets the status, cohort and track only.
- **Acting.** Accepting or declining an offer, onboarding, uploading, removing a rejected
  document and moving on after the entry test all need the application's email (body, query or
  the header). A wrong email gets the same 404 as a wrong id. This is the rule the assessment
  routes already use (decision 13). These routes are throttled per client.
- **`metadata` is partly ours.** `userId`, `studentId` and the admission and onboarding
  markers are written only by the service; a caller's values for them are dropped on create
  and refused on update.
- **File answers.** Only keys under `applications/form-uploads/` are accepted as a file answer
  and turned into links, so an answer cannot point at someone else's document.

*Not done:* a signed applicant token delivered only by email, which would mean an application
id plus a known email is no longer enough. It changes the applicant's journey (the portal's
"enter your application ID" page would send a link instead of opening the application), so it
is a product decision.

## 16. A student record opens to three kinds of people, checked per student

*Context.* The old API guarded student routes by role alone. Any trainer could open any
student, and a signed-in student could read or change any other student's record, including
their own status, by putting a different id in the address.

*Decision.* `StudentAccess` resolves the id (a student id or the student's user id, since the
portal uses both) and names how the caller relates to that student:

- **admin**: everything.
- **teacher**: a trainer or tutor assigned to the student's track. They read the record,
  enrolments, attendance and progress, and record attendance and progress. They do not get the
  student's identity documents.
- **self**: reads their own record, enrolments, attendance and progress; changes their own
  emergency contacts; adds and removes their own documents; prints their ID card.

Anyone with no relation gets 404, the same answer as a missing student, so ids cannot be
probed. A relation that exists but is not enough for the action gets 403.

*Also decided.* The ID card keeps the photo as it is sent. The old route removed the
background with an on-server image model (`@imgly/background-removal-node`), which adds
hundreds of megabytes to the image and seconds of CPU to a request. If the cut-out matters, it
belongs in the browser or a worker job.

*Not done.* A teacher is matched by track only, not by track and cohort, because a tutor is
assigned to a track and nothing records which cohort they take.

## 17. A bulk message is outbox emails with a count kept on the message

*Context.* The old API sent an admin's message to a whole cohort inside the HTTP request, five
at a time, and wrote the admin's HTML into the email unchanged. A large audience meant a
request that ran for minutes, a crash part-way left no record of who had been reached, and
anything typed into the body (or a recipient's name, through a placeholder) reached the email
as markup.

*Decision.*

- `POST /email-templates/send` writes the `email_messages` row and one `email_outbox` row per
  recipient in a single transaction, then hands them to the worker. `email_outbox.message_id`
  (new, nullable) links each email to its message.
- When the worker records an email as sent or failed, the same transaction adds one to the
  message's `success_count` or `fail_count`. The update that takes the total to
  `total_recipients` also sets `SENT` (or `FAILED` if none got through) and `sent_at`.
- Attachments are stored once under `broadcasts/<messageId>/`, named in each email's encrypted
  payload, read by the worker when it sends, and deleted when the last email is accounted for.
  `ObjectStorage.get` exists for this.
- The body goes through `safeEmailHtml`: escape everything, then let back in only
  attribute-free formatting tags and `<a href="http(s)://…">`. It is an allow-list by
  construction, since nothing else is ever un-escaped. Placeholder values are escaped as they
  are filled in.

*Consequences.* Retries, rate limiting and the sweeper come from the outbox for free. A message
whose emails are still retrying stays `SENDING` until the last attempt of the last email.

*Not done.* Rich formatting (images, tables, colours). If the academy needs it, the answer is
a sanitiser library with an explicit allow-list, not raw HTML.

## 18. Dashboards and reports are counted by the database, in the academy's time zone

*Context.* The old dashboard and reports loaded whole cohorts of students, enrolments and
progress rows into memory to count them, built two report queries by pasting ids into SQL
text, and used the server's local time for "this week" and "this month". The super admin
dashboard read request volumes from an audit log that recorded every request; the new audit
log records changes only.

*Decision.*

- Every figure is a `COUNT`/`AVG`/`GROUP BY` in Postgres. Hand-written SQL uses
  `Prisma.sql` parameters only; the two filters are validated as UUIDs before they get there.
- One time zone, `EMAIL_TIMEZONE`, defines weeks (Monday to Sunday), months and hours.
  `academy-time.ts` works out the boundaries; SQL groups with an explicit
  `AT TIME ZONE`, because database sessions are pinned to UTC.
- Reports are scoped by role in one place (`ReportsService.scope`): admins see anything,
  trainers and tutors the tracks they teach, nobody else gets in.
- The super admin's API figures describe changes made through the API. Request-level traffic
  (reads, latency percentiles) belongs to the platform's metrics once deployment is chosen,
  not to a database table.

*Consequences.* The pages cost a fixed handful of queries whatever the academy's size. The
super admin "requests" tiles show smaller numbers than before, since reads are not counted.

*Not done.* Caching. The queries are indexed and small; add a short Redis cache only if the
pages show up in slow-query logs.

## 19. Assessment notices are a table with a unique key, written with the email

*Context.* Three emails about an entry test are triggered by time or by marking, not by a
request: a reminder before the window closes, a notice when it closed unsat, and the result.
The old portal ran a daily sweep and stamped what it had sent into `Application.metadata`
after sending, so a crash or two workers could send twice, and the stamp shared a JSON
column with unrelated data.

*Decision.*

- `application_notices (application_id, kind)` is unique. A notice row and its outbox email
  are inserted in one transaction (`createMany … skipDuplicates`); if the row already exists
  nothing is queued. Two workers, or a retry, cannot send twice.
- `AssessmentNoticesService.sweep` runs on the `applications` queue every five minutes. It
  pages through applications by id, so a large cohort cannot starve the tail.
- A result outranks everything: an applicant with a marked attempt is never reminded or told
  the test expired. The result quoted is their best attempt.
- "Expired" needs a test that existed and is now closed (by date or by an admin). A cohort
  that never had a test sends nothing. A test closed early is described without a date.
- The service lives in `applications` (it needs the mailer); `assessments` does not depend on
  it, which keeps the two modules one-directional.

*Consequences.* An applicant hears within five minutes rather than the next morning. Turning
`ASSESSMENT_NOTICES_ENABLED` off stops all three at once; turning it back on sends whatever
is still due, which can include an "expired" notice for a window that closed while it was off.

*Not done.* Telling staff. These go to applicants only.

## 20. Notifications are an in-app inbox, fanned out in one statement

*Context.* The portal's notification screens called an outside service that pushed to
browsers. The portal never registered a service worker or a push subscription, so nothing
it "sent" reached anyone, and the student notifications page rendered mock data.

*Decision.*

- A notification is written by staff (`notifications`) and, when sent, copied into one row per
  recipient (`notification_recipients`), which also holds that person's read time.
- The fan-out is a single `INSERT … SELECT` over `users` inside the transaction that marks the
  notification sent, under a row lock. Two clicks deliver once; the recipient count is the
  statement's row count, not a second query that could disagree.
- The audience is a SQL condition built in one place: named people, else a cohort's students,
  else everyone. For a trainer or tutor it is always intersected with students on tracks they
  teach. Only active accounts, never the sender.
- Links must be an https address or a path inside the portal; titles and messages are stored
  as plain text.
- The outside service's request and response fields are kept so the existing screens work.

*Consequences.* Delivery cannot partly fail, so the "failed" figure is always 0. Deleting a
notification removes it from every inbox.

*Not done.* Browser push, email or SMS copies, scheduling, and automatic notifications for
events such as a new resource. Preferences are stored so those channels can honour them when
they exist. An inbox row is small, but a very large academy would want old rows pruned.

