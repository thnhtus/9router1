# Research: Postgres/Supabase storage offload

**Feature**: `049-postgres-storage-offload`
**Date**: 2026-12-29

> ⚠️ **RE-EVALUATION 2026-12-30 — GIẢ ĐỊNH DUNG LƯỢNG BAN ĐẦU KHÔNG KHẢ THI TRÊN SUPABASE FREE.**
> Supabase free chỉ 500MB DB trong khi phần nặng cần offload đo được ~2.2GB (riêng `requestDetails` đã 1.29GB). Bulk migration 3 bảng lớn đã dừng; đồng thời đang có sự cố live `DATABASE_URL` trỏ host direct không phân giải (`ENOTFOUND`) khiến `storage_outbox` tăng (747 rows / 11.473 attempts) do counter repo thiếu fallback pg→REST. Xem số liệu đo, chẩn đoán outbox, phương án P1/P2/P3 và runbook trong **[`re-evaluation-2026-12-30.md`](./re-evaluation-2026-12-30.md)**. Các quyết định D1–D10 dưới đây giữ nguyên bối cảnh tại 2026-12-29 nhưng **cần được sửa đổi theo hướng local-first + cloud-aggregate trước khi tiếp tục tasks bulk-migrate**.

## Findings from codebase/data scan

- Live SQLite is ~2.6GB (used pages ~1.6GB, freelist ~1.1GB). Biggest remaining tables: `modelAgentRuns` 69,135 rows/~463MB, `requestDetails` 1,000 rows/~391MB, `comboTraces` 57,260 rows/~242MB, `usageHistory` 613,851 rows/~163MB + ~152MB indexes, `agentWorkflowTriggerEvents` 26,482 rows/~46MB, `jevLogs` 1,081 rows/~18MB, `kv` 11,051 rows/~16MB (9,524 expired `gemini_thought_signatures`).
- Supabase project currently has only a subset of tables; many REST inserts get 404 and either fail-open to SQLite (requestDetails, comboTraces, etc.) or are dropped because some repos return after a fire-and-forget Supabase write. `mcp_call_hourly_inc` RPC is missing; `match_agent_memories` exists.
- `comboTraces` retention is broken by legacy SQLite schema: 57,210 rows have `id IS NULL` and `startedAt` is stored as text with two formats (epoch string vs ISO), so `id NOT IN (...)` never deletes them and ordering is wrong.
- `agentWorkflowsRepo` currently has partial Supabase branches for workflow definitions/runs, while spec says workflow/automation definitions must stay on SQLite. `agentWorkflowEventsRepo`, `agentInterventionsRepo`, `usageRepo`, `codeModeRunsRepo`, `jevLogs` have pg branches but no working Supabase path.
- Existing repo Supabase code uses camelCase names (`requestDetails`, `comboTraces`, `modelAgentRuns`, `agentWorkflow*`) and generic `supabaseRest` helpers; existing live Supabase tables include both camelCase and snake_case duplicates (`agentMemories`/`agent_memories`, `jevHourly`/`jev_hourly`, `jevBreakerEvents`/`jev_breaker_events`). Existing scripts/supabase use snake_case canonical names.
- Runtime uses port 20128 (`npm run start:standalone`); no `.specify/extensions.yml` hooks exist. Project constitution requires fail-open, no new port, evidence-verified completion, and no secrets in logs.

## Decisions

### D1. Hybrid connection path (direct Postgres when available, Supabase REST otherwise)
- **Decision**: Keep existing priority `DATABASE_URL` direct Postgres → Supabase REST (`JEV_SUPABASE_URL` + `JEV_SUPABASE_SECRET_KEY`) → SQLite fallback. Use direct Postgres with a transaction helper for accounting/hot-path when configured; when only Supabase REST is configured, perform accounting through a single transactional RPC instead of multiple REST calls. Add `pg` as an optional/lazy dependency only needed for direct mode.
- **Rationale**: Runtime currently has Supabase REST credentials, not `DATABASE_URL`; RPC gives transaction/atomic guarantees without requiring a new credential, while direct mode remains supported and faster for hot-path when available.
- **Alternatives considered**: REST-only (rejected: sequential history/daily/lifetime updates risk double counting or partial writes); direct-Postgres-only (rejected: not configured in current deployment); adding a new service/queue infrastructure (rejected: outside scope and violates no-new-infrastructure assumption).

### D2. Tiered fail-open fallback policy
- **Decision**: Every offloaded entity has one of two fallback classes: `durable_sqlite_outbox` or `bounded_memory_queue`.
  - **`durable_sqlite_outbox`**: `usageHistory`, `usageDaily`, lifetime counter, hourly counters (`tokenSaverHourly`, `promptInstructionHourly`, `skillPickHourly`, `mcpCallHourly`, `jevHourly`, `jevBreakerEvents`), workflow/agent execution history, delegation alerts. On remote failure, write the normal SQLite table (including aggregate/absolute counter state) plus an outbox row keyed by logical PK/dedupe key; background worker resyncs via idempotent upsert/RPC (usage keeps `dedupe_key`; counters merge absolute bucket state, not raw deltas). Request never fails.
  - **`bounded_memory_queue`**: `requestDetails`, `comboTraces`, `modelAgentRuns`, raw `jevLogs`. On remote failure, enqueue in a bounded in-memory FIFO/ring (oldest dropped when full), retry in background; do **not** write to SQLite in normal healthy remote operation just to avoid SQLite regrowth.
  - Background drain worker (`src/lib/db/storage/worker.js`) starts from `src/instrumentation.js`; `outbox` pending and queue depth are exported to health telemetry.
- **Rationale**: Preserves accounting/audit integrity while preventing high-volume observability payloads from re-inflating SQLite during outages; satisfies constitution fail-open and clarification Q1.
- **Alternatives considered**: all-SQLite fallback (rejected: risks +GB SQLite growth during outage and duplicate storage); all in-memory (rejected: accounting/history loss); fail-closed (violates fail-open).

### D3. Canonical Supabase schema = `snake_case` + duplicate consolidation
- **Decision**: Create/use canonical `snake_case` tables on Supabase for offloaded entities (`request_details`, `model_agent_runs`, `combo_traces`, `usage_history`, `usage_daily`, `app_meta`, `token_saver_hourly`, `prompt_instruction_hourly`, `skill_pick_hourly`, `mcp_call_hourly`, `agent_workflow_trigger_events`, `agent_workflow_runs`, `agent_runs`, `agent_run_interventions`, `delegation_alerts`, `jev_logs`); keep existing `jev_hourly`/`jev_breaker_events` names (already snake, consolidate camel duplicates). Add a mapping layer (`entities.js`/`mapping.js`) so repo logical entities can use existing camelCase columns/rows while remote uses snake_case tables/columns. Direct Postgres/SQLite keep existing legacy camelCase quoted table names (no breaking existing direct-PG deployments) but mapping is explicit per resolver.
- **Rationale**: Matches existing Supabase convention/scripts and SQL conventions; removes ambiguity of dual camelCase/snake tables; mapping prevents rewriting every consumer row shape at once.
- **Alternatives considered**: keep camelCase Supabase tables (rejected: mixing conventions and existing duplicates); rename all SQLite/direct-Postgres tables (rejected: large migration risk/out of scope); dual-write both (rejected: drift/conflicts).

### D4. Migration/cutover = idempotent batch copy + controlled switch + dual-read legacy
- **Decision**: Standalone ESM script `scripts/migrate-heavy-storage.mjs` reads SQLite live DB in batches, writes canonical Supabase tables (or direct Postgres when configured, mapped to legacy quoted camelCase tables/columns), stores per-entity checkpoints in SQLite `_meta` (`heavyMigration:<entity>`), supports `--dry-run`, `--migrate`, `--entity`, `--batch-size`, `--resume`/default resume, `--restart-entity`, `--cutover`, `--verify`, `--cleanup`, `--backup`, `--vacuum`. During transition repos read remote first and fall back to SQLite legacy rows for IDs not yet migrated; new writes go remote (subject to fallback policy). Final cutover uses a short write pause/maintenance window + delta re-scan/verify before cleanup; keep dual-read until verified. After verification, create timestamped SQLite backup, prune migrated rows (and expired kv entries), then run `VACUUM` only in a controlled maintenance window with the server paused.
- **Rationale**: Handles current live writes without long downtime, resumable after failures, safe rollback/backup; avoids complex dual-write conflict logic.
- **Alternatives considered**: live dual-write from day one (rejected: complex conflict/idempotency and duplicate writes); stop-the-world full migration only (rejected: 1.6GB copy window too risky and blocks runtime); lazy per-row migration only (rejected: SQLite stays bloated and legacy data not validated).

### D5. Atomic accounting + hourly counters via RPC/transactions
- **Decision**: Add Supabase RPC `record_usage(p_* fields, p_date_key)` (plpgsql, security definer with fixed `search_path`) that in one transaction: dedupes by deterministic `dedupe_key` (hash of timestamp/provider/model/connection/api_key/prompt/completion; returns existing status/updates endpoint), inserts `usage_history`, updates `usage_daily` aggregate JSONB in SQL, and increments `app_meta.totalRequestsLifetime`. Add atomic increment RPCs `mcp_call_hourly_inc` (existing script applied), `token_saver_hourly_inc`, `prompt_instruction_hourly_inc`, `skill_pick_hourly_inc`, `jev_hourly_inc`; breaker events upsert absolute rows keyed `(instance_id, local_id)` with `until` column. Direct Postgres implementation uses a single transaction with equivalent dedupe/upsert logic and adds `dedupe_key` to `usageHistory` DDL. RPC execute is granted to service_role only (revoked from public/anon/authenticated).
- **Rationale**: Current `usageRepo` does read-modify-write across three stores and hourly REST upsert overwrites counters; RPC/transaction prevents lost updates/double counting and keeps one round trip per request.
- **Alternatives considered**: multiple REST PATCH/POST calls (rejected: race conditions); client-side in-memory aggregation flush only (rejected: crash loss/latency hidden issues); read-modify-write REST with optimistic retry (rejected: complex and still racy).

### D6. Retention defaults (from clarification)
- **Decision**: Implement retention on both remote and fallback paths:
  - `requestDetails`: configured `observabilityMaxRecords` (existing default semantics; remove/keep according to local setting).
  - `comboTraces`: latest 100 by normalized `started_at` (fix legacy `id`/timestamp issues).
  - `agentWorkflowTriggerEvents`: 14 days (`eventRetentionDays`).
  - `modelAgentRuns`: completed runs older than 30 days (configurable), never delete active `queued`/`running`.
  - `usageHistory`: 90 days (configurable); `usageDaily`/aggregates remain long-term.
  - `jevLogs`: 30 days (configurable); existing aggregate push unaffected.
  - `kv` `gemini_thought_signatures`: prune expired TTL 7 days + cap; run startup/maintenance cleanup.
- **Rationale**: Matches clarification Q4, bounds growth, and keeps dashboards within supported periods.
- **Alternatives considered**: unlimited retention (rejected: repeats current 2.6GB problem); very short retention (rejected: loses audit/usage history).

### D7. Observability & honest health + rollback switch
- **Decision**: Replace env-only `storageBackend.backendFor` health claim with an entity resolver that reports actual backend chosen and recent runtime state (last success/error, fallback count, in-memory queue depth, outbox pending, migration status). Resolver caches configuration errors (404 missing table/RPC) with backoff so requests do not loop on 404; health exposes the error/fallback. Add `STORAGE_OFFLOAD_ENABLED` env switch (default true) to force new offloaded entities back to SQLite for rollback without disabling agent memories Supabase config. Extend `/api/health` storage payload while preserving existing top-level fields; `heavyTables` keeps backward-compatible aliases (`usage`→`usageHistory`, `mcpCalls`→`mcpCallHourly`).
- **Rationale**: Current health says `heavyTables: supabase` even when repos fail 404/fall back; operators need truth to verify rollout and debug. Rollback switch avoids touching unrelated env variables.
- **Alternatives considered**: log-only observability (rejected: not enough for verification/operations); separate status endpoint only (rejected: `/api/health` is already used by ops and storageBackend exists).

### D8. `kv` scope and out-of-scope small tables
- **Decision**: Prune expired `kv` thought signatures during migration/cleanup and add runtime cleanup hook in maintenance/startup path; remaining `kv` entries stay on SQLite. Out of scope for remote migration: small transactional/config tables (`settings`, `providerConnections`, `combos`, `apiKeys`, `mcpServers`, `mcpProfiles`, `mcpOAuthTokens`, `skillsHub`, `skillProfiles`, `chatSessions`, workflow/automation definitions) and tiny/local tables (`codeModeRuns` 39 rows, `pxpipeEvents`, `responseCache`). Do not touch existing agent memories path except cleanup of legacy duplicate task instructions when verifying consolidation.
- **Rationale**: Keeps scope aligned with spec P1/P2 size priorities and avoids destabilizing auth/config storage or small hot-path local caches.
- **Alternatives considered**: migrate every table (rejected: high risk, low benefit); delete kv entirely (rejected: active thought signatures may still be needed for 7 days).

### D9. Testing and live verification approach
- **Decision**: Add unit tests with mocked fetch/Postgres adapter and temp SQLite DB for resolver/mapping, queue drop-oldest, outbox retry/idempotency, retention pruning, RPC payload/dedupe behavior, legacy normalization, migration resume/verify; add contract/live smoke checks against HTTP on port 20128 (`/api/health`, representative API/dashboard reads, new writes/cleanup via test rows). Use `cd tests && npx vitest run <files>` and `npx eslint <changed files>`; compare baseline known-fails; never start a second port.
- **Rationale**: Follows constitution V and existing test layout; mocks avoid mutating production on unit runs, live checks prove real runtime behavior.
- **Alternatives considered**: only live tests (rejected: brittle/needs credentials); only unit tests (rejected: misses env/standalone runtime).

### D10. Direct Postgres DDL and optional dependency
- **Decision**: Add missing direct-Postgres DDL in `src/lib/db/postgres.js`: `agentWorkflowTriggerEvents`, missing `agentWorkflowRuns` columns (`triggerEventId`, `skipReason`, `attemptCount`), `usageHistory.dedupe_key` (+ unique index), plus required indexes/dedupe constraints; add `pgTransaction(queryFn)` helper using a checked-out client; add `pg` to `optionalDependencies` (or document lazy dynamic import fallback) so plain installs remain SQLite-only and `DATABASE_URL` mode works when installed. Direct Postgres paths keep camelCase legacy table names for compatibility with existing deployments; Supabase paths use canonical snake_case.
- **Rationale**: Direct pg branch exists in repos but lacks trigger-events DDL and transaction primitive; optional dependency matches constitution's no-native-required stance (`pg` is pure JS default).
- **Alternatives considered**: require `pg` for all installs (rejected: breaks plain install assumption); skip direct pg support (rejected: spec hybrid decision).
