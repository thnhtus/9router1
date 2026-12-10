# Feature Specification: Dual-Store Persistence (SQLite Control-Plane + Optional Postgres Data-Plane)

**Feature Branch**: `022-state-persistence-to-db`

**Created**: 2026-12-10

**Status**: Draft

**Input**: User description: "đánh giá lại toàn bộ codebase xem các phần nào có thể đem xuống db được không — dùng speckit.specify để lên plan đi — cập nhật thêm kiến trúc offload các bảng ghi nhiều/vector/telemetry sang Postgres để giảm tải SQLite"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Persist Basic Chat Sessions & Drafts in SQLite (Priority: P1)

As a user using `/dashboard/basic-chat` across different browsers, devices (LAN/tunnel), or after clearing browser cache, I want my chat sessions, messages, active selection, and draft to be persisted in `data.sqlite` instead of `window.localStorage`, with automatic one-time migration of any existing `localStorage` sessions.

**Why this priority**: Chat history is user-authored data; losing it when switching browsers or clearing site data is the highest-impact persistence gap in the current codebase.

**Independent Test**: Create a chat session and send messages in `/dashboard/basic-chat`, open the dashboard from a second browser or incognito window, and verify the exact session list and message history load from the server DB.

**Acceptance Scenarios**:

1. **Given** a user with existing `basic-chat` sessions in `localStorage`, **When** `/dashboard/basic-chat` loads and the DB has no sessions yet, **Then** the UI uploads the `localStorage` sessions to the backend API once and marks migration complete so they are not duplicated.
2. **Given** a user creates, renames, updates, or deletes a chat session in `/dashboard/basic-chat`, **When** the action completes, **Then** the change is persisted in `data.sqlite` via authenticated dashboard APIs (`GET/POST/PUT/DELETE /api/basic-chat/sessions`).
3. **Given** the DB is temporarily unreachable or slow, **When** the user types a draft or views the page, **Then** the UI degrades gracefully without crashing.

---

### User Story 2 - Persist CLI Endpoint Presets in SQLite (Priority: P1)

As a user configuring CLI tool endpoints (`/dashboard/cli-tools`), I want my saved endpoint presets to be stored in `data.sqlite` (`kv` table) instead of `localStorage`, so presets are shared across browsers and included in DB backups.

**Why this priority**: Endpoint presets are configuration data used alongside `combos`, `apiKeys`, and `settings` which are already in SQLite.

**Independent Test**: Save a custom endpoint preset in `/dashboard/cli-tools`, open in another browser/incognito session, and verify the preset appears.

**Acceptance Scenarios**:

1. **Given** existing presets in `localStorage`, **When** the CLI tools preset control loads for the first time after upgrade, **Then** it syncs existing `localStorage` presets into `kv(scope='cliEndpointPresets')` via API.
2. **Given** a user adds or deletes an endpoint preset, **When** saved, **Then** the preset is persisted in `data.sqlite` and reflected on reload from any browser.

---

### User Story 3 - Persist Antigravity Strike Blocks & Combo Fallback Traces (Priority: P2)

As an operator running 9Router as a long-lived gateway, I want Antigravity 15-minute `strikeBlocks` and recent Combo Fallback Chain traces (`__comboTraces`) to survive process restarts in DB, so restarting the server neither re-hammers rate-limited accounts nor wipes the Fallback Chain monitor.

**Why this priority**: Prevents upstream 429 retry storms right after a restart and preserves operational observability on the dashboard.

**Independent Test**: Trigger a strike block (or seed one) and a combo fallback run, restart the server, and verify `strikeBlocks` (non-expired) and `listComboTraces()` still reflect the pre-restart state.

**Acceptance Scenarios**:

1. **Given** an active Antigravity strike block with `blockedUntil > now`, **When** the server restarts, **Then** `antigravityQuota.js` hydrates active blocks from `kv(scope='antigravityStrikeBlocks')` and continues skipping the blocked `(connectionId, model)` pair until expiry.
2. **Given** a completed or failed combo run in `comboTrace.js`, **When** the run finishes, **Then** it is persisted (async, fail-open) to `comboTraces` (capped at the latest 100 runs) and hydrated on boot/read.

---

### User Story 4 - Store Request Debug & Translator Logs in DB (Priority: P2)

As a developer debugging format translation or upstream payloads, I want `translator` snapshots (`logs/translator/*`) and optional `ENABLE_REQUEST_LOGS` payloads to be stored in DB (with a row/age cap) rather than loose files under `logs/`, so they can be inspected and pruned cleanly.

**Why this priority**: Eliminates unmanaged file growth in `logs/` and enables viewing/clearing translator snapshots directly from the dashboard.

**Independent Test**: Save translator payloads via `POST /api/translator/save` and read them back via `GET /api/translator/load`; verify they are stored in DB without creating `logs/translator/` files.

**Acceptance Scenarios**:

1. **Given** a request to `POST /api/translator/save`, **When** `file` and `content` are valid, **Then** the payload is upserted into `kv(scope='translatorLogs', key=file)` (or Postgres when configured) and `GET /api/translator/load` reads from DB (with fallback to legacy disk files if present).
2. **Given** `ENABLE_REQUEST_LOGS=true` in `requestLogger.js`, **When** a request session logs payloads, **Then** entries are written fail-open to DB (capped/pruned by retention) without blocking the streaming hot path.

---

### User Story 5 - Consolidate Model Catalog Override in DB (Priority: P3)

As a maintainer, I want `model-catalog.json` synced from `models.dev` to be stored in `data.sqlite` (`kv` with in-memory version cache) so `data.sqlite` is the single source of truth for backed-up config state.

**Why this priority**: Simplifies backup/restore and container volume management while keeping hot-path reads synchronous.

**Independent Test**: Run model catalog sync, verify `getCatalogModalities` and `getCatalogLimits` return synced values synchronously from in-memory cache backed by `kv`.

**Acceptance Scenarios**:

1. **Given** a `models.dev` catalog sync completes, **When** `catalogOverride.js` is queried synchronously on the hot path, **Then** it serves from its in-memory cache hydrated from `kv(scope='modelCatalog')` without performing async I/O per request.

---

### User Story 6 - Optional Postgres Data-Plane, Vector & Telemetry Offload (Priority: P2)

As an operator running 9Router under high concurrency or multi-instance deployments, I want to configure an optional `DATABASE_URL` (Postgres + optional `pgvector`) to offload high-write, large-blob, vector-search, and analytical/telemetry workloads from `data.sqlite`, while keeping SQLite as the zero-config default and fast local control-plane.

**Why this priority**: Eliminates `SQLITE_BUSY` write contention, `data.sqlite` file bloat/fragmentation (from `requestDetails` & `responseCache`), and JS-side full-scan cosine similarity in `agentMemories` / `responseCache`.

**Independent Test**: Boot 9Router with `DATABASE_URL` pointing to Postgres; send `/v1/chat/completions` requests, trigger semantic cache/memory retrieval, and verify `usageHistory`, `requestDetails`, `responseCache`, telemetry rollups, and `agentMemories` are written to and read from Postgres while `settings`/`combos`/`apiKeys` remain fast in local SQLite. Booting without `DATABASE_URL` continues to work identically on SQLite alone.

**Acceptance Scenarios**:

1. **Given** `DATABASE_URL` is unset, **When** 9Router boots and serves requests, **Then** zero Postgres connections are attempted and all data-plane/telemetry repos operate on `data.sqlite` as before.
2. **Given** `DATABASE_URL` is set, **When** high-write/telemetry/vector operations occur (`usageHistory`, `usageDaily`, `requestDetails`, `responseCache`, `responseCacheTelemetry`, `agentMemories`, `memoryRelations`, `memoryEvents`, `*Hourly` rollups, `jevLogs`, `jevBreakerEvents`, `pxpipeEvents`, `delegationAlerts`, `codeModeRuns`, `agentRuns`, `modelAgentRuns`, `agentWorkflowRuns`, `comboTraces`, LangGraph checkpoints), **Then** they route to Postgres (using `pgvector` when available) without touching `data.sqlite` for those writes.
3. **Given** Postgres becomes temporarily unreachable at runtime, **When** a telemetry, cache, or memory write/read fails, **Then** the request degrades gracefully (fail-open or fallback to SQLite/in-memory) without failing `/v1/chat/completions`.

---

### Edge Cases

- **Multi-driver compatibility**: All SQLite operations MUST work across `better-sqlite3`, `node:sqlite`, `bun:sqlite`, and `sql.js` (`src/lib/db/driver.js`). Postgres support (`pg`) MUST be lazy/optional so plain installs without Postgres never fail.
- **Hot-path performance & fail-open**: `open-sse/` routing (`comboTrace`, `antigravityQuota`, `catalogOverride`, `requestLogger`, `responseCache`) MUST remain fail-open.
- **`open-sse/` independence (Constitution Principle I)**: `open-sse/` modules MUST NOT import from `src/app/` or Next.js APIs.
- **Control-plane vs Data-plane boundary**: `settings`, `providerConnections`, `providerNodes`, `proxyPools`, `apiKeys`, `combos`, `skillsHub`, `skillProfiles`, `mcpServers`, `mcpProfiles`, `agentAutomations`, `agentWorkflows`, `chatSessions`, and config `kv` scopes MUST stay in local `data.sqlite` for sub-millisecond reads and offline resilience.
- **Data excluded from both DBs**: External CLI tool configs (`~/.cline`, `~/.codex`, `~/.claude`), Skills Hub filesystem bundles (`~/.agents/skills/`), Chromium browser profiles, MITM `aliases.json` read-replica, `consoleLogBuffer` realtime stream, and short-TTL (5s–60s) RAM caches (`keyLimits.windows`, `connectionBudget`, `routeCache`).

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST add `chatSessions` and `comboTraces` tables in `src/lib/db/schema.js` (`SCHEMA_VERSION = 14`) with migration `012-state-persistence-to-db.js`.
- **FR-002**: System MUST provide `chatSessionsRepo.js` and authenticated `/api/basic-chat/sessions` routes, and update `BasicChatPageClient.js` with one-time `localStorage` migration.
- **FR-003**: CLI endpoint presets MUST persist to `kv(scope='cliEndpointPresets')` via `/api/cli-tools/presets` with one-time `localStorage` migration.
- **FR-004**: `antigravityQuota.js` MUST persist active `strikeBlocks` to `kv(scope='antigravityStrikeBlocks')` and hydrate non-expired blocks on startup/first access.
- **FR-005**: `comboTrace.js` MUST persist completed/failed combo runs to `comboTracesRepo.js` (capped at 100 rows) via fail-open async writes.
- **FR-006**: `/api/translator/{save,load}` and `requestLogger.js` MUST support DB-backed storage with retention pruning and legacy disk fallback.
- **FR-007**: `modelCatalog/sync.js` and `catalogOverride.js` MUST store catalog overrides in `kv(scope='modelCatalog')` while preserving synchronous in-memory lookup.
- **FR-008**: System MUST provide an optional Postgres data-plane pool & migration runner (`src/lib/db/postgres.js`, gated by `DATABASE_URL`) using lazy `pg` import.
- **FR-009**: Data-plane repos (`usageRepo`, `requestDetailsRepo`, `responseCacheRepo`, `agentMemoriesRepo`, `jevLogs`, `*Hourly` telemetry, `agentRunsRepo`, `modelAgentRunsRepo`, `agentWorkflowsRepo` runs, `codeModeRunsRepo`, `delegationAlertsRepo`, `comboTracesRepo`) MUST route to Postgres when `DATABASE_URL` is active, with fail-open / SQLite fallback.
- **FR-010**: `selectResponseCacheStore.js` MUST support `postgresResponseCacheStoreAdapter` (with `pgvector` semantic lookup when extension is present) alongside SQLite and Redis.
- **FR-011**: `open-sse/services/memoryGraph.js` MUST use `@langchain/langgraph-checkpoint-postgres` (`PostgresSaver`) when `DATABASE_URL` is configured, falling back to `SqliteSaver` (`memory.sqlite`) otherwise.

### Key Entities

- **SQLite Control-Plane (`data.sqlite`)**: `chatSessions`, `kv` (`cliEndpointPresets`, `antigravityStrikeBlocks`, `translatorLogs`, `modelCatalog`), plus existing config tables.
- **Postgres Data-Plane (`DATABASE_URL`, optional)**: `usageHistory`, `usageDaily`, `requestDetails`, `responseCache`, `responseCacheTelemetry`, `agentMemories`, `memoryRelations`, `memoryEvents`, `jevLogs`, `jevHourly`, `skillPickHourly`, `tokenSaverHourly`, `promptInstructionHourly`, `mcpCallHourly`, `pxpipeEvents`, `jevBreakerEvents`, `delegationAlerts`, `codeModeRuns`, `agentRuns`, `agentRunInterventions`, `modelAgentRuns`, `agentWorkflowRuns`, `comboTraces`, and LangGraph checkpoint tables.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Basic Chat sessions and CLI endpoint presets survive browser cache clear and sync across browsers.
- **SC-002**: Active Antigravity `strikeBlocks` and last 100 `comboTraces` survive server restarts.
- **SC-003**: With `DATABASE_URL` enabled, concurrent `/v1/chat/completions` bursts produce zero `SQLITE_BUSY` errors and zero writes to `data.sqlite` for usage, cache, request details, telemetry, or agent run logs.
- **SC-004**: Without `DATABASE_URL`, all existing functionality works on `data.sqlite` with zero new required native dependencies.
- **SC-005**: All targeted Vitest tests pass, `npx eslint .` is clean on modified files, and live verification on port `20128` succeeds.
