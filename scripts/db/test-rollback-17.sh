#!/usr/bin/env bash
# Migration 17 (memory, history, interpreter, day_review): apply → roll back → re-apply on a throwaway local database.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DB="${MTA_ROLLBACK_DB:-mta_rollback17_test}"
PSQL=(psql -v ON_ERROR_STOP=1 -q -X)
"${PSQL[@]}" -d postgres -c "drop database if exists $DB" -c "create database $DB"
"${PSQL[@]}" -d "$DB" -c "alter database $DB set search_path = \"\$user\", public, extensions"
"${PSQL[@]}" -d "$DB" -f "$ROOT/scripts/db/supabase-shim.sql"
for f in "$ROOT"/supabase/migrations/2026121[6-8]*.sql; do "${PSQL[@]}" -d "$DB" -f "$f"; done
SHAPE="select string_agg(table_name || '.' || column_name, ',' order by table_name, column_name) from information_schema.columns where table_schema = 'public'"
"${PSQL[@]}" -d "$DB" -At -c "$SHAPE" > /tmp/shape16.txt
"${PSQL[@]}" -d "$DB" -f "$ROOT/supabase/migrations/20261219001000_memory_history_interpreter.sql"
"${PSQL[@]}" -d "$DB" -At -c "$SHAPE" > /tmp/shape17.txt
"${PSQL[@]}" -d "$DB" -f "$ROOT/supabase/rollbacks/20261219001000_memory_history_interpreter.down.sql"
"${PSQL[@]}" -d "$DB" -At -c "$SHAPE" > /tmp/shape_down.txt
diff /tmp/shape16.txt /tmp/shape_down.txt && echo "rollback restores the previous tables and columns exactly"
"${PSQL[@]}" -d "$DB" -f "$ROOT/supabase/migrations/20261219001000_memory_history_interpreter.sql"
"${PSQL[@]}" -d "$DB" -At -c "$SHAPE" | diff - /tmp/shape17.txt && echo "re-applying migration 17 after rollback gives the same schema"
"${PSQL[@]}" -d "$DB" -At -c "select count(*) from pg_constraint where conname='agent_tasks_kind_check' and pg_get_constraintdef(oid) like '%day_review%'" | grep -qx 1 && echo "day_review kind allowed after re-apply"
"${PSQL[@]}" -d postgres -c "drop database $DB"
