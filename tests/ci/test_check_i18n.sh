#!/usr/bin/env bash
# shellcheck disable=SC2016  # TypeScript template literals written literally
# Regression for scripts/ci/check-i18n.mjs: passes on the repository; fails on a key missing from
# the Arabic catalog, an empty Arabic value, a template key with no Arabic prefix, an English value
# with other placeholders, and a scan that finds no calls — each in a scratch tree, never in place.
# Needs the built catalogs (pnpm --filter @masaha/i18n build).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
fail() { echo "FAIL: $*"; exit 1; }
CHECK="$ROOT/scripts/ci/check-i18n.mjs"
node "$CHECK" "$ROOT" > "$tmp/out" || fail "the repository did not pass: $(cat "$tmp/out")"

# A scratch tree with its own catalog module and both source roots.
mkdir -p "$tmp/cat"
cat > "$tmp/cat/index.mjs" <<'JS'
export const CATALOGS = {
  ar: { "a.ok": "نعم {n}", "a.empty": " ", "b.one": "واحد", "b.two": "اثنان" },
  en: { "a.ok": "yes {n}" },
};
JS
reset() {
  rm -rf "$tmp/w"; mkdir -p "$tmp/w/apps/web/src" "$tmp/w/apps/mobile/src"
  printf '%s\n' 't("b.one");' > "$tmp/w/apps/mobile/src/m.tsx"
}
run() { MASAHA_I18N_CATALOGS="$tmp/cat/index.mjs" node "$CHECK" "$tmp/w" > "$tmp/out" 2>&1; }
src() { reset; printf '%s\n' "$1" > "$tmp/w/apps/web/src/x.tsx"; }

src 't("a.ok", { n: 1 }); ({ one: t("b.one"), two: t("b.two") })[k];'; run || fail "a clean scratch tree failed: $(cat "$tmp/out")"
src 't("a.ok"); t("a.missing");'; run && fail "a missing key passed"; grep -q '"a.missing" is not in the Arabic catalog' "$tmp/out" || fail "wrong message (missing)"
# One member of a family missing while its siblings remain: still caught (keys are literal).
src 't("b.one"); t("b.three");'; run && fail "a missing family member passed"; grep -q '"b.three" is not in the Arabic catalog' "$tmp/out" || fail "wrong message (family)"
# Parsed, not pattern-matched: spacing before "(" is still a call; comments and strings are not.
src 't ("a.missing");'; run && fail "a spaced call passed"; grep -q '"a.missing" is not in the Arabic catalog' "$tmp/out" || fail "wrong message (spaced call)"
src $'t("a.ok");\n// t(key) in a comment\nconst s = "t(other)";\n/* t(`x.${y}`) */'; run || fail "comments or strings were taken for calls: $(cat "$tmp/out")"
src 't("a.empty");'; run && fail "an empty value passed"; grep -q '"a.empty" is empty' "$tmp/out" || fail "wrong message (empty)"
src 't("a.ok"); t(`b.${x}`);'; run && fail "a template key passed"; grep -q "non-literal key" "$tmp/out" || fail "wrong message (template)"
src 't("a.ok"); t(cond ? "b.one" : "b.two");'; run && fail "a computed key passed"; grep -q "non-literal key" "$tmp/out" || fail "wrong message (computed)"
src 't("a.ok");'; rm -rf "$tmp/w/apps/mobile/src"; run && fail "a missing mobile tree passed"; grep -q "apps/mobile/src: cannot be read" "$tmp/out" || fail "wrong message (mobile tree)"
reset; rm -rf "$tmp/w/apps/web/src"; run && fail "a missing web tree passed"; grep -q "apps/web/src: cannot be read" "$tmp/out" || fail "wrong message (web tree)"
src 'const nothing = 1;'; run && fail "a tree with no calls passed"; grep -q "apps/web/src: no t" "$tmp/out" || fail "wrong message (empty scan)"
sed -i 's/yes {n}/yes {count}/' "$tmp/cat/index.mjs"
src 't("a.ok");'; run && fail "an English placeholder mismatch passed"; grep -q 'en: "a.ok" uses {count}' "$tmp/out" || fail "wrong message (placeholders)"
echo "PASS i18n check: repository complete; missing key, spaced call (comments and strings ignored), missing family member, empty value, template and computed keys, missing web or mobile tree, empty scan and placeholder mismatch refused"
