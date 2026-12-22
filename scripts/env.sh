# Sourced by start.sh / stop.sh / setup-db.sh.
# NEWSDESK_DATA: where the database, model cache, logs and config live (default ./data in a
# source checkout; the .deb launcher sets ~/.local/share/newsdesk).
NEWSDESK_DATA="${NEWSDESK_DATA:-$(pwd)/data}"
export NEWSDESK_DATA
# PostgreSQL binaries: the version the cluster was created with, else the newest version that
# has pgvector installed.
if [ -z "${PGBIN:-}" ]; then
  if [ -f "$NEWSDESK_DATA/pg/PG_VERSION" ]; then
    PGBIN="/usr/lib/postgresql/$(cat "$NEWSDESK_DATA/pg/PG_VERSION")/bin"
  else
    v=$(ls /usr/lib/postgresql/*/lib/vector.so 2>/dev/null | sed -E 's#.*/postgresql/([0-9]+)/.*#\1#' | sort -n | tail -1)
    [ -n "$v" ] && PGBIN="/usr/lib/postgresql/$v/bin"
  fi
fi
export PGBIN
# Ports (override to run a second copy side by side).
export PGPORT="${PGPORT:-5544}"
export PORT="${PORT:-4600}"
