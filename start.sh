#!/usr/bin/env bash
# Start everything: project Postgres (127.0.0.1:5544), ingest worker (every 10 min), web app (:4600).
set -e
cd "$(dirname "$(readlink -f "$0")")"
. scripts/env.sh
[ -d "$NEWSDESK_DATA/pg" ] || scripts/setup-db.sh
"$PGBIN/pg_ctl" -D "$NEWSDESK_DATA/pg" status >/dev/null 2>&1 || "$PGBIN/pg_ctl" -D "$NEWSDESK_DATA/pg" -l "$NEWSDESK_DATA/pg.log" start >/dev/null
mkdir -p "$NEWSDESK_DATA/logs"
NODE="${NODE:-node}"
running() { [ -f "$1" ] && kill -0 "$(cat "$1")" 2>/dev/null; }
running "$NEWSDESK_DATA/ingest.pid" || { nohup "$NODE" src/ingest.mjs >> "$NEWSDESK_DATA/logs/ingest.log" 2>&1 & echo $! > "$NEWSDESK_DATA/ingest.pid"; }
running "$NEWSDESK_DATA/server.pid" || { nohup "$NODE" src/server.mjs >> "$NEWSDESK_DATA/logs/server.log" 2>&1 & echo $! > "$NEWSDESK_DATA/server.pid"; }
echo "newsdesk: http://127.0.0.1:$PORT  (data and logs in $NEWSDESK_DATA)"
