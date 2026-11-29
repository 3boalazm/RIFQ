#!/usr/bin/env bash
# The dotenv guards in both Dockerfiles, exercised for real.
#
# Why this exists: the first version of the guards read
#     find <tree> -name '.env' -o -name '.env.*' -print -quit
# which (a) guarded only the *last* predicate with `-print`, so `-name '.env'` matched nothing, and
# (b) stopped at the first match, so a lone `.env` never reached the check. A build could carry a
# real dotenv file into the image and the guard still passed (review finding 2, round 2).
#
# Rather than re-typing the expression here (where it could drift from the Dockerfiles), this
# script *extracts* it from each Dockerfile and runs it against fixture trees.
#
# Usage: tests/ops/test_dotenv_guard.py|sh — needs `find` only, no Docker.
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

failures=0
log() { printf 'test_dotenv_guard: %s\n' "$*" >&2; }
fail() { log "FAIL: $*"; failures=$((failures + 1)); }

# The guard is the `find` inside the Dockerfile's `if [ -n "$( … )" ]`; take it verbatim.
# shellcheck disable=SC2016  # the pattern is a sed regex, not a shell expansion
guard_of() {
  sed -n 's/^RUN if \[ -n "\$(find \(.*\))" \]; then \\$/\1/p' "$1"
}

check_file() {
  local dockerfile="$1" label="$2" guard tree
  # The predicate list (`\( -name … \) ! -name … -print`), i.e. everything but the search root,
  # which points at a build-tree path that does not exist in this sandbox.
  guard=$(guard_of "$dockerfile" | sed 's|^[^ ]* ||')
  if [ -z "$guard" ]; then
    fail "$label: no dotenv guard found in $dockerfile"
    return
  fi
  log "$label: guard predicates are: $guard"

  # Sanity: it must be grouped, and it must not stop at the first match.
  case "$guard" in
    *'\('*) ;;
    *) fail "$label: filename predicates are not grouped — only the last one would be checked" ;;
  esac
  case "$guard" in
    *'-quit'*) fail "$label: the guard still uses -print -quit, so a single match is missed" ;;
  esac

  tree="$work/$label"
  mkdir -p "$tree/sub/deeper"

  # A clean tree must pass.
  : > "$tree/README.md"
  : > "$tree/sub/package.json"
  : > "$tree/sub/.env.example"
  : > "$tree/sub/deeper/env.example"
  if [ -n "$(eval "find \"$tree\" $guard")" ]; then
    fail "$label: rejected a clean tree (examples are allowed): $(eval "find \"$tree\" $guard")"
  fi

  # Each dotenv shape must be caught, one at a time — including a *bare* `.env`, which is the case
  # that used to slip through, at each depth.
  for name in ".env" ".env.local" ".env.production" "prod.env" "sub/.env" "sub/deeper/.env.local"; do
    local file="$tree/$name"
    mkdir -p "$(dirname "$file")"
    : > "$file"
    if [ -z "$(eval "find \"$tree\" $guard")" ]; then
      fail "$label: did not reject $name"
    fi
    rm -f "$file"
  done
}

check_file "$root/apps/api/Dockerfile" "api"
check_file "$root/apps/web/Dockerfile" "web"

if [ "$failures" -ne 0 ]; then
  log "$failures check(s) failed"
  exit 1
fi
log "PASS: both Dockerfiles reject .env, .env.local, .env.production and *.env, and allow *.example"
