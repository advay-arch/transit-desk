#!/usr/bin/env bash
# Local disposable PostgreSQL cluster for development and tests (no Docker needed).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PGDATA="$ROOT/.pgdata"
PORT="${TD_PG_PORT:-54329}"
case "${1:-}" in
  start)
    if [ ! -d "$PGDATA" ]; then
      initdb -D "$PGDATA" -U td_owner --auth=trust -E UTF8 >/dev/null
    fi
    pg_ctl -D "$PGDATA" status >/dev/null 2>&1 || pg_ctl -D "$PGDATA" -o "-p $PORT -k /tmp" -l "$ROOT/.pgdata.log" -w start >/dev/null
    for db in transit_desk transit_desk_test; do
      psql -h localhost -p "$PORT" -U td_owner -d postgres -tAc "select 1 from pg_database where datname='$db'" | grep -q 1 \
        || psql -h localhost -p "$PORT" -U td_owner -d postgres -c "create database $db" >/dev/null
    done
    psql -h localhost -p "$PORT" -U td_owner -d postgres -tAc "select 1 from pg_roles where rolname='td_app'" | grep -q 1 \
      || psql -h localhost -p "$PORT" -U td_owner -d postgres -c "create role td_app login password 'td_app_local' nosuperuser nobypassrls" >/dev/null
    echo "postgres up on port $PORT" ;;
  stop) pg_ctl -D "$PGDATA" stop -m fast ;;
  *) echo "usage: $0 start|stop"; exit 1 ;;
esac
