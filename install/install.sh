#!/usr/bin/env bash
# Better Auto-Hide for Vivaldi – installer for Linux and macOS
#
#   bash install.sh                        install / update
#   bash install.sh --no-settings-page     don't add the section to Vivaldi's settings page
#                                          (settings: right-click any screen edge)
#   bash install.sh --path DIR             look for Vivaldi below DIR (unusual install location)
#   bash install.sh --register-autopatch   re-apply automatically after every Vivaldi update
#   bash install.sh --unregister-autopatch remove that again
#   bash install.sh --uninstall            remove the mod (combine with --unregister-autopatch)
#   bash install.sh --quiet                only print errors (used by the auto-patch hooks)
#
# Linux:  Vivaldi lives in /opt/vivaldi (deb, rpm, AUR) → run with sudo.
# macOS:  your terminal needs "App Management" permission:
#         System Settings › Privacy & Security › App Management.
# Flatpak and Snap installs are read-only and cannot be patched.
#
# Works with the bash 3.2 that ships with macOS.
set -euo pipefail

MARKER='<!-- smart-autohide -->'
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SELF="$HERE/$(basename "${BASH_SOURCE[0]}")"
SRC="$(cd "$HERE/../src" && pwd)"
FILES="smart-autohide.js smart-autohide.css"
CFG=smart-autohide.config.js
CSS_LINE="  <link rel=\"stylesheet\" href=\"smart-autohide.css\" /> $MARKER"
CFG_LINE="  <script src=\"smart-autohide.config.js\"></script> $MARKER"
JS_LINE="  <script src=\"smart-autohide.js\"></script> $MARKER"
OS="$(uname -s)"

uninstall=0
quiet=0
settings_page=true
custom=""
register=0
unregister=0

usage() { sed -n '2,17p' "$SELF" | sed 's/^# \{0,1\}//'; }
say()   { if [ "$quiet" -eq 0 ]; then printf '%s\n' "$*"; fi; }
warn()  { printf '%s\n' "$*" >&2; }

while [ $# -gt 0 ]; do
  case "$1" in
    --uninstall) uninstall=1 ;;
    --no-settings-page) settings_page=false ;;
    --path) custom="${2:?--path needs a folder}"; shift ;;
    --register-autopatch) register=1 ;;
    --unregister-autopatch) unregister=1 ;;
    --quiet|-q) quiet=1 ;;
    -h|--help) usage; exit 0 ;;
    *) warn "Unknown option: $1 (see --help)"; exit 1 ;;
  esac
  shift
done

for f in $FILES; do
  [ -f "$SRC/$f" ] || { warn "Missing mod file: $SRC/$f"; exit 1; }
done

# ---------------------------------------------------------------------------
# Find Vivaldi
# ---------------------------------------------------------------------------

candidate_dirs() {
  if [ -n "$custom" ]; then printf '%s\n' "$custom"; return; fi
  if [ "$OS" = Darwin ]; then
    for app in /Applications/Vivaldi*.app "$HOME"/Applications/Vivaldi*.app; do
      [ -d "$app" ] && printf '%s\n' "$app"
    done
  else
    for d in /opt/vivaldi /opt/vivaldi-snapshot /opt/vivaldi-beta /usr/lib/vivaldi /usr/lib64/vivaldi /usr/share/vivaldi; do
      [ -d "$d" ] && printf '%s\n' "$d"
    done
    # Wherever the "vivaldi" command really points to (other distributions, custom installs).
    for cmd in vivaldi vivaldi-stable vivaldi-snapshot; do
      p="$(command -v "$cmd" 2>/dev/null || true)"
      [ -n "$p" ] || continue
      real="$(readlink -f "$p" 2>/dev/null || true)"
      [ -n "$real" ] && printf '%s\n' "$(dirname "$real")"
    done
  fi
  return 0
}

targets=()
while IFS= read -r base; do
  [ -d "$base" ] || continue
  while IFS= read -r -d '' f; do targets+=("$f"); done \
    < <(find "$base" -ipath '*resources/vivaldi/window.html' -print0 2>/dev/null)
done < <(candidate_dirs | sort -u)

# ---------------------------------------------------------------------------
# Auto-patch after updates
# ---------------------------------------------------------------------------

hook_args() {
  local a="--quiet"
  [ "$settings_page" = false ] && a="$a --no-settings-page"
  [ -n "$custom" ] && a="$a --path $(printf '%q' "$custom")"
  printf '%s' "$a"
}

APT_HOOK=/etc/apt/apt.conf.d/99vivaldi-smart-autohide
PACMAN_HOOK=/etc/pacman.d/hooks/vivaldi-smart-autohide.hook
DNF_HOOK=/etc/dnf/plugins/post-transaction-actions.d/vivaldi-smart-autohide.action
MAC_LABEL=io.github.vivaldi-smart-autohide
MAC_AGENT="$HOME/Library/LaunchAgents/$MAC_LABEL.plist"

need_root() {
  if [ "$(id -u)" -ne 0 ]; then
    warn "This needs root: run it again with sudo."
    exit 1
  fi
}

xml_escape() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

register_autopatch() {
  local cmd
  cmd="/bin/bash $(printf '%q' "$SELF") $(hook_args)"
  if [ "$OS" = Darwin ]; then
    # A LaunchAgent that runs this script whenever Vivaldi's framework folder changes (= update).
    local app="${custom:-/Applications/Vivaldi.app}"
    local watch="$app/Contents/Frameworks/Vivaldi Framework.framework/Versions"
    mkdir -p "$HOME/Library/LaunchAgents"
    {
      printf '%s\n' '<?xml version="1.0" encoding="UTF-8"?>'
      printf '%s\n' '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">'
      printf '%s\n' '<plist version="1.0"><dict>'
      printf '  <key>Label</key><string>%s</string>\n' "$MAC_LABEL"
      printf '%s\n' '  <key>ProgramArguments</key><array>'
      printf '    <string>/bin/bash</string><string>%s</string><string>--quiet</string>\n' "$(xml_escape "$SELF")"
      [ "$settings_page" = false ] && printf '    <string>--no-settings-page</string>\n'
      [ -n "$custom" ] && printf '    <string>--path</string><string>%s</string>\n' "$(xml_escape "$custom")"
      printf '%s\n' '  </array>'
      printf '  <key>WatchPaths</key><array><string>%s</string></array>\n' "$(xml_escape "$watch")"
      printf '%s\n' '  <key>RunAtLoad</key><true/>'
      printf '%s\n' '</dict></plist>'
    } > "$MAC_AGENT"
    launchctl bootout "gui/$(id -u)/$MAC_LABEL" >/dev/null 2>&1 || true
    launchctl bootstrap "gui/$(id -u)" "$MAC_AGENT" 2>/dev/null || launchctl load -w "$MAC_AGENT"
    say "Auto-patch registered: $MAC_AGENT"
    say "If it doesn't work after an update, also allow /bin/bash under App Management."
    return
  fi
  need_root
  if command -v dpkg >/dev/null 2>&1 && [ -d /etc/apt/apt.conf.d ]; then
    printf '// Better Auto-Hide for Vivaldi: re-apply after package updates (created by install.sh)\n' > "$APT_HOOK"
    printf 'DPkg::Post-Invoke { "if [ -f %s ]; then %s || true; fi"; };\n' "$(printf '%q' "$SELF")" "$cmd" >> "$APT_HOOK"
    say "Auto-patch registered (apt): $APT_HOOK"
  elif command -v pacman >/dev/null 2>&1; then
    case "$SELF" in *' '*) warn "Note: pacman hooks don't like spaces in paths – move this folder if the hook fails." ;; esac
    mkdir -p "$(dirname "$PACMAN_HOOK")"
    cat > "$PACMAN_HOOK" <<EOF
# Better Auto-Hide for Vivaldi: re-apply after package updates (created by install.sh)
[Trigger]
Operation = Install
Operation = Upgrade
Type = Package
Target = vivaldi*

[Action]
Description = Re-applying Better Auto-Hide for Vivaldi...
When = PostTransaction
Exec = $cmd
EOF
    say "Auto-patch registered (pacman): $PACMAN_HOOK"
  elif [ -d "$(dirname "$DNF_HOOK")" ]; then
    printf 'vivaldi*:in:%s\n' "$cmd" > "$DNF_HOOK"
    say "Auto-patch registered (dnf post-transaction-actions): $DNF_HOOK"
  else
    warn "No supported package manager hook found (apt, pacman, dnf with the post-transaction-actions plugin)."
    warn "Please run this script again after each Vivaldi update."
    exit 1
  fi
}

unregister_autopatch() {
  if [ "$OS" = Darwin ]; then
    launchctl bootout "gui/$(id -u)/$MAC_LABEL" >/dev/null 2>&1 || launchctl unload "$MAC_AGENT" >/dev/null 2>&1 || true
    rm -f "$MAC_AGENT"
    say "Auto-patch removed."
    return
  fi
  local found=0
  for f in "$APT_HOOK" "$PACMAN_HOOK" "$DNF_HOOK"; do
    if [ -f "$f" ]; then need_root; rm -f "$f"; found=1; say "Removed $f"; fi
  done
  [ $found -eq 1 ] || say "No auto-patch hook found."
}

# ---------------------------------------------------------------------------
# Patch / unpatch
# ---------------------------------------------------------------------------

if [ ${#targets[@]} -eq 0 ]; then
  if [ $register -eq 0 ] && [ $unregister -eq 0 ]; then
    warn "No Vivaldi installation found."
    if command -v flatpak >/dev/null 2>&1 && flatpak info com.vivaldi.Vivaldi >/dev/null 2>&1; then
      warn "Vivaldi is installed as a Flatpak – Flatpak apps are read-only and can't be patched. Use the .deb/.rpm version."
    elif [ -d /snap/vivaldi ]; then
      warn "Vivaldi is installed as a Snap – Snaps are read-only and can't be patched. Use the .deb/.rpm version."
    else
      warn "Use --path <folder containing Vivaldi> for unusual install locations."
    fi
    exit 1
  fi
fi

failed=0
for wh in ${targets[@]+"${targets[@]}"}; do
  dir="$(dirname "$wh")"
  if [ ! -w "$wh" ] || [ ! -w "$dir" ]; then
    if [ "$OS" = Darwin ]; then
      warn "  $wh: not writable – allow your terminal under System Settings › Privacy & Security › App Management (or use sudo)."
    else
      warn "  $wh: not writable – run with sudo."
    fi
    failed=1
    continue
  fi
  tmp="$(mktemp)"
  grep -vF "$MARKER" "$wh" > "$tmp" || true             # remove an older injection, if any
  if [ $uninstall -eq 1 ]; then
    cat "$tmp" > "$wh"
    for f in $FILES $CFG; do rm -f "$dir/$f"; done
    say "  removed:  $wh"
  else
    [ -f "$wh.sah-backup" ] || cp "$wh" "$wh.sah-backup"
    if ! { for f in $FILES; do cp "$SRC/$f" "$dir/$f"; done; } 2>/dev/null; then
      warn "  $wh: could not copy the mod files (permission?)"
      rm -f "$tmp"; failed=1; continue
    fi
    printf '/* Written by install.sh - installer options for Better Auto-Hide. */\nwindow.SmartAutoHideConfig = { settingsPage: %s };\n' "$settings_page" > "$dir/$CFG"
    # Our lines always go on lines of their own, so removing them later never touches Vivaldi's markup.
    if awk -v css="$CSS_LINE" -v cfg="$CFG_LINE" -v js="$JS_LINE" '
        function inject(tag, add,   p, pre) {
          p = index(tolower($0), tag); pre = substr($0, 1, p - 1)
          if (pre ~ /[^ \t]/) { print pre; print add; $0 = substr($0, p) } else print add
        }
        !h && index(tolower($0), "</head>") { inject("</head>", css); h = 1 }
        !b && index(tolower($0), "</body>") { inject("</body>", cfg "\n" js); b = 1 }
        { print }
        END { if (!h || !b) exit 3 }' "$tmp" > "$tmp.new"; then
      cat "$tmp.new" > "$wh"
      say "  patched:  $wh"
    else
      warn "  $wh: unexpected structure (no </head> or </body>) – skipped. Please open an issue."
      failed=1
    fi
    rm -f "$tmp.new"
  fi
  rm -f "$tmp"
done

[ $register -eq 1 ] && [ $uninstall -eq 0 ] && register_autopatch
[ $unregister -eq 1 ] && unregister_autopatch

if [ $quiet -eq 0 ] && [ ${#targets[@]} -gt 0 ]; then
  if pgrep -x vivaldi-bin >/dev/null 2>&1 || pgrep -x Vivaldi >/dev/null 2>&1; then
    say ""
    say "Vivaldi is running – quit it completely and start it again to apply."
  fi
  if [ $uninstall -eq 0 ]; then
    say ""
    say 'Then: Vivaldi Settings > Appearance > turn OFF "UI Auto-hide".'
    if [ "$settings_page" = false ]; then
      say "Better Auto-Hide settings: right-click any screen edge."
    else
      say "The Better Auto-Hide settings appear right below it (or right-click any screen edge)."
    fi
    if [ "$OS" = Darwin ]; then
      say "macOS: if Vivaldi's built-in updater complains, run --uninstall, update, then install again."
    fi
  fi
fi
exit $failed
