#!/usr/bin/env bash
# The local gate's web e2e tests only its own build (scripts/ci/web-e2e.sh), with a stand-in
# server (serves /healthz with its APP_VERSION on E2E_PORT, after a "build" delay) and a stand-in
# npx that records what Playwright would get:
#  1. normal run: Playwright gets this run's server URL (an inherited E2E_BASE_URL is replaced)
#     and E2E_LOCAL_BUILD=1; the server is stopped afterwards;
#  2. another server is already healthy on the port → refused, Playwright never runs;
#  3. another server becomes healthy on the port WHILE this run is still building → refused;
#  4. the server exits before it is ready (port taken, build failed) → refused.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
fail() { echo "FAIL: $*"; exit 1; }
W="$(mktemp -d)"; PIDS=()
trap 'for p in "${PIDS[@]:-}"; do [[ -n "$p" ]] && kill "$p" 2>/dev/null; done; rm -rf "$W"' EXIT
mkdir -p "$W/bin"
cat > "$W/bin/npx" <<SH
#!/usr/bin/env bash
{ echo "args=\$*"; echo "url=\${E2E_BASE_URL-<unset>}"; echo "local=\${E2E_LOCAL_BUILD-<unset>}"; } > "$W/seen"
SH
chmod +x "$W/bin/npx"
# Stand-in server: "builds" for BUILD_S seconds, then serves /healthz {version: APP_VERSION}.
cat > "$W/server.js" <<'JS'
const http = require("http");
setTimeout(() => {
  http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ status: "ok", version: process.env.APP_VERSION }));
  }).listen(Number(process.env.E2E_PORT), "127.0.0.1");
}, Number(process.env.BUILD_S ?? 0) * 1000);
JS
# Another run's server on a given port, healthy after DELAY_S seconds.
foreign() {
  node -e 'setTimeout(() => require("http").createServer((q, r) => r.end(JSON.stringify({status:"ok",version:"e2e-run-other"}))).listen(Number(process.argv[1]), "127.0.0.1"), Number(process.argv[2]) * 1000)' "$1" "$2" &
  PIDS+=($!)
}
free_port() { node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close();});'; }
wrap() { PATH="$W/bin:$PATH" WEB_E2E_SERVER="node $W/server.js" WEB_E2E_TIMEOUT=20 "$ROOT/scripts/ci/web-e2e.sh" "$@"; }

# 1. Normal run.
p="$(free_port)"; rm -f "$W/seen"
E2E_BASE_URL=http://127.0.0.1:9/elsewhere WEB_E2E_PORT="$p" BUILD_S=1 wrap some.config.ts --project=x 2> "$W/log" \
  || { cat "$W/log"; fail "a normal run failed"; }
grep -qx "url=http://127.0.0.1:$p" "$W/seen" || { cat "$W/seen"; fail "Playwright was not pointed at this run's server"; }
grep -qx "local=1" "$W/seen" || fail "E2E_LOCAL_BUILD not set"
grep -qx "args=playwright test -c some.config.ts --project=x" "$W/seen" || { cat "$W/seen"; fail "wrong Playwright invocation"; }
sleep 0.5; curl -fsS --max-time 1 "http://127.0.0.1:$p/healthz" >/dev/null 2>&1 && fail "the server was left running"

# 2. Another server already healthy on the port (ours cannot bind and exits, or is never asked).
p="$(free_port)"; rm -f "$W/seen"; foreign "$p" 0; sleep 0.5
if WEB_E2E_PORT="$p" BUILD_S=2 wrap c.ts 2> "$W/log"; then fail "ran against another server already on the port"; fi
grep -q "answered by another server" "$W/log" || { cat "$W/log"; fail "wrong refusal (already there)"; }
[[ ! -e "$W/seen" ]] || fail "Playwright ran (already there)"

# 3. Another server becomes healthy while this run is still building.
p="$(free_port)"; rm -f "$W/seen"; foreign "$p" 1
if WEB_E2E_PORT="$p" BUILD_S=4 wrap c.ts 2> "$W/log"; then fail "ran against a server that appeared during the build"; fi
grep -q "answered by another server" "$W/log" || { cat "$W/log"; fail "wrong refusal (during build)"; }
[[ ! -e "$W/seen" ]] || fail "Playwright ran (during build)"

# 4. The server exits before it is ready.
p="$(free_port)"; rm -f "$W/seen"
if PATH="$W/bin:$PATH" WEB_E2E_SERVER="false" WEB_E2E_PORT="$p" WEB_E2E_TIMEOUT=10 "$ROOT/scripts/ci/web-e2e.sh" c.ts 2> "$W/log"; then fail "ran although the server exited"; fi
grep -q "server exited before it was ready" "$W/log" || { cat "$W/log"; fail "wrong refusal (exited)"; }
[[ ! -e "$W/seen" ]] || fail "Playwright ran (exited)"
echo "PASS web e2e isolation: Playwright only ever tests this run's own server (run-id readiness on a private port); a server already there, one appearing during the build, or ours exiting are refused"
