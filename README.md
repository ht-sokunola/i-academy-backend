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
notifications, the course records the reports read, and certificates for four of the five
graduates of the completed cohort (the fifth is left for trying out the issue screen).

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

## Deploying

One image runs twice: the API (`node dist/main.js`, the default) and the worker
(`node dist/worker.js`). A second image, built from the Dockerfile's `migrate` stage, applies
database migrations and exits.

`.github/workflows/release.yml` is a **draft and switched off**. It follows the way the old API
ships (ECR, then a Dokploy webhook), which the owner has not confirmed for this service. Once
switched on, a person starts it from `main` and picks `staging` or `production`. It runs the CI
checks, builds, scans and pushes both images under the commit SHA, waits for approval, migrates,
moves the environment's tag, asks Dokploy to deploy, and checks health. What a Dokploy webhook
cannot promise is written at the top of that file.

### Environment variables

`src/config/env.validation.ts` is the source of truth, and `.env.example` explains each value.
The API and the worker check the same list at start, so **give both the same set**; "used by" says
which one acts on a value. If anything is missing or not allowed, the process exits and names it all.

Secret (keep in Dokploy's environment settings, never in the repository):

| Variable                                               | Used by                  | Notes                                                                                                                                           |
| ------------------------------------------------------ | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                         | API, worker, migrate job | The only variable the migrate job needs. Its user must be able to alter tables                                                                  |
| `REDIS_URL`                                            | API, worker              | One Redis per environment: queue names are the same everywhere. Needs persistence and `maxmemory-policy noeviction`, or queued jobs can be lost |
| `JWT_PRIVATE_KEY`, `HASH_PEPPER`, `APP_ENCRYPTION_KEY` | API, worker              | From `pnpm keys:generate`, different per environment. Losing the last one loses queued emails and saved provider keys                           |
| `SMTP_URL`                                             | worker                   | Required in staging and production                                                                                                              |
| `AI_PROVIDER_KEY`                                      | API, worker              | Required unless `AI_PROVIDER` is `anthropic` with `ANTHROPIC_API_KEY`, or `fake` (refused in production)                                        |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`           | API, worker              | Only when the host has no IAM role                                                                                                              |
| `APP_ENCRYPTION_KEY_PREVIOUS`                          | API, worker              | Only while replacing the encryption key                                                                                                         |

Not secret, required:

| Variable                                                                  | Used by                          | Notes                                                                                              |
| ------------------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                                                                | API, worker                      | The image sets `production`. Set `staging` on staging. Both insist on the next three               |
| `EMAIL_TRANSPORT=smtp`, `STORAGE_DRIVER=s3`, `PASSWORD_BREACH_CHECK=hibp` | API, worker                      | These are the defaults; anything else is refused. The last needs outbound access to `HIBP_API_URL` |
| `S3_BUCKET_NAME`, `AWS_REGION`                                            | API, worker, **portal at build** | The portal must be built with the same two values                                                  |
| `WEB_BASE_URL`                                                            | API, worker                      | The portal's address; links in emails open it                                                      |
| `JWT_PUBLIC_KEY`                                                          | API, worker                      | The other half of `JWT_PRIVATE_KEY`                                                                |

Not secret, with a default. Check the ones in bold for each environment:

| Variable                                                                                                                                                                | Used by     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| **`CORS_ORIGINS`** (empty: no browser may call the API directly), **`TRUST_PROXY`** (proxies in front of the API), `PORT` (3009), `SWAGGER_ENABLED` (off when deployed) | API         |
| `HIBP_API_URL`, `HIBP_TIMEOUT_MS`, `MAX_FAILED_LOGINS`                                                                                                                  | API         |
| `JWT_KEY_ID`, `JWT_ISSUER`, `JWT_AUDIENCE`, `JWT_PREVIOUS_PUBLIC_KEY`, `JWT_PREVIOUS_KEY_ID`, `ACCESS_TOKEN_TTL_SECONDS`, `REFRESH_IDLE_HOURS`, `REFRESH_ABSOLUTE_DAYS` | API         |
| **`GOOGLE_CLIENT_ID`**, **`MICROSOFT_CLIENT_ID`**, **`MICROSOFT_TENANT_ID`** (the portal's values; empty turns that sign-in off)                                        | API         |
| `SETUP_TTL_HOURS`, `RESET_TTL_MINUTES`, `APPLICATION_LINK_TTL_HOURS`                                                                                                    | API, worker |
| **`EMAIL_FROM`**, **`EMAIL_REPLY_TO`**, **`EMAIL_SUPPORT_ADDRESS`** (a shared mailbox), `EMAIL_TIMEZONE`, `EMAIL_RATE_PER_SECOND`, `EMAIL_CONCURRENCY`                  | API, worker |
| **`AI_PROVIDER`**, `AI_MODEL`, `AI_FALLBACK_MODEL`, `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_DEPLOYMENT`, `AZURE_OPENAI_API_VERSION`, `DOCUMENT_VERIFICATION_AUTO`        | API, worker |
| `ASSESSMENT_NOTICES_ENABLED`, `ASSESSMENT_REMINDER_DAYS`, `MEETING_REMINDER_MINUTES`, every `ASSESSMENT_AUTOGEN_*`                                                      | API, worker |
| `S3_ENDPOINT` (leave empty on AWS: the portal blocks files from any other store), `LOG_LEVEL`, `DATABASE_POOL_MAX` (per process)                                        | API, worker |

`SEED_DEMO` and `SEED_DEMO_PASSWORD` are for local databases. Do not set them on a server.

The portal:

| Variable                                                                               | When                                                                                        | Secret |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------ |
| `S3_BUCKET_NAME`, `AWS_REGION`                                                         | **Build.** Without both, the portal builds but its security policy blocks every stored file | no     |
| `API_URL` (this API's address, ending in `/api/v1`), `AUTH_URL`, `TRUSTED_PROXY_COUNT` | Run                                                                                         | no     |
| `AUTH_SECRET`, `GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_SECRET`                       | Run                                                                                         | yes    |
| `GOOGLE_CLIENT_ID`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_TENANT_ID`                       | Run                                                                                         | no     |

`NEXT_PUBLIC_API_TARGET` must not be `legacy` when the portal is built.

### What to create

**AWS**

- _Bucket._ Keep using the old API's bucket when keeping its database: the rows point at files in
  it. Block all public access. Allow `GET` from the portal's address in the bucket's CORS rules, or
  PDF and Word previews fail.
- _Permissions for the API and worker:_ `s3:GetObject`, `s3:PutObject` and `s3:DeleteObject` on
  `arn:aws:s3:::<bucket>/*`. Prefer a role on the host. On EC2, containers reach it only when the
  instance metadata hop limit is 2.
- _Registry:_ one private ECR repository. Tags are `<commit>`, `migrate-<commit>`, `staging` and
  `production`. If you turn on tag immutability, exclude the last two, which move. Have a lifecycle
  rule keep enough commits to roll back to.
- _Two roles for GitHub_ through its OIDC provider (`token.actions.githubusercontent.com`, audience
  `sts.amazonaws.com`), so no AWS key is stored. Both need `ecr:GetAuthorizationToken` on `*`, and
  on the repository `BatchCheckLayerAvailability`, `BatchGetImage`, `GetDownloadUrlForLayer`,
  `InitiateLayerUpload`, `UploadLayerPart`, `CompleteLayerUpload`, `PutImage` and `DescribeImages`.
  They differ in who may assume them:
  - build: subject `repo:<owner>/<repo>:ref:refs/heads/main`
  - release: subject `repo:<owner>/<repo>:environment:staging`, or `production`

**GitHub**

- Repository variables: `RELEASE_ENABLED` (`true` switches releases on), `AWS_REGION`,
  `ECR_REGISTRY`, `ECR_REPOSITORY`, `AWS_BUILD_ROLE_ARN`, and `RELEASE_RUNNER` if the database is
  not reachable from GitHub's own runners. Do not open the database to the internet for this: use a
  self-hosted runner that can reach it, with Docker, the AWS CLI and curl.
- Environments `staging` and `production`, limited to `main`, with required reviewers on
  `production`. **Without reviewers, nothing asks for approval.** In each:
  - variables `AWS_RELEASE_ROLE_ARN`, `API_HEALTH_URL` (the full address of `/health/ready`), and
    `MIGRATE_DOCKER_NETWORK` if the database is only on a Docker network
  - secrets `MIGRATE_DATABASE_URL`, `DOKPLOY_API_WEBHOOK_URL`, `DOKPLOY_WORKER_WEBHOOK_URL`

**Dokploy**, for each environment: two applications with the source "Docker image", both set to
`<registry>/<repository>:<environment>`, with the variables above.

- API: port 3009 and a domain over HTTPS. Worker: command `node dist/worker.js`, no domain.
- Turn **Autodeploy** on for both, or Dokploy refuses the webhook. Each has its own webhook address.
- Stop grace period: 30 seconds or more for the API (an open connection held it for 8 seconds in a
  local test) and longer for the worker, which finishes the jobs it has. Docker's default is 10.
- Update order "start first", failure action "rollback". The image has its own health check, which
  suits both processes.
- Registry login: an ECR password lasts 12 hours, so a saved one stops working. Use whatever keeps
  the old API's login fresh, or an ECR credential helper on the host.
- If the portal reaches the API through Dokploy's proxy, check that the proxy passes on
  `X-Forwarded-For`, or every visitor shares one rate limit. Calling the API on the internal
  network, with `TRUST_PROXY=1`, avoids the question.

### First deployment

Do all of it on staging first, with a copy of the production database.

1. Commit everything, migrations included: a release builds only what is on `main`.
2. Create the AWS, GitHub and Dokploy items above. Do not deploy in Dokploy yet: the image it asks
   for does not exist.
3. Back up the database. The job applies this repository's 13 migrations on top of the portal's 29.
   One of them clears the passwords of applicants who are not enrolled (decision 45).
4. Stop the old API. It runs its own scheduled jobs on the same database, and sign-ins do not carry
   over (decision 3), so the two should not serve together.
5. Set `RELEASE_ENABLED` to `true` and run **Release**.
6. In Dokploy, confirm that the API and the worker both run the new commit and that the worker's log
   says "Worker started".
7. Build the portal with `S3_BUCKET_NAME` and `AWS_REGION`, set its run-time variables, and deploy
   it. This API always goes before a portal that needs it.
8. On an empty database, continue with "First run". Then sign in as the super admin and open System
   health: database, Redis, worker, email and storage should all be as expected. Open a stored file.

### First run

A new database has no tracks, cohorts or forms, and its one super admin account is locked.

1. Apply the migrations, then start the API and the worker with working email settings and
   `WEB_BASE_URL` set to the portal's address.
2. Straight after migrating, run this once on the server, with the API's environment. Until then,
   whoever controls the seeded account's mailbox could claim it.

   ```bash
   node dist/first-super-admin.js --email=you@company.com
   # in a container: docker run --rm --env-file <file> <image> node dist/first-super-admin.js --email=you@company.com
   # from a checkout: pnpm admin:first --email=you@company.com
   ```

3. Open the emailed link and choose a password. If the command says the email was not sent, fix the
   cause it names and run it again. It refuses once a super admin is active.
4. Sign in and follow "Set up the academy" on the dashboard. Connect the AI and meeting providers
   under Settings.

No tracks are seeded.

### Rollback

Migrations only go forward, and a rollback does not undo them. Check that the older version can run
on the current tables before you choose it; if it cannot, fix forward.

```bash
# <image> is <registry>/<repository>. Log in to ECR first.
docker pull <image>:<older commit>
docker tag <image>:<older commit> <image>:production
docker push <image>:production
```

Then deploy the worker and the API in Dokploy. Re-running an old Release run is not a rollback: it
goes through the checks again, and its older migrate image finds nothing to undo.

Going back to the **old API** after the first deployment also needs a portal built with
`NEXT_PUBLIC_API_TARGET=legacy`. Anyone who signed in with a password in the meantime must reset it:
their hash is now argon2id, which the old API cannot read. If that is not acceptable, restore the
backup and lose what was entered since.

## Layout

| Path                           | What lives there                                                     |
| ------------------------------ | -------------------------------------------------------------------- |
| `src/config`                   | Environment variables, validated at start-up                         |
| `src/core`                     | Database, Redis, queues, logging, storage, health: no business rules |
| `src/common`                   | Error envelope, guards, pipes, decorators shared by every module     |
| `src/modules/*`                | One folder per feature (auth, users, …)                              |
| `src/main.ts`, `src/worker.ts` | The two processes built from one image: HTTP API and queue worker    |
| `prisma`                       | Schema and migrations (the portal's history, then this repo's)       |
| `docs/architecture`            | Decisions and the endpoint inventory                                 |

## Conventions

- Success: `{ "success": true, "data": … }`; lists add `pagination` beside `data`.
- Failure: `{ "success": false, "statusCode", "code", "message", "field?", "details?", "requestId" }`.
- Every route needs a signed-in super admin unless it says otherwise with `@Public()`,
  `@Authenticated()` or `@Roles(…)`.
- Email is written to an outbox table in the same transaction as the change that causes it and
  sent by the worker, so a failed send is retried and a rolled-back change sends nothing.

See [docs/architecture/decisions.md](docs/architecture/decisions.md) and
[docs/architecture/endpoint-inventory.md](docs/architecture/endpoint-inventory.md).
