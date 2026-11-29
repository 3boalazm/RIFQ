# apps/api

NestJS 11 API for the masaha review build. Contract: `contracts/openapi/masaha-v0.yaml` (v0.2).

## Prisma

- Schema: `prisma/schema.prisma` — two PostgreSQL schemas, `identity` and `clinical` (never mixed).
- Migrations: `prisma/migrations/NNNN_ticket_slug/migration.sql`, additive-first.
- `@prisma/client` is generated from the schema; it is **not** committed.

`pnpm --filter api build` runs `prisma generate` first, so a clean checkout (and the image build)
never compiles against a missing or stale client.

```bash
pnpm install
pnpm --filter api exec prisma generate     # after any schema change, outside a build
docker compose -f deploy/compose.dev.yaml up -d db
pnpm --filter api exec prisma migrate deploy   # apply migrations to the dev DB
pnpm --filter api db:seed                      # assessment-v0 + dev invites (prints the tokens once)
```

The runtime uses a `pg` driver adapter with the Prisma query compiler (`engineType = client`), so the
API image needs no native query-engine binary. The Prisma **schema engine** is still used by the CLI
(`migrate deploy` in the one-shot `migrate` service).

## Tests

```bash
pnpm --filter api test             # unit (no DB)
pnpm --filter api test:integration # real PostgreSQL; DATABASE_URL must point at a disposable DB
```

`test/integration/harness.ts` drops and recreates the `identity`/`clinical` schemas from
`prisma/migrations` on first boot, so never point `DATABASE_URL` at data you want to keep.

## CLI

```bash
pnpm --filter api owner:create -- --email owner@example.invalid   # the only way to create the owner
```

## Mail (D37/D38)

`MAIL_TRANSPORT` selects how `registerParticipant` / `resendParticipantCode` deliver mail:

- `smtp` — the Code & Canvas relay, always over TLS (implicit TLS when `SMTP_SECURE=true`,
  STARTTLS enforced otherwise). Configuration (non-secrets): `SMTP_HOST`, `SMTP_PORT`
  (default 465/587 by `SMTP_SECURE`), `SMTP_USER`, `MAIL_FROM`; the password comes from
  `SMTP_PASSWORD_FILE` (mapped by the container entrypoint; see `api-entrypoint.sh`).
  A half-configured relay refuses to start. Example (example values only, never real credentials):
  `MAIL_FROM=support@codeandcanvas.net`, public host `masaha.codeandcanvas.net`.
- `log` — the code goes to the API log; every environment **except production** (which refuses it).
- `none` — the production default: those operations answer `503 EMAIL_UNAVAILABLE` and store nothing.

Delivery happens after the transaction commits, fire-and-forget: the 202 is answered without
waiting for the relay, with the same body for both registration branches (new address / existing
account notice), whether the relay answered fast, failed fast or stalls — delivery itself is bounded
by a 5 s end-to-end deadline (an abort signal that closes the SMTP connection). A delivery failure is logged (transport,
error class and a masked address — never the code, never the address) and otherwise ignored.

## Guest data retention (D39)

Unregistered guests (accounts with no email) are deleted **30 days after the guest session
started** by a scheduled server job. It removes their attempts, answers, case profiles, pathway
row, sessions and the account itself (pending registrations and consents cascade). It never
touches a registered account — attempts started as a guest move to it at the claim — nor a guest
whose session is still live, and it keeps `identity.registration_event` (deliberately: deleting a
guest must not refund their issuance budget).

```bash
pnpm --filter api guest:purge   # run on the server on a schedule (cron/timer); idempotent
```

A second concurrent run is a no-op (advisory lock). The schedule itself is wired by ops.
