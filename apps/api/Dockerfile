# syntax=docker/dockerfile:1.7
# masaha API image. Build context = repository root (CI: docker build -f apps/api/Dockerfile -t masaha-api:ci .):
#   docker build -f apps/api/Dockerfile -t masaha-api:ci .
# Multi-stage, non-root at runtime, secrets only through *_FILE (apps/api/api-entrypoint.sh).
# The same image runs the one-shot `migrate` service (ticket 001+), which executes migrations with
# the Prisma CLI **packaged in this image** — never `npx` (which would fetch from a registry at
# deploy time, on a host that has no route to one).

FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true
# npm, not corepack: corepack's signature check for pnpm 9.15.4 fails on current images.
RUN npm install -g pnpm@9.15.4 && pnpm config set store-dir /pnpm/store
WORKDIR /repo

# ---- deps: workspace install limited to the api and its workspace dependencies ----
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/mobile/package.json apps/mobile/
COPY packages/assessment/package.json packages/assessment/
COPY packages/contracts/package.json packages/contracts/
COPY packages/i18n/package.json packages/i18n/
COPY packages/mocks/package.json packages/mocks/
COPY packages/ui-tokens/package.json packages/ui-tokens/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter "api..." --filter @masaha/contracts --filter @masaha/assessment

# ---- build: shared packages + api, then a production-only deploy tree ----
FROM deps AS build
COPY tsconfig.base.json turbo.json ./
COPY packages/contracts packages/contracts
COPY packages/assessment packages/assessment
COPY apps/api apps/api
# `prisma generate` writes into the installed @prisma/client (a build artifact, not committed).
#
# `prisma` is a **dependency** of the api, not a devDependency, so `pnpm deploy` resolves it into
# the production tree together with its whole dependency closure. Copying the CLI by hand (the
# earlier approach) produced an image whose `node_modules/prisma` required the pnpm store to be
# reachable: `@prisma/config` needs `effect`, which needs `fast-check`, and neither was copied, so
# the migrate service died on its first `require`. Reproduced locally before this fix; the
# release-path test (scripts/ops/test_migration_image.sh) is what caught it in CI.
RUN pnpm --filter @masaha/contracts build \
 && pnpm --filter @masaha/assessment build \
 && pnpm --filter api build \
 && pnpm --filter api deploy --prod /out

# `pnpm deploy` copies the production dependency tree but not the generated client: Prisma writes
# it to `<store entry>/node_modules/.prisma`, a sibling of the `@prisma` folder. Ship it under the
# image's own node_modules and copy a real @prisma/client there, so no store symlink is needed.
RUN client="$(dirname "$(node -p "require.resolve('@prisma/client/package.json', { paths: ['/repo/apps/api'] })")")" \
 && test -d "$client/../../.prisma/client" \
 && mkdir -p /out/node_modules/.prisma \
 && cp -a "$client/../../.prisma/client" /out/node_modules/.prisma/client \
 && rm -rf /out/node_modules/@prisma/client \
 && cp -a "$client" /out/node_modules/@prisma/client
# A dotenv file in the deployed tree would ship credentials to the server (review finding 2).
# `.dockerignore` keeps them out of the build context; this refuses to produce an image if one
# ever slips through.
#
# Two details that made the first version silently pass with a bare `.env` present:
#  - the filename predicates are grouped inside `\( … \)`. Without the group only the last
#    predicate is guarded by `-print -quit`, so `-name '.env'` matched nothing at all;
#  - no `-print -quit`: that stops at the *first* match, so a lone `.env` never reached the check.
# `*.env` is covered too (a dotenv file does not have to start with a dot).
RUN if [ -n "$(find /out \( -name '.env' -o -name '*.env' -o -name '.env.*' \) ! -name '*.example' -print)" ]; then \
      find /out \( -name '.env' -o -name '*.env' -o -name '.env.*' \) ! -name '*.example' >&2; \
      echo "refusing to build: dotenv files in the deploy tree" >&2; exit 1; \
    fi

# ---- runtime ----
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=3001
RUN groupadd --system --gid 10001 masaha \
 && useradd --system --uid 10001 --gid masaha --create-home --home-dir /app masaha
WORKDIR /app
# Production dependency tree plus the compiled server and the migration CLI.
# `pnpm deploy` writes the production dependency tree together with dist/ and prisma/.
COPY --from=build --chown=10001:10001 /out ./
COPY --chmod=0755 apps/api/api-entrypoint.sh /usr/local/bin/api-entrypoint.sh
# Immutable assessment seeds (read-only, root-owned): `node dist/cli/version-seed.js` inserts the
# ordered seed list and promotes v1 over an older seed only in review mode. Keep v0's source bytes
# unchanged; v1 is assembled from v0 plus its additions file at seed time.
COPY --chmod=0444 data/assessment-v0.json /app/data/assessment-v0.json
COPY --chmod=0444 data/assessment-v1.additions.json /app/data/assessment-v1.additions.json
# Report PDF fonts (IBM Plex Sans Arabic, OFL): read at render time from /app/assets/fonts
# (dist/report/pdf → ../../../assets). Nothing is fetched while rendering (contract 0.14.0-draft).
COPY --chmod=0555 apps/api/assets/fonts /app/assets/fonts
USER 10001:10001
EXPOSE 3001
HEALTHCHECK NONE
ENTRYPOINT ["/usr/local/bin/api-entrypoint.sh"]
CMD ["node", "dist/main.js"]
