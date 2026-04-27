#!/bin/zsh
set -u

cd "$(dirname "$0")" || exit 78

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export CLAUDE_BIN="/opt/homebrew/bin/claude"
export PORT="8787"

while true; do
  /opt/homebrew/bin/node server.js
  code="$?"
  printf '[%s] Alfred server exited with code %s; restarting in 2s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$code" >&2
  sleep 2
done
