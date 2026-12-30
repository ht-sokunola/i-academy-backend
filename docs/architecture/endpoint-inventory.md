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
| `/api/external` | Assessment service (assessments, sessions, meetings, notifications) | To do |
| `/api/ocr` | Document text extraction | To do |
| `/api/storage/download` | File downloads | To do (signed links) |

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
