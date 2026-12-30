#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SINCE_HOURS="${D1_SYNC_SINCE_HOURS:-48}"
DRY_RUN=0

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    *) echo "Unknown arg: $arg" >&2; exit 1 ;;
  esac
done

TMP_SQL="$(mktemp /tmp/9router-d1-rollups.XXXXXX.sql)"
trap 'rm -f "$TMP_SQL"' EXIT

cd "$REPO_ROOT"

if [[ "$DRY_RUN" -eq 1 ]]; then
  node scripts/sync-d1-rollups.mjs --dry-run --since-hours "$SINCE_HOURS"
  exit 0
fi

node scripts/sync-d1-rollups.mjs --dump-sql "$TMP_SQL" --since-hours "$SINCE_HOURS"

if [[ ! -s "$TMP_SQL" ]]; then
  echo "[D1-SYNC] No rows changed in last ${SINCE_HOURS}h — skipping wrangler upload."
  exit 0
fi

(cd cloud && npx --yes wrangler d1 execute proxy-db --remote --yes --file="$TMP_SQL")
echo "[D1-SYNC] Completed incremental sync (since=${SINCE_HOURS}h)."
