#!/usr/bin/env bash
# Safely apply supabase/migrations to the linked Supabase project.
# Refuses to run unless the linked project is named exactly "MTA-Hackathon"
# (protects any other Supabase project on your account). Shows a dry run first.
set -euo pipefail
EXPECTED_NAME="${MTA_SUPABASE_PROJECT_NAME:-MTA-Hackathon}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

REF_FILE="supabase/.temp/project-ref"
if [[ ! -f "$REF_FILE" ]]; then
  echo "✗ No linked project. Run: npx supabase link --project-ref <MTA-Hackathon ref>" >&2
  exit 1
fi
REF="$(tr -d '[:space:]' < "$REF_FILE")"

JSON="$(npx --yes supabase projects list -o json)"
NAME="$(printf '%s' "$JSON" | REF="$REF" node -e '
  let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
    const list = JSON.parse(s);
    const p = (Array.isArray(list) ? list : []).find(x => x.ref === process.env.REF || x.id === process.env.REF);
    process.stdout.write(p && typeof p.name === "string" ? p.name : "");
  });')"

if [[ "$NAME" != "$EXPECTED_NAME" ]]; then
  echo "✗ Linked project $REF is named '${NAME:-<unknown>}', not '$EXPECTED_NAME'. Aborting — nothing was changed." >&2
  exit 1
fi
echo "✓ Target verified: $NAME ($REF)"
echo
echo "Migrations that would be applied:"
npx --yes supabase db push --dry-run
echo
read -r -p "Apply these migrations to $NAME? Type the project name to confirm: " ANSWER
if [[ "$ANSWER" != "$EXPECTED_NAME" ]]; then
  echo "Cancelled — nothing was changed."
  exit 1
fi
npx --yes supabase db push
echo "✓ Done. Check Dashboard → Advisors → Security Advisor."
