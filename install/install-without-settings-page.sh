#!/usr/bin/env bash
# Smart Auto-Hide for Vivaldi - install WITHOUT the section in Vivaldi's settings page.
# The settings are then opened by right-clicking any screen edge. (EXPERIMENTAL, see install.sh)
exec "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/install.sh" --no-settings-page "$@"
