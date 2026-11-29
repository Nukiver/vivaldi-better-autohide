#!/usr/bin/env bash
# Tests install/install.sh against fake Vivaldi folder layouts (Linux and macOS).
# Runs on Linux and macOS (bash 3.2+):   bash test/installer-test.sh
# Uses the same bash it was started with (e.g. /bin/bash 3.2 on macOS).
# As root on Linux it also tests the apt/pacman auto-patch hook.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
INSTALL="$ROOT/install/install.sh"
SH="${BASH:-bash}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
pass=0; fail=0

ok()   { pass=$((pass + 1)); printf '  \342\234\224 %s\n' "$1"; }
bad()  { fail=$((fail + 1)); printf '  \342\234\226 %s\n' "$1"; }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }

ORIGINAL='<!-- Vivaldi window document -->
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <link rel="stylesheet" href="chrome://vivaldi-data/css-mods/css">
</head>
<body>
</body>
</html>'

run_layout() {
  local name="$1" base="$2" rel="$3"
  local dir="$base/$rel"
  echo "$name"
  mkdir -p "$dir"
  printf '%s\n' "$ORIGINAL" > "$dir/window.html"
  cp "$dir/window.html" "$WORK/original.html"

  "$SH" "$INSTALL" --quiet --path "$base"
  "$SH" "$INSTALL" --quiet --path "$base"            # twice: must stay idempotent
  check "files copied"               "[ -f '$dir/smart-autohide.js' ] && [ -f '$dir/smart-autohide.css' ] && [ -f '$dir/smart-autohide.config.js' ]"
  check "exactly two lines added"    "[ \$(grep -c 'smart-autohide -->' '$dir/window.html') -eq 2 ]"
  check "only <script> lines in <body> (Modding Vivaldi guide)" "! grep -q 'smart-autohide.css' '$dir/window.html' && awk '/<body>/{b=NR} /smart-autohide.js\"/{j=NR} END{exit !(j>b)}' '$dir/window.html'"
  check "stylesheet copied next to the script" "[ -f '$dir/smart-autohide.css' ]"
  check "config loads before the mod" "awk '/smart-autohide.config.js/{c=NR} /smart-autohide.js\"/{j=NR} END{exit !(c<j)}' '$dir/window.html'"
  check "backup of the original"    "cmp -s '$dir/window.html.sah-backup' '$WORK/original.html'"
  check "settings page on by default" "grep -q 'settingsPage: true' '$dir/smart-autohide.config.js'"

  # The wrapper must also work from a GitHub ZIP, where the scripts lost their executable bit.
  rm -rf "$WORK/noexec" && cp -R "$ROOT/install" "$WORK/noexec" && chmod -x "$WORK/noexec"/*.sh
  cp -R "$ROOT/src" "$WORK/src" 2>/dev/null || true
  "$SH" "$WORK/noexec/install-without-settings-page.sh" --quiet --path "$base"
  check "--no-settings-page (wrapper, no executable bit)" "grep -q 'settingsPage: false' '$dir/smart-autohide.config.js'"
  check "still two lines"            "[ \$(grep -c 'smart-autohide -->' '$dir/window.html') -eq 2 ]"

  # Upgrade from 0.8.7 or older: their <link> line in <head> is removed.
  awk '{ if (index($0, "</head>")) print "  <link rel=\"stylesheet\" href=\"smart-autohide.css\" /> <!-- smart-autohide -->"; print }' "$dir/window.html" > "$WORK/old.html" && cat "$WORK/old.html" > "$dir/window.html"
  "$SH" "$INSTALL" --quiet --path "$base"
  check "upgrade removes the old <head> line" "! grep -q 'smart-autohide.css' '$dir/window.html' && [ \$(grep -c 'smart-autohide -->' '$dir/window.html') -eq 2 ]"

  "$SH" "$INSTALL" --quiet --uninstall --path "$base"
  check "uninstall restores the original" "cmp -s '$dir/window.html' '$WORK/original.html'"
  check "uninstall removes the files"     "[ ! -e '$dir/smart-autohide.js' ] && [ ! -e '$dir/smart-autohide.config.js' ]"
}

run_layout "Linux (/opt/vivaldi)" "$WORK/opt/vivaldi" "resources/vivaldi"
run_layout "macOS (Vivaldi.app)" "$WORK/Applications/Vivaldi.app" \
  "Contents/Frameworks/Vivaldi Framework.framework/Versions/8.3.4191.47/Resources/vivaldi"

echo "One-line (minified) window.html"
ONE="$WORK/one/opt/vivaldi/resources/vivaldi"
mkdir -p "$ONE" && printf '<html><head><meta charset="utf-8"></head><body><div id="app"></div></body></html>\n' > "$ONE/window.html"
"$SH" "$INSTALL" --quiet --path "$WORK/one/opt/vivaldi"
"$SH" "$INSTALL" --quiet --path "$WORK/one/opt/vivaldi"
check "still two injected lines"         "[ \$(grep -c 'smart-autohide -->' '$ONE/window.html') -eq 2 ]"
check "Vivaldi's own markup survives"    "grep -q '<meta charset' '$ONE/window.html' && grep -q '<div id=\"app\">' '$ONE/window.html' && grep -q '<html><head>' '$ONE/window.html'"
"$SH" "$INSTALL" --quiet --uninstall --path "$WORK/one/opt/vivaldi"
check "uninstall keeps Vivaldi's markup" "grep -q '<div id=\"app\">' '$ONE/window.html' && ! grep -q smart-autohide '$ONE/window.html'"

echo "Errors"
if "$SH" "$INSTALL" --quiet --path "$WORK/nothing-here" 2>/dev/null; then bad "missing Vivaldi must fail"; else ok "missing Vivaldi fails with a message"; fi
check "--help works" "'$SH' '$INSTALL' --help | grep -q 'register-autopatch'"

if [ "$(uname -s)" = Linux ] && [ "$(id -u)" -eq 0 ] && { command -v dpkg >/dev/null 2>&1 || command -v pacman >/dev/null 2>&1; }; then
  echo "Auto-patch hook (Linux, root)"
  mkdir -p "$WORK/opt2/vivaldi/resources/vivaldi" && printf '%s\n' "$ORIGINAL" > "$WORK/opt2/vivaldi/resources/vivaldi/window.html"
  "$SH" "$INSTALL" --quiet --path "$WORK/opt2/vivaldi" --no-settings-page --register-autopatch
  HOOK=""
  for f in /etc/apt/apt.conf.d/99vivaldi-smart-autohide /etc/pacman.d/hooks/vivaldi-smart-autohide.hook; do [ -f "$f" ] && HOOK="$f"; done
  check "hook file created"                  "[ -n '$HOOK' ]"
  check "hook calls this installer quietly"  "grep -q 'install.sh' '$HOOK' && grep -q -- '--quiet' '$HOOK'"
  check "hook keeps the installer options"   "grep -q -- '--no-settings-page' '$HOOK' && grep -q 'opt2/vivaldi' '$HOOK'"
  "$SH" "$INSTALL" --quiet --unregister-autopatch
  check "hook removed again"                 "[ ! -f '$HOOK' ]"
fi

echo
echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
