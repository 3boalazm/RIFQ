# masaha

Arabic-first (RTL) recovery/wellness platform — **closed review build**.
Everything in this repository is a review build: synthetic demo cases only, no real user data, and all clinical
content is **experimental and not clinically approved**.

- Binding rules for every agent: [`AGENTS.md`](AGENTS.md)
- Full v1 build brief and ticket order: [`handoff/arena/ARENA-MASTER.md`](handoff/arena/ARENA-MASTER.md)
- API contract: [`contracts/openapi/masaha-v0.yaml`](contracts/openapi/masaha-v0.yaml)
- Design identity (Quiet Clarity 1.0): [`docs/design/design-guidelines.md`](docs/design/design-guidelines.md)

## Layout

```
apps/web       Next.js 15 (App Router) — Arabic RTL reviewer + participant web
apps/api       NestJS 11 — REST API (contract v0.2)
apps/mobile    Expo (React Native) + expo-router — same contract, parallel track
packages/contracts    types generated from OpenAPI + typed fetch client
packages/assessment   pure assessment engine (no I/O)
packages/mocks        MSW handlers + fixtures from the demo cases
packages/ui-tokens    design tokens → CSS variables (light/dark/OLED)
packages/i18n         Arabic reference catalog, English ready
```

## Local development

```bash
pnpm install
docker compose -f deploy/compose.dev.yaml up -d db   # Postgres on 127.0.0.1:55432
cp .env.example .env                                 # dev-only values
pnpm dev                                             # api :3001 + web :3000
```

The web app calls the API through the same-origin path `/api/*` (forwarded at runtime to `API_INTERNAL_URL` by a route handler),
so the session cookie and CSRF token stay first-party.

## Checks (what CI runs)

```bash
pnpm dlx @stoplight/spectral-cli@6.17.1 lint contracts/openapi/*.yaml
pnpm --filter @masaha/contracts check   # generated types are not stale
pnpm --filter @masaha/ui-tokens check   # design tokens are not stale
pnpm -r lint && pnpm -r typecheck && pnpm -r test && pnpm -r build
pnpm --filter api test:integration      # needs DATABASE_URL (CI job `migrations`)
pnpm e2e                                # Playwright (web)
```

Container images: `docker build -f apps/api/Dockerfile .` and `-f apps/web/Dockerfile .`
(non-root, `*_FILE` secrets, fit `deploy/compose.yaml` unchanged).

## Fonts

The design fonts (Readex Pro, IBM Plex Sans Arabic) must be **self-hosted** — no Google Fonts or CDN.
The binaries are not committed; drop the six `.woff2` files into `packages/ui-tokens/fonts/`
(see `packages/ui-tokens/scripts/fonts.mjs`) and `pnpm --filter @masaha/ui-tokens build` picks them up.
