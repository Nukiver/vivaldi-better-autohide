#!/usr/bin/env bash
# Better Auto-Hide for Vivaldi - install WITHOUT the section in Vivaldi's settings page.
# The settings are then opened by right-clicking any screen edge. (EXPERIMENTAL, see install.sh)
# Runs install.sh through bash, so it works even without the executable bit
# (e.g. downloaded as a ZIP from GitHub).
exec bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/install.sh" --no-settings-page "$@"
