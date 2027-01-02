#!/usr/bin/env bash
# Isolated verification run: own database (transit_desk_e2e), own storage, own port. Never touches the dev database.
# Usage: bash scripts/e2e.sh [smoke|browser|all]   (BROWSER_REPEAT=n repeats the browser journeys; BROWSER_ONLY=text selects one)
#        E2E_SHARD=1/3 runs every third browser journey on its own database, storage and port, so three can run at once (build first, then SKIP_BUILD=1).
set -euo pipefail
cd "$(dirname "$0")/.."
N="${E2E_SHARD:+_${E2E_SHARD%%/*}}"; DB="transit_desk_e2e$N"; PORT="${E2E_PORT:-3101}"; PGP="${TD_PG_PORT:-54329}"
export DATABASE_URL="postgres://td_app:td_app_local@localhost:$PGP/$DB"
export DATABASE_OWNER_URL="postgres://td_owner@localhost:$PGP/$DB"
export STORAGE_DIR=".storage-e2e$N" BANK_ENC_KEY="$(printf '22%.0s' $(seq 32))" APP_SECRET="e2e-secret-e2e-secret-e2e-secret-e2e" SHOW_DEV_LINKS=true MAIL_ADAPTER=test SIGNIN_GOOGLE=false NEON_AUTH_BASE_URL= SMTP_HOST= SMTP_USER= SMTP_PASS= S3_ENDPOINT= SMOKE_BASE="http://localhost:$PORT" TD_ANY_TRIP_DATE=1
bash scripts/pg-local.sh start >/dev/null
psql -h localhost -p "$PGP" -U td_owner -d postgres -tAc "select 1 from pg_database where datname='$DB'" | grep -q 1 || psql -h localhost -p "$PGP" -U td_owner -d postgres -c "create database $DB" >/dev/null
rm -rf ".storage-e2e$N"
npx tsx scripts/migrate.ts --reset >/dev/null && npx tsx scripts/seed.ts >/dev/null
[ -d .next ] && [ -z "${SKIP_BUILD:-}" ] && rm -rf .next
[ -d .next ] || npm run build >/tmp/td-e2e-build.log 2>&1 || { tail -20 /tmp/td-e2e-build.log; exit 1; }
npx next start -p "$PORT" >/tmp/td-e2e-server$N.log 2>&1 & SRV=$!
trap 'kill $SRV 2>/dev/null || true' EXIT
for i in $(seq 60); do curl -fs "http://localhost:$PORT/api/health" >/dev/null 2>&1 && break; sleep 0.5; done
curl -fs "http://localhost:$PORT/api/health" >/dev/null || { echo "server did not become ready"; tail -20 /tmp/td-e2e-server$N.log; exit 1; }
case "${1:-all}" in
  smoke) npx tsx scripts/smoke.ts ;;
  browser) npx tsx scripts/browser.ts ;;
  all) npx tsx scripts/smoke.ts && npx tsx scripts/browser.ts ;;
esac
