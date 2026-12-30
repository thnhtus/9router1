# Contract: Heavy-storage migration CLI

**Script**: `scripts/migrate-heavy-storage.mjs`
**Feature**: `049-postgres-storage-offload`

Runs from repo root, loads `.env` / `.env.local` without overriding existing env, reads SQLite live DB (`DATA_DIR` or `~/.9router`) read-only, and writes to target Postgres (direct if `DATABASE_URL`, else Supabase REST with secret key).

## Modes / options

```text
node scripts/migrate-heavy-storage.mjs [--dry-run | --migrate]
  [--entity <name>]...            # repeatable; default all registered offload entities
  [--batch-size <n>]              # default 100 (adapt for large payload tables)
  [--verify]                      # compare source vs target counts/keys/checksums
  [--resume]                      # default true; use checkpoint from _meta
  [--restart-entity]              # ignore checkpoint for selected entity(ies)
  [--cutover]                     # short controlled write pause/delta rescan before verify (maintenance window)
  [--cleanup]                     # prune migrated SQLite rows (requires --backup + verified)
  [--backup]                      # create timestamped backup before cleanup
  [--vacuum]                      # run VACUUM after cleanup (maintenance window only)
  [--json]                        # machine-readable summary output
```

Safety rules:
- `--cleanup` MUST fail unless backup exists/created in same run and verification status for all targeted entities is `verified`.
- `--vacuum` only allowed after `--cleanup` and requires server paused/controlled window; script refuses if active server lock prevents it.
- Default run / `--migrate` copies data and does not delete any SQLite data. `--cutover` does a controlled short write-pause/delta rescan before verify; repos keep dual-read SQLite legacy until verification.
- All modes are idempotent; rerunning uses checkpoints in `_meta` (`heavyMigration:<entity>`) and deterministic IDs/`dedupe_key`.
- No secrets printed in logs/summary.

## Entity names (logical)

`requestDetails`, `modelAgentRuns`, `comboTraces`, `usageHistory`, `usageDaily`, `lifetimeCounter`, `tokenSaverHourly`, `promptInstructionHourly`, `skillPickHourly`, `mcpCallHourly`, `jevHourly`, `jevBreakerEvents`, `agentWorkflowTriggerEvents`, `agentWorkflowRuns`, `agentRuns`, `agentRunInterventions`, `delegationAlerts`, `jevLogs` (plus `kvThoughtSignatures` cleanup-only local prune).

## Output summary (example)

```json
{
  "mode": "dry-run|migrate|verify|cleanup",
  "ok": true,
  "startedAt": "2026-12-29T00:00:00.000Z",
  "finishedAt": "2026-12-29T00:00:10.000Z",
  "entities": {
    "requestDetails": { "sourceRows": 1000, "copied": 1000, "skipped": 0, "failed": 0, "verified": true },
    "comboTraces": { "sourceRows": 57260, "normalized": 100, "copied": 100, "skipped": 57160, "failed": 0, "verified": true }
  },
  "sqlite": { "path": "...", "bytesBefore": 2756911104, "bytesAfter": null, "vacuumed": false },
  "errors": []
}
```

Exit code: `0` all ok/verified; non-zero on failed entity/verification or unsafe cleanup request.

## Legacy normalization rules

- `comboTraces`: `startedAt` may be epoch string `"1796872047968.0"` or ISO; normalize to integer epoch ms; skip/normalize NULL-id legacy garbage per retention (keep newest 100 valid); deterministic id/dedupe key.
- `requestDetails`: validate JSON payload; preserve id/timestamp; batch size low enough for large payloads (respect timeout); truncate only if repo config would.
- `usageHistory`: compute `dedupe_key` deterministically from existing fields; insert via absolute merge/upsert (not `record_usage` RPC to avoid double-counting daily/lifetime during migration); `usageDaily` copied from SQLite aggregate; `lifetimeCounter` reads SQLite `_meta` key `totalRequestsLifetime` and writes canonical `app_meta` (or direct-PG `"appMeta"`) as max/source value per contract.
- `jevHourly`/`jevBreakerEvents`: migrate with absolute merge by PK using runtime `instance_id` (existing push identity); include `until` for breaker events; never call increment RPC.
- Direct-Postgres target (`DATABASE_URL`): map entities to legacy quoted camelCase tables/columns in `src/lib/db/postgres.js` (same logical values; `usageHistory.dedupe_key` added by DDL task); Supabase target uses canonical `snake_case`.
- `agentWorkflows` definitions not migrated; only runs/events.
- `kv` cleanup removes expired `gemini_thought_signatures` entries; no remote write.

## Checkpoint / resume

Per entity JSON in SQLite `_meta`: `{cursor, processed, copied, skipped, failed, status, updatedAt}`; summary key `heavyMigration:summary`. On resume skip already-copied deterministic keys and continue from cursor; verification can rerun independently.
