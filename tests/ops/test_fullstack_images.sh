#!/usr/bin/env bash
# Full stack through the BUILT images, the way Compose runs them: Postgres → migrate (from the api
# image) → version:seed → owner:create → api → web (API mode) → AT-01 over HTTP through the web
# container's /api proxy. GPT review of PR #9, finding 1: "verify invite → consent → comment
# through the built web image against NestJS".
#
# Everything is on one --internal Docker network: no host port is published and nothing can reach
# the internet. Secrets are files mounted at /run/secrets, as in deploy/compose.yaml. All values
# are throwaway CI values.
#
# Usage: tests/ops/test_fullstack_images.sh <api-image> <web-image (built with NEXT_PUBLIC_API_MODE=api)>
set -euo pipefail

API_IMAGE="${1:?usage: test_fullstack_images.sh <api-image> <web-image>}"
WEB_IMAGE="${2:?usage: test_fullstack_images.sh <api-image> <web-image>}"
PG_IMAGE="${PG_IMAGE:-postgres:16-alpine}"
ID="masaha-fullstack-$$"
NET="$ID-net"
DB="$ID-db"
API="$ID-api"
WEB="$ID-web"
SECRETS="$(mktemp -d)"
log() { printf 'test_fullstack_images: %s\n' "$*" >&2; }
cleanup() {
  local rc=$?
  if [[ $rc -ne 0 ]]; then
    log "--- api logs ---"; docker logs "$API" 2>&1 | tail -40 >&2 || true
    log "--- web logs ---"; docker logs "$WEB" 2>&1 | tail -40 >&2 || true
  fi
  docker rm -f "$WEB" "$API" "$DB" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  rm -rf "$SECRETS"
  exit $rc
}
trap cleanup EXIT

docker network create --internal "$NET" >/dev/null
docker run -d --name "$DB" --network "$NET" -e POSTGRES_USER=masaha -e POSTGRES_PASSWORD=ci-only-not-secret \
  -e POSTGRES_DB=masaha "$PG_IMAGE" >/dev/null
# The image first runs a temporary server for initdb (pg_isready already answers then) and restarts
# it; wait for the init to finish before trusting pg_isready, or the next psql meets the restart.
for _ in $(seq 1 60); do
  docker logs "$DB" 2>&1 | grep -q "PostgreSQL init process complete" &&
    docker exec "$DB" pg_isready -U masaha -d masaha >/dev/null 2>&1 && break
  sleep 1
done
docker exec "$DB" pg_isready -U masaha -d masaha >/dev/null || { log "FAIL: database did not start"; exit 1; }

# Separate roles exactly as deploy does (deploy/db/roles.sql): the migrator runs DDL, everything
# else connects as the DML-only runtime role. Passwords go to psql on stdin.
ROLES_SQL="$(dirname "$0")/../../deploy/db/roles.sql"
{ printf "\\set migrator_pw 'ci-only-migrator'\n\\set runtime_pw 'ci-only-runtime'\n"; cat "$ROLES_SQL"; } |
  docker exec -i "$DB" psql -q -X -v ON_ERROR_STOP=1 -U masaha -d masaha -f - >/dev/null
printf 'postgresql://masaha_migrator:ci-only-migrator@%s:5432/masaha?schema=public' "$DB" >"$SECRETS/migrator_database_url"
printf 'postgresql://masaha_runtime:ci-only-runtime@%s:5432/masaha?schema=public' "$DB" >"$SECRETS/database_url"
head -c 48 /dev/urandom | base64 | tr -d '\n' >"$SECRETS/session_secret"
head -c 32 /dev/urandom | base64 | tr -d '\n' >"$SECRETS/field_encryption_key"
head -c 32 /dev/urandom | base64 | tr -d '\n' >"$SECRETS/email_code_key"
# The production layout (SERVER-002 C1): the files are NOT world-readable. They belong to the
# deploy user with group 10001 (the api/migrate image user's gid), mode 0440, in a 0750 directory
# of the same group. Bind mounts (Compose file secrets or -v) keep host ownership and modes, so
# this proves UID 10001 reads them and nobody else does.
sudo -n chown -R "$(id -u)":10001 "$SECRETS"
chmod 0440 "$SECRETS"/*
chmod 0750 "$SECRETS"
MOUNTS=(-v "$SECRETS:/run/secrets:ro")
API_ENV=(-e NODE_ENV=production -e PORT=3001 -e APP_VERSION=sha-fullstk -e REVIEW_BUILD=true
  -e PUBLIC_BASE_URL=http://web.invalid
  -e DATABASE_URL_FILE=/run/secrets/database_url
  -e SESSION_SECRET_FILE=/run/secrets/session_secret
  -e FIELD_ENCRYPTION_KEY_FILE=/run/secrets/field_encryption_key
  -e EMAIL_CODE_KEY_FILE=/run/secrets/email_code_key)

log "migrate, seed and owner bootstrap from $API_IMAGE"
docker run --rm --network "$NET" "${MOUNTS[@]}" "${API_ENV[@]}" \
  -e DATABASE_URL_FILE=/run/secrets/migrator_database_url "$API_IMAGE" \
  node node_modules/prisma/build/index.js migrate deploy >/dev/null
# Grants for the objects the migration just created (deploy runs the role script again here too).
{ printf "\\set migrator_pw 'ci-only-migrator'\n\\set runtime_pw 'ci-only-runtime'\n"; cat "$ROLES_SQL"; } |
  docker exec -i "$DB" psql -q -X -v ON_ERROR_STOP=1 -U masaha -d masaha -f - >/dev/null
# The runtime role must not be able to run DDL.
if docker exec -e PGPASSWORD=ci-only-runtime "$DB" psql -X -U masaha_runtime -d masaha -h 127.0.0.1 \
  -c 'CREATE TABLE identity.ddl_probe (id int)' >/dev/null 2>&1; then
  log "FAIL: the runtime role can create tables"; exit 1
fi
seed=$(docker run --rm --network "$NET" "${MOUNTS[@]}" "${API_ENV[@]}" "$API_IMAGE" node dist/cli/version-seed.js)
[[ "$seed" == "assessment seed list: inserted (review)" ]] || { log "FAIL: version seed said '$seed'"; exit 1; }
seed=$(docker run --rm --network "$NET" "${MOUNTS[@]}" "${API_ENV[@]}" "$API_IMAGE" node dist/cli/version-seed.js)
[[ "$seed" == "assessment seed list: unchanged (review)" ]] || { log "FAIL: second seed run said '$seed'"; exit 1; }
OWNER_PASSWORD="ci-only owner passphrase $$"
docker run --rm --network "$NET" "${MOUNTS[@]}" "${API_ENV[@]}" -e OWNER_PASSWORD="$OWNER_PASSWORD" \
  "$API_IMAGE" node dist/cli/owner-create.js --email owner@example.invalid >/dev/null

docker run -d --name "$API" --network "$NET" --network-alias api "${MOUNTS[@]}" "${API_ENV[@]}" "$API_IMAGE" >/dev/null
docker run -d --name "$WEB" --network "$NET" -e NODE_ENV=production -e PORT=3000 \
  -e API_INTERNAL_URL=http://api:3001 -e PUBLIC_BASE_URL=http://web.invalid "$WEB_IMAGE" >/dev/null

# The driver runs from the api image's own Node on the same network; it talks only to the web
# container, so every /api call goes through the web image's proxy route to NestJS.
DRIVER=$(cat <<'JS'
const base = "http://" + process.env.WEB + ":3000";
const fail = (msg) => { console.error("FAIL: " + msg); process.exit(1); };
async function waitFor(url) {
  for (let i = 0; i < 90; i++) {
    try { const r = await fetch(url); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  fail("not ready: " + url);
}
function agent() {
  const jar = new Map();
  return async (method, path, body) => {
    const headers = { "content-type": "application/json" };
    if (jar.size) headers.cookie = [...jar].map(([k, v]) => k + "=" + v).join("; ");
    if (jar.has("masaha_csrf")) headers["x-masaha-csrf"] = jar.get("masaha_csrf");
    const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect: "manual" });
    for (const c of res.headers.getSetCookie()) { const [pair] = c.split(";"); const i = pair.indexOf("="); jar.set(pair.slice(0, i), pair.slice(i + 1)); }
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, body: json };
  };
}
async function acceptConsents(call) {
  const current = await call("GET", "/api/consents/current");
  if (current.status !== 200) fail("consents/current " + current.status);
  for (const c of current.body) {
    const r = await call("POST", "/api/consents", { consentKey: c.consentKey, textVersion: c.textVersion, accepted: true });
    if (r.status >= 300) fail("consent " + c.consentKey + " " + r.status);
  }
}
(async () => {
  await waitFor(base + "/healthz");
  await waitFor(base + "/api/health/ready");
  const html = await (await fetch(base + "/login")).text();
  if (!html.includes('data-api-mode="api"')) fail("web image is not an API-mode build");

  const owner = agent();
  let r = await owner("POST", "/api/auth/login", { email: "owner@example.invalid", password: process.env.OWNER_PASSWORD });
  if (r.status !== 200 && r.status !== 201) fail("owner login " + r.status + " " + JSON.stringify(r.body));
  await acceptConsents(owner);
  r = await owner("POST", "/api/admin/invites", { email: "reviewer@example.invalid", role: "reviewer" });
  if (r.status !== 201) fail("create invite " + r.status + " " + JSON.stringify(r.body));
  const token = String(r.body.inviteUrl).split("/invite/").pop();
  if (!token) fail("no token in inviteUrl");

  const rev = agent();
  r = await rev("POST", "/api/invites/" + token + "/accept", { name: "مراجع", email: "reviewer@example.invalid", password: "correct horse battery staple ci" });
  if (r.status !== 201) fail("accept invite " + r.status + " " + JSON.stringify(r.body));
  await acceptConsents(rev);
  r = await rev("POST", "/api/review/mock-cases/case-1/attempts", {});
  if (r.status !== 201 || r.body.assessmentVersionId !== "assessment-v1") fail("start attempt " + r.status + " " + JSON.stringify(r.body));
  const attemptId = r.body.attemptId;
  r = await rev("GET", "/api/attempts/" + attemptId + "/result");
  if (r.status !== 200 || r.body.pathwayState !== "REFERRAL_ACTIVE" || r.body.plan !== null) fail("result " + r.status + " " + JSON.stringify(r.body).slice(0, 300));
  r = await rev("POST", "/api/review/comments", { attemptId, itemType: "rule", itemKey: "rule:R12", body: "تعليق من اختبار الصور", assessmentVersionId: "assessment-v1" });
  if (r.status !== 400) fail("a client-sent assessmentVersionId must be rejected, got " + r.status);
  r = await rev("POST", "/api/review/comments", { attemptId, itemType: "rule", itemKey: "rule:R12", body: "تعليق من اختبار الصور" });
  if (r.status !== 201 || r.body.assessmentVersionId !== "assessment-v1") fail("comment " + r.status + " " + JSON.stringify(r.body));
  r = await rev("GET", "/api/review/comments");
  if (r.status !== 200 || !JSON.stringify(r.body).includes("rule:R12")) fail("list comments " + r.status);
  r = await rev("POST", "/api/admin/approvals", {});
  if (r.status !== 403) fail("reviewer approve must be 403, got " + r.status);
  console.log("PASS");
})().catch((e) => fail(e.stack || String(e)));
JS
)
out=$(docker run --rm --network "$NET" -e WEB="$WEB" -e OWNER_PASSWORD="$OWNER_PASSWORD" \
  --entrypoint node "$API_IMAGE" -e "$DRIVER" 2>&1) || { log "$out"; exit 1; }
[[ "$out" == *PASS* ]] || { log "$out"; exit 1; }
log "PASS: migrate → seed → owner → invite → consents → attempt → comment, through the built web image to NestJS"
