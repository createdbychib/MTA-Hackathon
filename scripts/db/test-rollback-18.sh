#!/usr/bin/env bash
# Migration 18 (void/remove-record operation): apply → roll back → re-apply on a throwaway local database.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DB="${MTA_ROLLBACK_DB:-mta_rollback18_test}"
PSQL=(psql -v ON_ERROR_STOP=1 -q -X)
"${PSQL[@]}" -d postgres -c "drop database if exists $DB" -c "create database $DB"
"${PSQL[@]}" -d "$DB" -c "alter database $DB set search_path = \"\$user\", public, extensions"
"${PSQL[@]}" -d "$DB" -f "$ROOT/scripts/db/supabase-shim.sql"
M18="$ROOT/supabase/migrations/20261219002000_void_records.sql"
DOWN="$ROOT/supabase/rollbacks/20261219002000_void_records.down.sql"
for f in "$ROOT"/supabase/migrations/*.sql; do [ "$f" = "$M18" ] && break; "${PSQL[@]}" -d "$DB" -f "$f"; done
SHAPE="select md5(string_agg(p.oid::regprocedure::text || pg_get_functiondef(p.oid), '|' order by p.oid::regprocedure::text)) || '/' || (select pg_get_constraintdef(oid) from pg_constraint where conname='assistant_pending_operations_kind_check') from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private') and p.proname in ('assistant_prepare_operation','assistant_confirm_operation','validate_void_input')"
"${PSQL[@]}" -d "$DB" -At -c "$SHAPE" > /tmp/s17.txt
"${PSQL[@]}" -d "$DB" -f "$M18"
"${PSQL[@]}" -d "$DB" -At -c "$SHAPE" > /tmp/s18.txt
! diff -q /tmp/s17.txt /tmp/s18.txt >/dev/null && echo "migration 18 changes the functions and kind check"
grep -q "'void'" /tmp/s18.txt && echo "void allowed after migration 18"
"${PSQL[@]}" -d "$DB" -f "$DOWN"
"${PSQL[@]}" -d "$DB" -At -c "$SHAPE" > /tmp/s_down.txt
diff /tmp/s17.txt /tmp/s_down.txt && echo "rollback restores the migration-17 functions and kind check exactly"
"${PSQL[@]}" -d "$DB" -f "$M18"
"${PSQL[@]}" -d "$DB" -At -c "$SHAPE" | diff - /tmp/s18.txt && echo "re-applying migration 18 after rollback gives the same result"
"${PSQL[@]}" -d postgres -c "drop database $DB"
