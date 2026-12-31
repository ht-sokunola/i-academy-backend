# i-Academy Portal API

The backend for the i-Academy Portal: applications, onboarding, cohorts, tracks, students,
tutors and the back office. It replaces the API that lived inside the Next.js app
(`i-academy-portal/app/api/v1`) and keeps the same paths and response shape, so the frontend
moves over one environment at a time.

NestJS 11 · Node 22 · PostgreSQL 16 (Prisma 7) · Redis 7 (BullMQ) · S3

## Run it locally

```bash
nvm use                        # Node 22
pnpm install
cp .env.example .env           # then: pnpm keys:generate >> .env, and set STORAGE_DRIVER=memory
                               # and AI_PROVIDER=fake unless you have set AI_PROVIDER_KEY
docker compose up -d postgres redis mailpit
pnpm prisma migrate deploy
pnpm start:dev                 # API on http://localhost:3009
pnpm start:worker:dev          # worker: emails, assessment generation (second terminal)
```

- API docs: http://localhost:3009/api/docs (when `SWAGGER_ENABLED=true`)
- Sent emails: http://localhost:8025 (Mailpit)
- Health: `GET /health/live`, `GET /health/ready`

## Demo data

For a local database only: accounts for every role, two cohorts, three tracks, 24 students,
applications at each stage, meetings with attendance, an assessment with attempts, resources,
notifications and the course records the reports read.

```bash
SEED_DEMO=true pnpm seed:demo            # creates what is missing; running it again changes nothing
SEED_DEMO=true pnpm seed:demo --remove   # takes it all out again
```

- It writes to `DATABASE_URL` and prints the host and database name first. It refuses to run
  when `NODE_ENV=production` or without `SEED_DEMO=true`.
- Accounts are `demo.admin@`, `demo.trainer@`, `demo.tutor@`, `demo.tutor2@`, `demo.student@` and
  `demo.student02@` to `demo.student24@example.com`. A `demo.superadmin@` is made only when the
  database has no super admin. They share one password: `SEED_DEMO_PASSWORD` if set, otherwise
  a random one printed once at the end. To change it, remove and seed again.
- Dates are set from the day it runs. To bring old demo data up to date, remove and seed again.
- `--remove` deletes those accounts, the "Seeded Demo Cohort" cohorts, the "(seeded demo)"
  tracks and whatever was made by a demo account or inside those cohorts since. If data that
  is not demo data still points at them, it stops, says what, and removes nothing.
- It sends no email and calls no meeting or AI provider. Seeded meetings have the provider
  `none` and a placeholder link.

## Checks

```bash
pnpm lint && pnpm typecheck
pnpm test                      # unit
pnpm test:e2e                  # against real Postgres and Redis (TEST_DATABASE_URL, TEST_REDIS_URL)
pnpm openapi:export            # writes openapi.json for the frontend's typed client
```

## Layout

| Path | What lives there |
| --- | --- |
| `src/config` | Environment variables, validated at start-up |
| `src/core` | Database, Redis, queues, logging, storage, health: no business rules |
| `src/common` | Error envelope, guards, pipes, decorators shared by every module |
| `src/modules/*` | One folder per feature (auth, users, …) |
| `src/main.ts`, `src/worker.ts` | The two processes built from one image: HTTP API and queue worker |
| `prisma` | Schema and migrations (the portal's history, then this repo's) |
| `docs/architecture` | Decisions and the endpoint inventory |

## Conventions

- Success: `{ "success": true, "data": … }`; lists add `pagination` beside `data`.
- Failure: `{ "success": false, "statusCode", "code", "message", "field?", "details?", "requestId" }`.
- Every route needs a signed-in super admin unless it says otherwise with `@Public()`,
  `@Authenticated()` or `@Roles(…)`.
- Email is written to an outbox table in the same transaction as the change that causes it and
  sent by the worker, so a failed send is retried and a rolled-back change sends nothing.

See [docs/architecture/decisions.md](docs/architecture/decisions.md) and
[docs/architecture/endpoint-inventory.md](docs/architecture/endpoint-inventory.md).
