# Architecture decisions

Short records of the choices that shape this backend. Each can be revisited; say so here when one is.

## 1. Same database, same migrations

The API uses the portal's existing PostgreSQL database. The portal's 29 migrations are copied
unchanged, so `prisma migrate deploy` sees them as already applied in every environment. New
migrations only add (tables, nullable columns) until the old API is switched off.

_Why:_ no data migration, and the old and new API can run side by side during cutover.

## 2. Same paths and success envelope

Routes stay under `/api/v1/...` and successful responses stay `{ success: true, data }` (lists
add `pagination`, some add `counts`). A global interceptor wraps handlers' return values.

_Why:_ the frontend's ~300 pages keep working; only the base URL and token handling change.

Errors gain fields: `{ success: false, statusCode, code, message, field?, details?, requestId }`.
`code` is a stable machine-readable value; `message` is safe to show to the user.

## 3. ES256 access tokens and rotating refresh sessions

Access tokens are 15-minute ES256 JWTs carrying only `sub`, `role` and `sid`. The public key is
served at `/.well-known/jwks.json`. Refresh tokens are random, stored hashed in `auth_sessions`,
rotated on every use, and replaying an old one ends the whole session family (after 30 seconds:
decision 57).

_Why:_ the old HS256 secret was shared between the API and Next.js; a leak of either forged
tokens for both. Sessions in the database can be ended (logout, deactivation, password change).

_Consequence:_ tokens issued by the old API are not accepted. Each environment cuts over at once
and users sign in again.

## 4. Passwords: argon2id, with bcrypt accepted once

New hashes are argon2id. A bcrypt hash from the old API still verifies and is replaced on that
sign-in. The portal's password rule is kept and a breached-password check (HIBP, k-anonymity) is
added when a password is set.

## 5. Lockout only counts against active accounts

Five wrong passwords lock an account until a password reset, as before. Failures are only counted
for `ACTIVE` accounts, and the "not active / not enrolled" answer is only given after a correct
password.

_Why:_ in the old API a pending applicant could be locked and then "unlocked" into an active
account by resetting the password.

## 6. Deny by default

A route with no access decorator is super-admin only. In the old API an unlisted route was open
to any signed-in user, which left avatar changes and invitation emails open to everyone.

Tightened while porting `users`:

| Route                               | Old                            | New                                                       |
| ----------------------------------- | ------------------------------ | --------------------------------------------------------- |
| `POST/DELETE /users/:id/avatar`     | any signed-in user, any target | yourself, or an admin                                     |
| `POST /users/:id/resend-invitation` | any signed-in user             | admins, 5 per user per hour                               |
| `PATCH /users/:id/status`           | admin could change anyone      | admin cannot change admins, the super admin or themselves |
| own role / status                   | changeable                     | never changeable by yourself                              |

## 7. Email through a transactional outbox

Emails are rows in `email_outbox` (payload encrypted), written in the same transaction as the
change, sent by the worker with retries, and swept if a job is lost. Templates are the portal's
HTML files; values are HTML-escaped when rendered.

## 8. Files: private S3, base64 in JSON kept for now

Files go to a private bucket and are only read through signed links (15 minutes for personal
files, 12 hours for course material). Uploads keep the portal's `{ fileName, contentType,
base64Data }` body so the frontend does not change; only upload routes accept a body over 1 MB.
Type, size (5 MB) and the file's own signature are checked on the server.

_Revisit:_ direct-to-S3 uploads with presigned POSTs once the frontend is on the typed client.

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

_Revisit:_ when moving to BullMQ 6, or before adding any schedule a user can type.

## 11. Short hold on a dependency advisory: minimatch (GHSA-p9q2-3w37-w9wr)

`minimatch` 11.0.10 has a moderate advisory (a crafted glob pattern stalls the event loop while
it compiles). It reaches this repository only through build and lint tooling (`glob`, pulled in
by `@nestjs/cli` and similar); `pnpm why minimatch --prod` is empty, so it is not in the runtime
image and never sees a pattern from a user. The fix is 11.0.25, published on 2026-12-25, which
the 7-day release cooldown in `.npmrc` blocks until 2027-01-01. Rather than punch a hole in the
cooldown for a flaw that is not reachable, the advisory is ignored in `osv-scanner.toml` until
2027-01-02, when the scan fails again.

_Closed 2027-01-01:_ the override now requires `^11.0.25` and the exception is deleted. `glob` went to
`^15.0.14` at the same time (GHSA-w4g8-mp59-hhc3, also build tooling only).

## 12. Semgrep skips the two super-admin seed migrations

`20251110071000_seed_super_admin` shipped a hardcoded bcrypt hash, and
`20260710120000_lock_seeded_super_admin` has to repeat that hash to find and lock any account
still carrying it. Semgrep's secrets rule flags both. The hash is already neutralised by the
second migration, and applied migrations are not edited (same database, same migrations:
decision 1), so the CI Semgrep step excludes exactly those two files. Every other migration is
still scanned.

_Revisit:_ never widen the exclusion to the whole `prisma/migrations` folder; a new hash in a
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
  recorded on the task. `AI_PROVIDER=fake` swaps in canned questions for tests and for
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
  is `EXPIRED`, unmarked, and still counts as an attempt. (Changed by decision 43: the
  answers saved in time are marked; only an attempt with nothing saved is left unmarked.)
- **Proctoring.** The server decides what is a violation (leaving the tab or window, copying,
  pasting, screenshots, leaving full screen). The integrity score is 100 less ten per violation.

_Revisit:_ if generation volume grows, move the model call to the Message Batches API (half the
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

_Revisit:_ if the academy runs several cohorts at once, drop the single-active rule in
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

_Not done:_ a signed applicant token delivered only by email, which would mean an application
id plus a known email is no longer enough. It changes the applicant's journey (the portal's
"enter your application ID" page would send a link instead of opening the application), so it
is a product decision.

## 16. A student record opens to three kinds of people, checked per student

_Context._ The old API guarded student routes by role alone. Any trainer could open any
student, and a signed-in student could read or change any other student's record, including
their own status, by putting a different id in the address.

_Decision._ `StudentAccess` resolves the id (a student id or the student's user id, since the
portal uses both) and names how the caller relates to that student:

- **admin**: everything.
- **teacher**: a trainer or tutor assigned to the student's track. They read the record,
  enrolments, attendance and progress, and record attendance and progress. They do not get the
  student's identity documents.
- **self**: reads their own record, enrolments, attendance and progress; changes their own
  emergency contacts; adds and removes their own documents; prints their ID card.

Anyone with no relation gets 404, the same answer as a missing student, so ids cannot be
probed. A relation that exists but is not enough for the action gets 403.

_Also decided._ The ID card keeps the photo as it is sent. The old route removed the
background with an on-server image model (`@imgly/background-removal-node`), which adds
hundreds of megabytes to the image and seconds of CPU to a request. If the cut-out matters, it
belongs in the browser or a worker job.

_Not done._ A teacher is matched by track only, not by track and cohort, because a tutor is
assigned to a track and nothing records which cohort they take.

## 17. A bulk message is outbox emails with a count kept on the message

_Context._ The old API sent an admin's message to a whole cohort inside the HTTP request, five
at a time, and wrote the admin's HTML into the email unchanged. A large audience meant a
request that ran for minutes, a crash part-way left no record of who had been reached, and
anything typed into the body (or a recipient's name, through a placeholder) reached the email
as markup.

_Decision._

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

_Consequences._ Retries, rate limiting and the sweeper come from the outbox for free. A message
whose emails are still retrying stays `SENDING` until the last attempt of the last email.

_Not done._ Rich formatting (images, tables, colours). If the academy needs it, the answer is
a sanitiser library with an explicit allow-list, not raw HTML.

## 18. Dashboards and reports are counted by the database, in the academy's time zone

_Context._ The old dashboard and reports loaded whole cohorts of students, enrolments and
progress rows into memory to count them, built two report queries by pasting ids into SQL
text, and used the server's local time for "this week" and "this month". The super admin
dashboard read request volumes from an audit log that recorded every request; the new audit
log records changes only.

_Decision._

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

_Consequences._ The pages cost a fixed handful of queries whatever the academy's size. The
super admin "requests" tiles show smaller numbers than before, since reads are not counted.

_Not done._ Caching. The queries are indexed and small; add a short Redis cache only if the
pages show up in slow-query logs.

## 19. Assessment notices are a table with a unique key, written with the email

_Context._ Three emails about an entry test are triggered by time or by marking, not by a
request: a reminder before the window closes, a notice when it closed unsat, and the result.
The old portal ran a daily sweep and stamped what it had sent into `Application.metadata`
after sending, so a crash or two workers could send twice, and the stamp shared a JSON
column with unrelated data.

_Decision._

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

_Consequences._ An applicant hears within five minutes rather than the next morning. Turning
`ASSESSMENT_NOTICES_ENABLED` off stops all three at once; turning it back on sends whatever
is still due, which can include an "expired" notice for a window that closed while it was off.

_Not done._ Telling staff. These go to applicants only.

## 20. Notifications are an in-app inbox, fanned out in one statement

**Withdrawn by decision 73**: notifications and the portal inbox are removed.

_Context._ The portal's notification screens called an outside service that pushed to
browsers. The portal never registered a service worker or a push subscription, so nothing
it "sent" reached anyone, and the student notifications page rendered mock data.

_Decision._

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

_Consequences._ Delivery cannot partly fail, so the "failed" figure is always 0. Deleting a
notification removes it from every inbox.

_Not done._ Browser push, email or SMS copies, scheduling, and automatic notifications for
events such as a new resource. Preferences are stored so those channels can honour them when
they exist. An inbox row is small, but a very large academy would want old rows pruned.

## 21. The question writer is chosen by `AI_PROVIDER`

Assessment questions can be written by Google (Gemini), Anthropic (Claude), OpenAI or Azure
OpenAI. `AI_PROVIDER` picks one and `AI_PROVIDER_KEY` is its key; `AI_MODEL` overrides the
provider's default model. Azure names its model by deployment, so it takes
`AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_DEPLOYMENT` and `AZURE_OPENAI_API_VERSION` instead.
`AI_PROVIDER=fake` returns canned questions for tests and is refused in production.

- Every provider gets the same system prompt, the same request text and the same JSON schema
  (`generator/prompt.ts`), and its reply goes through the same `checkQuestions` gate, so the
  rest of the service does not know which one ran.
- Anthropic uses its SDK. Google, OpenAI and Azure are called over plain HTTPS
  (`generator/http.ts`): one request each, no extra dependency. Keys travel in headers only.
- This replaces `ASSESSMENT_GENERATOR` and `ASSESSMENT_AI_MODEL`, which are no longer read.
  `ANTHROPIC_API_KEY` is still accepted when the provider is anthropic.
- Only one provider is active at a time; there is no automatic fallback from one to another.

## 22. Meetings live here, on the provider an admin chooses

**Microsoft Teams is removed by decision 73**; the rest still holds.

Meetings used to be Microsoft Teams meetings made by an outside service. They are now a module
of this service, and an admin chooses where the call itself is created: Zoom, Google Meet or
Microsoft Teams (`GET|PUT /meetings/provider`, `POST /meetings/provider/test`).

- One provider is active at a time. Credentials for each are kept sealed with
  `APP_ENCRYPTION_KEY` (`SecretBox`) and are never returned: the API says only which fields
  are saved. Saving checks the credentials with the provider first, so a wrong secret is
  refused at setup and not at the first class.
- Each provider is one small client behind `MeetingProvider` (`verify`, `create`, `update`,
  `cancel`, `attendance`),
  called over plain HTTPS with no SDK: Zoom by Server-to-Server OAuth, Teams by an Entra app
  with client credentials creating an online meeting for a named organiser, Google Meet by a
  service account acting for a Workspace user and creating a calendar event with a Meet link.
- Provider replies never reach an error message or a log, because they can echo credentials.
- A meeting is created on the provider first and then saved; if the save fails the call is
  cancelled, so nothing is left behind on the provider.
- A meeting keeps the provider it was made on, so changing the provider later does not break
  or move existing meetings; cancelling uses the credentials saved for that provider.
- Those invited are the organiser, the enrolled students of the cohort (and track, when one is
  given) and any extra addresses. A trainer or tutor can schedule only for tracks they teach;
  students see only meetings they are invited to.
- The request and response fields of the outside service are kept so the existing screens work.

- **Rescheduling.** `PUT /meetings/:id` takes a new `start_time`, `end_time` and `timezone`
  under the same rules as scheduling (a new start alone keeps the length). The call is moved on
  the provider the meeting was made on before anything is saved, so a refusal changes nothing
  here: Zoom `PATCH /meetings/{id}`, Teams `PATCH /users/{organiser}/onlineMeetings/{id}` (Graph
  wants both times together), Google `PATCH` on the calendar event (the Meet link is not named
  in the patch, so it stays). The join link never changes. A cancelled meeting, or one that has
  already started, cannot be moved; nor can one whose provider's credentials have been removed.
- **Emails.** Scheduling, rescheduling and cancelling email every participant except whoever
  did it (`meeting-scheduled`, `meeting-rescheduled`, `meeting-cancelled`), with the title, the
  time on the meeting's own clock ("Thursday 21 January 2027, 10:00 to 11:00", "Africa/Lagos
  (GMT+1)"), the join link and, for a cancellation, the reason (`DELETE /meetings/:id?reason=`).
  They go through the email outbox like every other email, but are written by `MeetingMailer`
  after the request has answered: a class of two hundred is two hundred inserts, and a mail
  problem must not undo a meeting the provider has already created or moved. The cost is that
  a crash in that moment loses those emails; a failure to queue one is logged. A rename sends
  nothing, and neither does cancelling a meeting that is already over.
- **Attendance sync.** `POST /meetings/:id/attendance/sync` asks the meeting's provider who
  joined and when (`MeetingProvider.attendance`), writes each invited person's first join and
  last leave onto their row (matched by email, ignoring case) and runs the same re-judging as
  `attendance-recompute`. People the provider did not report are left as they were, so a mark
  made by hand is never overwritten by silence.
  - Zoom: `GET /past_meetings/{id}/participants`. Needs a Pro plan or higher and the
    `meeting:read:list_past_participants:admin` scope on the Server-to-Server app. Zoom
    returns an empty email for most people who are not signed in to the host's account, so
    students joining as guests cannot be matched; the reply counts them (`unmatched_count`)
    for marking by hand.
  - Teams: `GET .../onlineMeetings/{id}/attendanceReports`, then each report's
    `attendanceRecords`. Needs the `OnlineMeetingArtifact.Read.All` application permission
    (with admin consent) besides the one used to create meetings; without it the reply says so.
  - Google Meet: not available, and the endpoint answers 422 saying so. Join and leave times
    are in the Meet REST API's conference records, which need the
    `meetings.space.readonly` scope added to the service account's domain-wide delegation,
    and name people by user id, not email (the People API would be needed to match them). The
    calendar scope we hold reaches none of it.
  - With only one join and one leave time per person, someone who dropped out and came back
    counts for the whole stretch between their first join and last leave.

_Not done._ Attendance is not pulled on a timer (`auto_sync_attendance` is stored but unused);
someone presses sync. Someone added to a meeting after it was scheduled is not emailed. No
calendar invite (`.ics`) is attached. The title and description are not pushed to the provider
when they change. No provider has been called with real credentials yet: the clients are tested
with a mocked `fetch` against the request and reply shapes in the providers' documentation.

## 23. Documents are read by the configured AI provider, behind one interface

**The choice of reader is replaced by decision 72**: the OCR service reads every document and the
AI provider none. The rules, the queue and the storage described here still hold.

Uploaded documents (identity documents, certificates, signed onboarding forms) used to go to an
outside OCR and verification service. Reading and checking them is now the `documents` module,
served at `/verification`.

**This is the lead's choice, pending the owner's decision on an OCR engine.** The reader is
the AI provider already configured for the service (`AI_PROVIDER`, `AI_PROVIDER_KEY`,
`AI_MODEL`, decision 21), because it needs no new account, key or dependency. It is one
interface, `DocumentReader` (`read(file) -> reading`), chosen in
`document-reader.provider.ts`: AWS Textract or another engine is one more class behind it, and
nothing else changes. Choosing this means applicants' and students' documents are sent to that
provider, which the owner should confirm against the provider's data terms.

- The reader gets the file and is asked for JSON held to one schema: the kind of document, a
  confidence, whether it is legible and signed, and the name, date of birth, document number,
  issuing body, issue date and expiry date. It is told to return null for anything it cannot
  see and to treat text in the file as data, not instructions.
- Anthropic goes through its SDK (a `document` block for a PDF, an `image` block for an image).
  Google is `generateContent` with the file as `inline_data`. OpenAI and Azure OpenAI use the
  Responses API (`input_file`, `input_image`, `store: false`), not the question generator's
  Chat Completions route, because that is where both document PDF input; on Azure the address
  is `{AZURE_OPENAI_ENDPOINT}/openai/v1/responses` with the deployment as the model, and
  `AZURE_OPENAI_API_VERSION` is not used. `fake` returns a canned reading with no name on it,
  so it can never produce a verified document, and is refused in production.
- Only PDF, PNG, JPEG and WebP are sent, up to the 5 MB upload limit, and only when the bytes
  match the type. The person's name is not sent: the file goes under a fixed name.
- Reading runs in the worker on the `documents` queue, three attempts, two at a time. The
  request stores a row with a task id and answers at once; a sweep re-queues rows that never
  reached the queue.
- Rules, not the model, decide the outcome (`verification-rules.ts`): `rejected` for another
  person's name, an expired document or the wrong kind of document; `needs_review` for
  anything unsettled (part of the name, no name, low confidence, illegible, a different date
  of birth, an unsigned form, a file that could not be read); `verified` only with nothing
  against it. Reasons are codes with fixed messages and never quote the document.
- An admin's decision (`PUT /verification/:fileId/decision`) always wins and survives a
  re-read. There is one row per document: the latest reading and the decision.
- The fields read are personal data. They are sealed with `APP_ENCRYPTION_KEY`, returned only
  on the single-result route to an admin or the owner, removed with the document, and never
  logged: log lines carry ids, outcomes, reason codes and token counts.
- For application documents the result is also written to the columns the onboarding screens
  already read (`ocr_status`, `classified_type`, `signature_detected`, `ocr_metadata`).
  `extracted_text` is no longer filled. The onboarding review (`review_status`) is a separate
  decision and is not touched.
- `DOCUMENT_VERIFICATION_AUTO` (default `false`): when on, the worker also reads every
  application document marked `ocr_status = 'pending'`, which is what upload and "Run
  document verification" set. It is off by default so that deploying does not send a backlog
  of personal documents to the provider before the owner has agreed to it.

_Not done._ No real provider has read a real document: no key here works, so the clients are
tested with a mocked `fetch` against the request and reply shapes in the providers'
documentation, and accuracy on Nigerian documents is unmeasured. Tamper and forgery detection
(the old `DOCUMENT_AUTHENTICITY` function) is not built. Office files are not read. A verified
result does not change a student's or application's status. Nobody is notified of a result.

## 24. Google and Microsoft sign-in prove identity; the account must already exist

`POST /auth/google-login` and `POST /auth/microsoft-login` take the provider's OpenID Connect ID
token, verify its signature against the provider's published keys, and sign in the existing
account with that email. Neither creates an account: an address with no account gets 404, and a
locked or inactive account is refused exactly as it is with a password.

Microsoft sign-in accepts one directory only. `MICROSOFT_TENANT_ID` must be a directory id, and
env validation rejects `common` and `organizations`. In a multi-tenant app the `email` claim is
whatever the other tenant's administrator typed, so anyone with a tenant of their own could
sign in as any user here. Within the configured tenant the token's `email` is tried first, then
`preferred_username` (the sign-in name), because `email` is absent for accounts with no mailbox.

The portal exchanges the token in Auth.js's `signIn` callback, before a session exists, and
sends a refusal back to the sign-in page as `?sso_error=<code>`. Before this, a Google account
with no portal account was left with a half-made session that had no role or token.

_Not done._ Neither provider has been used with real credentials: none are configured here.
The Microsoft verifier is tested against tokens signed in the test with a local key, the Google
one only through its stub. Personal Microsoft accounts (outlook.com) cannot sign in.

## 25. A bulk export of personal data is audited, in the same log as every change

The audit log records changes (POST, PUT, PATCH, DELETE). `GET /students/export` is a read, but
it hands out names, emails and phone numbers by the thousand, so it is recorded too. A handler
calls `auditRead(res, note)` (in `audit.middleware.ts`) and the middleware then writes its usual
row for that request: person, role, status, duration, IP and user agent. The note (rows sent,
total matching, truncated or not, and the filters used) is stored after the path as a query
string, because `audit_logs` has no column for details and this round made no schema change.
Never the rows. A refused export writes nothing: nothing left the building.

_Not done._ A `details` JSON column would be the better home for the note than the path, which
is cut at 500 characters (each value at 100). The search text someone typed is stored as a
filter; it can be a name or an email. Other exports (applications, alumni) are not audited yet.
The super admin dashboard's "API health" counts now include these reads.

## 26. One meaning per word in the reports, and a record count beside every rate

"Enrolled" means a student whose status is `ENROLLED`. The funnel's last stage and the monthly
trend counted applications at `ADMISSION_ACCEPTED` under the same word, so one page could show
"Enrolled 1" and "Enrolled students 0" (someone who accepted is still onboarding). Those are
now called what they count: `Admission accepted` and `accepted`; the headline figure is
`metrics.enrolledStudents`.

Each rate is returned with the number of records behind it (`attendanceRecords`, `records`,
`progressRecords`, `enrollments`, `gradedRecords`), so the portal shows "nothing recorded"
where there is nothing to divide by and keeps 0% for a real zero. The rates stay numbers.
The hex colours on funnel, status and grade rows are removed: nothing read them, and how a
figure looks belongs to the portal's theme.

## 27. The course minimum attendance is its own rule

`min_attendance_percentage` is the share of one session someone must stay for to count as
present. The attendance overview also used it as the share of sessions a student must attend,
which is a different question with a different sensible value. That is now
`course_min_attendance_percentage` (default 75), stored with the other global rules in
`meeting_attendance_settings.values` (JSON, so no migration). Only the super admin changes it,
and a meeting cannot override it: it is about the whole course.

Saving rules used to reset every rule that was not in the request to its default, because the
DTO carries unsent rules as `undefined`. Only the rules that are sent are changed now.

_Not done._ The minimum is one figure for the academy, not one per course or cohort. The other
stored rules (`late_join_threshold_minutes`, `grace_period_minutes`, `attendance_weight` and
the rest) are still saved and never read.

## 28. Attendance is what the meetings recorded

Nothing in this service creates an enrolment, so the old course register (`attendance_records`,
keyed by enrolment) is empty and every figure read from it was permanently "nothing recorded".
The attendance that exists is the verdict on each meeting participant. One definition of a
counted place lives in the meetings module (`meeting-attendance.service.ts`): someone invited
to a meeting, not its organiser, that has ended and was not cancelled, who has been marked
present or absent. An unmarked place counts neither way. The attendance overview, the students
list averages, a student's register (`GET /students/:id/attendance`) and the reports all count
these through `countedPlace` and the exported `MeetingAttendance` service, which other modules
ask by user id.

A student sees their own mark on a meeting as `my_attendance`, and nobody else's.

The dashboards read it the same way, and each rate carries the count of marked places behind
it. The two routes that wrote the old register are removed.

_Not done._ The old register's tables and models remain in the schema, unread. A meeting records
present or absent only, so "late" and "excused" no longer exist anywhere in these figures.
Attendance is per person across every meeting they were invited to; it is not split by course.

## 29. Certificates are rows; the PDF is drawn on request and checked by code

A certificate records that a graduate completed one track in one cohort. The row is the
record: it copies the recipient's name and the track and cohort names when it is issued, so a
later rename changes neither what verifies nor what prints. A student holds at most one live
certificate per cohort and track, enforced by a partial unique index
(`certificates_one_live_per_student_cohort_track`, written by hand in the migration because
Prisma's schema cannot express it). Revoking keeps the row and frees the slot, so a corrected
certificate can be issued with a new code and number.

Two identifiers, for two jobs. The serial (`HTA-CERT-2026-000123`) is for people: the year of
issue and a number from one Postgres sequence that never restarts. It is guessable, so it
opens nothing. The code (12 symbols of Crockford base 32, 60 random bits) is what verifies:
`GET /certificates/verify/:code` is public and rate limited, answers with the printed facts
and the status only, and gives the same 404 for a wrong code, a serial and an id. It does not
say why a certificate was revoked.

Only a student marked `GRADUATED` can be certified, one at a time or for a whole cohort and
track; the bulk route reports who it skipped and why, and `GET /certificates/candidates`
shows the same split beforehand. Admins issue and revoke; trainers and tutors read their
tracks' certificates, as with students; a student reads their own.

The PDF is made by `pdfkit` (pinned at 0.20.2, the one new dependency) each time it is asked
for and is never stored: there is no file to go stale, leak or clean up, and a revoked
certificate simply stops being downloadable. 0.21 was tried first and put back: it depends on
an ESM-only `fontkit`, which Node can `require` but Jest could not, so every suite that loads
the app failed. The public verify page cannot download the PDF. A verifier needs to know the
paper in front of them is genuine, which the facts and status answer; handing a fresh original
to anyone who has seen the link (it is printed on the certificate and gets posted on profiles)
would let the document be passed off by people it was not issued to.

The graduate is emailed when a certificate is issued (`certificate-issued`, written to the
outbox in the same transaction as the row). Nothing is sent on revocation: whoever revokes it
tells the holder in their own words.

The PDF embeds its typeface (round 7): Geist, three faces, under the SIL Open Font License,
in `src/modules/certificates/fonts/` with the licence beside them (`OFL.txt`) and copied to
`dist/` by `nest-cli.json`. The fonts built into PDF cover Western European letters only, so
names here printed without their dots and tone marks. Geist was chosen because it was already
on the machine (the portal's own typeface, so the certificate matches the portal) and nothing
was to be downloaded. Each line is prepared for the face it is set in: a letter the face has
is kept; one it lacks is built from its base letter and combining accents when the face has
those (Ṣ has no ready-made glyph in Geist, so it is S with a dot below, placed by the font's
own mark positioning); failing that it prints as its plain letter, never a blank or a box.
Ligatures are off so that copied or searched text reads "certificate" and "https://". If the
font files are missing the certificate is still made, in the built-in Helvetica with plain
letters. A line too wide for the page is set smaller, down to 10 points.

_Not done._ No QR code: nothing in the dependency tree draws one (checked again in round 7:
no encoder under `node_modules`), and a second dependency or a hand-written encoder for it
was not worth it; the address and code are printed as text and the address is a link. Geist
has no hooked Hausa letters (ɓ ɗ ƙ ƴ) and no open vowels (ɛ ɔ): those print as b d k y e o,
while the record and the verify page keep the name exactly. Noto Sans or Noto Serif would
cover them; swapping is three files and the names in `FONT_FILES`. A PDF reader that copies
text may put a space after a letter whose accent was placed separately (Ṣ), because the
accent is positioned as its own run. There is one fixed layout and no signatures, templates
or settings. The demo seed issues certificates to four of the five graduates of the completed
cohort, by the service's rules (graduate, placed, named, no live certificate; random code;
serial from the same sequence), and leaves the fifth for the issue screen.

## 30. One rule decides optional email; timed emails are swept, and written once by key

_Context._ Four notification switches were saved per person and read by nothing. Students
heard nothing by email about an assessment set for them, and nobody was reminded of a meeting.
This round made no schema change for this work.

_Decision._

- `NotificationPolicy` (notifications module) is the only reader of `notification_preferences`
  for delivery. It answers "may we send this kind to this person by this channel?" for one
  person (`maySend`) or many (`recipients`). `NOTICE_RULES` lists every kind of message the
  service sends and either `always` (transactional) or the stored switch that governs it.
- The stored field names are kept, because the portal sends them, and mapped explicitly
  (superseded by decision 34, which renames them and splits the first in two):

  | Stored field          | Default | Governs                                                                                                                        |
  | --------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------ |
  | `email_notifications` | on      | Session invitation, change, cancellation; assessment open; assessment closed unattempted. Master switch for all optional email |
  | `push_notifications`  | on      | Reminders by email: session starting soon, assessment closing soon                                                             |
  | `weekly_reports`      | on      | The score by email when an assessment is marked                                                                                |
  | `sms_notifications`   | off     | An email copy of notifications staff send to the portal inbox                                                                  |

  Someone with no saved row, and an outside guest with no account, gets the defaults. The
  defaults reproduce what was sent before: meeting emails go out, no copy of a notification.

- Transactional, never switchable: account set-up, password reset, account locked, the
  application link, every email about an application (received, entry test ready, reminder,
  expired and result, decision, onboarding, rejected documents), an email staff write from the
  Communication screens, and a certificate. Their senders are unchanged and do not ask.
- The portal inbox is not a switchable channel. A notification is always delivered there.
- Timed emails are not scheduled per record. The worker sweeps (`notices` queue: meetings every
  minute, students' assessments every five) and reads each record as it stands, so a cancelled
  or moved meeting needs no job removed or moved.
- "Once" is enforced by the outbox's primary key: `EmailOutbox.enqueueOnce(key, …)` derives the
  row id from a key naming the occasion (`meeting-reminder:<meeting>:<start>:<address>`,
  `assessment-assigned:<assignment>`, `assessment-reminder:<assignment>:<closing time>`,
  `assessment-expired:<assignment>`, `assessment-graded:<attempt>`,
  `notification-copy:<notification>:<user>`). A second worker, a second sweep or a restart
  inserts nothing. Outbox rows are never deleted, so the proof stays.
- A meeting's reminders are written while its row is locked, so a cancellation either happened
  first (and is seen) or waits for them.
- A meeting scheduled or changed inside the lead time gets no reminder: the invitation or
  "rescheduled" email has just said the same thing. Likewise an assessment whose whole window
  is shorter than the reminder period gets no "closing soon" email.
- Students' assessment emails look back one day. Turning them on, or a worker that was down,
  never mails about old assessments; the cost is that an outage longer than a day loses them.

_Consequences._ Outbox ids are no longer all time-ordered: keyed rows have hash-shaped ids, so
order by `queuedAt` where order matters. A person who switches a kind back on while its
occasion is still current (before the meeting starts, within the day) is then sent it.

_Not done._ The preference a person saved under "SMS" or "push" before this round now means
something else; the defaults make that harmless (SMS was off, so no copies). Any edit to a
meeting inside the lead time, a rename included, suppresses a reminder not yet sent, because
the row records one `updatedAt` and not when the time last changed. A student who joins a
cohort after an assessment was published is not emailed that it is open. Applicants' entry-test
emails stay with `AssessmentNoticesService` and its own table. No in-app notification is created
for these events; an approved onboarding document sends nothing (the "onboarding complete"
email covers the set); there is still no browser push, SMS or weekly report.

## 31. Admins read the audit log through a narrower view, enforced in the query

`GET /audit-logs` was for the super admin only. Admins now read it too, through a view the
controller builds into the `where` clause, so no filter, search or export can reach behind it.
Withheld from an admin:

- every entry made by a super admin (`userRole`);
- every entry whose path names a super admin's account (their user id appears in the path);
- every entry on a system route: `/role-permissions`, `/meetings/provider`, `/system/`;
- requests to `/auth/...` made by nobody signed in (sign-in attempts, password resets): they
  cannot be told apart from a super admin's own;
- the IP address and user agent of every entry. The columns are not selected, so the keys are
  absent from an admin's rows, not null.

The outcome counts are counted over the same view. `GET /audit-logs/export` returns up to 5,000
rows for the same filters and view, as JSON for the portal to turn into CSV (as the students
export does), and is itself audited with `auditRead`: filters and row counts, never the rows.

_Not done._ The applications "Download CSV" is built in the portal from the page of rows it
has already loaded, and the alumni area has no export at all, so neither has a backend route
to audit. The audit log has no "resource" column: the resource is the request path. An admin
can see that an anonymous public request happened (an application submitted) but not its IP.

## 32. "At risk" is one computed definition, never stored

`AtRiskService` (students module) is the only place that decides it. An `ENROLLED` student is
at risk when either holds:

- **Attendance**: the whole-percent share of their marked sessions they attended is below
  `course_min_attendance_percentage` (decision 27). Exactly the minimum is not below it. The
  sessions are `countedPlace` ones (decision 28), so cancelled, unfinished and unmarked
  sessions count neither way. The attendance overview's "below the minimum" list and this use
  the same rounded rate (`attendanceRate`).
- **Assessments**: of the student assessments (`variant = 'track'`, not a draft) that are over
  for them, they passed fewer than 50% (`AT_RISK_MIN_ASSESSMENT_PASS_PERCENTAGE`). Passed and
  failed come from the assignment's `passed` flag (true once any attempt passes; false when
  scored and never passed). Missed is never scored and no longer open: `EXPIRED`, or still
  `ASSIGNED` on a distribution that is closed or past `availableUntil`, so the answer does not
  wait for the worker's sweep. Exactly half passed is not below the minimum. An applicant's
  entry test never counts.

Each flagged student carries `reasons`, one per cause, with the figures
(`attendance_below_minimum`, `assessments_failed`, `assessments_missed`). A student with no
marked session and no concluded assessment is "not measured" and never listed; the response
says how many those are. Onboarding, graduated and withdrawn students are left out. Scope is
the students list's: admins all, trainers and tutors the tracks they teach.

It is read at `GET /students/at-risk`, as `atRisk` beside `stats` on `GET /students`, and as
`metrics.atRiskStudents` on the admin (cohort phase) and trainer dashboards. Nothing is written.

_Not done._ The assessment minimum is a constant, not a setting. A failed assessment with
attempts left still counts as failed until it is passed. There is no minimum number of marked
sessions, so one absence out of one session flags a student (the reason shows "0 of 1"). It is
worked out over every enrolled student in scope on each read (three grouped queries), with no
cache. Progress scores and missed deadlines outside assessments are not part of it.

## 33. System health detail is names and counts, for the super admin

`GET /system/health/detail` (super admin only) reports: database and Redis reachable with
latency; each BullMQ queue's waiting, active, failed and delayed counts, the age of its oldest
waiting job and its worker count; whether a worker is connected; migrations applied, failed and
pending; the email transport, storage driver, AI provider and meeting provider by name; version,
environment, uptime. The public `/health/live` and `/health/ready` probes are unchanged.

It never returns a key, password, connection string, host or bucket, and a failed check is
reported as unreachable without the error text, which can quote a connection string. `ai.configured`
is a boolean for "a key is set". The e2e suite asserts on the response's keys and values.

_Not done._ `pending` migrations is null in the production image, which ships no `prisma/`
folder (a separate job migrates); it is known in development. The worker count comes from
Redis's client list, which some hosted Redis services refuse (then `connected` is null) and
which is per Redis server, not per database: two environments sharing one Redis see each
other's workers. Failed jobs are counted, not listed or retried from here. No backups or
security-policy screens exist.

## 34. The email switches are named for what they do, and the master switch stands alone

Decision 30 kept four field names from a time of SMS and browser push and gave each a new
meaning. They are now renamed end to end (columns, Prisma model, API, portal), and the one
that did two jobs is split.

| Was                   | Is                  | Default | Governs                                                                                  |
| --------------------- | ------------------- | ------- | ---------------------------------------------------------------------------------------- |
| `email_notifications` | `email_enabled`     | on      | The master switch: off stops every optional email, whatever the others say               |
| (same field)          | `update_emails`     | on      | Session invitation, change, cancellation; assessment open; assessment closed unattempted |
| `push_notifications`  | `reminder_emails`   | on      | Reminders: session starting soon, assessment closing soon                                |
| `weekly_reports`      | `result_emails`     | on      | The score when an assessment is marked                                                   |
| `sms_notifications`   | `inbox_copy_emails` | off     | An email copy of notifications staff send to the portal inbox                            |

An optional email is sent when `email_enabled` and the switch for its kind are both on.
Transactional mail and the portal inbox are as before (no switch).

_Why split._ With one field, "no session invitations but still remind me" could not be said,
and the portal had to explain that its first switch also disabled the three below it. A master
switch that governs no kind of its own is easier to describe and to test.

_Migration_ (`20261231140000_rename_notification_preference_switches`). Four `RENAME COLUMN`
statements, so every stored value is kept, and one `ADD COLUMN update_emails … DEFAULT true`.
What each stored combination becomes, and why nobody's mail changes:

- `email_notifications` on: `email_enabled` on, `update_emails` on. Updates were sent and
  still are; the other three keep their values and their effect.
- `email_notifications` off: `email_enabled` off, `update_emails` on. Nothing optional was
  sent and nothing is, because the master is off. `update_emails` is on rather than a copy of
  the old value so that turning the master back on restores what it used to restore.
- No row: the defaults, which are the same as before.

_API._ `GET` and `PUT /notifications/preferences` return the new names only. `PUT` still
accepts the four old names, because the portal and this service deploy separately: an old
name is read as its new field, the new name wins if both are sent, and a request that uses an
old name may leave `update_emails` out, in which case its stored value is kept (an old portal
cannot know about it). Otherwise all five are required, as all four were. The old names are
marked deprecated in the API description and listed in `DEPRECATED_PREFERENCE_NAMES`.

_Consequences._ The renames are not backward compatible at the database: a backend built
before this decision cannot read the table once the migration has run, so migrate and deploy
the backend together (it is a rename of four columns on a small table, done in one
transaction). A portal built after this decision needs this backend: against an older one it
would send names that are refused. Deploy the backend first.

_Not done._ The old names are not yet removed from the input; remove them (the four optional
properties on `PreferencesDto`, `DEPRECATED_PREFERENCE_NAMES` and the e2e block "the names the
switches used to have") once no portal build older than this is in use.

## 35. Activating a cohort never completes another one unasked

Only one cohort is active at a time (unchanged). Creating a cohort as `ACTIVE`, or changing one
to `ACTIVE`, used to complete whichever cohort was running and close its applications, without
the caller having said so: an admin who picked "Active" in a form ended a running intake.

The server now refuses that with 409 `ACTIVE_COHORT_EXISTS` (field `status`), and the message
names the running cohort. The same request with `completeActiveCohort: true` does what it did
before: under the same advisory lock, the running cohort becomes `COMPLETED` and stops taking
applications, then this one becomes active. The flag is read only when the request is an
activation and another cohort is active; otherwise it is ignored, and `false` is the same as
leaving it out. Saving an already active cohort is not an activation.

The portal's create and edit dialogs warn by name and send the flag only once a checkbox under
that warning is ticked. Creating a cohort no longer sends `acceptingApplications: true` by
default: opening applications needs an active form, so it is a checkbox, off until ticked.

_Not done._ There is still no way to reopen a cohort that was completed by mistake other than
editing its status back, which needs the same confirmation if another is active by then.

## 36. A sign-in is recorded against the account it was for

Sign-in requests carry no access token, so their `audit_logs` rows had no person: every
`POST /auth/login`, `/auth/refresh`, `/auth/google-login` and `/auth/microsoft-login` was
anonymous, even on success. The handler now names the account (`auditActor(res, account)` in
`audit.middleware.ts`, called through `ClientMeta.identify`) as soon as one is found, and the
middleware uses it when the request has no signed-in caller.

- A successful sign-in or refresh carries the user's id, email and role.
- A refused sign-in on an account that exists (wrong password, locked, not active) carries
  that account, and the status says it failed. The row's "who" is then "whose account was
  tried", not proof of who typed. Admins can already see that an account is locked.
- An attempt on an address with no account, a rejected refresh token, a rate-limited request
  and an unverifiable Google or Microsoft token stay anonymous. The address as typed is stored
  nowhere: it can be a typo of a real address, or a password pasted into the wrong box.
- Never the password, a token, or anything from the body.

The admin's narrowed view (decision 31) is unchanged in code and wider in effect: it still
hides `/auth/` rows with no account and every row whose role is `SUPER_ADMIN`, so an admin now
sees sign-ins by everyone except a super admin, including failed attempts on those accounts,
and never an attempt on a super admin's account.

_Not done._ `POST /auth/reset-password` and `/auth/forgot-password` are still anonymous rows
(a reset proves the account; a forgot request must not reveal one). `audit_logs` has no column
to say "attempt", so a failed sign-in is told from a successful one by its status only.

## 37. Emails link to the portal through one list, and are signed by the academy

_Links._ Two emails linked to `/login`, which is not the portal's sign-in page (`/` is; `/login`
only works because the portal redirects strangers to `/`). Every portal address an email or a
certificate PDF uses is now built in `src/common/utils/portal-links.ts`: `portalPaths` (paths),
`portalLinks(webBaseUrl)` (full addresses) and `PORTAL_ROUTES`, the portal pages they may point
at. A unit test fails for a helper whose path is not on that list, and for any other file that
glues a path onto `webBaseUrl`. The list is kept by hand against the portal's
`app/**/page.tsx`; the two repositories share no code. A notification's own `action_url` is
whatever its author typed and is not checked.

_Sign-off and contact._ Fourteen templates were signed with one staff member's name and title,
and nine told people to write to her own mailbox. Templates are now signed "Heirs Tech Academy"
and link to `{{ .SupportEmail }}`, which the dispatcher fills from `EMAIL_SUPPORT_ADDRESS`
(new, optional), else the address in `EMAIL_REPLY_TO`, else the one in `EMAIL_FROM`. A unit test
fails if a template carries a `mailto:` other than that placeholder, a job title, a phone
number, or the US spellings that were fixed (programme, centre, enquiries, -ise).

_Consequences._ Set `EMAIL_SUPPORT_ADDRESS` to a monitored shared mailbox when this deploys.
Until it is set, "please contact the Heirs Tech Academy team" links to the reply-to or sender
address, which may be a no-reply one.

_Not done._ The onboarding emails used to name a venue, a date and a time for orientation; the
sender always passed the date and time empty, so the sentence read "on the at prompt". They now
say the date, time and venue will be sent separately, until cohorts hold those details.

## 38. Attendance needs a few marked sessions before it flags anyone, and the at-risk figures are settings

Decision 32 left two things undone: one absence out of one session flagged a student (0%), and
the assessment pass minimum was a constant. Both are now academy-wide rules stored with
`course_min_attendance_percentage` in the global attendance settings (JSON, no migration; only
the super admin changes them; a meeting cannot override them, and trying is a 400 on the field):

- `at_risk_min_marked_sessions` (1 to 100, default 3): attendance cannot list a student as
  below the minimum or at risk until they have this many marked sessions.
- `at_risk_min_assessment_pass_percentage` (0 to 100, default 50): the share of concluded
  assessments a student must have passed. 0 switches the assessment check off.

The attendance check is one function, `belowCourseMinimum` (meetings module): enough marked
sessions, then the rounded rate against the minimum. The at-risk service and the attendance
overview's "below the minimum" list both call it, and the overview now lists enrolled students
only, as the at-risk list does. The overview stays its own query because it counts the meetings
in its scope (a cohort filter narrows them) and the students module already depends on the
meetings module, not the other way round; with no cohort filter the two lists name the same
students for an admin.

A student with fewer marked sessions than the minimum is still "measured" (their figures are
shown where they appear); they are just not flagged for attendance. `thresholds` on
`GET /students/at-risk` adds `minMarkedSessions`, the attendance reason adds `minimumMarked`,
and the overview's `at_risk` adds `min_marked_sessions`.

_Cost._ Counting at-risk students (dashboards, `GET /students`) is five queries whatever the
number of students: the enrolled students in scope, the settings row, one grouped query over
meeting places and two over assessment assignments. The list adds one for the page of students
and one more only when a name has to come from an application. A unit test counts them for 1
and for 500 students. The user ids travel as query parameters, so the ceiling is Postgres's
32,767 parameters per statement, far above an academy's enrolment.

_Not done._ Assessments have no equivalent minimum count: one failed assessment out of one
still flags a student. The figures are one set for the academy, not per cohort or track.

## 39. The applications export is a backend route, audited; a notification can be counted before it is sent

`GET /applications/export` (admins) returns every application matching the list's filters as
flat rows, newest first, up to 5,000, with `total` and `truncated`, on the pattern of
`GET /students/export` (decision 25). The list and the export build their `where` from one
method. Each export is recorded with `auditRead`: filters and row counts, never the rows. The
portal used to build this file from the page of rows on screen, so it held one page and left
no trace.

`GET /notifications/:id/recipients/count` says how many people a draft would reach if the
caller sent it now. It counts over the same SQL condition the send inserts by (`audience`),
including the rule that a trainer or tutor only reaches students on their tracks, so the
portal's "This will go to N people" and the send's result agree unless someone joins or leaves
the audience in between. For a sent notification it returns what it reached. Nothing is written.

`GET /notifications` and `GET /notifications/me` accept `limit` as another name for
`page_size` (which wins when both are sent); the answer keeps its `page_size` shape.

_Not done._ The export leaves out answers, documents and notes. The alumni area still has no
export.

## 40. A cohort's assessment is for its enrolled students, by one rule, and leaves with them

_Context._ Publishing an assessment to a cohort assigned every student row in it, whatever its
status, so a withdrawn student was assigned, emailed "new assessment" and reminded. Four places
each decided who "the students of a cohort" were: publication, the assignment made when a
student opens their assessments, starting by distribution id, and (through the assignments) the
emails and the counts staff see.

_Decision._ `assessments/eligibility.ts` is the only place that says who they are: students
whose status is `ENROLLED`. The other statuses, read from what each means:

| Status                                                      | Meaning                                                     | A cohort's assessments |
| ----------------------------------------------------------- | ----------------------------------------------------------- | ---------------------- |
| `ONBOARDING`, `ONBOARDING_SUBMITTED`, `ONBOARDING_REJECTED` | Offer accepted; documents not sent, in review, or sent back | No: not a student yet  |
| `ONBOARDING_ACCEPTED` ("Verified")                          | Documents approved; not enrolled yet (decision 41)          | No: not a student yet  |
| `ENROLLED`                                                  | On the programme                                            | Yes                    |
| `GRADUATED`                                                 | Finished                                                    | No                     |
| `WITHDRAWN`                                                 | Left                                                        | No                     |

This is the rule meetings (invitations), the at-risk list and the dashboards already used.
Publication assigns by it; a student's assessments page assigns by it (so someone enrolled
after publication still gets the assessment, and someone not enrolled gets nothing); starting
by distribution id is refused (403) for a person with a student record that is not enrolled.

_When someone stops being enrolled_ (`SessionsService.releaseLeavers`): an assignment they
never started is deleted, so no reminder or "closed" email can be about it and the
distribution's `total_assignments` stops counting them. One with an attempt is kept, because
the score is a fact, and closed (`EXPIRED`); an attempt still open is ended unmarked. Their own
page still lists what they did, and they cannot start again. Enrolled again while the
assessment is open, they are assigned again when they open their page. It runs in the request
that changes the status (`PATCH /students/:id`) and, for every other route to a new status and
for rows assigned under the old rule, in the worker's assessment pass each minute, before
overdue attempts are marked.

_Not covered._ An assessment sent to named people (`INDIVIDUAL`) is not checked against a
student's status: staff chose the person. Applicants' entry tests are untouched. A student
moved to another cohort or track keeps the assignments of the old one. The emails
(`StudentAssessmentNotices`, notifications module) do not read the rule themselves: they follow
the assignments, which is enough once a leaver's are gone, at most a minute after a status
changed by a route other than `PATCH /students/:id`.

_Elsewhere, as found (not changed here)._ A notification sent to a cohort reaches every
student row in it with an active account, whatever its status, withdrawn included. A meeting
invites the cohort's enrolled students when it is made, but a student who withdraws afterwards
stays a participant of meetings still to come and is still reminded. Certificates go to
graduates only, in both the single and the cohort route.

## 41. Reviewing documents verifies; enrolling is one step, and it is what welcomes

_Context._ Approving the last onboarding document moved the student straight to `ENROLLED`,
while the status buttons on the same screens went Submitted, Verified
(`ONBOARDING_ACCEPTED`), Enrolled. The portal has a page for verified students waiting to be
enrolled that this shortcut left empty. "Onboarding Complete - Welcome" went out when the
applicant handed in the form, before anyone had looked at it, and nothing was sent on
enrolment.

_Decision._ The status machine has a state for "documents accepted" and a separate step for
enrolment, so the two are kept apart:

- Every onboarding document approved, one at a time or with `bulk-review` (both run the same
  code): the student becomes `ONBOARDING_ACCEPTED`. Any rejected: `ONBOARDING_REJECTED` and the
  "documents require attention" email, as before. A verified student whose document is later
  rejected goes back the same way, until they are enrolled.
- Enrolling is an admin's change of the student's status to `ENROLLED`
  (`PATCH /students/:id`), or adding a student as enrolled (`POST /students`). That, and only
  that, lets a waiting account sign in (`PENDING` to `ACTIVE`) and sends the welcome.
- Emails: handing in the onboarding form sends `onboarding-received` ("received, will be
  reviewed, enrolment not confirmed"). Enrolment sends `onboarding-complete`, now the welcome:
  sign-in link, student number, and the track, cohort and dates the record really has. It is
  written with `EmailOutbox.enqueueOnce('student-enrolled:<student>')`, so once per student
  ever: enrolling twice, or withdrawing and enrolling again, sends nothing more.
- It is transactional mail and does not ask `NotificationPolicy`.
- The admission letter (`onboarding`) names the track in the track's place (it carried the
  cohort's name) and says what the applicant was admitted to in one sentence built from what
  exists. No template slot for a date nobody holds remains; the other application emails were
  held to the same test, which found a blank track in five of them.

_Consequences._ Approving documents no longer enrols: someone must press Enrol, on the
onboarding list (which can do many at once) or the student. Students approved before this
deploys are already `ENROLLED` and got no welcome; nothing sends them one.

_Not done._ (Enrolling past unreviewed documents was closed by decision 46.) Resubmitting after a rejection sends no "received" email. An approved or rejected
document still sends nothing by itself.

## 42. One waiting onboarding file per kind

_Context._ `POST /applications/:id/onboarding/documents` added a row for every upload. The
portal sends the files and then the form; when the form failed and the applicant tried again,
the files went up again, and an applicant ended with six rows for three kinds.

_Decision._ An upload of a kind (`metadata.type`, kept as `expectedType`; a file sent without
one is matched by the stored name's owner-and-kind stem) replaces the applicant's earlier file
of that kind that has not been reviewed: its row goes in the same transaction that adds the new
one, under the application's lock, and its object is deleted from storage after the commit. A
reviewed file, approved or rejected, is history and is never replaced; a new upload of its
kind sits beside it. The file's SHA-256 is kept with the row, and an upload whose kind and
digest match the waiting file changes nothing: the same row, no second object, no second
automatic check. So the route can be repeated safely.

_Not done._ Rows duplicated before this are left as they are; an admin can reject the extras,
or the applicant's next upload of that kind clears every unreviewed copy of it. A storage
delete that fails leaves an orphan object, never a missing one.

## 43. An attempt that runs out is marked from what was saved

_Context._ Decision 13 left an attempt that passed its deadline `EXPIRED` and unmarked. The
page submits by itself when its timer ends, so in practice the rule only struck people whose
page was closed or offline at that moment: their saved answers were discarded.

_Decision._ Whoever notices the deadline first (the worker's pass, a status poll, a save or a
submission arriving late) marks the answers saved before it, exactly as a submission is
marked: score, assignment, and for an applicant the move to `ASSESSMENT_SUBMITTED` and the
result email. The marking's task carries `auto_submitted: true`, which
`GET /assessments/sessions/:id`, the submit response and the score lists return, so staff and
the taker can tell it from a hand-in. The attempt is dated at its deadline. Answers that
arrive after the minute of grace are still refused; only what was saved in time counts.

An attempt with nothing saved has nothing to mark and stays `EXPIRED`, as before: a 0% for
someone who opened the page and lost their connection would read as a result.

This replaces the last sentence of "Time" in decision 13.

_Also._ Every `page_size` list in the assessments module accepts `limit` as another name for
it (`LimitListQueryDto`), as `GET /notifications` does; `page_size` wins when both are sent.

## 44. A trainer or tutor reaches the assessments of their own tracks

_Context._ Every assessment route for staff was open to any trainer or tutor: the answer key
of any assessment, every score, any distribution's takers and proctoring record, and the right
to change, publish or close any distribution. Students, resources and notifications were
already limited to the tracks a teacher teaches.

_Decision._ `assessments/access.ts` holds the rule, as Prisma conditions every query of the
module's staff routes carries. Admins are not limited. A trainer or tutor reaches:

- an assessment whose track they teach, or that they made themselves;
- a distribution whose track they teach, or that they made themselves;
- an attempt, its proctoring events and its score through the distribution it was taken under.

Anything else answers 404, the same as a record that does not exist, and is left out of the
lists; the averages, pass rates and attempt counts shown with a list count only what the caller
may see. So an entry test given to a whole cohort on no track, and its applicants' scores, are
for admins only; an entry test for one track is visible to that track's teachers.

Writing follows reading. A trainer or tutor generates an assessment for a track they teach or
for none (then it is theirs alone until an admin looks), builds a distribution only from an
assessment they can see, and gives a cohort's assessment to a track they teach, never to the
whole cohort (400 on `track_id`, "Choose a track you teach."). The entry tests the portal makes
by itself pass no caller and are not limited.

`POST /assessments/generate` is limited to 10 a minute for each account: each one is a paid
call to the question writer.

_Not covered._ A distribution to named people may still name anyone. A teacher taken off a
track keeps what they made themselves, not the rest. `GET /assessments/task/:taskId` stays
public (the applicant's page polls it); a task id is unguessable and a marking task's result
holds a score, not answers. Without a sign-in, the outline of a ready assessment and an open
distribution are still readable by id, as the applicant pages need; a teacher outside the scope
gets 404 for the same record, which hides nothing the public route shows.

## 45. Applicants register with an email alone, and choose a password when they are enrolled

_Context._ `POST /auth/register-applicant` took an email and a password and created the account
before anyone had shown the address was theirs. Whoever knew a future applicant's address could
register it first with a password of their own, and sign in as that student once the student was
enrolled.

_Decision._ Registration takes an email only; a `password` in the request is refused (400), like
any unknown field. Accounts start with `NO_PASSWORD`. The welcome email, sent once on enrolment,
carries a one-time link to choose a password when the account has none, and a plain sign-in link
when it has one. The link goes out at enrolment, not with the offer, because that is when the
account can first be used: a link sent with the offer would have expired by then. An expired
link is replaced through "Forgot password", which also proves the address.

Passwords set before this cannot be told apart, so migration `20270101100000` clears them for
student accounts that are still `PENDING` or have no student record. None of those can sign in.

_Consequences._ An applicant enrolled before this deploys, whose account someone else registered,
is not covered: their password stays. They were let in already, and a reset is theirs to ask for.

## 46. Nobody is enrolled past their documents; an admin helps by uploading, not by overriding

_Decision._ A student who came through an application can be moved to `ONBOARDING_ACCEPTED` or
`ENROLLED`, from any status, only when every required onboarding document has been received and
every reviewed file is approved. Otherwise 409 `DOCUMENTS_NOT_APPROVED`, saying what is missing,
waiting or rejected. There is no flag to skip it. Approving documents verifies the student only
once the required ones are all there. Adding someone by hand (`POST /students`) is refused while
they have an open application.

The way past a missing document is to send it in: an admin may use
`POST /applications/:id/onboarding/documents` for the student. The upload records who made it
(`uploadedBy`), replaces a waiting or rejected file of the same kind, and is reviewed like any
other. The same admin may upload and approve.

The required list lives in `onboarding-documents.ts` and is mirrored by the portal's
`config/documents.ts`; the indemnity form is asked for on Security+ tracks only.

_Not covered._ Students added by hand or imported, with no application, were never asked for
documents and are not held to this. Students already enrolled are left as they are.

## 47. Withdrawn students hear from us only when named

Anything sent to a group skips students whose status is `WITHDRAWN`: notifications (a cohort's, a
tutor's, and an admin's to everyone), bulk emails, session emails and reminders, and assessment
emails. Someone picked by name is still reached: a named notification, an assessment given to them
individually, a session they were added to by address (`meeting_participants.named`). Bulk email has
no way to name one person, so it never reaches them. Account mail (password reset) is not affected.

## 48. An entry test has two sections; a track test keeps to chosen topics

- **Entry test** (`variant: application`): `track_knowledge` (general knowledge of the field) then
  `aptitude` (reasoning only), sized by `knowledge_questions` and `aptitude_questions`, 1 to 50 each.
  Each section is its own request to the model, and the aptitude one never names the track. Shuffling
  stays inside a section. One mark covers the whole test.
- **Written automatically** when a cohort becomes active, at the sizes on the cohort
  (`entryKnowledgeQuestions`, `entryAptitudeQuestions`, 10 each by default). This replaces
  `ASSESSMENT_AUTOGEN_NUM_QUESTIONS`. The time limit grows with a test longer than the usual one.
- **Track test** (`variant: track`): `topics` are titles from the track's syllabus, the only topic
  list there is. A question labelled with any other topic is thrown away. Left out, all are used.

## 49. The super admin chooses the AI provider; the environment is the fallback

One encrypted row, read for every job, so the API and worker agree without a restart. Keys are
write-only, and an Azure key stays with its endpoint, which must be on Azure's own host names. With
nothing saved, the environment applies, and Google is the default there. Overloads are retried in one
place (`AiCaller`), then on an optional fallback model of the same provider, and are then final, so
queue retries do not multiply them. There is no fallback between providers. This replaces "there is no
automatic fallback" in decision 21 and also covers document reading (decision 23). A failed assessment
can be tried again (`POST /assessments/:id/retry`), which makes a new task.

## 50. An active cohort runs until its end date

Before then only a super admin may end it: by completing it, moving it to another status, bringing its
end date forward, or activating another cohort in its place. Anyone else gets 403 with the reason. From
the end date (a UTC calendar day) an admin may too. Adds to decision 35.

## 51. Applicants may ask for an emailed link

It gives the same access as application ID plus email (decision 15, which stays), works once, lasts 30
minutes, and is kept only as a hash in Redis. The token travels in the URL fragment, so no server logs
it. The request gets the same answer whether or not an application exists, as does registration:
someone who has already applied is told by email.

## 52. Failed password sign-ins all look the same; the environment must be named

- Every failed password sign-in gives the same 401, on a locked account too. The owner hears about the
  lock by email only.
- `NODE_ENV` must be development, test, staging or production, or the service does not start. Staging
  and production both require `smtp`, `s3` and `hibp`.

## 53. The first super admin is set up by a command, not a seeded password

`node dist/first-super-admin.js --email=…` emails a link to choose a password, on a new installation
only: it refuses once an active super admin exists. The account stays locked until the link is used. No
route and no start-up hook reaches it, and it never takes or prints a password. The migrations still
leave one locked account; the command takes it over. Steps are in the README under "First run".

## 54. Applications open only on a cohort with a track

The applicant must choose a track, so opening applications on a cohort with none is refused (400 on
`tracks`), as is removing the last track while they are open.

## 55. A refused SMTP sign-in is retried

Other 5xx replies are about the message and are final. A failed sign-in (`EAUTH`) is about our own
settings, so the email stays queued for the normal retries.

## 56. Cohort dates never overlap; the next cohort may take applications while one runs

- No two cohorts run on the same day, and no two take applications on the same day (first and last
  day included). Breaking either answers 400 on the date field and names the other cohort. One
  cohort's applications may run during another's training.
- A draft holds no dates until it leaves draft. A completed cohort holds only the days already past,
  so ending one early frees the rest. Applications switched off part way hold nothing; a window with
  no closing date holds every later day.
- An `UPCOMING` cohort takes applications, and gets its entry tests when they open. Only one cohort is
  active at a time, as before (decisions 35 and 50).
- Cohorts saved before this rule are checked only when their dates or status next change.

## 57. A renewed refresh token works for 30 more seconds

A page left while its tokens renew never receives the new ones, and the next request then looked like
theft and signed the person out. Within 30 seconds the old token now gets a new session in the same
family, as long as that family is still signed in. After that, decision 3 applies. Signing out ends the
whole family.

_Consequence:_ a stolen refresh token also works for those 30 seconds after its owner renews.

## 58. Changing your own password

`POST /auth/change-password` needs the current password, allows five attempts in 15 minutes, keeps this
session, ends the others, retires emailed links and sends a notice.

## 59. Admins add trainers

`POST /users` accepts an admin for role `TRAINER` only, and without a password: the trainer chooses it
from the emailed link. Other roles stay with the super admin, and students come through applications.

## 60. Standard tracks come with the database

A migration adds twelve tracks: A+ (IT Ops), Network+, Security+ and Cloud+ are active, the rest
inactive. It runs once per database, so what an admin later edits or archives stays that way, and it
skips a name that is already taken.

## 61. What is not active can be deleted for good, unless something depends on it

- Tracks, cohorts, application forms, assessments, tutors, accounts and cancelled sessions have a
  permanent delete. It answers 409 while the record is active or open, and 409 with the reason once
  other records use it: a cohort with students or applications, an assessment people have taken, a
  tutor or account with any history. Those are archived, completed or deactivated instead.
- Where `DELETE /:id` already archived, cancelled or deactivated, it still does, and the permanent one
  is `DELETE /:id/permanent`.
- Students, applications and certificates have no delete: they are people's records.

## 62. Lists are one route, narrowed and sorted by query

Finished and archived records are rows of the same list, found with `?status=`. Lists that take
`?sort=&order=` name the columns they allow (400 on any other) and always end on a unique column, so
pages never repeat or skip a row.

## 63. Entry tests have their own opening and closing time

- A cohort carries `entryTestStartAt` and `entryTestEndAt`. Both are needed to open applications, and
  the test closes after applications do, so the last applicants can sit it.
- Changing them moves the tests the portal has already given out, and a later closing time reopens one
  that had closed and lets its reminder go out again. Tests a person made or closed keep their dates.
- Once the closing time passes, no new test is written for that cohort.
- Cohorts saved before this keep the old rule (application window, else run dates) until dates are set.

## 64. An edit is refused when something people have already done depends on it

Each refusal is a 409 naming the field. Sending back an unchanged value is never refused.

- **Syllabus:** while a cohort is running on the track, items it has covered, or that one of its track
  tests or completed milestones names, cannot be reworded, moved or removed. Nothing records what has
  been taught, so "covered" is worked out: the items in order, spread evenly over the cohort's dates,
  counting finished ones only. Later items stay open. `GET /tracks/:id` returns `locks` to staff.
- **Track:** no rename while a cohort is running on it, and it stays active while a running or upcoming
  cohort uses it.
- **Cohort:** a completed one is a record. A running one keeps its start date. Once people have applied
  the form stays, and once the entry test has opened it can only close later.
- **Application form:** answered fields keep their label, type and options; more may be added.
- **Test given out:** once someone has started, the time limit, pass mark and proctoring are fixed, and
  it cannot close earlier or allow fewer attempts.
- **Role:** fixed for a person with a student record, and for a tutor or trainer still teaching a track
  unless the new role also teaches.

## 65. Four question types, all marked against a fixed key

- `multiple_choice`, `multiple_selection`, `true_false` and `short_answer`; `mixed` draws on all four.
  No answer is judged by AI, so the same answer always gets the same mark.
- **Multiple selection** is all or nothing: every right option and no wrong one. Part marks would reward
  ticking everything. A generated one is kept only with four to six options, at least two right and one wrong.
- **Short answer** is compared with a list of accepted forms written with the question. Capitals, spacing,
  quotes, a closing full stop and number formatting do not count. Spelling does.
- `correct_answers` holds the right options or accepted forms. `correct_answer` stays as readable text.
  Takers receive neither.

## 66. Tutors mark what a cohort has been taught

- Tutors (on their own tracks) and admins mark syllabus items as taught, for a running cohort.
- Once anything is marked for a cohort and track, the marks decide what decision 64 locks. Until then the
  even spread over the cohort's dates stands in, so the protection never depends on someone keeping it up.

## 67. Results are read by distribution

- `GET /assessments/results` has one row for each distribution with a result; `/results/:distributionId` has
  one row for each person. A person counts once, with their best score, as in the distribution's own details.

## 68. Applications stay open through the closing day

- `applicationEndAt` names the last day to apply. Applications stop when that day is over (UTC, as every cohort
  date is), not as it starts. `applicationsCloseAt` is the one place that says so, and the entry test must close
  after it.

## 69. The old course register is gone

- `attendance_records` was empty and unread (decision 28), so the table is dropped.

## 70. Google falls back to the model before its newest

- `gemini-3.8-flash` has answered 503 for long spells; `gemini-3.6-flash` did not. With
  `AI_FALLBACK_MODEL` unset, Google now uses it once the retries on the main model run out.
- A provider saved in Settings keeps exactly what was saved there, including no fallback.

## 71. An attempt that ran out blocks only its own test

- `entryTest.distributionId` on an application names the test the last attempt was made on. An
  applicant whose time ran out can take a test given to them since.

## 72. The OCR service reads every document, the AI provider none

- The owner's decision, settling decision 23. `OcrDocumentReader` is the only real reader; the
  Google, Claude and OpenAI readers are deleted, so no setting can send a document to them.
- The service classifies the file first. An identity document then goes to `ID_VERIFICATION`;
  anything else to `FORM_DATA_EXTRACTION` for its printed details, and a form that must be signed
  to `SIGNING` as well. The person's name and the file's own name are not sent.
- The identity check gives no score, so the classifier's confidence is used. A passport whose
  machine-readable lines do not add up is capped at 0.5, which sends it to a person.
- `OCR_API_URL` must be https in staging and production. Uploads are read automatically once it
  is set (`DOCUMENT_VERIFICATION_AUTO=false` turns that off). Without it a person checks each one.

## 73. Communication and Microsoft Teams are removed

- The owner's decision. Gone: staff notifications, the portal inbox, bulk email and its
  templates, and Teams as a meeting provider. The emails the service sends by itself (account,
  application, session, assessment, certificate) are unaffected, and so are their switches.
- Only staff notifications ever filled the inbox, so it went with them, along with the
  `inbox_copy_emails` switch. `/notifications` now serves `preferences` only.
- `email_templates` and `email_messages` stayed while the old API used them. It is gone, and so
  are they (decision 75).
- A meeting once held on Teams keeps its join link and counts as having no provider.

## 74. Files can be kept in a local folder

- `memory` keeps each process's files to itself, so locally the worker never saw a document the
  API received, and no link to a file opened. `STORAGE_DRIVER=disk` keeps them in
  `STORAGE_DIRECTORY` (`.local-files`) and the API serves them on signed links that expire.
- Staging and production still refuse anything but `s3`. Tests keep using `memory`.

## 75. The old API's email tables are gone

- Nothing read or wrote `email_templates` and `email_messages` once the old API was removed, and
  there is no live data, so both tables and their two enum types are dropped.

## 76. A certificate carries a QR code

- It opens the public verify address already printed beside it, and is drawn as shapes, so it
  stays sharp in print. pdfkit cannot make one, so `qrcode-generator` works out the squares: MIT,
  no packages of its own, pinned.
