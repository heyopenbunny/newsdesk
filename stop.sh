#!/usr/bin/env bash
cd "$(dirname "$(readlink -f "$0")")"
. scripts/env.sh
for p in "$NEWSDESK_DATA/server.pid" "$NEWSDESK_DATA/ingest.pid"; do [ -f "$p" ] && kill "$(cat "$p")" 2>/dev/null; rm -f "$p"; done
"$PGBIN/pg_ctl" -D "$NEWSDESK_DATA/pg" stop -m fast
