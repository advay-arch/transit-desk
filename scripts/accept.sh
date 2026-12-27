#!/usr/bin/env bash
# Slice 7 acceptance on a FRESH migrated database (transit_desk_accept) with only the bootstrapped Admin. Own storage, own port. Never touches the dev database.
# Usage: bash scripts/accept.sh   (SKIP_BUILD=1 reuses .next)
set -euo pipefail
cd "$(dirname "$0")/.."
PORT="${ACCEPT_PORT:-3103}"; PGP="${TD_PG_PORT:-54329}"; DB=transit_desk_accept
export DATABASE_URL="postgres://td_app:td_app_local@localhost:$PGP/$DB"
export DATABASE_OWNER_URL="postgres://td_owner@localhost:$PGP/$DB"
export STORAGE_DIR=".storage-accept" BANK_ENC_KEY="$(printf '33%.0s' $(seq 32))" APP_SECRET="accept-secret-accept-secret-accept-secret" MAIL_ADAPTER=test SMOKE_BASE="http://localhost:$PORT"
export SHOW_DEV_LINKS=false SIGNIN_PASSWORD=false SIGNIN_GOOGLE=false SMTP_HOST= SMTP_USER= SMTP_PASS= S3_ENDPOINT= # .env.local would otherwise switch the dev shortcut on
bash scripts/pg-local.sh start >/dev/null
psql -h localhost -p "$PGP" -U td_owner -d postgres -tAc "select 1 from pg_database where datname='$DB'" | grep -q 1 || psql -h localhost -p "$PGP" -U td_owner -d postgres -c "create database $DB" >/dev/null
rm -rf .storage-accept
npx tsx scripts/migrate.ts --reset >/dev/null
npx tsx scripts/bootstrap-admin.ts asha@accept.example "Asha Admin" >/dev/null
[ -d .next ] && [ -z "${SKIP_BUILD:-}" ] && rm -rf .next
[ -d .next ] || npm run build >/tmp/td-accept-build.log 2>&1 || { tail -20 /tmp/td-accept-build.log; exit 1; }
npx next start -p "$PORT" >/tmp/td-accept-server.log 2>&1 & SRV=$!
trap 'kill $SRV 2>/dev/null || true' EXIT
for i in $(seq 60); do curl -fs "http://localhost:$PORT/api/health" >/dev/null 2>&1 && break; sleep 0.5; done
curl -fs "http://localhost:$PORT/api/health" >/dev/null || { echo "server did not become ready"; tail -20 /tmp/td-accept-server.log; exit 1; }
npx tsx scripts/acceptance.ts
