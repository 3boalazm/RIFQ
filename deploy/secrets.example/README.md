# secrets/ (example layout only — no values)

On the server, create `MASAHA_SECRETS_DIR` and one file per secret below, then apply the one
ownership/mode layout in "Ownership and modes on the server" at the end of this file (directory
`deploy:10001` 0750, files `deploy:10001` 0440). There is no other layout: with 0700/0600 the api
and migrate containers (UID 10001) cannot read their secrets.

| File | Content | How to generate |
| --- | --- | --- |
| `postgres_password` | bootstrap superuser password (`POSTGRES_USER`; roles and backups only) | `openssl rand -base64 36` |
| `database_url` | runtime role `masaha_runtime` (SELECT/INSERT/UPDATE/DELETE only): `postgresql://masaha_runtime:<runtime_db_password>@db:5432/masaha?schema=public` | built from `runtime_db_password` (below) |
| `migrator_database_url` | migrator role `masaha_migrator` (owns schemas, DDL): `postgresql://masaha_migrator:<migrator_db_password>@db:5432/masaha?schema=public` | built from `migrator_db_password`; used only by the `migrate` service |
| `session_secret` | session signing key | `openssl rand -base64 48` |
| `field_encryption_key` | field-level encryption key for clinical columns | `openssl rand -base64 32` — key custody is an open question (hosting doc §7) |
| `email_code_key` | HMAC key for participant email verification codes (D37) | `openssl rand -base64 32` — rotating it invalidates codes in flight only |
| `smtp_password` | SMTP relay password (D38), only with `compose.smtp.yaml` and `MAIL_TRANSPORT=smtp` | issued by the mailbox provider; added after the owner approves the relay |

Never commit these files. `.gitignore` blocks `deploy/secrets/` and `.env*` except examples.
The field encryption key must be backed up separately from the database backups; a DB backup without its key is unreadable, and a key stored next to the backup defeats the encryption.

## Database roles (deploy/db/roles.sql, scripts/ops/db_roles.sh)

| file | purpose |
| --- | --- |
| `migrator_db_password` | password of `masaha_migrator` (owns the schemas, runs migrations — DDL). `migrator_database_url` = `postgresql://masaha_migrator:<it>@db:5432/<POSTGRES_DB>?schema=public` |
| `runtime_db_password` | password of `masaha_runtime` (API, seed, CLIs — DML only). `database_url` = `postgresql://masaha_runtime:<it>@db:5432/<POSTGRES_DB>?schema=public` |

`POSTGRES_USER` (with `postgres_password`) is only the container's bootstrap superuser: it creates
the two roles and takes backups; no application process connects with it.

## Ownership and modes on the server

Compose file secrets are bind mounts: the container sees the host owner, group and mode. The api
and migrate containers run as UID/GID 10001, so: directory `deploy:10001` mode 0750, every file
`deploy:10001` mode 0440 (`chown -R deploy:10001 secrets && chmod 0750 secrets && chmod 0440 secrets/*`).
Never 0644/0444: other host users must not read them. `tests/ops/test_compose_first_deploy.sh` (CI) runs
`scripts/ops/deploy.sh` through `deploy/compose.yaml` and its `secrets:` declarations on an empty
data directory with exactly this layout.
