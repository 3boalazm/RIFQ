# SERVER-002 — first deploy of the closed review version (D22)

Prepared: 2026-11-26 (Claude Code, lead) · Status: **nothing done yet** · Runs in the owner's
server-side Claude Code session (this lead session has no server access).
Owner decision 2026-11-26 23:43: "start publishing the review version". Per CLAUDE.md, **each step
below still needs the owner's explicit "go" for that step**, given in the server session.

## What gets deployed

- The review build: API with `REVIEW_BUILD=true` (unapproved content served as `experimental`),
  web image `masaha-web` (real API mode, so reviewer comments persist), participant surface
  **off** (`NEXT_PUBLIC_PARTICIPANT_SURFACE=off`, default). Invite-only; the 4 mock cases; no
  real participant data. Mail stays `MAIL_TRANSPORT=none` (no participant flow in this build).
- Version: the latest `main` with green CI, GPT approval and D31 at the time of deploy, as
  `sha-<7>` from `release.yml` (images on `ghcr.io/ahmedbdeer/masaha/…`). Never `latest`.
- Host: `masaha.codeandcanvas.net` (owner decision D42, 2026-11-27; the participant build
  replaces the review build there later).

## Prerequisites the owner provides (no values in git or chat)

1. A classic GitHub token named `masaha-server-ghcr-read` with `read:packages` only (created by
   the owner 2026-11-27), used for `docker login ghcr.io` as `deploy` (GHCR packages are
   private). The owner types it on the server; it is never pasted into a chat or committed.
2. The owner's own email and password for the owner account (typed by the owner into the
   bootstrap prompt in step C6; never written to a file).

## Steps (each one approved separately)

| # | Step | Exact action | Rollback |
| --- | --- | --- | --- |
| R1 | Re-check (read-only) | SERVER-001 S1–S4 again (phase A is 6 days old): versions, free disk, no name clashes, NPM container name | — |
| C1 | Paths + secrets | `/opt/codeandcanvas/{apps,data,backups}/masaha`; `…/apps/masaha/secrets` owned `deploy:10001`, mode 0750, every file `deploy:10001` mode 0440 (gid 10001 = the api/migrate image user, which reads them through the Compose bind mounts; nobody else on the host can; `postgres_password` is read by the db container's root entrypoint). Secret files generated **on the server** (`openssl rand -base64 32` for session_secret, field_encryption_key, email_code_key; `openssl rand -hex 24` for postgres_password, migrator_db_password, runtime_db_password; `migrator_database_url` with user `masaha_migrator` and `database_url` with user `masaha_runtime`, per `deploy/secrets.example/README.md`). Nothing leaves the server | `rm -rf` the three masaha paths (nothing else touched) |
| C2 | Checkout + `.env` | `git clone` of `ahmedbdeer/masaha` at the release SHA into `apps/masaha/src`; `.env` from `deploy/env.example` with `MASAHA_REGISTRY=ghcr.io/ahmedbdeer/masaha`, `MASAHA_SECRETS_DIR`, `MASAHA_VERSION`, `REVIEW_BUILD=true`, `MAIL_TRANSPORT=none` | delete the checkout |
| C3 | Network | `docker network create masaha-edge`; `docker network connect masaha-edge nginx-proxy-manager` (adds a network, changes none of its existing ones) | `docker network disconnect` + `rm` |
| C4 | First deploy | `docker login ghcr.io` (token from prerequisite 1), then `scripts/ops/deploy.sh sha-<7>`: pull, db up, roles (`db_roles.sh`: migrator = DDL, runtime = DML only), backup, migrate, roles again, version seed, up, health; no host ports | `scripts/ops/rollback.sh` / `compose down` (volumes kept) |
| C5 | Proxy host | New NPM proxy host for the chosen host: `/api` → `api:3001`, `/` → `web:3000` (service aliases on `masaha-edge`, which only masaha and NPM join), Let's Encrypt, force HTTPS, HSTS; optional NPM Access List (recommended for a closed review). **Advanced → Custom Nginx Configuration: paste `deploy/npm/masaha-shared-report.conf` verbatim** — two server-level directives (`proxy_request_buffering off`, `proxy_http_version 1.1`) inherited by NPM's own locations, so the body of `POST /api/shared/report` and `/api/shared/report/pdf` streams to the API (nginx buffers request bodies by default, which would hold the API's early refusals until the body ends) while NPM's `/api` location, and any Access List on it, still handles every request. Do not add a separate `location` for these paths: it would bypass the Access List. No existing proxy host edited | delete that proxy host |
| C6 | DNS | `A`/`CNAME` record for the chosen host at the DNS provider (owner's account) | delete the record |
| C7 | Owner account + invites | `docker compose run --rm api node dist/cli/owner-create.js` (owner types email/password); then reviewer invites from the admin console | — |
| C8 | Backups | daily `scripts/ops/backup.sh` in `deploy`'s crontab (HLOS does 02:30; pick a different minute) | remove the cron line |

Seed check after C4 (before any invite in C7): `deploy.sh` runs `version-seed` after the
migrations; confirm `assessment-v0` is published and its `participant_privacy_notice` consent is
`textVersion 2026-11-28.1` (read-only query or `GET /api/consents/current` as a participant-less
check of the payload).

Verification after C4–C6: `scripts/ops/health.sh` (live/ready), the web page over HTTPS, the
review banner «نسخة مراجعة · بيانات افتراضية · محتوى تجريبي غير معتمد», and `/participant`
answering that the surface is off. Also, from any machine outside the server:
`node scripts/ops/check_shared_early_refusal.mjs https://<host> --expect 403` must print `PASS`:
on both shared routes, the API's own `403 PARTICIPANT_SURFACE_DISABLED` problem document arrives
while the request body is still open. An edge 403 (an Access List, a WAF page) does not count —
run it from a machine the Access List admits. The check writes nothing and touches no grant.

**Gate before participant access opens (the participant build, later):** the same check through
the public host with `--expect 429` must `PASS`: the API's `429 RATE_LIMITED` on both routes while
the body is open (it spends only the caller's own address quota: 30 reads per 10 minutes). A
`FAIL` — silence while the body is open (the ingress buffers), another status, or a 403/429 that is
not the API's problem document — blocks opening participant access until the C5 snippet is fixed.
CI proves the snippet with `tests/ops/test_shared_early_refusal.sh`: a real nginx in NPM's shape
with the snippet streams both routes; an Access List deny in NPM's `/api` location still stops
the request at the edge (the API sees nothing, and the check fails on the edge 403); the same host
without the snippet is caught buffering. Results go into `handoff/server/SERVER-002-report.md`
(no secrets, no addresses).
