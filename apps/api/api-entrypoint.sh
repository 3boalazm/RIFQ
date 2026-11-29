#!/bin/sh
# Maps `<NAME>_FILE` secret files into `<NAME>` before starting the process.
# Used by both the api service and the one-shot `migrate` service in deploy/compose.yaml.
#
# Deliberately an allowlist, and deliberately restricted to /run/secrets/*
# EMAIL_CODE_KEY (D37): HMAC for participant verification codes. SMTP_PASSWORD (D38): SMTP relay auth.
# (Docker secrets and Kubernetes secret mounts). A blanket `*_FILE` scan would also consume
# tool and system variables such as SSL_CERT_FILE, NODE_EXTRA_CA_CERTS or PIP_CONFIG_FILE,
# unset them and replace their value with file contents — that breaks TLS and pip.
set -eu

SECRET_ALLOWLIST="DATABASE_URL SESSION_SECRET FIELD_ENCRYPTION_KEY EMAIL_CODE_KEY SMTP_PASSWORD"
SECRET_DIR="/run/secrets"

read_secrets() {
  for var in $SECRET_ALLOWLIST; do
    eval "path=\${${var}_FILE:-}"
    [ -n "${path}" ] || continue

    # A string prefix is not containment (review finding 3): `/run/secrets/../etc/passwd` and a
    # symlink planted inside the mount both start with the right characters. Resolve the path
    # first (readlink -f collapses `..`, `.` and every symlink), then require the canonical result
    # to be a readable *regular* file directly or indirectly inside the mount.
    if ! canonical=$(readlink -f -- "$path" 2>/dev/null) || [ -z "$canonical" ]; then
      echo "entrypoint: cannot resolve ${var}_FILE ($path)" >&2
      exit 1
    fi
    canonical_dir=$(readlink -f -- "$SECRET_DIR" 2>/dev/null || printf '%s' "$SECRET_DIR")
    case "$canonical" in
      "$canonical_dir"/?*) ;;
      *)
        echo "entrypoint: ${var}_FILE must resolve inside ${canonical_dir}/ (got $path -> ${canonical})" >&2
        exit 1
        ;;
    esac
    # `-f` rejects a FIFO, a directory or a device node; `-r` rejects a file we cannot read.
    if [ ! -f "$canonical" ] || [ ! -r "$canonical" ]; then
      echo "entrypoint: ${var}_FILE is not a readable regular file ($path -> $canonical)" >&2
      exit 1
    fi
    if [ ! -s "$canonical" ]; then
      echo "entrypoint: ${var}_FILE is empty ($path -> $canonical)" >&2
      exit 1
    fi
    path=$canonical

    # A secret is one line: read it verbatim, then strip the single trailing newline that
    # Docker secrets and editors append. Never trim anything else from a credential.
    value=$(cat "$path")
    case "$value" in
      *"
") value=${value%"
"} ;;
    esac
    export "${var}=${value}"
    unset "${var}_FILE"
  done
}

read_secrets

# `migrate` (prisma migrate deploy) also needs the database URL; `sh` is allowed for debugging.
if [ -z "${DATABASE_URL:-}" ] && [ "${1:-}" != "sh" ] && [ "${1:-}" != "-sh" ]; then
  echo "entrypoint: DATABASE_URL is not set (provide DATABASE_URL_FILE under ${SECRET_DIR}/)" >&2
  exit 1
fi

exec "$@"
