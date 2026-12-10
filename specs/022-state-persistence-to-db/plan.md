# Implementation Plan: Dual-Store Persistence (SQLite Control-Plane + Optional Postgres Data-Plane)

**Branch**: `022-state-persistence-to-db` | **Date**: 2026-12-10 | **Spec**: [spec.md](file:///Users/thanhtu1/persona/9router1/specs/022-state-persistence-to-db/spec.md)

## Summary

Execute a two-axis persistence upgrade:
1. **Local State Consolidation (`data.sqlite`, `SCHEMA_VERSION = 14`)**: Move remaining user/runtime state currently in `localStorage` (Basic Chat sessions/drafts, CLI endpoint presets), loose debug files (`logs/translator/*`, `ENABLE_REQUEST_LOGS`, `model-catalog.json`), and restart-sensitive RAM state (`strikeBlocks`, `comboTraces`) into SQLite.
2. **Optional Postgres Data-Plane Offload (`DATABASE_URL`)**: Keep `data.sqlite` as the fast, zero-dependency local control-plane (`settings`, `providerConnections`, `apiKeys`, `combos`, `mcpServers`, `skillsHub`, `chatSessions`), while optionally offloading high-write, large-blob, vector-search, and telemetry tables (`usageHistory`, `requestDetails`, `responseCache`, `agentMemories`, `*Hourly` rollups, `jevLogs`, `agentRuns`, `modelAgentRuns`, `agentWorkflowRuns`, LangGraph checkpoints) to Postgres (+ `pgvector`).

## Technical Context

**Language/Version**: JavaScript (ESM), Node.js ≥ 22.5, Next.js App Router
**Primary Dependencies**:
- SQLite via `src/lib/db/driver.js` (`bun:sqlite` / `better-sqlite3` / `node:sqlite` / `sql.js`)
- Optional Postgres via lazy-imported `pg` (and optional `@langchain/langgraph-checkpoint-postgres` when `DATABASE_URL` is set)
**Storage**: Dual-store (`DATA_DIR/db/data.sqlite` control-plane + optional `DATABASE_URL` Postgres data-plane)
**Testing**: Vitest (`cd tests && npx vitest run <path>`), `npx eslint .`, live verification on `http://localhost:20128`
**Constraints**:
- Plain install without `DATABASE_URL` MUST NOT require Postgres or new native dependencies.
- Hot-path routing (`open-sse/`) MUST remain fail-open and non-blocking on DB writes.
- `catalogOverride.js` MUST remain synchronous on read (`getCatalogModalities`, `getCatalogLimits`).

## Constitution Check

- **I. Provider-Agnostic Engine**: PASS — `open-sse/` modules (`comboTrace.js`, `catalogOverride.js`, `requestLogger.js`, `memoryGraph.js`, `responseCache.js`) do not import `src/app/` or Next.js APIs; persistence adapters are injected or use shared `src/lib/db/` helpers.
- **II. Format Fidelity Through Translators**: N/A — no translator format conversion logic is modified.
- **III. Fail-Open, Degrade Gracefully**: PASS — Postgres/SQLite failures in telemetry, cache, memory, `strikeBlocks`, `comboTrace`, and `requestLogger` are caught and degraded gracefully without failing `/v1/chat/completions`.
- **IV. Config-Driven, Never Hardcoded**: PASS — `pg` and `@langchain/langgraph-checkpoint-postgres` are optional dynamic imports gated by `DATABASE_URL`; SQLite schema changes live in `schema.js` + migration `012`.
- **V. Evidence-Verified Change**: PASS — verified via targeted Vitest suites, `npx eslint .`, and live checks on port `20128`.

## Project Structure

### Documentation (this feature)

```text
specs/022-state-persistence-to-db/
├── spec.md
├── plan.md
└── data-model.md
```

### Source Code (repository root)

```text
src/
├── lib/db/
│   ├── schema.js                                    # SCHEMA_VERSION = 14; add chatSessions, comboTraces
│   ├── migrations/012-state-persistence-to-db.js    # Create chatSessions & comboTraces tables/indexes
│   ├── migrations/index.js                          # Register migration 012
│   ├── postgres.js                                  # Optional pg Pool, DDL/migration runner, pgvector probe
│   └── repos/
│       ├── chatSessionsRepo.js                      # SQLite CRUD for Basic Chat sessions
│       ├── comboTracesRepo.js                       # SQLite/Postgres ring-capped (100) comboTraces
│       ├── usageRepo.js                             # Dual-target (Postgres when DATABASE_URL, else SQLite)
│       ├── requestDetailsRepo.js                    # Dual-target (Postgres JSONB when DATABASE_URL, else SQLite)
│       ├── responseCacheRepo.js                     # SQLite L2 adapter
│       ├── agentMemoriesRepo.js                     # Unify Supabase/Postgres pgvector + SQLite fallback
│       └── {jevLogs,tokenSaver,skillPick,mcpCall,promptInstruction,agentRuns,modelAgentRuns,agentWorkflows,codeModeRuns,delegationAlerts}Repo.js
├── lib/cache/
│   ├── postgresResponseCacheStore.js                # New Postgres (+ pgvector) L2 cache adapter
│   └── selectResponseCacheStore.js                  # Select Redis -> Postgres -> SQLite
├── app/api/
│   ├── basic-chat/sessions/route.js                 # GET, POST, PUT, DELETE (cookie-auth)
│   ├── cli-tools/presets/route.js                   # GET, PUT (kv scope: cliEndpointPresets)
│   └── translator/{save,load}/route.js              # Read/write DB (+ legacy disk fallback)
├── app/(dashboard)/dashboard/
│   ├── basic-chat/BasicChatPageClient.js            # Replace localStorage with API + 1-time migration
│   └── cli-tools/components/{cliEndpointPresets.js,EndpointPresetControl.js}
├── sse/services/
│   ├── antigravityQuota.js                          # Persist/hydrate strikeBlocks via kv
│   ├── keyLimits.js                                 # Read period usage via usageRepo (Postgres-aware)
│   └── connectionBudget.js                          # Read period usage via usageRepo (Postgres-aware)
└── lib/modelCatalog/sync.js                         # Persist catalog to kv + keep memory cache

open-sse/
├── services/comboTrace.js                           # Fail-open DB persistence adapter + boot hydrate
├── services/memoryGraph.js                          # PostgresSaver when DATABASE_URL, else SqliteSaver
├── providers/catalogOverride.js                     # Sync RAM cache hydrated from kv / file fallback
└── utils/requestLogger.js                           # Optional DB sink for ENABLE_REQUEST_LOGS

tests/unit/
├── state-persistence-to-db.test.js
└── postgres-dataplane-offload.test.js
```

## Phased Rollout

### Phase 1 — SQLite User Data Consolidation (`P1`: Basic Chat + CLI Endpoint Presets)
1. Bump `SCHEMA_VERSION` to `14` in `src/lib/db/schema.js`; add `chatSessions` and `comboTraces` table definitions.
2. Add `src/lib/db/migrations/012-state-persistence-to-db.js` and register in `src/lib/db/migrations/index.js`.
3. Implement `chatSessionsRepo.js` + `/api/basic-chat/sessions/route.js` and migrate `BasicChatPageClient.js` off `localStorage` (with idempotent 1-time import).
4. Implement `/api/cli-tools/presets/route.js` backed by `kv('cliEndpointPresets', ...)` and migrate `cliEndpointPresets.js` / `EndpointPresetControl.js`.

### Phase 2 — Runtime Resilience & Debug Logs (`P2`: Strike Blocks, Combo Traces, Translator/Request Logs)
1. Update `antigravityQuota.js` to persist active `strikeBlocks` to `kv('antigravityStrikeBlocks', ...)` and hydrate non-expired blocks on boot/first access.
2. Implement `comboTracesRepo.js` and wire fail-open async persistence + boot hydration into `open-sse/services/comboTrace.js` (capped at 100 rows).
3. Update `/api/translator/{save,load}` to use `kv('translatorLogs', file)` with legacy disk fallback.
4. Add fail-open DB sink option to `open-sse/utils/requestLogger.js` (capped/pruned) when `ENABLE_REQUEST_LOGS=true`.

### Phase 3 — Catalog Cache Consolidation (`P3`)
1. Update `src/lib/modelCatalog/sync.js` and `open-sse/providers/catalogOverride.js` to store catalog overrides in `kv('modelCatalog', ...)` while keeping synchronous in-memory lookup.

### Phase 4 — Optional Postgres Data-Plane, Vector & Telemetry Offload (`P2`, gated by `DATABASE_URL`)
1. **Postgres Core (`src/lib/db/postgres.js`)**: Lazy-load `pg` Pool when `DATABASE_URL` is set; run idempotent Postgres DDL for data-plane tables and probe `CREATE EXTENSION IF NOT EXISTS vector` (`pgvector`).
2. **Vector & Cache Offload**:
   - Add `src/lib/cache/postgresResponseCacheStore.js` (with `pgvector` cosine search when available) and wire into `selectResponseCacheStore.js`.
   - Unify `agentMemoriesRepo.js` so `DATABASE_URL` uses the same Postgres + `pgvector` path as `JEV_SUPABASE_URL`.
3. **High-Write Usage & Payload Offload**:
   - Route `usageRepo.js` (`usageHistory`, `usageDaily`), `keyLimits.js` (`readKeyUsage`), `connectionBudget.js` (`readConnectionUsage`), and `requestDetailsRepo.js` (`JSONB` payloads) to Postgres when `DATABASE_URL` is active.
4. **Telemetry & Agent Execution Offload**:
   - Route `*Hourly` rollups (`jevHourly`, `skillPickHourly`, `tokenSaverHourly`, `promptInstructionHourly`, `mcpCallHourly`), audit/event logs (`jevLogs`, `jevBreakerEvents`, `pxpipeEvents`, `delegationAlerts`, `codeModeRuns`, `agentRunInterventions`, `comboTraces`), and agent run history (`agentRuns`, `modelAgentRuns`, `agentWorkflowRuns`) to Postgres when `DATABASE_URL` is active.
   - Update `open-sse/services/memoryGraph.js` to use `PostgresSaver` (`@langchain/langgraph-checkpoint-postgres`) when `DATABASE_URL` is set, keeping `memory.sqlite` as fallback.
