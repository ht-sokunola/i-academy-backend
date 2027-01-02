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
| students          | `/api/v1/students`          | 18     | Ported                             |
| tutors            | `/api/v1/tutors`            | 7      | Ported                             |
| resources         | `/api/v1/resources`         | 6      | Ported                             |
| email-templates   | `/api/v1/email-templates`   | 7      | Ported, then removed (decision 73) |
| dashboard         | `/api/v1/dashboard`         | 4      | Ported                             |
| reports           | `/api/v1/reports`           | 1      | Ported                             |
| api-keys          | `/api/v1/api-keys`          | 1      | **Not ported**: see below          |
| docs              | `/api/v1/docs`              | 2      | Replaced by Swagger at `/api/docs` |

Next.js routes that move here too:

| Next.js route                             | What it does                                        | Status                                                                      |
| ----------------------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------- |
| `/api/proxy`                              | Relays browser calls to the API                     | Goes away at frontend cutover                                               |
| `/api/external` (assessments)             | Relayed the assessment routes to an outside service | **Rebuilt here**: see below                                                 |
| `/api/external` (meetings, notifications) | Relayed to the same outside service                 | `/meetings` rebuilt here (decision 22); notifications removed (decision 73) |
| `/api/external` (document verification)   | Relayed to the same outside service                 | Rebuilt here: `/verification` (decision 23)                                 |
| `/api/ocr`                                | Document text extraction                            | No screen calls it. Reading is done by `/verification`                      |
| `/api/storage/download`                   | File downloads                                      | Replaced: every file the API lists comes with a signed link                 |

## Assessments: rebuilt in this service

The portal used to relay every assessment call to an outside service. That service is gone from
the design: its routes now live under `/api/v1/assessments`, with the same paths, the same
snake_case fields and the same list shape (`{ <items>, total, page, page_size, total_pages,
has_next, has_previous }`) that the screens' hooks and types already use. See decision 13.

| Route                                                                                                                      | Who       | Notes                                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /assessments`                                                                                                         | Staff     | Filters as before. The list no longer carries questions.                                                                                                                         |
| `POST /assessments/generate`                                                                                               | Staff     | 202 with a `task_id`; the worker writes the questions. `application`: `track_id`, `knowledge_questions`, `aptitude_questions`. `track`: `num_questions`, `topics` (decision 48). |
| `GET /assessments/task/:taskId`                                                                                            | Anyone    | `PENDING`, `PROCESSING`, `COMPLETED` or `FAILED`.                                                                                                                                |
| `GET /assessments/:id`                                                                                                     | Anyone    | Questions and answers for staff only.                                                                                                                                            |
| `GET /assessments/:id/scores`, `GET /assessments/scores/all`, `GET /assessments/score/:assessmentId`                       | Staff     |                                                                                                                                                                                  |
| `GET /assessments/distributions`, `GET /assessments/distributions/:id`                                                     | Anyone    | Without a staff sign-in: open ones only, and the list needs `cohortId`.                                                                                                          |
| `POST /assessments/distributions`, `PUT …/:id`, `POST …/:id/publish`, `POST …/:id/close`, `GET …/:id/assignments`          | Staff     |                                                                                                                                                                                  |
| `POST /assessments/sessions/start`                                                                                         | Anyone    | Applicants send `application_id` and `applicant_email`.                                                                                                                          |
| `PUT /assessments/sessions/:id/answers`, `POST …/:id/submit`, `GET …/:id`, `POST …/:id/events`, `POST /assessments/submit` | The taker | A signed-in taker's session answers only to them; an applicant's to whoever holds its id.                                                                                        |
| `GET /assessments/sessions/:id/events`, `GET …/:id/summary`                                                                | Staff     |                                                                                                                                                                                  |
| `GET /assessments/my-assignments`                                                                                          | Signed in |                                                                                                                                                                                  |
| `GET /assessments/my-assignments/:id`                                                                                      | Signed in | One row of the list above, same shape. 404 unless it is the caller's own (staff too).                                                                                            |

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

| Route                                                | Who                                                        | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /provider`                                      | Admin                                                      | Active provider and, per provider, which fields are saved. Secrets are never returned                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `PUT /provider`                                      | Super admin                                                | Choose `zoom`, `google_meet` or `teams` and save its credentials; checked with the provider before saving                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `POST /provider/test`                                | Super admin                                                | Re-checks the saved credentials of the active provider                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET /`, `GET /cohort/:cohortId`                     | Signed in                                                  | `skip`, `limit`, `search`, `status`. Admins see all; trainers and tutors their tracks; students only meetings they are invited to                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET /me`, `GET /upcoming`                           | Signed in                                                  | Meetings the caller organises or is invited to                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `POST /`, `POST /adhoc`                              | Staff                                                      | Creates the call on the active provider. 422 `MEETING_PROVIDER_NOT_SET` when none is chosen. Participants are emailed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET /:id`                                           | Invited or staff                                           | The host link and the participant list are for the organiser and admins                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `PUT /:id`                                           | Organiser or admin                                         | Title, description, and `start_time`, `end_time`, `timezone` to reschedule: the call is moved on the provider it was made on first, and a refusal (422 `MEETING_PROVIDER_FAILED`) saves nothing. 422 `MEETING_CANCELLED` once cancelled; 400 once started. Participants are emailed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `DELETE /:id`                                        | Organiser or admin                                         | Cancels on the provider, once. Optional `?reason=` (500 characters) is saved and goes in the cancellation email                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET                                                 | POST /:id/participants`, `DELETE /:id/participants/:email` | Organiser or admin                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |                    |
| `GET /attendance/overview`                           | Staff                                                      | The attendance page. `page`, `limit`, `search` (title), `cohort_id`, `state` (`upcoming`, `in_progress`, `needs_entry`, `recorded`), `period` (`today` on the meeting's own clock, `week`). `data`: non-cancelled meetings in the caller's scope (admins all; trainers and tutors those they organise, are invited to, or whose track they teach) with `expected_count`, `attended_count`, `unmarked_count`, `attendance_rate`, `state`, `can_manage`. Beside it: `pagination`; `stats` (`overall_attendance_rate` = attended out of marked places in ended meetings, null when nothing is marked; `below_threshold_count`; `sessions_today`; `sessions_needing_entry`); `at_risk` (`threshold` = the global `course_min_attendance_percentage`, default 75, `count`, and up to 100 `students` whose share of marked sessions attended is below it, lowest first); `cohorts` for the filter. `cohort_id` narrows the figures too; the other filters narrow only the list |
| `GET /:id/attendance`, `GET /:id/attendance/summary` | Staff                                                      |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `PUT /:id/attendance/:email`                         | Organiser or admin                                         | Manual mark                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `POST /:id/attendance/sync`                          | Organiser or admin                                         | Pulls join and leave times from Zoom or Teams, matches them to invitees by email, then re-judges. 422 `SERVICE_UNAVAILABLE` with the reason when the provider has no report yet, lacks the permission, or is Google Meet                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET                                                 | PUT /attendance-settings`                                  | Staff to read, super admin to change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Global thresholds  |
| `GET                                                 | PUT                                                        | DELETE /attendance-settings/:id`, `POST /attendance-recompute/:id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Organiser or admin | Per-meeting thresholds |

Attendance rules, as changed in decision 27:

- `course_min_attendance_percentage` (0 to 100, default 75) is a new global rule: the share of
  their marked sessions a student must attend across the course. It is the `at_risk.threshold`
  and decides `stats.below_threshold_count`. `min_attendance_percentage` keeps its one meaning:
  the share of a single session someone must stay for to count as present at it.
- `GET /attendance-settings` and `GET /attendance-settings/:id` return it (a meeting always
  shows the global value). `PUT /attendance-settings` (super admin) changes it.
  `PUT /attendance-settings/:id` refuses it with 400, `field: course_min_attendance_percentage`.
- `PUT /attendance-settings` and `PUT /attendance-settings/:id` now change only the rules that
  are sent. Before, any rule left out of the body went back to its default.

Attendance comes from meetings everywhere (decision 28):

- `GET /meetings`, `/me`, `/upcoming`, `/cohort/:cohortId` and `GET /meetings/:id` add
  `my_attendance` to each meeting. For a student invited to it:
  `{ status: 'unmarked' | 'present' | 'absent', attended: boolean | null, join_time, leave_time }`.
  `null` for staff and for a student who can see the meeting but is not invited. It is the
  viewer's own mark only; `participants` stays empty for them.
- `GET /students/:id/attendance` now lists the ended, non-cancelled meetings the student was
  invited to and has been marked for, newest first. Each row is
  `{ id, meetingId, title, sessionDate (the meeting's start), endTime, timezone, status, joinTime, leaveTime }`
  with `status` `PRESENT` or `ABSENT`. Gone from the row: `enrollment`, `notes`, `recordedAt`.
  `status=LATE` and `status=EXCUSED` are accepted and find nothing; the `enrollmentId` filter
  is removed (400 if sent). Who may read it is unchanged.
- `GET /students` `averages.attendanceRate` and `attendanceRecords` are the listed students'
  attended and marked meeting places. Same names, same nulls.
- `GET /reports`: `metrics.overallAttendanceRate` and `attendanceRecords`,
  `cohortAttendance[]` and `attendanceTrend[]` count meeting places. `attendanceTrend[]` gains
  `records` and groups by the week the meeting started.
- Removed: `POST /students/:id/attendance` and `PATCH /students/:id/attendance/:attendanceId`
  (both now 404). They wrote the old course register, which nothing reads, and no portal
  screen calls them. A mark is made or changed with `PUT /meetings/:id/attendance/:email`.
- The dashboards read the same meeting places (`GET /dashboard`, `/dashboard/student`,
  `/dashboard/trainer`). The rates keep their names and stay numbers; each gains the count
  behind it so 0% can be told from nothing marked:
  - Admin, cohort phase: `metrics.attendanceRecords` beside `metrics.attendanceRate`.
    `attendanceSummary` is `{ present, absent }`; `late` and `excused` are gone, because a
    meeting records neither.
  - Student: `metrics.attendanceRecords` beside `metrics.attendanceRate`. `upcomingSessions`
    is the next five meetings they are invited to that have not ended or been cancelled:
    `{ id (the meeting), title, sessionDate (its start), endTime, timezone }`. Gone from the
    row: `courseTitle`, `status`.
  - Trainer: `metrics.attendanceRecords` beside `metrics.averageAttendanceRate`.
    `metrics.sessionsThisWeek` counts non-cancelled meetings starting this week that they
    organise, are invited to, or that are for a track they teach (it counted register rows).
  - `recentActivity` and `recentStudentActivity`: an attendance item is one marked place,
    `detail` reads `Marked present at <meeting title>` or `Marked absent at <meeting title>`,
    `recordedAt` is the meeting's end (a mark has no time of its own), and `id` is
    `<meetingId>:<userId>`.
- `GET /dashboard/superadmin`: `apiHealth`, `requestTrend` and `recentErrors` leave out audit
  rows whose method is `GET`. The audit log holds every change plus the few reads worth a
  record (today, student exports); those reads are not changes and are not in these figures.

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

## Certificates: new in this service

All under `/api/v1/certificates` (decision 29). The old API had nothing here; the portal's
certificate pages were placeholders. Admin means admin or super admin. Bodies and queries are
camelCase, as on `/students`.

| Route                                | Who                                     | Notes                                                                                                                                                                                                                                                                                              |
| ------------------------------------ | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /`                              | Admin; trainers and tutors (own tracks) | `page`, `limit`, `status` (`ISSUED` \| `REVOKED`), `cohortId`, `trackId`, `studentId`, `search` (recipient name, certificate number or student number). Paged list, newest first, plus `stats: { ISSUED, REVOKED }` for the same scope whatever the status filter                                  |
| `GET /mine`                          | Any signed-in user                      | The caller's own certificates as a plain array, revoked ones included and marked. Empty for anyone who is not a student. No `issuedByName` / `revokedByName`                                                                                                                                       |
| `GET /candidates?cohortId=&trackId=` | Admin                                   | `{ eligible: [{ studentId, studentNumber, name }], skipped: [{ …, reason, message }] }`: what a bulk issue would do, without doing it. `reason` is `NOT_GRADUATED`, `ALREADY_CERTIFIED` or `NO_NAME`                                                                                               |
| `GET /verify/:code`                  | Public, 30 a minute per address         | `{ status, serial, title, recipientName, trackName, cohortName, issuedAt, revokedAt }` and nothing else: no ids, contact details, student number, staff names or revocation reason. The code is read without dashes, spaces or case. 404 `NOT_FOUND` for anything else, a serial or an id included |
| `POST /`                             | Admin                                   | `{ studentId, title? }`. 201 with the certificate. The student must be `GRADUATED` (422 `INVALID_STATUS_CHANGE`), placed in a cohort and track and have a name (400); 409 `CONFLICT` while they hold a live one for that cohort and track. Queues the `certificate-issued` email                   |
| `POST /bulk`                         | Admin                                   | `{ cohortId, trackId, title? }`. 200 `{ issued: [certificate], skipped: [as candidates] }`. Each certificate is its own transaction. Running it again issues nothing new                                                                                                                           |
| `GET /:id`                           | Admin, the track's teachers, the holder | The certificate. Anyone else gets 404, so ids cannot be probed. Staff also get `issuedByName` and `revokedByName`                                                                                                                                                                                  |
| `GET /:id/pdf`                       | Same as `GET /:id`                      | `application/pdf`, `Content-Disposition: attachment; filename="<serial>.pdf"`, one A4 landscape page made on request and never stored. 409 `CONFLICT` once revoked. Not public: see decision 29                                                                                                    |
| `POST /:id/revoke`                   | Admin                                   | `{ reason }` (5 to 500 characters). 200 with the certificate, now `REVOKED` with `revokedAt` and `revokedReason`. 409 if already revoked. No email                                                                                                                                                 |

A certificate is `{ id, code, serial, title, status, recipientName, trackName, cohortName,
studentId, studentNumber, cohortId, trackId, issuedAt, revokedAt, revokedReason, verifyUrl }`.
`verifyUrl` is `WEB_BASE_URL/verify/<code>`, the portal's public page. Issue, bulk issue and
revoke are POSTs, so each is a row in the audit log like every other change.

Round 7: the PDF embeds its typeface (Geist, OFL), so names print with their dots and tone
marks (Ṣọlá Adébáyọ̀); no route, field or status changed. The portal now has the list at
`/superadmin/certificates` and, read-only, at `/trainer/certificates` (trainers and tutors),
both on `GET /` and `GET /:id/pdf` above. The demo seed issues four certificates.

## Dropped: `POST /api/v1/api-keys/generate`

The old route was public: anyone could create an API key, stored in plain text. Nothing in the
API ever checked a key (`validateApiKey` had no caller), so the keys granted nothing, but the
table could be filled by anyone. It is not ported. The `api_keys` table is left in place until
the old API is switched off.

## Contract changes so far

- Tokens: see decision 3. `POST /auth/logout` no longer needs `refreshToken` in the body.
- `POST /auth/consume-nonce` no longer needs a bearer token (applicants are not signed in).
- `POST /users`: `password` is optional; staff and tutors always get a set-up link. An admin may add
  trainers only, and may not send a password (decision 59).
- `POST /auth/change-password` (new): `currentPassword` and `password` (decision 58).
- `POST /cohorts` and `PATCH /cohorts/:id` answer 400 on a date field when it overlaps with another
  cohort; an `UPCOMING` cohort may take applications (decision 56).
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
  - `GET /applications/:id` (owner and admins; not the anonymous view, not the list) returns
    `entryTest`: `{ state, startedAt, submittedAt }` from the applicant's latest attempt, with
    `state` one of `not_started`, `in_progress`, `submitted`, `expired`. It reads `submitted`
    from the request that submits the attempt, whatever the application's `status`.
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
  - `POST /students/:id/attendance` answered 409 for a session already recorded (it was a
    database error). The route has since been removed; see the attendance section above.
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
  - `GET /students` also sends `averages` beside `stats`, for the same students (the caller's
    scope, the cohort and track filter; not the status filter or the search):
    `attendanceRate` (present or late out of all recorded course sessions, one decimal),
    `attendanceRecords`, `averageScore` (mean of recorded progress scores) and `scoreRecords`.
    A figure is `null` when nothing is recorded, never 0.
  - New: `GET /students/export` (staff). Takes the list's `status`, `cohortId`, `trackId` and
    `search`, no `page` or `limit` (400 if sent). Same scope as the list: admins all, trainers
    and tutors their tracks. `data` is `{ students, total, limit, truncated }`; each student is
    a flat row (`id`, `studentNumber`, `firstName`, `lastName`, `email`, `phone`, `status`,
    `cohort` and `track` by name, `enrollmentDate`). At most 5,000 rows, newest first;
    `truncated` is true and `total` gives the full count when more match. JSON, not CSV: the
    portal builds the file, so the one formula-injection guard stays in `lib/csv.ts`.
  - Every successful `GET /students/export` writes one `audit_logs` row (decision 25): the
    person, their role, `GET`, status, duration, IP, and a `path` of
    `/api/v1/students/export?rows=…&total=…&truncated=…` followed by the filters that were sent
    (`cohortId`, `trackId`, `status`, `search`). Never the rows. It shows in `GET /audit-logs`
    (`?path=students/export`). A refused export (400, 401, 403) writes nothing.
  - `GET /students/:id` returns `applicationId`: the application the student came from, or
    `null` (added by hand, imported, or never matched). Always `null` for the student's
    teachers. Set when an admission offer is accepted; older rows were filled in by migration
    `20261231120000_link_students_to_applications` (from the application's
    `metadata.studentId`, else by email where exactly one application and one student match).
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
    DELETE). The audit log records those and a few noted reads (student exports), which these
    figures leave out. `emailHealth` counts every email of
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
  - One meaning per word (decision 26). "Enrolled" is a student whose status is `ENROLLED`:
    `metrics.totalStudents` is renamed `metrics.enrolledStudents`. The funnel's last stage,
    which counts applications at `ADMISSION_ACCEPTED`, is now `Admission accepted` (was
    `Enrolled`), and `applicationTrend[].enrolled` is renamed `accepted`. Funnel stage names are
    in sentence case: `Applications received`, `Under review`, `Assessed`, `Offers extended`,
    `Admission accepted`.
  - Every rate carries the number of records behind it, so 0% can be told from nothing
    recorded. `metrics` gains `enrollments`, `gradedRecords` and `attendanceRecords`;
    `cohortProgress[]` gains `progressRecords` (milestone records), `enrollments` and
    `gradedRecords`; `cohortAttendance[]` gains `records`. The rates stay numbers (0 when there
    is nothing to divide by).
  - No colours in the body: `applicationFunnel[].fill`, `applicationStatus[].color` and
    `gradeDistribution[].color` are gone. The portal colours by theme token.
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
  - Preferences: five switches decide which optional emails a person gets (decisions 30 and
    34). `GET /preferences` and `PUT /preferences` answer
    `{ email_enabled, update_emails, reminder_emails, result_emails, inbox_copy_emails }`.
    - `email_enabled` (default on): the master switch. Off stops every optional email.
    - `update_emails` (default on): session invitations, changes and cancellations; a new
      assessment; an assessment that closed unattempted.
    - `reminder_emails` (default on): a session about to start, an assessment about to close.
    - `result_emails` (default on): the score once an assessment is marked.
    - `inbox_copy_emails` (default off): an email copy of each notification staff send to the
      person's portal inbox.
    - **Changed in round 7 (decision 34)**: these replace `email_notifications` (now
      `email_enabled`, with its second job moved to the new `update_emails`),
      `push_notifications` (`reminder_emails`), `weekly_reports` (`result_emails`) and
      `sms_notifications` (`inbox_copy_emails`). Responses use the new names only. `PUT` still
      accepts the old names, deprecated: each is read as its new field, the new name wins when
      both are sent, and a request using an old name may omit `update_emails` (its stored value
      is kept). Otherwise `PUT` is a replacement and needs all five; a missing or non-boolean
      switch is 400.
    - Never switchable: account set-up, password reset, account locked, the application link
      and every email about an application (received, entry test, decision, onboarding,
      documents), an email staff write from the Communication screens, a certificate.
    - The inbox itself has no switch: a sent notification always lands there.
  - `POST /:id/send` and `POST /` with `send_immediately` also queue the email copies, in the
    same transaction as the delivery. The response is unchanged.
- **Emails sent on a timer (decision 30)**. No routes; the worker's `notices` queue.
  - Meeting reminder (`meeting-reminder`): to everyone invited, organiser and outside guests
    included, `MEETING_REMINDER_MINUTES` before the start (default 60; 0 sends none). Checked
    every minute. A cancelled meeting gets none; a moved one is reminded at its new time; a
    meeting scheduled or changed inside the lead time gets none, because the email about that
    change has just gone.
  - Students' assessments, checked every five minutes, behind `ASSESSMENT_NOTICES_ENABLED` and
    using `ASSESSMENT_REMINDER_DAYS` like the applicants' emails: open
    (`student-assessment-assigned`, to those the publication assigned), closing soon
    (`student-assessment-reminder`), closed without an attempt (`student-assessment-expired`)
    and the score per marked attempt (`student-assessment-graded`). Each looks back one day
    at most.
  - Every one of these is written once per occasion (a keyed outbox row) and asks the
    preferences first.
- **Audit log (decision 31)**, `/api/v1/audit-logs`
  - `GET /` is now for admins as well as the super admin. An admin gets a narrower view,
    enforced in the query: nothing by or about super admins, nothing on system routes
    (`/role-permissions`, `/meetings/provider`, `/system/`), no anonymous `/auth/` requests,
    and no `ipAddress` or `userAgent` keys on any row. `counts` describe the same view.
  - New filters beside `userId`, `method`, `path`, `statusCode`, `statusMin`, `statusMax`,
    `startDate`, `endDate`: `actor` (part of the email), `role`, `search` (email or path).
  - New: `GET /export` (super admin, admin). The list's filters; `page` and `limit` are
    ignored. `data` is `{ logs, total, limit, truncated }`, newest first, at most 5,000 rows,
    in the caller's view. Each successful export writes one `audit_logs` row:
    `/api/v1/audit-logs/export?rows=…&total=…&truncated=…` followed by the filters sent.
- **At-risk students (decision 32)**
  - New: `GET /students/at-risk` (staff; trainers and tutors their tracks). `page`, `limit`,
    `cohortId`, `trackId`, `search`; no `status` (400). Paged list, most reasons first, of
    `{ id, studentNumber, status, user: { id, email, firstName, lastName }, cohort, track,
attendance: { attended, marked, rate } | null, assessments: { passed, failed, missed,
concluded, passRate } | null, reasons: [...] }`. A reason is
    `{ code: 'attendance_below_minimum', attended, marked, rate, minimum }` or
    `{ code: 'assessments_failed' | 'assessments_missed', count, concluded, passRate, minimum }`.
    Beside `data`: `counts: { students, atRisk, measured, notMeasured }` and
    `thresholds: { attendancePercentage, assessmentPassPercentage }`.
  - `GET /students` also sends `atRisk` (a number) beside `stats`, for the same students as
    `stats`: the caller's scope and the cohort and track filter, not the status or search.
  - `GET /dashboard` (cohort phase) and `GET /dashboard/trainer` add `metrics.atRiskStudents`.
- **System (decision 33)**, `/api/v1/system`
  - New: `GET /health/detail` (super admin only). `{ status: 'ok' | 'degraded' | 'down',
checkedAt, app: { version, environment, uptimeSeconds, startedAt, nodeVersion },
database: { reachable, latencyMs }, redis: { reachable, latencyMs },
migrations: { applied, failed, pending }, worker: { connected }, failedJobs,
queues: [{ name, reachable, waiting, active, failed, delayed, oldestWaitingAgeSeconds,
workers }], email: { transport }, storage: { driver }, ai: { provider, configured },
meetings: { provider } }`. Names and counts only; never a secret or connection string.
    `/health/live` and `/health/ready` are unchanged and public.
- **Cohorts: activation is confirmed (decision 35)**
  - `POST /cohorts` and `PATCH /cohorts/:id`: 403 when anyone but a super admin would end an active
    cohort before its end date (decision 50).
  - `POST /cohorts` and `PATCH /cohorts/:id` take `completeActiveCohort` (boolean, optional).
    Making a cohort `ACTIVE` while another is active answers 409 `ACTIVE_COHORT_EXISTS`
    (`field: 'status'`, the message names the active cohort) unless it is `true`; with it the
    active cohort is completed and its applications closed, as before. Ignored otherwise.
- **Sign-ins on the audit log (decision 36)**
  - No route changed. `audit_logs` rows for `POST /auth/login`, `/auth/refresh`,
    `/auth/google-login` and `/auth/microsoft-login` now carry `userId`, `userEmail` and
    `userRole` when the account exists (successful or refused); unknown addresses and rejected
    tokens stay without one. An admin's `GET /audit-logs` therefore includes sign-ins by
    everyone but super admins.
- **Emails (decision 37)**
  - No route changed. Sign-in links in emails point at `/` (were `/login`). New optional
    setting `EMAIL_SUPPORT_ADDRESS`.
- **At-risk rules (decision 38)**
  - `GET` / `PUT /meetings/attendance-settings`: two more rules,
    `at_risk_min_marked_sessions` (1 to 100, default 3) and
    `at_risk_min_assessment_pass_percentage` (0 to 100, default 50). Super admin only to change;
    `PUT /meetings/attendance-settings/:id` refuses them (400 on the field), and a meeting's
    settings always show the academy's values.
  - `GET /students/at-risk`: `thresholds` is now
    `{ attendancePercentage, minMarkedSessions, assessmentPassPercentage }`; an
    `attendance_below_minimum` reason adds `minimumMarked`. Attendance flags nobody with fewer
    marked sessions than the minimum. Same rule for `atRisk` on `GET /students` and
    `metrics.atRiskStudents` on the dashboards.
  - `GET /meetings/attendance/overview`: `at_risk` is now
    `{ threshold, min_marked_sessions, count, students }`; it applies the same minimum and
    lists enrolled students only. `stats.below_threshold_count` follows it.
- **Meetings**
  - 422 `MEETING_PROVIDER_NOT_SET` now reads "The super admin can choose …" (it said "An admin",
    who cannot).
- **Applications export (decision 39)**
  - New: `GET /applications/export` (admins). The list's filters (`status`, `search`,
    `cohortId`, `trackId`, `applicationFormId`); `page` and `limit` are refused (400). `data` is
    `{ applications: [{ id, firstName, lastName, email, phone, status, cohort, track,
applicationForm, submittedAt, reviewedAt }], total, limit, truncated }`, newest first, at
    most 5,000 rows; `cohort`, `track` and `applicationForm` are names. Each successful export
    writes one `audit_logs` row: `/api/v1/applications/export?rows=…&total=…&truncated=…`
    followed by the filters sent.
- **Notifications (decision 39)**
  - New: `GET /notifications/:id/recipients/count` (staff; trainers and tutors their own
    notifications). `{ notification_id, status: 'draft' | 'sent', recipients }`: for a draft,
    how many people sending it now as the caller would reach; for a sent one, how many it
    reached.
  - `GET /notifications` and `GET /notifications/me` accept `limit` (1 to 100) as another name
    for `page_size`; `page_size` wins when both are sent. The response shape is unchanged.
- **Security review (round 8)**
  - `GET /cohorts/:id/students`: a trainer or tutor now gets only the students on the tracks
    they teach in that cohort (as on `GET /students`); admins still get everyone. It used to
    return the whole cohort to anyone teaching one of its tracks.
  - `PATCH /tutors/:id` with `email`, `firstName`, `lastName` or `phone`: 403 "Only the super
    admin can change an admin account." when an admin sends it for a tutor record whose account
    is now an admin or the super admin. The super admin is not affected.
  - `PATCH /users/:id`, `PATCH /users/:id/status`, `DELETE /users/:id`, `PATCH /tutors/:id`: a
    change of email or password, or a status other than `ACTIVE`, retires any unused set-up or
    reset link for that account (`POST /auth/reset-password` then answers 400 `LINK_INVALID`).
    After correcting an email, send the invitation again.
  - `POST /resources`, `PATCH /resources/:id`: `url` and `thumbnail` naming a stored file by the
    bucket's full address are held to the same rule as a key: 400 on `url` or `thumbnail` when
    the file belongs to another track.
  - Rate limits for signed-in callers are counted per account, not per session.
- **Onboarding, documents and enrolment (decisions 41 and 42)**
  - `PATCH /applications/:id/documents/:documentId/review` and
    `PATCH /applications/:id/documents/bulk-review`: once every onboarding document is approved
    the student becomes `ONBOARDING_ACCEPTED` (shown as Verified), no longer `ENROLLED`, and the
    account is not activated by it. A verified student whose document is then rejected goes to
    `ONBOARDING_REJECTED`.
  - `PATCH /students/:id` with `status: "ENROLLED"` and `POST /students` (status `ENROLLED`, the
    default): send the welcome email (`onboarding-complete`: sign-in link, student number,
    track, cohort and dates when the record has them), once per student ever. Activating a
    `PENDING` account still happens here.
  - `POST /auth/register-applicant` always answers 200 for an open cohort; the 409 `ALREADY_APPLIED` is
    gone. Someone who has applied is emailed a link to their application instead.
  - New: `POST /auth/applicant-link` `{ email }` (always the same answer) and
    `POST /auth/applicant-link/open` `{ token }`, which returns `{ applicationId, applicantEmail }`.
  - `POST /auth/login` no longer answers 423: every failed password sign-in is the same 401.
  - Uploads on an application form answer 429 after 30 files for one link.
  - `POST /auth/register-applicant`: takes `{ email }` only. Sending `password` is a 400.
  - `PATCH /students/:id` to `ONBOARDING_ACCEPTED` or `ENROLLED`, and `POST /students` for someone
    with an open application: 409 `DOCUMENTS_NOT_APPROVED` until the documents are approved.
  - `GET /students/:id/documents/verification`: new `enrolment: { ready, required, missing,
pendingReview, rejected }`, null with no application.
  - `POST /applications/:id/onboarding/documents`: also open to admins, for the student. An
    admin's upload replaces a rejected file of the same kind too.
  - `POST /applications/:id/onboarding`: sends `onboarding-received` ("Onboarding Documents
    Received"), not the welcome.
  - `POST /applications/:id/onboarding/documents`: an upload replaces the applicant's
    unreviewed file of the same kind (`metadata.type`), deleting the replaced object; a reviewed
    file is kept. The same file for the same kind sent again changes nothing (same document
    id). The limit of 20 counts what is left after the replacement.
  - `GET /students/:id` (admins and the student; `[]` for a teacher): new
    `onboardingDocuments: [{ id, fileName, fileType, documentType, uploadedAt, url,
reviewStatus, reviewedAt, rejectionReason, automaticCheckStatus }]`, newest first. These are
    the reviewed-kind files on the student's application (`reviewStatus` is `pending`,
    `approved` or `rejected`); `url` is a 15-minute link; `documentType` is the kind asked for
    or null; `automaticCheckStatus` is `pending`, `completed`, `failed`, `skipped` or null.
    `documents` is unchanged: files added to the student record itself.
  - `GET /students/:id/documents/verification`: each document adds `documentType`,
    `review: { status, reviewedAt, rejectionReason } | null` (the admin's decision) and
    `automaticCheck: { status, error, detectedType, confidence, signatureDetected,
signatureConfidence, typeMismatch, processedAt } | null` (the automatic reading). The body
    adds `automaticCheckSummary` (what `summary` holds) and `reviewSummary.total`. The flat
    `ocrStatus`, `reviewStatus`, … fields and `summary` remain, as the same facts under their
    old names. The application is the one the student record names, else the latest under
    their email.
- **Assessments (decisions 40 and 43)**
  - `POST /assessments/distributions/:id/publish`: assigns the cohort's `ENROLLED` students
    only. `total_assignments` follows.
  - `GET /assessments/my-assignments`: assigns open cohort assessments to an `ENROLLED` student
    only. A student who is no longer enrolled keeps the rows they attempted.
  - `POST /assessments/sessions/start`: 403 "This assessment is for students enrolled in its
    cohort." for a cohort assessment when the caller's student record is not `ENROLLED`.
  - `PATCH /students/:id` with a status other than `ENROLLED`: the student's cohort assignments
    never started are deleted; started ones become `EXPIRED` and an open attempt ends unmarked.
  - An attempt that passes its deadline with answers saved is marked from them (status
    `COMPLETED`, `completed_at` = `expires_at`). `GET /assessments/sessions/:id`, the submit
    responses and each row of the score lists add `auto_submitted: boolean`; the `SCORE` task's
    `result` adds it too. `POST …/sessions/:id/submit` and `POST /assessments/submit` after the
    deadline answer 200 with `auto_submitted: true` when saved answers were marked (the answers
    in that late request are not counted), and 410 `SESSION_EXPIRED` only when nothing was
    saved. `PUT …/answers` after the deadline stays 410; its message says when saved answers
    were submitted. An attempt with nothing saved is `EXPIRED`, as before.
  - `GET /assessments`, `GET /assessments/scores/all`, `GET /assessments/:id/scores`,
    `GET /assessments/distributions`, `GET /assessments/distributions/:id/assignments` and
    `GET /assessments/my-assignments` accept `limit` (1 to 100) as another name for
    `page_size`; `page_size` wins when both are sent. The response shape is unchanged.
- **Assessments: track scope for trainers and tutors (decision 44)**
  - Admins unchanged. For a trainer or tutor, these answer 404 unless the record is for a track
    they teach or they made it: `GET /assessments/:id`, `GET /assessments/:id/scores`,
    `GET /assessments/score/:assessmentId`, `GET /assessments/distributions/:id`,
    `PUT /assessments/distributions/:id`, `POST …/:id/publish`, `POST …/:id/close`,
    `GET …/:id/assignments`, `GET /assessments/sessions/:id` (someone else's attempt),
    `GET /assessments/sessions/:id/events`, `GET …/:id/summary`.
  - `GET /assessments`, `GET /assessments/distributions` and `GET /assessments/scores/all`
    return only those records to them; `average_score`, `pass_rate`, `attempt_count` and the
    other figures count only what is returned.
  - New: `POST /assessments/:id/retry` (staff who can see it): 202 with a new `task_id`; 409 unless the
    assessment is `FAILED`.
  - New, super admin only: `GET`, `PUT` and `DELETE /ai-provider`, and `POST /ai-provider/test`
    (decision 49). Keys are never returned.
  - `POST /assessments/generate`: 400 on `track_id` ("Choose a track you teach.") for a track
    the trainer or tutor does not teach. At most 10 a minute per account (429 after).
  - `POST /assessments/distributions` by a trainer or tutor: 400 on `assessment_id` for an
    assessment outside their scope; 400 on `track_id` for a track they do not teach, and for a
    `GROUP` distribution with no `track_id`.
- **Profiles, track tutors and messages**
  - New: `PATCH /users/me`, any signed-in user: changes their own phone number only; null clears it.
  - New, admin only: `PUT /tracks/:id/tutors` sets the whole list. Anyone left out is taken off the
    track, and the list may be empty.
  - `PATCH /tutors/:id`: `phone: null` removes the number.
  - Opening applications on a cohort with no tracks: 400 on `tracks` (decision 54).
  - Default validation messages are in plain words ("Email must be a valid email address."). Codes and
    field names are unchanged.
- **Deleting and sorting** (decisions 61 and 62)
  - New, each 409 while active or in use: `DELETE /tracks/:id/permanent`, `DELETE /cohorts/:id`,
    `DELETE /application-forms/:id`, `DELETE /assessments/:id`, `DELETE /meetings/:id/permanent`,
    `DELETE /tutors/:id` and, super admin only, `DELETE /users/:id/permanent`.
  - `GET /assessments` rows carry `delete_blocked`: why the caller cannot delete it, or null.
  - `GET /tracks` takes `search` (name or description).
  - `sort` and `order` on `GET /cohorts`, `/tracks`, `/application-forms`, `/tutors`, `/users`,
    `/students` and `/applications`. Exports take the filters only.
- **Entry test dates** (decision 63): `POST /cohorts` and `PATCH /cohorts/:id` take `entryTestStartAt` and
  `entryTestEndAt`, and cohorts return them. 400 on either field when applications open without them.
- **Question types** (decision 65): `question_type` also takes `multiple_selection` and `short_answer`.
  Answers to a multiple selection are a list of option texts. Staff get `correct_answers` beside `correct_answer`.
- **Taught items** (decision 66): `GET /cohorts/:id/syllabus`, `PUT /cohorts/:id/syllabus/:trackId` with `{ title, taught }`.
- **Results** (decision 67): `GET /assessments/results` and `/assessments/results/:distributionId`, with `search`, filters, `sort` and `order`.
- **Locked edits** (decision 64): 409 naming the field from `PATCH /tracks/:id`, `/cohorts/:id`,
  `/application-forms/:id`, `/users/:id/role` and `PUT /assessments/distributions/:id` when the change
  reaches into records in use. `GET /tracks/:id` adds `locks` for signed-in callers.
- **Removed** (decision 73): `/email-templates/**`, and every `/notifications` route except
  `GET` and `PUT /notifications/preferences`. `inbox_copy_emails` (formerly `sms_notifications`),
  the `teams` provider and `teams_meeting_id` are gone; sending either name or provider gives 400.
- **Document reading** (decision 72): the OCR service reads every document. Routes are unchanged.
