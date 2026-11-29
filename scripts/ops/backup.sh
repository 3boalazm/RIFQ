#!/usr/bin/env bash
# Logical backup of the masaha DB only (never other apps). Writes <dir>/masaha-<ts>[-<label>].dump + .sha256
# Usage: backup.sh [label]
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
[[ "$PG_MODE" == "direct" ]] || load_env

label="${1:-manual}"
[[ "$label" =~ ^[a-z0-9-]{1,40}$ ]] || die "label must match [a-z0-9-]{1,40}"
dir="${MASAHA_BACKUP_DIR:?MASAHA_BACKUP_DIR not set}"
mkdir -p "$dir"; chmod 700 "$dir"
ts="$(date -u +%Y%m%dT%H%M%SZ)"
out="$dir/masaha-$ts-$label.dump"

log "backup start -> $out"
umask 077
pg_tool pg_dump -d "${POSTGRES_DB:?}" --format=custom --no-owner --no-privileges > "$out.partial"
[[ -s "$out.partial" ]] || die "empty dump"
mv "$out.partial" "$out"
( cd "$dir" && sha256sum "$(basename "$out")" > "$(basename "$out").sha256" )
log "backup ok ($(du -h "$out" | cut -f1))"

days="${BACKUP_RETENTION_DAYS:-14}"
find "$dir" -maxdepth 1 -name 'masaha-*.dump*' -type f -mtime +"$days" -print -delete | sed 's/^/pruned: /' >&2 || true
echo "$out"
