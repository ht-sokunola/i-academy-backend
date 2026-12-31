# Endpoint inventory

What the old API exposed and where each part stands here. "Routes" is the count in the old
module. Update the status as modules land.

| Old module        | Base path                   | Routes | Status                             |
| ----------------- | --------------------------- | ------ | ---------------------------------- |
| auth              | `/api/v1/auth`              | 10     | **Ported**                         |
| users             | `/api/v1/users`             | 12     | **Ported**                         |
| role-permissions  | `/api/v1/role-permissions`  | 3      | **Ported**                         |
| audit-logs        | `/api/v1/audit-logs`        | 1      | **Ported**                         |
| tracks            | `/api/v1/tracks`            | 6      | **Ported**                         |
| cohorts           | `/api/v1/cohorts`           | 6      | **Ported**                         |
| application-forms | `/api/v1/application-forms` | 5      | **Ported**                         |
| applications      | `/api/v1/applications`      | 18     | **Ported**                         |
| students          | `/api/v1/students`          | 17     | Ported                             |
| tutors            | `/api/v1/tutors`            | 7      | Ported                             |
| resources         | `/api/v1/resources`         | 6      | Ported                             |
| email-templates   | `/api/v1/email-templates`   | 7      | Ported                             |
| dashboard         | `/api/v1/dashboard`         | 4      | Ported                             |
| reports           | `/api/v1/reports`           | 1      | Ported                             |
| api-keys          | `/api/v1/api-keys`          | 1      | **Not ported**: see below          |
| docs              | `/api/v1/docs`              | 2      | Replaced by Swagger at `/api/docs` |

Next.js routes that move here too:

| Next.js route                             | What it does                                        | Status                                                            |
| ----------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------------- |
| `/api/proxy`                              | Relays browser calls to the API                     | Goes away at frontend cutover                                     |
| `/api/external` (assessments)             | Relayed the assessment routes to an outside service | **Rebuilt here**: see below                                       |
| `/api/external` (meetings, notifications) | Relayed to the same outside service                 | Rebuilt here: `/notifications`, `/meetings` (decisions 20 and 22) |
| `/api/external` (document verification)   | Relayed to the same outside service                 | Rebuilt here: `/verification` (decision 23)                       |
| `/api/ocr`                                | Document text extraction                            | No screen calls it. Reading is done by `/verification`            |
| `/api/storage/download`                   | File downloads                                      | Replaced: every file the API lists comes with a signed link       |

## Assessments: rebuilt in this service

The portal used to relay every assessment call to an outside service. That service is gone from
the design: its routes now live under `/api/v1/assessments`, with the same paths, the same
snake_case fields and the same list shape (`{ <items>, total, page, page_size, total_pages,
has_next, has_previous }`) that the screens' hooks and types already use. See decision 13.

| Route                                                                                                                      | Who       | Notes                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------- |
| `GET /assessments`                                                                                                         | Staff     | Filters as before. The list no longer carries questions.                                  |
| `POST /assessments/generate`                                                                                               | Staff     | 202 with a `task_id`; the worker writes the questions.                                    |
| `GET /assessments/task/:taskId`                                                                                            | Anyone    | `PENDING`, `PROCESSING`, `COMPLETED` or `FAILED`.                                         |
| `GET /assessments/:id`                                                                                                     | Anyone    | Questions and answers for staff only.                                                     |
| `GET /assessments/:id/scores`, `GET /assessments/scores/all`, `GET /assessments/score/:assessmentId`                       | Staff     |                                                                                           |
| `GET /assessments/distributions`, `GET /assessments/distributions/:id`                                                     | Anyone    | Without a staff sign-in: open ones only, and the list needs `cohortId`.                   |
| `POST /assessments/distributions`, `PUT …/:id`, `POST …/:id/publish`, `POST …/:id/close`, `GET …/:id/assignments`          | Staff     |                                                                                           |
| `POST /assessments/sessions/start`                                                                                         | Anyone    | Applicants send `application_id` and `applicant_email`.                                   |
| `PUT /assessments/sessions/:id/answers`, `POST …/:id/submit`, `GET …/:id`, `POST …/:id/events`, `POST /assessments/submit` | The taker | A signed-in taker's session answers only to them; an applicant's to whoever holds its id. |
| `GET /assessments/sessions/:id/events`, `GET …/:id/summary`                                                                | Staff     |                                                                                           |
| `GET /assessments/my-assignments`                                                                                          | Signed in |                                                                                           |

What the frontend has to change at cutover:

- Responses arrive in the usual `{ success, data }` envelope; the old service sent the body bare.
- `GET /assessments/:id` returns `questions: {}` unless the caller is staff. The applicant page
  should test `total_questions > 0` instead of counting the questions, and take the questions
  from the started session (it already prefers those).
- An applicant starting an attempt sends `application_id` and `applicant_email` with
  `distribution_id`. The old service let anyone start with no identity at all.
- Submitting moves the application to `ASSESSMENT_SUBMITTED` in the same request, so the page's
  follow-up call to `/applications/:id/submit-assessment` becomes a harmless repeat.
- A published distribution has status `ACTIVE` (never `PUBLISHED`).
- Marking is immediate: the session is `COMPLETED` when submit returns, and the `task_id` it
  returns is already finished. Starting again while an attempt is open returns that attempt,
  with the answers saved so far.
- New error codes: `ASSESSMENT_NOT_READY` (422), `ASSESSMENT_UNAVAILABLE` (409),
  `ATTEMPTS_EXHAUSTED` (409), `SESSION_EXPIRED` (410).

- An entry test (variant `application`) is no longer handed to the cohort's enrolled students
  when it is published, and does not appear in their `my-assignments`.

Entry tests for an active cohort are made here too (decision 14); the old API did this through
the outside service. The "your assessment is ready" email goes out when an application is moved
to `ASSESSMENT_SCHEDULED`. Not built yet: the reminder, expired and graded emails.

## Meetings: rebuilt in this service

All under `/api/v1/meetings`. Admin means admin or super admin; staff adds trainers and tutors.

| Route                                                | Who                                                        | Notes                                                                                                                                                                                                                                                                               |
| ---------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /provider`                                      | Admin                                                      | Active provider and, per provider, which fields are saved. Secrets are never returned                                                                                                                                                                                               |
| `PUT /provider`                                      | Admin                                                      | Choose `zoom`, `google_meet` or `teams` and save its credentials; checked with the provider before saving                                                                                                                                                                           |
| `POST /provider/test`                                | Admin                                                      | Re-checks the saved credentials of the active provider                                                                                                                                                                                                                              |
| `GET /`, `GET /cohort/:cohortId`                     | Signed in                                                  | `skip`, `limit`, `search`, `status`. Admins see all; trainers and tutors their tracks; students only meetings they are invited to                                                                                                                                                   |
| `GET /me`, `GET /upcoming`                           | Signed in                                                  | Meetings the caller organises or is invited to                                                                                                                                                                                                                                      |
| `POST /`, `POST /adhoc`                              | Staff                                                      | Creates the call on the active provider. 422 `MEETING_PROVIDER_NOT_SET` when none is chosen. Participants are emailed                                                                                                                                                               |
| `GET /:id`                                           | Invited or staff                                           | The host link and the participant list are for the organiser and admins                                                                                                                                                                                                             |
| `PUT /:id`                                           | Organiser or admin                                         | Title, description, and `start_time`, `end_time`, `timezone` to reschedule: the call is moved on the provider it was made on first, and a refusal (422 `MEETING_PROVIDER_FAILED`) saves nothing. 422 `MEETING_CANCELLED` once cancelled; 400 once started. Participants are emailed |
| `DELETE /:id`                                        | Organiser or admin                                         | Cancels on the provider, once. Optional `?reason=` (500 characters) is saved and goes in the cancellation email                                                                                                                                                                     |
| `GET                                                 | POST /:id/participants`, `DELETE /:id/participants/:email` | Organiser or admin                                                                                                                                                                                                                                                                  |                    |
| `GET /:id/attendance`, `GET /:id/attendance/summary` | Staff                                                      |                                                                                                                                                                                                                                                                                     |
| `PUT /:id/attendance/:email`                         | Organiser or admin                                         | Manual mark                                                                                                                                                                                                                                                                         |
| `POST /:id/attendance/sync`                          | Organiser or admin                                         | Pulls join and leave times from Zoom or Teams, matches them to invitees by email, then re-judges. 422 `SERVICE_UNAVAILABLE` with the reason when the provider has no report yet, lacks the permission, or is Google Meet                                                            |
| `GET                                                 | PUT /attendance-settings`                                  | Staff to read, admin to change                                                                                                                                                                                                                                                      | Global thresholds  |
| `GET                                                 | PUT                                                        | DELETE /attendance-settings/:id`, `POST /attendance-recompute/:id`                                                                                                                                                                                                                  | Organiser or admin | Per-meeting thresholds |

## Document verification: rebuilt in this service

All under `/api/v1/verification` (decision 23). Nothing is public. Admin means admin or super
admin; trainers and tutors have no access, as on `GET /students/:id/documents/verification`.
`:fileId` is the id of an application document or a student document.

| Route                   | Who                 | Notes                                                                                                                                                                                                                                    |
| ----------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /`                 | Admin, or a student | `page`, `page_size`, `status`, `verification_status`. `{ documents, total, page, page_size, total_pages, has_next, has_previous }`. A student gets their own only. No extracted fields or file links in a list                           |
| `POST /`                | Admin               | `{ file_id, document_type? }`. 202 `{ task_id, file_id, status, message }` at once; the worker reads the file. Asking again while it waits returns the same task. 422 `DOCUMENT_NOT_READABLE` unless the file is PDF, PNG, JPEG or WebP  |
| `GET /status/:fileId`   | Admin, or the owner | `{ file_id, task_id, status, verification_status, error, updated_at }`. `status` is `NOT_STARTED`, `PENDING`, `PROCESSING`, `COMPLETED` or `FAILED`                                                                                      |
| `GET /task/:taskId`     | Admin, or the owner | `{ task_id, file_id, status, result, error, error_details }`, as `/assessments/task/:id`                                                                                                                                                 |
| `GET /:fileId`          | Admin, or the owner | The result: `verification_status` (the one that stands), `automatic_status`, `reasons` (`[{ code, message }]`), `detected_type`, `confidence`, `extracted_data`, `decision`, and `blob_url` (15 minutes). 404 until a check is asked for |
| `PUT /:fileId/decision` | Admin               | `{ decision: verified \| needs_review \| rejected, note? }`. Overrides the check and stays when the document is read again                                                                                                               |

Anyone but an admin or the owner gets 404 for a document, so ids cannot be probed. The outside
service's response fields were never read by any screen (`documentApi` in the portal has no
caller), so the shapes above are this service's own, in the outside service's snake_case.

## Dropped: `POST /api/v1/api-keys/generate`

The old route was public: anyone could create an API key, stored in plain text. Nothing in the
API ever checked a key (`validateApiKey` had no caller), so the keys granted nothing, but the
table could be filled by anyone. It is not ported. The `api_keys` table is left in place until
the old API is switched off.

## Contract changes so far

- Tokens: see decision 3. `POST /auth/logout` no longer needs `refreshToken` in the body.
- `POST /auth/consume-nonce` no longer needs a bearer token (applicants are not signed in).
- `POST /users`: `password` is optional; staff and tutors always get a set-up link.
- Errors carry `code`, `statusCode` and `requestId`; `error.message` moved to `message`.
- Access rules tightened on four `users` routes: see decision 6.
- `PUT /role-permissions` rejects unknown roles (the old API answered 500).
- Audit counts (`success`, `clientErrors`, `serverErrors`) ignore the status filter only.
- `GET /tracks` and `GET /tracks/:id` without a sign-in return active tracks only and no tutor
  names. Signed-in callers see what they saw before.
- `POST /tracks/:id/tutors` is admin-only (it was open to any signed-in user), needs at least
  one tutor, and adding a tutor twice updates their role instead of failing.
- `GET /cohorts` is open to tutors as well as trainers, each limited to cohorts with a track
  they teach (the old code scoped tutors but its access rule shut them out).
- `GET /cohorts/:id` works without a sign-in, which the apply page needs to list the tracks
  (the old API answered 401 there, so applicants saw no tracks). Callers who are not the
  cohort's staff get the dates, tracks, application settings and form only, and no drafts.
- `GET /cohorts/:id/students` is for admins and the cohort's own trainers and tutors. It was
  open to any signed-in user, students included. Names missing from a profile are filled from
  the application in the response only; the old route wrote them to the profile on every read.
- `PATCH /cohorts/:id`:
  - Dates and application settings are checked against the stored values, not only the ones sent.
  - `tracks` adds and removes what changed; a track with students or applications in the cohort
    cannot be removed (409).
  - `maxStudents` cannot go below the number already enrolled.
  - Completing a cohort stops its applications.
  - `applicationFormId: null` detaches the form.
- Opening applications also needs a closing date that has not passed. An unknown
  `applicationFormId` or track answers 400 with the field, not 404 or 500.
- Applications close within five minutes of the deadline (the old job ran once a month).
- `GET /application-forms` (the list) and `POST /application-forms/:id/duplicate` are admin-only;
  the list was public and the copy open to any signed-in user.
- `GET /application-forms/:id` stays public, but only admins get `apiConfig` (it can hold another
  service's credentials), `cohorts` and the two counts.
- Form fields accept `multiselect` and `isSystem`, which the builder sends and the old API
  rejected or dropped. Unknown keys on a field are rejected. The `program` filter is gone (it
  named a column that does not exist). `active=false` now means false.
- A form cannot be switched off while a cohort is taking applications with it (409).
- Applications (decision 15):
  - `POST /applications` needs `nonceToken` (the token from the emailed link) unless an admin is
    signed in. The page no longer needs to call `/auth/consume-nonce` afterwards. The old
    `/application/:formId` page, which applied with no link, has no equivalent.
  - `POST /applications/upload-file` needs `nonceToken` too (or an admin).
  - `GET /applications/:id` without a sign-in returns `id`, `status`, `submittedAt`, `cohort`
    and `track` only. The applicant pages send the applicant's email in `X-Applicant-Email` to
    get the rest, so they must ask for it instead of reading it from the response.
  - The applicant routes answer 404 for a wrong email (it was 403), and 409 where the
    application is at the wrong stage (it was 400).
  - `GET /applications` and `PATCH /applications/bulk-status` are admin-only. The list was open
    to any signed-in user, students included.
  - `PATCH /applications/bulk-status` applies the same order of stages and sends the same
    emails as changing one; it returns `{ updatedCount, skipped: [{ id, reason }] }`. The old
    route set any status on anything and sent nothing.
  - A status change out of order answers 409 `INVALID_STATUS_CHANGE`.
  - Moving to `ASSESSMENT_SCHEDULED` answers 422 `ASSESSMENT_NOT_READY` when no entry test is
    open for the cohort and track, because the email would send the applicant to nothing.
  - `POST /applications/:id/submit-assessment` needs a completed attempt; the old route moved
    any scheduled application on without one. It is safe to repeat.
  - `PATCH /applications/:id` merges `metadata` instead of replacing it.
  - A track sent with an application must be one the cohort offers.
  - Document reviews: an unknown document id answers 404 (it was skipped); files an admin
    attached no longer hold up enrolment; a student is moved only while still onboarding.
  - Onboarding documents are stored with `ocrStatus: "pending"`; the worker reads them when
    `DOCUMENT_VERIFICATION_AUTO=true` (decision 23), otherwise when an admin submits them.
  - Emails go through the outbox, so a status change and its email succeed or fail together.
- **Students (decision 16).**
  - Every route checks the caller against the student: an admin, a trainer or tutor of the
    student's track, or the student. Anyone else gets 404. The old API let any trainer open
    any student, and any student read or change another student's record by id.
  - `GET /students` shows trainers and tutors only the students on tracks they teach. `stats`
    counts every status under the same cohort and track filter, ignoring the status filter.
  - `PATCH /students/:id`: a student may send `emergencyContacts` only; anything else answers 403. The old route let a student set their own status, number, cohort and track. Setting
    status `ENROLLED` activates an account still marked pending.
  - `GET /students/:id` leaves `documents` empty for the student's teachers. `graduationDate`,
    `extras` and each contact's `address` are now returned.
  - `GET /students/:id/enrollments`, `/attendance` and `/progress` can be read by the student
    as well; recording stays with admins and the student's teachers.
  - `POST /students` and a change of cohort or track refuse a track the cohort does not offer.
    A student number already in use answers 409 on `studentNumber`.
  - `POST /students/:id/attendance` answers 409 for a session already recorded (it was a
    database error).
  - Documents: PDF, images and Office files up to the upload limit, 30 per student. Deleting
    one also removes the file from storage.
  - `POST /students/:id/documents/verify` marks the PDFs `pending` again; the worker reads
    them when `DOCUMENT_VERIFICATION_AUTO=true` (decision 23).
  - `POST /students/:id/id-card` no longer removes the photo's background (that needed a
    300 MB image model in the API). It uses the photo as sent, or the profile photo, and
    escapes every value it prints. `imageBase64` must be a PNG, JPEG, GIF or WebP.
  - `POST /students/import`: imported graduates get no password and set one through "forgot
    password". Rows whose email already has a student record are counted as skipped.
  - Enrolment after document approval now activates a pending account (see applications).
- **Tutors.**
  - `GET /tutors/:id` also answers the tutor themselves, by tutor id or user id. It was
    admin-only, so the portal's trainer profile page and `useTutorTracks` always got 403.
  - `PATCH /tutors/:id/availability` may be sent by the tutor for their own week, and accepts
    an empty list. Slots that overlap or end before they start answer 400.
  - `DELETE /tutors/:id/documents/:documentId` is admin-only. It had no rule, so any signed-in
    user could delete a tutor's documents.
  - `password` is no longer accepted on create or update: a new tutor is emailed a link to
    choose one, and an admin changes a password through `PATCH /users/:id`.
  - Status: a new tutor is `INVITED` with a working account, and becomes `ACTIVE` when they
    choose their password. `INACTIVE` and `ARCHIVED` switch the account off; the old API also
    switched it off for `INVITED`, which locked the tutor out of their own invitation.
  - An email that belongs to a non-tutor account answers 409; the old API attached a tutor
    record to whatever account had that email.
  - `timezone` must be a real IANA zone. `user.avatarUrl` is now returned.
- **Resources.**
  - `POST /resources/upload` takes JSON (`trackId`, `fileName`, `contentType`, `base64Data`)
    like every other upload here, not `multipart/form-data`. The portal's
    `useUploadResourceFile` hook must change at cutover. File content is checked against its
    type for every type, not PDFs only.
  - Trainers can use resources (the old rules listed tutors but left trainers out).
  - A resource outside the caller's tracks answers 404, not 403. A student with no track gets
    an empty list, not 403.
  - A stored file can only be attached to a resource on the track it was uploaded for.
  - Replacing a resource's file removes the old one from storage.
  - `createdBy` no longer includes the creator's email (students read this).
  - The list is ordered by `position`, then newest first.
- **Email templates and bulk messages (decision 17).**
  - `POST /email-templates/send` queues the emails and answers at once with the message marked
    `SENDING` and both counts at 0. The worker fills in `successCount`, `failCount` and the
    final status. The old route sent every email inside the request and answered when done.
  - It takes JSON, not `multipart/form-data`: attachments are
    `attachments: [{ fileName, contentType, base64Data }]`, up to 5 files and 5 MB in total,
    PDFs, images and Office files only. The portal's send dialog must change at cutover.
  - The body is treated as text. A short list of formatting tags without attributes and
    http(s) links are kept; any other markup is shown as typed. Line breaks in plain text are
    kept. Placeholder values are escaped.
  - One message goes to 5,000 people at most, one email per address, and sending is limited to
    5 a minute per client.
  - "No recipients", a missing cohort or track, and a missing template answer 400 with `field`.
  - `subject` is 200 characters at most (it was 255).
- **dashboard**
  - `GET /dashboard/superadmin` is for the super admin only. The old API let any signed-in user
    read it, including recent error paths and user emails.
  - `GET /dashboard/student` and `GET /dashboard/trainer` find the caller's record from their
    account; nothing is taken from the token beyond the user id.
  - Super admin `apiHealth`, `requestTrend` and `recentErrors` cover changes (POST, PUT, PATCH,
    DELETE), because the audit log no longer records reads. `emailHealth` counts every email of
    the last 30 days from the outbox, not only bulk messages.
  - Weeks, months and hours follow the academy's time zone (`EMAIL_TIMEZONE`), not the server's.
  - Trainer `assignedCohorts[].trackName` lists every track the person teaches in that cohort,
    comma-separated. Students are counted only on tracks they teach.
  - Admin `recentActivity` and trainer `recentStudentActivity` are the true ten latest items
    (the old API merged five of each kind).
- **reports**
  - Staff only (admins, trainers, tutors). The old API let any signed-in user, students
    included, read every figure.
  - A trainer or tutor gets figures for the tracks they teach; asking for another track is 403.
    The old API returned academy-wide figures to them when no track was chosen.
  - `trackId` now narrows by the students' and applications' own track. The old API widened it
    to every student in any cohort that offered the track.
  - `cohortId` and `trackId` must be UUIDs (400 otherwise). The old API put them into SQL text.
  - `applicationTrend` always has six months; `attendanceTrend` items gain `weekStart`
    (`YYYY-MM-DD`, the Monday) beside `period`.
  - `assessmentPerformance` is ordered by milestone name and capped at fifty.
- **File downloads (`/api/storage/download`)**
  - There is no download route. Wherever the API lists a file (application, student and tutor
    documents, avatars, resources, form uploads) it returns a `url` that works for 15 minutes
    (12 hours for learning resources), after the same access check as the record itself.
  - The portal must use that `url` instead of building `/api/storage/download?key=…`
    (`admin/onboarding/[id]/page.tsx` and `components/shared/document-viewer.tsx`).
  - A route that turned any key into a file was left out on purpose: it would need its own
    copy of every access rule.
- **Assessment emails (decision 19)**
  - Reminder, expired and results emails are sent by the worker, checked every five minutes
    (the old portal ran once a day at 09:00). Each application gets each one once.
  - Settings: `ASSESSMENT_NOTICES_ENABLED` (default on), `ASSESSMENT_REMINDER_DAYS` (default 3).
  - The results email quotes the real tally of the applicant's best attempt (`3 / 4`), not one
    rebuilt from a percentage.
- **Notifications (decision 20)**, `/api/v1/notifications`, rebuilt in the backend
  - Kept from the outside service, same request and response fields: `GET /`, `POST /`,
    `GET /:id`, `DELETE /:id`, `POST /:id/send`, `GET /preferences`, `PUT /preferences`.
  - New, for the people who receive them: `GET /me` (with `is_read` and an `unread` count),
    `GET /me/unread-count`, `POST /me/:id/read`, `POST /me/read-all`. The student
    notifications page shows mock data today and should read `GET /me`.
  - Sending delivers into inboxes inside the portal. `successful_deliveries` equals
    `total_recipients` and `failed_deliveries` is 0; items also carry `status`
    (`draft`/`sent`), `read_count`, `sent_at` and the link fields.
  - A notification is sent once (409 `NOTIFICATION_ALREADY_SENT` after that) and one that
    matches nobody is not sent (400 `NO_RECIPIENTS`).
  - With no cohort and no named people it goes to everyone the sender may reach: every active
    account for an admin, their own students for a trainer or tutor. `cohort` takes a cohort
    id or its exact name.
  - Not built: `/subscriptions` (browser push), `/stats`, `/sessions`. No screen calls them.
    `scheduled_at` and `data` are rejected.
  - Preferences are stored for all four switches; none of them changes delivery yet, because
    the inbox is the only channel.
