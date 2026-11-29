#!/bin/sh
# Behavioural test for apps/api/api-entrypoint.sh. No Docker needed:
# the script under test is copied with SECRET_DIR pointed at a temp dir, so the
# /run/secrets rule is exercised without touching the host.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

mkdir -p "$tmp/secrets"
printf 'postgresql://masaha:dev-only-not-secret@db:5432/masaha\n' > "$tmp/secrets/db"
printf 'dev-only-not-secret\n' > "$tmp/secrets/session"
printf 'a secret with spaces & $pecial ! chars\n' > "$tmp/secrets/weird"
: > "$tmp/secrets/empty"

# Test copy: same script, temp secret dir.
sed "s#^SECRET_DIR=.*#SECRET_DIR=\"$tmp/secrets\"#" "$here/api-entrypoint.sh" > "$tmp/entrypoint.sh"
chmod +x "$tmp/entrypoint.sh"

pass=0
fail=0
check() {
  desc=$1
  expected=$2
  actual=$3
  if [ "$expected" = "$actual" ]; then
    pass=$((pass + 1))
    printf 'ok   %s\n' "$desc"
  else
    fail=$((fail + 1))
    printf 'FAIL %s\n     expected [%s] got [%s]\n' "$desc" "$expected" "$actual"
  fi
}

# 1. Allowlisted variables are mapped and the *_FILE variable is removed.
out=$(DATABASE_URL_FILE="$tmp/secrets/db" SESSION_SECRET_FILE="$tmp/secrets/session" \
  "$tmp/entrypoint.sh" sh -c 'printf "%s|%s" "$DATABASE_URL" "${SESSION_SECRET_FILE:-unset}"')
check "maps DATABASE_URL and unsets DATABASE_URL_FILE" \
  "postgresql://masaha:dev-only-not-secret@db:5432/masaha|unset" "$out"

# 1b. The D37/D38 secrets the deployed services reference are allowlisted too.
printf 'dev-only-not-secret-email-code-key\n' > "$tmp/secrets/email_code_key"
printf 'dev-only-not-secret-smtp-password\n' > "$tmp/secrets/smtp_password"
out=$(EMAIL_CODE_KEY_FILE="$tmp/secrets/email_code_key" SMTP_PASSWORD_FILE="$tmp/secrets/smtp_password" \
  "$tmp/entrypoint.sh" sh -c 'printf "%s|%s|%s" "$EMAIL_CODE_KEY" "$SMTP_PASSWORD" "${SMTP_PASSWORD_FILE:-unset}"')
check "maps EMAIL_CODE_KEY and SMTP_PASSWORD" \
  "dev-only-not-secret-email-code-key|dev-only-not-secret-smtp-password|unset" "$out"

# 2. A system/tool variable is never consumed (the reproduced SSL_CERT_FILE bug).
out=$(SSL_CERT_FILE="$tmp/secrets/weird" "$tmp/entrypoint.sh" sh -c 'printf "%s" "$SSL_CERT_FILE"')
check "leaves SSL_CERT_FILE alone" "$tmp/secrets/weird" "$out"

# 3. Special characters survive verbatim (no eval, no word splitting).
out=$(SESSION_SECRET_FILE="$tmp/secrets/weird" "$tmp/entrypoint.sh" sh -c 'printf "%s" "$SESSION_SECRET"')
check "keeps special characters in secrets" 'a secret with spaces & $pecial ! chars' "$out"

# 4. Only the single trailing newline is stripped.
out=$(SESSION_SECRET_FILE="$tmp/secrets/session" "$tmp/entrypoint.sh" sh -c 'printf "%s" "$SESSION_SECRET"')
check "strips the trailing newline" "dev-only-not-secret" "$out"

# 5. A path outside the secret dir is refused.
set +e
err=$(DATABASE_URL_FILE=/etc/passwd "$tmp/entrypoint.sh" true 2>&1 >/dev/null)
rc=$?
set -e
check "refuses a path outside SECRET_DIR" "1" "$rc"
case $err in
  *"must resolve inside"*) check "explains the refusal" "yes" "yes" ;;
  *) check "explains the refusal" "yes" "no ($err)" ;;
esac

# 6. An empty secret file is refused rather than exported as an empty credential.
set +e
DATABASE_URL_FILE="$tmp/secrets/empty" "$tmp/entrypoint.sh" true >/dev/null 2>&1
rc=$?
set -e
check "refuses an empty secret file" "1" "$rc"

# 7. An unreadable secret file is refused.
set +e
chmod 000 "$tmp/secrets/session"
DATABASE_URL_FILE="$tmp/secrets/session" "$tmp/entrypoint.sh" true >/dev/null 2>&1
rc=$?
chmod 644 "$tmp/secrets/session"
set -e
check "refuses an unreadable secret file" "1" "$rc"

# 8. No DATABASE_URL at all is refused (except for an interactive shell).
set +e
"$tmp/entrypoint.sh" true >/dev/null 2>&1
rc=$?
set -e
check "refuses to start without DATABASE_URL" "1" "$rc"
out=$("$tmp/entrypoint.sh" sh -c 'printf started')
check "still allows sh for debugging" "started" "$out"

# 6. Traversal never escapes, and never becomes a way to probe the filesystem: the resolved path is
# canonicalised, so `../../etc/passwd` is refused exactly like `/etc/passwd` — and a traversal that
# targets something that does not exist is refused before anything is opened. (review finding 3)
for probe in "$tmp/secrets/../../etc/passwd" "$tmp/secrets/../secrets/../secrets/../../etc/hosts"; do
  set +e
  err=$(DATABASE_URL_FILE="$probe" "$tmp/entrypoint.sh" true 2>&1 >/dev/null)
  rc=$?
  set -e
  check "refuses traversal ($probe)" "1" "$rc"
  case $err in
    *"must resolve inside"*|*"cannot resolve"*) check "explains the traversal refusal" "yes" "yes" ;;
    *) check "explains the traversal refusal" "yes" "no ($err)" ;;
  esac
done

# 7. `/run/secrets/../secrets/x` normalises to an inside path and is accepted.
out=$(DATABASE_URL_FILE="$tmp/secrets/../secrets/db" "$tmp/entrypoint.sh" sh -c 'printf "%s" "$DATABASE_URL"')
check "accepts a path that normalises to inside SECRET_DIR" \
  "postgresql://masaha:dev-only-not-secret@db:5432/masaha" "$out"

# 8. A symlink inside the mount that points outside it is refused.
ln -s /etc/passwd "$tmp/secrets/escape"
set +e
err=$(DATABASE_URL_FILE="$tmp/secrets/escape" "$tmp/entrypoint.sh" true 2>&1 >/dev/null)
rc=$?
set -e
check "refuses a symlink resolving outside SECRET_DIR" "1" "$rc"
case $err in
  *"must resolve inside"*) check "explains the symlink refusal" "yes" "yes" ;;
  *) check "explains the symlink refusal" "yes" "no ($err)" ;;
esac

# 9. A symlink that stays inside the mount is fine (Docker secrets are often mounted that way).
ln -s "$tmp/secrets/db" "$tmp/secrets/inside-link"
out=$(DATABASE_URL_FILE="$tmp/secrets/inside-link" "$tmp/entrypoint.sh" sh -c 'printf "%s" "$DATABASE_URL"')
check "accepts a symlink resolving inside SECRET_DIR" \
  "postgresql://masaha:dev-only-not-secret@db:5432/masaha" "$out"

# 10. A directory and a FIFO are not secrets, whatever their path.
mkdir -p "$tmp/secrets/adir"
set +e
err=$(DATABASE_URL_FILE="$tmp/secrets/adir" "$tmp/entrypoint.sh" true 2>&1 >/dev/null)
rc=$?
set -e
check "refuses a directory" "1" "$rc"

mkfifo "$tmp/secrets/fifo" 2>/dev/null || true
if [ -p "$tmp/secrets/fifo" ]; then
  set +e
  (DATABASE_URL_FILE="$tmp/secrets/fifo" "$tmp/entrypoint.sh" true >/dev/null 2>&1 &) 
  sleep 0.2
  # A FIFO blocks on read; the entrypoint must refuse before opening it.
  err=$(DATABASE_URL_FILE="$tmp/secrets/fifo" timeout 2 "$tmp/entrypoint.sh" true 2>&1 >/dev/null)
  rc=$?
  set -e
  check "refuses a FIFO instead of blocking on it" "1" "$rc"
fi

# --- 11. the migrate service's exact command is reachable in the deploy tree ----------------------
# The release-path test builds the image and runs `node node_modules/prisma/build/index.js migrate
# deploy` inside it, and that failed in CI while every other job passed: the CLI had been copied
# into the image by hand, so its dependency closure was incomplete and it died on the first
# `require`. A production install has to contain the CLI *and* the modules it needs.
deploy_tree="${DEPLOY_TREE:-}"
if [ -n "$deploy_tree" ]; then
  if [ ! -f "$deploy_tree/node_modules/prisma/build/index.js" ]; then
    fail=$((fail + 1))
    printf 'FAIL the deploy tree has no prisma CLI (%s)\n' "$deploy_tree"
  fi
  # Ask Node, not the filesystem: pnpm's deploy tree keeps the closure in its virtual store, so a
  # `node_modules/effect` check would fail on a healthy tree. Resolve from the CLI's *real* path —
  # that is the stack the migrate service runs with.
  for module in @prisma/config effect fast-check; do
    if ! node -e "
      const cli = require.resolve('prisma/build/index.js', { paths: ['$deploy_tree'] });
      require.resolve('$module', { paths: [cli] });
    " >/dev/null 2>&1; then
      fail=$((fail + 1))
      printf "FAIL prisma's dependency '%s' does not resolve in the deploy tree\n" "$module"
    fi
  done
  if [ "$fail" -eq 0 ]; then
    pass=$((pass + 1))
    printf 'ok   the production deploy tree ships the prisma CLI with its dependency closure\n'
  fi
else
  printf 'skip deploy-tree closure check (set DEPLOY_TREE to a `pnpm deploy --prod` output)\n'
fi

printf '%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
