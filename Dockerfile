# syntax=docker/dockerfile:1.7
# One image, two commands: `node dist/main.js` (api) and `node dist/worker.js` (worker).

ARG NODE_IMAGE=node:22.23.4-alpine

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
# Take every security fix Alpine has published before the Node base image picks it up
# (the image scan blocks fixable HIGH/CRITICAL findings in OS packages: OpenSSL, BusyBox, ...).
# Change this date to force a fresh `apk upgrade`: otherwise the CI build cache keeps an older
# result and the deploy scan blocks on fixes Alpine has already published.
ARG SECURITY_PATCH_DATE=2026-12-18
RUN apk upgrade --no-cache
# Install pnpm with npm rather than corepack: older bundled corepack releases cannot verify the
# npm registry's rotated signing keys and fail the build.
RUN npm install -g pnpm@10.34.7 && pnpm --version
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml .npmrc ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile

FROM deps AS build
COPY tsconfig*.json nest-cli.json prisma.config.ts ./
COPY prisma ./prisma
COPY src ./src
RUN pnpm prisma generate && pnpm build && pnpm prune --prod --ignore-scripts

# Pre-deploy job: `docker run --rm --env DATABASE_URL=… <image>:migrate`
# Applies pending migrations. A failed migration fails the job and leaves the previous version serving.
# Production packages only: Jest, ESLint and the Nest CLI have no use here, and their findings would
# block the release scan. The Prisma CLI is still installed, as a peer of @prisma/client; pnpm links
# its command under .pnpm, and `--version` fails the build if that ever stops being true.
FROM base AS migrate
COPY package.json pnpm-lock.yaml .npmrc ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --prod \
  && ./node_modules/.pnpm/node_modules/.bin/prisma --version
COPY prisma.config.ts ./
COPY prisma ./prisma
# The job runs the Prisma binary directly, so drop every package manager, as the runtime stage
# does: npm and corepack, and pnpm too, which bundles its own dependency tree that image scanners
# report and our lockfile can't upgrade.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/lib/node_modules/pnpm /pnpm \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /usr/local/bin/pnpm /usr/local/bin/pnpx
USER node
# Same as `pnpm db:migrate`.
CMD ["./node_modules/.pnpm/node_modules/.bin/prisma", "migrate", "deploy"]

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
# The app never shells out to npm; removing the bundled CLI drops its dependency tree (and the
# CVEs image scanners report against it) from the attack surface.
# Take every security fix Alpine has published before the Node base image picks it up
# (the image scan blocks fixable HIGH/CRITICAL findings in OS packages: OpenSSL, BusyBox, ...).
# Change this date to force a fresh `apk upgrade`: otherwise the CI build cache keeps an older
# result and the deploy scan blocks on fixes Alpine has already published.
ARG SECURITY_PATCH_DATE=2026-12-18
RUN apk upgrade --no-cache \
  && apk add --no-cache tini \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
            /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn* /usr/local/bin/yarn*
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/package.json ./package.json
USER node
EXPOSE 3009
# The worker serves no HTTP, and an orchestrator that replaces unhealthy containers (Docker Swarm,
# which Dokploy uses) would restart it for ever. For the worker, a running process is healthy: tini
# exits with it, which stops the container.
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s CMD grep -q dist/worker.js /proc/1/cmdline || wget -qO- "http://127.0.0.1:${PORT:-3009}/health/live" || exit 1
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/main.js"]
