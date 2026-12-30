# Endpoint inventory

What the old API exposed and where each part stands here. "Routes" is the count in the old
module. Update the status as modules land.

| Old module | Base path | Routes | Status |
| --- | --- | --- | --- |
| auth | `/api/v1/auth` | 10 | **Ported** |
| users | `/api/v1/users` | 12 | **Ported** |
| role-permissions | `/api/v1/role-permissions` | 3 | **Ported** |
| audit-logs | `/api/v1/audit-logs` | 1 | **Ported** |
| tracks | `/api/v1/tracks` | 6 | **Ported** |
| cohorts | `/api/v1/cohorts` | 6 | To do |
| application-forms | `/api/v1/application-forms` | 5 | To do |
| applications | `/api/v1/applications` | 18 | To do |
| students | `/api/v1/students` | 17 | To do |
| tutors | `/api/v1/tutors` | 7 | To do |
| resources | `/api/v1/resources` | 6 | To do |
| email-templates | `/api/v1/email-templates` | 7 | To do (sending is ported) |
| dashboard | `/api/v1/dashboard` | 4 | To do |
| reports | `/api/v1/reports` | 1 | To do |
| api-keys | `/api/v1/api-keys` | 1 | **Not ported**: see below |
| docs | `/api/v1/docs` | 2 | Replaced by Swagger at `/api/docs` |

Next.js routes that move here too:

| Next.js route | What it does | Status |
| --- | --- | --- |
| `/api/proxy` | Relays browser calls to the API | Goes away at frontend cutover |
| `/api/external` (assessments) | Relayed the assessment routes to an outside service | **Rebuilt here**: see below |
| `/api/external` (meetings, notifications, documents) | Relayed to the same outside service | To do (to be rebuilt here) |
| `/api/ocr` | Document text extraction | To do |
| `/api/storage/download` | File downloads | To do (signed links) |

## Assessments: rebuilt in this service

The portal used to relay every assessment call to an outside service. That service is gone from
the design: its routes now live under `/api/v1/assessments`, with the same paths, the same
snake_case fields and the same list shape (`{ <items>, total, page, page_size, total_pages,
has_next, has_previous }`) that the screens' hooks and types already use. See decision 13.

| Route | Who | Notes |
| --- | --- | --- |
| `GET /assessments` | Staff | Filters as before. The list no longer carries questions. |
| `POST /assessments/generate` | Staff | 202 with a `task_id`; the worker writes the questions. |
| `GET /assessments/task/:taskId` | Anyone | `PENDING`, `PROCESSING`, `COMPLETED` or `FAILED`. |
| `GET /assessments/:id` | Anyone | Questions and answers for staff only. |
| `GET /assessments/:id/scores`, `GET /assessments/scores/all`, `GET /assessments/score/:assessmentId` | Staff | |
| `GET /assessments/distributions`, `GET /assessments/distributions/:id` | Anyone | Without a staff sign-in: open ones only, and the list needs `cohortId`. |
| `POST /assessments/distributions`, `PUT …/:id`, `POST …/:id/publish`, `POST …/:id/close`, `GET …/:id/assignments` | Staff | |
| `POST /assessments/sessions/start` | Anyone | Applicants send `application_id` and `applicant_email`. |
| `PUT /assessments/sessions/:id/answers`, `POST …/:id/submit`, `GET …/:id`, `POST …/:id/events`, `POST /assessments/submit` | The taker | A signed-in taker's session answers only to them; an applicant's to whoever holds its id. |
| `GET /assessments/sessions/:id/events`, `GET …/:id/summary` | Staff | |
| `GET /assessments/my-assignments` | Signed in | |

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

Not built yet: the emails around an assessment (ready, reminder, expired, graded) and the
automatic assessment for a cohort that becomes active. Both read cohorts and applications, so
they come with those modules.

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
