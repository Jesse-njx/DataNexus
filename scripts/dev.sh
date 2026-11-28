#!/usr/bin/env bash
# One command, no Docker: venv + deps, fixtures, migrations, idempotent seed, API on :8102, web on :5174.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
API="$ROOT/services/api"
WEB="$ROOT/apps/web"
PY="${PYTHON:-}"
if [ -z "$PY" ]; then
  for c in python3.11 python3.12 python3; do command -v "$c" >/dev/null 2>&1 && PY="$c" && break; done
fi

if [ ! -x "$API/.venv/bin/python" ]; then
  echo "› creating Python venv with $PY"
  "$PY" -m venv "$API/.venv"
  "$API/.venv/bin/pip" install -q --upgrade pip
fi
"$API/.venv/bin/pip" install -q -r "$API/requirements.txt"

if [ ! -f "$ROOT/fixtures/demo/northbridge-F-300-inspection-scan.pdf" ]; then
  echo "› generating synthetic demo fixtures"
  "$API/.venv/bin/python" "$ROOT/fixtures/generate_demo.py"
fi

[ -f "$ROOT/.env" ] || { echo "› no .env found: AI features run in rule-based fallback mode (copy .env.example to enable)"; }

mkdir -p "$API/var"
echo "› migrating database"
(cd "$API" && .venv/bin/alembic upgrade head)
echo "› seeding demo workspace (idempotent)"
(cd "$API" && .venv/bin/python -c "from app.db import SessionLocal; from app.services.seed import seed; db=SessionLocal(); seed(db); db.close()")

if [ ! -d "$WEB/node_modules" ]; then
  echo "› installing web dependencies"
  (cd "$WEB" && (command -v pnpm >/dev/null && pnpm install --frozen-lockfile || npm install))
fi

cleanup() { kill 0 2>/dev/null || true; }
trap cleanup EXIT INT TERM

echo "› API  http://127.0.0.1:8102  (docs: http://127.0.0.1:8102/api/docs)"
(cd "$API" && exec .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8102) &
echo "› Web  http://localhost:5174"
(cd "$WEB" && exec npx vite --port 5174 --strictPort) &
wait
