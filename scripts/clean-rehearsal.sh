#!/usr/bin/env bash
# Rehearses the clean Advay environment on an isolated database and storage.
#   bash scripts/clean-rehearsal.sh fresh      all migrations on a new database, then the clean-environment check, then Admin sign-in and onboarding
#   bash scripts/clean-rehearsal.sh upgrade    the staging baseline (001-020) first, the Admin bootstrapped, then 021 onward; schema compared with a fresh install
# Synthetic only. The real target is never touched. The Admin e-mail below is a placeholder for the owner's authorised Administrator.
set -euo pipefail
cd "$(dirname "$0")/.."
MODE="${1:-fresh}"; PGP="${TD_PG_PORT:-54329}"; PORT="${CLEAN_PORT:-3104}"; ADMIN="admin@advay.example"
DB=transit_desk_clean; [ "$MODE" = upgrade ] && DB=transit_desk_upgrade
STORE=".storage-$MODE"
export DATABASE_URL="postgres://td_app:td_app_local@localhost:$PGP/$DB" DATABASE_OWNER_URL="postgres://td_owner@localhost:$PGP/$DB" STORAGE_DIR="$STORE"
export BANK_ENC_KEY="$(printf '44%.0s' $(seq 32))" APP_SECRET="clean-secret-clean-secret-clean-secret-1" SMOKE_BASE="http://localhost:$PORT" ADMIN_EMAIL="$ADMIN"
export SHOW_DEV_LINKS=false SIGNIN_PASSWORD=false SIGNIN_GOOGLE=false SMTP_HOST= SMTP_USER= SMTP_PASS= S3_ENDPOINT= MAIL_ADAPTER= # .env.local must not switch shortcuts on
bash scripts/pg-local.sh start >/dev/null
mk() { psql -h localhost -p "$PGP" -U td_owner -d postgres -tAc "select 1 from pg_database where datname='$1'" | grep -q 1 || psql -h localhost -p "$PGP" -U td_owner -d postgres -c "create database $1" >/dev/null; }
mk "$DB"; rm -rf "$STORE"
if [ "$MODE" = upgrade ]; then
  npx tsx scripts/migrate.ts --reset --up-to 020_scheduled_orgs.sql | sed 's/applied: .*/baseline 001-020 applied/'
  npx tsx scripts/bootstrap-admin.ts "$ADMIN" "Advay Administrator" >/dev/null
  echo "upgrade: applying the remaining migrations to the baseline database"; npx tsx scripts/migrate.ts
  mk transit_desk_fresh_ref; DATABASE_OWNER_URL="postgres://td_owner@localhost:$PGP/transit_desk_fresh_ref" npx tsx scripts/migrate.ts --reset >/dev/null
  D() { pg_dump -h localhost -p "$PGP" -U td_owner -s --no-owner --no-privileges "$1" | grep -v '^--' | grep -v '^\\' | grep -v '^$' | sort; }
  if diff <(D "$DB") <(D transit_desk_fresh_ref) >/tmp/td-schema.diff; then echo "PASS  upgraded schema is identical to a fresh install"; else echo "FAIL  upgraded schema differs from a fresh install"; head -20 /tmp/td-schema.diff; exit 1; fi
  psql -h localhost -p "$PGP" -U td_owner -d "$DB" -tAc "select 'PASS  upgrade kept the Administrator: ' || count(*) from employees where work_email='$ADMIN'" 
else
  npx tsx scripts/migrate.ts --reset >/dev/null; npx tsx scripts/bootstrap-admin.ts "$ADMIN" "Advay Administrator" >/dev/null
fi
echo "migrations applied: $(psql -h localhost -p "$PGP" -U td_owner -d "$DB" -tAc 'select count(*) from schema_migrations') ($(ls db/migrations | tail -1))"
[ -d .next ] || npm run build >/tmp/td-clean-build.log 2>&1
start() { npx next start -p "$PORT" >/tmp/td-clean-server.log 2>&1 & SRV=$!; for i in $(seq 60); do curl -fs "http://localhost:$PORT/api/health" >/dev/null 2>&1 && break; sleep 0.5; done; }
start; trap 'kill $SRV 2>/dev/null || true' EXIT
echo "--- clean-environment check (before anyone signs in)"; npx tsx scripts/clean-env-check.ts "$ADMIN"
kill $SRV; wait $SRV 2>/dev/null || true
echo "--- Admin sign-in and employee onboarding (rehearsal only: the mail TEST adapter stands in for the inbox)"
export MAIL_ADAPTER=test; start
ACCEPT_STOP=g1 ACCEPT_EVIDENCE="docs/evidence/slice7/onboarding-$MODE.json" npx tsx scripts/acceptance.ts
