#!/usr/bin/env bash
# ARENA-012b: the security headers on the BUILT web image, one check per header, and a fresh CSP
# nonce per request that the rendered scripts carry. Runs the image's own ENTRYPOINT/CMD on an
# isolated network and reads it from inside that network (no published port).
# Usage: tests/ops/test_web_image_headers.sh <web-image>   (needs Docker; scripts/ci/docker-checks.sh)
set -euo pipefail
IMAGE="${1:?usage: test_web_image_headers.sh <web-image>}"
ID="masaha-webheaders-$$"
NET="$ID-net"
WEB="$ID-web"
log() { printf 'test_web_image_headers: %s\n' "$*" >&2; }
cleanup() { docker rm -f "$WEB" >/dev/null 2>&1 || true; docker network rm "$NET" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker network create --internal "$NET" >/dev/null
docker run -d --name "$WEB" --network "$NET" "$IMAGE" >/dev/null
# A probe container on the same network, using the image's own Node (no extra image, no registry).
probe() {
  docker run --rm --network "$NET" --entrypoint node "$IMAGE" -e '
    const [url] = process.argv.slice(1);
    fetch(url).then(async (r) => {
      const h = Object.fromEntries(r.headers.entries());
      process.stdout.write(JSON.stringify({ status: r.status, headers: h, body: await r.text() }));
    }).catch((e) => { console.error(String(e)); process.exit(1); });
  ' "http://$WEB:3000$1"
}
for _ in $(seq 1 60); do probe /healthz >/dev/null 2>&1 && break; sleep 1; done
first="$(probe /login)"; second="$(probe /login)"
python3 -I - "$first" "$second" <<'PY'
import json, re, sys
a, b = (json.loads(x) for x in sys.argv[1:3])
fails = []
def check(cond, what):
    if not cond: fails.append(what)
for r in (a, b):
    h = r["headers"]
    check(r["status"] == 200, "status 200")
    check(h.get("x-content-type-options") == "nosniff", "X-Content-Type-Options")
    check(h.get("referrer-policy") == "no-referrer", "Referrer-Policy")
    check(h.get("x-frame-options") == "DENY", "X-Frame-Options")
    check(h.get("cross-origin-opener-policy") == "same-origin", "Cross-Origin-Opener-Policy")
    check(h.get("cross-origin-resource-policy") == "same-origin", "Cross-Origin-Resource-Policy")
    check("camera=()" in h.get("permissions-policy", ""), "Permissions-Policy")
    check("strict-transport-security" not in h, "no HSTS (the proxy sets it)")
    check("x-powered-by" not in h, "no X-Powered-By")
    csp = h.get("content-security-policy", "")
    check("frame-ancestors 'none'" in csp, "CSP frame-ancestors")
    check("connect-src 'self'" in csp, "CSP connect-src")
    check("style-src-attr 'none'" in csp, "CSP style-src-attr")
    check("'unsafe-inline'" not in csp.split("script-src")[1].split(";")[0] if "script-src" in csp else False, "CSP script-src without unsafe-inline")
    check("'unsafe-eval'" not in csp, "CSP without unsafe-eval")
na = re.search(r"'nonce-([^']+)'", a["headers"].get("content-security-policy", ""))
nb = re.search(r"'nonce-([^']+)'", b["headers"].get("content-security-policy", ""))
check(bool(na and nb) and na.group(1) != nb.group(1), "a fresh nonce per request")
check(bool(na) and f'nonce="{na.group(1)}"' in a["body"], "rendered scripts carry the nonce")
if fails:
    print("FAIL: " + "; ".join(fails)); sys.exit(1)
print("ok: every security header on the built web image, fresh nonce per request")
PY
