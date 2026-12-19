#!/usr/bin/env bash
# Proves migration 15 can be applied, rolled back and re-applied on a throwaway local database, and that
# the rolled-back task functions are byte-identical to the Prototype 1.2 definitions. Local only.
#   PGHOST/PGPORT/PGUSER (superuser) select the server; the database is recreated.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DB="${MTA_ROLLBACK_DB:-mta_rollback_test}"
PSQL=(psql -v ON_ERROR_STOP=1 -q -X)
SIG="select p.oid::regprocedure::text || ' ' || md5(pg_get_functiondef(p.oid)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public','private') and (p.proname like 'agent_task%' or p.proname like 'task\_%') order by 1"
cols="select string_agg(column_name, ',' order by column_name) from information_schema.columns where table_name = 'agent_tasks'"
"${PSQL[@]}" -d postgres -c "drop database if exists $DB" -c "create database $DB"
"${PSQL[@]}" -d "$DB" -c "alter database $DB set search_path = \"\$user\", public, extensions"
"${PSQL[@]}" -d "$DB" -f "$ROOT/scripts/db/supabase-shim.sql"
for f in "$ROOT"/supabase/migrations/2026121[67]*.sql "$ROOT"/supabase/migrations/20261218001000*.sql; do "${PSQL[@]}" -d "$DB" -f "$f"; done
"${PSQL[@]}" -d "$DB" -At -c "$SIG" > /tmp/sig_before.txt; "${PSQL[@]}" -d "$DB" -At -c "$cols" > /tmp/cols_before.txt
"${PSQL[@]}" -d "$DB" -f "$ROOT/supabase/migrations/20261218002000_agent_task_fencing.sql"
"${PSQL[@]}" -d "$DB" -At -c "$SIG" > /tmp/sig_up.txt
"${PSQL[@]}" -d "$DB" -f "$ROOT/supabase/rollbacks/20261218002000_agent_task_fencing.down.sql"
"${PSQL[@]}" -d "$DB" -At -c "$SIG" > /tmp/sig_down.txt; "${PSQL[@]}" -d "$DB" -At -c "$cols" > /tmp/cols_down.txt
diff /tmp/sig_before.txt /tmp/sig_down.txt && diff /tmp/cols_before.txt /tmp/cols_down.txt && echo "rollback restores the migration-14 state exactly (functions and columns)"
"${PSQL[@]}" -d "$DB" -f "$ROOT/supabase/migrations/20261218002000_agent_task_fencing.sql"
"${PSQL[@]}" -d "$DB" -At -c "$SIG" | diff - /tmp/sig_up.txt && echo "re-applying migration 15 after rollback gives the same functions"
"${PSQL[@]}" -d postgres -c "drop database $DB"
