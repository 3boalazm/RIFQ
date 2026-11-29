#!/usr/bin/env bash
# run_participant_e2e.sh refuses to run when its API or web port is already taken (a server left
# over from an earlier run would answer in place of this run's stack), before building anything;
# and it starts its servers with `exec`, so the PIDs it kills on exit are the servers themselves.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
fail() { echo "FAIL: $*"; exit 1; }
port="$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close();});')"
node -e 'require("net").createServer().listen(Number(process.argv[1]), "127.0.0.1"); setTimeout(() => {}, 60000);' "$port" &
holder=$!; trap 'kill $holder 2>/dev/null || true' EXIT
for _ in $(seq 1 50); do (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null && break; sleep 0.1; done
for which in API_PORT WEB_PORT; do
  start=$SECONDS
  if env DATABASE_URL=postgresql://unused.invalid/none "$which=$port" timeout 30 "$ROOT/scripts/ops/run_participant_e2e.sh" 2> "/tmp/ports.$$.log"; then fail "ran with $which taken"; fi
  grep -q "port $port is already in use" "/tmp/ports.$$.log" || { cat "/tmp/ports.$$.log"; fail "no port refusal for $which"; }
  grep -q "building packages" "/tmp/ports.$$.log" && fail "built before refusing ($which)"
  (( SECONDS - start < 10 )) || fail "the refusal was not immediate ($which)"
done
rm -f "/tmp/ports.$$.log"
# The launch lines, taken from the runner and run with a stand-in `node`: the PID the runner
# records must be the server process itself (it is what cleanup kills), and the line must start.
R="$ROOT/scripts/ops/run_participant_e2e.sh"
api_launch="$(awk '/^\(cd apps\/api && /{f=1} f{print} f&&/\) &$/{exit}' "$R")"
web_launch="$(awk '/^  \(cd apps\/web && NEXT_PUBLIC_API_MODE=api NEXT_PUBLIC_PARTICIPANT_SURFACE=on NEXT_DIST_DIR=.next-participants \\$/{f=1} f{print} f&&/\) &$/{exit}' "$R")"
[[ -n "$api_launch" && -n "$web_launch" ]] || fail "launch lines not found in the runner"
W="$(mktemp -d)"; mkdir -p "$W/bin" "$W/apps/api" "$W/apps/web"
# shellcheck disable=SC2016  # expanded by the stand-in at run time
printf '#!/usr/bin/env bash\necho $$ > "%s/pid.$(basename "$PWD")"; sleep 30\n' "$W" > "$W/bin/node"; chmod +x "$W/bin/node"
for launch in "$api_launch" "$web_launch"; do
  (cd "$W" && PATH="$W/bin:$PATH" API_LOG=/dev/null API_PORT=1 WEB_PORT=1 E2E_FIELD_KEY=x bash -c "$launch"' echo $! > '"$W"'/bg; wait') &
  for _ in $(seq 1 50); do [[ -s "$W/bg" && -n "$(ls "$W"/pid.* 2>/dev/null)" ]] && break; sleep 0.1; done
  bg="$(cat "$W/bg")"; srv="$(cat "$W"/pid.*)"
  [[ "$bg" == "$srv" ]] || { kill "$srv" "$bg" 2>/dev/null; fail "the recorded PID ($bg) is not the server's ($srv): cleanup would leave it running"; }
  kill "$srv" 2>/dev/null || true; rm -f "$W/bg" "$W"/pid.*
done
rm -rf "$W"
echo "PASS participant e2e runner: taken ports refused before building; servers exec'd so cleanup stops them"
