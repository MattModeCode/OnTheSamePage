#!/usr/bin/env bash
# Builds the app and installs it as /Applications/OnTheSamePage.app. Quits a running copy first.
#   scripts/install-app.sh [--no-build]
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "${1:-}" == "--no-build" ]] || npm run --silent package
built="release/OnTheSamePage-darwin-$(uname -m | sed s/x86_64/x64/)/OnTheSamePage.app"
[[ -d "${built}" ]] || { echo "Nothing built at ${built}" >&2; exit 1; }
if pgrep -x "OnTheSamePage" >/dev/null; then
  osascript -e 'tell application "OnTheSamePage" to quit' >/dev/null 2>&1 || true
fi

if pgrep -x "OnTheSamePage" >/dev/null; then
  osascript -e 'tell application "OnTheSamePage" to quit' >/dev/null 2>&1 || true
  for _ in $(seq 1 20); do pgrep -x "OnTheSamePage" >/dev/null || break; sleep 0.5; done
fi
rm -rf "/Applications/OnTheSamePage.app"
ditto "${built}" "/Applications/OnTheSamePage.app"
echo "Installed /Applications/OnTheSamePage.app"
