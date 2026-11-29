-- Idempotent role bootstrap for the masaha database (GPT review of PR #29).
-- Run by scripts/ops/db_roles.sh as the container's bootstrap superuser (POSTGRES_USER), with the
-- passwords supplied by psql variables set on STDIN (never on a command line):
--   :migrator_pw  → masaha_migrator: owns the schemas and runs `prisma migrate deploy` (DDL).
--   :runtime_pw   → masaha_runtime: the API, the seed and the CLIs; DML only, no DDL.
-- Safe to run before AND after migrations, on every deploy.
\set ON_ERROR_STOP on

SELECT format('CREATE ROLE masaha_migrator LOGIN PASSWORD %L', :'migrator_pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'masaha_migrator') \gexec
SELECT format('CREATE ROLE masaha_runtime LOGIN PASSWORD %L', :'runtime_pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'masaha_runtime') \gexec
-- Rotate to the current secret files on every run.
SELECT format('ALTER ROLE masaha_migrator WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L', :'migrator_pw') \gexec
SELECT format('ALTER ROLE masaha_runtime WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L', :'runtime_pw') \gexec

-- The database: both may connect; only the migrator may create schemas.
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database()) \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO masaha_migrator, masaha_runtime', current_database()) \gexec
SELECT format('GRANT CREATE ON DATABASE %I TO masaha_migrator', current_database()) \gexec

-- public holds _prisma_migrations: owned by the migrator, nobody else creates there.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO masaha_migrator;

-- Whatever the migrator creates later: the runtime may use the schemas and do DML, nothing more.
ALTER DEFAULT PRIVILEGES FOR ROLE masaha_migrator GRANT USAGE ON SCHEMAS TO masaha_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE masaha_migrator
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO masaha_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE masaha_migrator GRANT USAGE, SELECT ON SEQUENCES TO masaha_runtime;

-- Objects that already exist (an existing database, or the second run after migrate).
SELECT format('GRANT USAGE ON SCHEMA %I TO masaha_runtime', n.nspname)
FROM pg_namespace n WHERE n.nspname IN ('public', 'identity', 'clinical') \gexec
SELECT format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO masaha_runtime', n.nspname)
FROM pg_namespace n WHERE n.nspname IN ('identity', 'clinical') \gexec
SELECT format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %I TO masaha_runtime', n.nspname)
FROM pg_namespace n WHERE n.nspname IN ('identity', 'clinical') \gexec
-- The runtime may READ Prisma's migration ledger (readiness checks the applied migrations) but
-- never write it.
SELECT 'REVOKE ALL ON TABLE public._prisma_migrations FROM masaha_runtime'
WHERE to_regclass('public._prisma_migrations') IS NOT NULL \gexec
SELECT 'GRANT SELECT ON TABLE public._prisma_migrations TO masaha_runtime'
WHERE to_regclass('public._prisma_migrations') IS NOT NULL \gexec
