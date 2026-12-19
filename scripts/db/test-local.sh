#!/usr/bin/env bash
# Applies MTA migrations to a throwaway local PostgreSQL database and runs the
# pgTAP security tests. Requires: PostgreSQL 15+ with pgTAP, psql, pg_prove.
#   PGHOST/PGPORT/PGUSER (superuser) select the server; the DB is recreated.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DB="${MTA_TEST_DB:-mta_test}"
PSQL=(psql -v ON_ERROR_STOP=1 -q -X)

"${PSQL[@]}" -d postgres -c "drop database if exists $DB" -c "create database $DB"
"${PSQL[@]}" -d "$DB" -c "alter database $DB set search_path = \"\$user\", public, extensions"
"${PSQL[@]}" -d "$DB" -f "$ROOT/scripts/db/supabase-shim.sql"
for f in "$ROOT"/supabase/migrations/*.sql; do
  echo "applying $(basename "$f")"
  "${PSQL[@]}" -d "$DB" -f "$f"
done
pg_prove -d "$DB" "$ROOT"/supabase/tests/database/*.sql
