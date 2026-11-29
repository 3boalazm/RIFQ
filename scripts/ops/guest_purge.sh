#!/usr/bin/env bash
# D39: delete unregistered guest data 30 days after the guest session started (apps/api/src/cli/guest-purge.ts).
# Runs the API image once with the same secrets as the api service; idempotent, and a concurrent
# run is a no-op (advisory lock). Schedule it daily on the server with a cron entry or systemd
# timer — installing the schedule is a server action that waits for the owner's approval.
# Usage: guest_purge.sh
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
load_env

log "guest purge start"
dc run --rm --no-deps -T api node dist/cli/guest-purge.js
log "guest purge done"
