#!/usr/bin/env bash
# One command for the demo: checks the ports, then runs scripts/dev.sh (venv + pinned deps, fixtures, migrations,
# idempotent seed, API on :8102, web on :5174). Safe to run again; nothing is reinstalled when already present.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

for port in 8102 5174; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Port $port is already in use. Stop the process using it (lsof -nP -iTCP:$port) and run this again." >&2
    exit 1
  fi
done

cat <<'EOF'
DataNexus demo
  When the two servers are up, open  http://localhost:5174
  Click "Start live demo" for the guided path (about 2 minutes), or sign in with a sample role.
  Press Ctrl-C to stop both servers.
EOF
exec "$ROOT/scripts/dev.sh"
