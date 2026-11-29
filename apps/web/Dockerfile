# syntax=docker/dockerfile:1.7
# masaha web image (Next.js 15 standalone). Build context = repository root:
#   docker build -f apps/web/Dockerfile --build-arg NEXT_PUBLIC_API_MODE=api  -t masaha-web:ci .
#   docker build -f apps/web/Dockerfile --build-arg NEXT_PUBLIC_API_MODE=mock -t masaha-web-review:ci .
#   docker build -f apps/web/Dockerfile --build-arg NEXT_PUBLIC_API_MODE=api \
#     --build-arg NEXT_PUBLIC_PARTICIPANT_SURFACE=on -t masaha-web-participants:ci .
FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true \
    NEXT_TELEMETRY_DISABLED=1
# npm, not corepack: corepack's signature check for pnpm 9.15.4 fails on current images.
RUN npm install -g pnpm@9.15.4 && pnpm config set store-dir /pnpm/store
WORKDIR /repo

FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/mobile/package.json apps/mobile/
COPY packages/assessment/package.json packages/assessment/
COPY packages/assessment/package.json packages/assessment/
COPY packages/contracts/package.json packages/contracts/
COPY packages/i18n/package.json packages/i18n/
COPY packages/mocks/package.json packages/mocks/
COPY packages/ui-tokens/package.json packages/ui-tokens/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter "web..." --filter @masaha/contracts --filter @masaha/i18n --filter @masaha/ui-tokens --filter @masaha/assessment --filter @masaha/mocks

FROM deps AS build
# The API mode is compiled into the browser bundle (Next inlines NEXT_PUBLIC_* at build time), so it
# is a required build argument, never a runtime variable: `api` for the real NestJS service, `mock`
# for the closed review build that runs on MSW (D22). No default, so an image can never end up in
# mock mode by omission (GPT review of PR #9, finding 1).
ARG NEXT_PUBLIC_API_MODE
RUN case "$NEXT_PUBLIC_API_MODE" in api|mock) ;; \
      *) echo "build arg NEXT_PUBLIC_API_MODE must be 'api' or 'mock' (got '$NEXT_PUBLIC_API_MODE')" >&2; exit 1 ;; \
    esac
ENV NEXT_PUBLIC_API_MODE=$NEXT_PUBLIC_API_MODE
# The participant surface (005b, D36) is compiled in the same way: Next inlines the flag, so with
# `off` the participant routes prerender the unavailable state and the mock registers no participant
# handler. Default `off`; the closed review build (`mock`) refuses `on` outright, so a review image
# can never carry the surface (GPT review of #22). Participants image: API_MODE=api, SURFACE=on.
ARG NEXT_PUBLIC_PARTICIPANT_SURFACE=off
RUN case "$NEXT_PUBLIC_API_MODE:$NEXT_PUBLIC_PARTICIPANT_SURFACE" in \
      api:on|api:off|mock:off) ;; \
      mock:on) echo "refusing to build: the review (mock) build never carries the participant surface" >&2; exit 1 ;; \
      *) echo "build arg NEXT_PUBLIC_PARTICIPANT_SURFACE must be 'on' or 'off' (got '$NEXT_PUBLIC_PARTICIPANT_SURFACE')" >&2; exit 1 ;; \
    esac
ENV NEXT_PUBLIC_PARTICIPANT_SURFACE=$NEXT_PUBLIC_PARTICIPANT_SURFACE
COPY tsconfig.base.json turbo.json ./
# ui-tokens generates CSS from docs/design/tokens.json (single source of truth for the tokens).
COPY docs/design/tokens.json docs/design/tokens.json
# The mocks package stages the pinned seed at build time; it is the only clinical input the app has.
COPY data/assessment-v0.json data/assessment-v0.json
COPY data/assessment-v1.additions.json data/assessment-v1.additions.json
COPY packages/assessment packages/assessment
COPY packages/contracts packages/contracts
COPY packages/i18n packages/i18n
COPY packages/mocks packages/mocks
COPY packages/ui-tokens packages/ui-tokens
COPY apps/web apps/web
RUN pnpm --filter @masaha/contracts build \
 && pnpm --filter @masaha/i18n build \
 && pnpm --filter @masaha/ui-tokens build \
 && pnpm --filter @masaha/assessment build \
 && pnpm --filter @masaha/mocks build \
 && pnpm --filter web build

# Next.js copies `apps/web/.env*` into the standalone output when they exist. `.dockerignore` keeps
# them out of the build context; this refuses to produce an image if one ever slips through
# (review finding 2).
#
# Two details that made the first version silently pass with a bare `.env` present:
#  - the filename predicates are grouped inside `\( … \)`. Without the group only the last
#    predicate is guarded by `-print -quit`, so `-name '.env'` matched nothing at all;
#  - no `-print -quit`: that stops at the *first* match, so a lone `.env` never reached the check.
# `*.env` is covered too (a dotenv file does not have to start with a dot).
RUN if [ -n "$(find apps/web/.next/standalone \( -name '.env' -o -name '*.env' -o -name '.env.*' \) ! -name '*.example' -print)" ]; then \
      find apps/web/.next/standalone \( -name '.env' -o -name '*.env' -o -name '.env.*' \) ! -name '*.example' >&2; \
      echo "refusing to build: dotenv files in the standalone output" >&2; exit 1; \
    fi

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    NEXT_TELEMETRY_DISABLED=1
RUN groupadd --system --gid 10002 masaha \
 && useradd --system --uid 10002 --gid masaha --create-home --home-dir /app masaha
WORKDIR /app
# The standalone bundle traces the monorepo root, so it lands at apps/web inside the output.
COPY --from=build --chown=10002:10002 /repo/apps/web/.next/standalone ./
COPY --from=build --chown=10002:10002 /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=10002:10002 /repo/apps/web/public ./apps/web/public
USER 10002:10002
EXPOSE 3000
HEALTHCHECK NONE
# HOSTNAME 0.0.0.0 so the Compose healthcheck and the proxy can reach it.
ENV HOSTNAME=0.0.0.0
CMD ["node", "apps/web/server.js"]
