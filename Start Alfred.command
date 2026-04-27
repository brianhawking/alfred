#!/bin/zsh
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export CLAUDE_BIN="/opt/homebrew/bin/claude"
export PORT="8787"
echo "Starting Alfred at http://localhost:${PORT}"
echo "Press Control-C to stop."
/opt/homebrew/bin/node server.js
