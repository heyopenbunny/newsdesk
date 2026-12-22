#!/usr/bin/env bash
# One-time: create a private Postgres cluster ($NEWSDESK_DATA/pg, port 5544, localhost only) with pgvector.
# Needs PostgreSQL 16 server binaries and the pgvector extension installed
# (Debian/Ubuntu: apt install postgresql-16 postgresql-16-pgvector).
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/.."
. scripts/env.sh
[ -x "${PGBIN:-}/initdb" ] || { echo "PostgreSQL with pgvector not found. Install e.g. postgresql-16 postgresql-16-pgvector, or set PGBIN." >&2; exit 1; }
[ -d "$NEWSDESK_DATA/pg" ] && { echo "$NEWSDESK_DATA/pg already exists"; exit 0; }
mkdir -p "$NEWSDESK_DATA"
"$PGBIN/initdb" -D "$NEWSDESK_DATA/pg" -U newsdesk --auth=trust -E UTF8 >/dev/null
cat >> "$NEWSDESK_DATA/pg/postgresql.conf" <<CONF
port = $PGPORT
listen_addresses = '127.0.0.1'
unix_socket_directories = '$NEWSDESK_DATA'
shared_buffers = 256MB
CONF
"$PGBIN/pg_ctl" -D "$NEWSDESK_DATA/pg" -l "$NEWSDESK_DATA/pg.log" start >/dev/null
sleep 2
"$PGBIN/psql" -h 127.0.0.1 -p "$PGPORT" -U newsdesk -d postgres -qc "CREATE DATABASE newsdesk"
"$PGBIN/psql" -h 127.0.0.1 -p "$PGPORT" -U newsdesk -d newsdesk -qc "CREATE EXTENSION IF NOT EXISTS vector"
echo "Postgres ready on 127.0.0.1:$PGPORT (trust auth, local connections only)"
