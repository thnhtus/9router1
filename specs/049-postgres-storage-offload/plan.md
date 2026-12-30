# Implementation Plan: Selective Postgres/Supabase Offload (500 MB Free-Tier Budget)

**Branch**: `049-postgres-storage-offload` | **Date**: 2026-12-30 (revised from 2026-12-29) | **Spec**: `specs/049-postgres-storage-offload/spec.md`

**Input**:
- Original spec: `specs/049-postgres-storage-offload/spec.md`
- Re-evaluation report: `specs/049-postgres-storage-offload/re-evaluation-2026-12-30.md`
- Live Supabase DB measurement via `supabase-mcp` (2026-12-30): **631 MB total** (`661,788,339 bytes`), exceeding the **500 MB** Supabase Free database limit.

---

## Revision Summary (Why the Plan Changed)

The original 049 plan assumed offloading **all** large SQLite tables (~2.2 GB allocated) to Supabase Postgres. That assumption is **not viable** on the Supabase Free tier (**500 MB DB** cap, 7-day inactivity pause, no automatic backups):

- **Live Supabase DB is already over 500 MB at 631 MB**, and **`public.request_details` alone consumes 546 MB (86.5%)** from just 1,362 rows (~545 MB in TOAST).
- **Local SQLite (`~/.9router-dev/db/data.sqlite`) is ~2.76 GB** (~2.24 GB allocated + ~521 MB freelist): `requestDetails` (1,293 MB), `modelAgentRuns` (488 MB), `usageHistory` + 6 indexes (331 MB), `agentWorkflowTriggerEvents` (51 MB), `jevLogs` (19 MB), `kv` (17 MB).
- **Live runtime incident**: `DATABASE_URL` points to `db.dglmebbqxgreyxbpzesk.supabase.co` (`ENOTFOUND`), and hourly counter repos lack `pg → REST RPC` fallback, causing `storage_outbox` to accumulate failed retries.

**New strategy — Selective Cloud Offload + Local-First Lifecycle**:
- **Postgres / Supabase (Free 500 MB)** keeps **only small, high-value, relational/aggregated/operational data** (target steady-state **~15–70 MB**, soft warning at **300 MB**, hard circuit-breaker at **400 MB**).
- **Local SQLite** keeps **heavy raw payloads, full agent run bodies, high-volume raw usage ledger, raw debug logs, short-lived cache, and all transactional/config tables**, controlled by **scheduled retention + payload compression + controlled `VACUUM`**.

---

## Storage Tiering Matrix (Measured 2026-12-30)

### 1. Save to Postgres / Supabase (Offload — Target < 100 MB, Cap 300–400 MB)

Only compact, structured, relational, or aggregated tables belong on Supabase Free:

| Logical entity | Canonical Supabase table | Current Supabase size | Current SQLite size | Why keep on Postgres / Policy |
|---|---|---:|---:|---|
| `usageDaily` | `usage_daily` | 960 kB (193 rows) | 2.7 MB | Compact daily aggregates; long-term retention (`forever`). |
| `lifetimeCounter` | `app_meta` | 64 kB (1 row) | `_meta` | Single atomic counter key (`totalRequestsLifetime`). |
| `tokenSaverHourly` | `token_saver_hourly` | 320 kB (1,686 rows) | small | Hourly atomic counter (`token_saver_hourly_inc`). |
| `promptInstructionHourly` | `prompt_instruction_hourly` | 168 kB (830 rows) | small | Hourly atomic counter (`prompt_instruction_hourly_inc`). |
| `skillPickHourly` | `skill_pick_hourly` | 360 kB (1,666 rows) | small | Hourly atomic counter (`skill_pick_hourly_inc`). |
| `mcpCallHourly` | `mcp_call_hourly` | 200 kB (923 rows) | small | Hourly atomic counter (`mcp_call_hourly_inc`). |
| `jevHourly` | `jev_hourly` | 600 kB (1,129 rows) | small | Hourly JEV aggregate (`jev_hourly_inc`). |
| `jevBreakerEvents` | `jev_breaker_events` | 1.4 MB (2,008 rows) | small | Small event log; deduped by `(instance_id, local_id)`. |
| `agentMemories` | `agent_memories` | 1.5 MB (542 rows) | offloaded | Already offloaded; high cross-session value. |
| `comboTraces` | `combo_traces` | 344 kB (100 rows) | small (100 rows) | Hard-capped at **100 latest rows**; tiny footprint. |
| `agentRuns` | `agent_runs` | 1.0 MB (181 rows) | small | Operational run records; keep compact with retention. |
| `agentRunInterventions` | `agent_run_interventions` | 24 kB (0 rows) | small | Low volume operational history. |
| `agentWorkflowRuns` | `agent_workflow_runs` | 992 kB (407 rows) | small | Retention `14d` / max `500` rows. |
| `delegationAlerts` | `delegation_alerts` | 1.2 MB (1,366 rows) | small | Operational alerts; retention `14d`. |
| `agentWorkflowTriggerEvents` | `agent_workflow_trigger_events` | **50 MB** (27,265 rows) | 50.9 MB | **Keep with strict `14d` retention** (or shorten to `7d` if needed). Biggest allowed table. |

**Estimated steady-state Supabase total (without `request_details`, `model_agent_runs` full bulk, `usage_history` raw bulk, `jev_logs`)**: **~60 MB** right now (and ~10–30 MB once `agent_workflow_trigger_events` is pruned to 7–14 days and `*_archive_049` tables are dropped).

> **Note on `*_archive_049` tables on Supabase**: `agent_memories_archive_049` (648 kB), `jev_hourly_archive_049` (136 kB), `jev_breaker_events_archive_049` (16 kB), and empty `mcp_call_hourly_archive_049` / `usage_history_archive_049` / `usage_daily_archive_049` add ~0.8 MB. Safe to drop after owner confirmation.

### 2. Keep on Local SQLite (Do NOT Offload to Supabase Free)

Heavy payloads, high-volume raw logs/ledgers, short-TTL caches, and sensitive/config tables stay local:

| Logical entity / table | Current Supabase size | Current SQLite size | Why stay on SQLite & required lifecycle |
|---|---:|---:|---|
| **`requestDetails`** | **546 MB** (1,362 rows) ⚠️ | **1,293 MB** (1,000 rows) | Debug JSON payloads (avg 2.44 MB/row for `commandcode`). **Exceeds entire 500 MB free quota alone.** Stop writing to Postgres; keep local ring buffer (`maxRecords: 100–200`, `maxJsonSize: 128–256 KB/field`), enable compression, backup & delete/truncate oversized legacy rows. |
| **`modelAgentRuns`** | 1.7 MB (571 rows) | **488 MB** (69,582 rows) | Full `prompt` + `requests` + `output` text blobs can grow to 200–600 MB/30d during swarms. Keep full rows local with **both age-cap (14–30d, active preserved) and row-cap (e.g. 10–20k)** + text compression. *(Optional future: push metadata-only summary row without heavy blobs to Postgres.)* |
| **`usageHistory`** | 728 kB (602 rows) | **331 MB** (614,820 rows + 6 idx) | Raw per-request ledger grows too large for 500 MB (90d ≈ 150–190 MB with Postgres indexes). Keep raw ledger on SQLite with `90d` retention (or shorter if needed); **only `usage_daily` + hourly + `app_meta` lifetime counter go to Postgres**. Stop dual-write of raw `usage_history` to Supabase. |
| **`jevLogs`** | **11 MB** (1,097 rows) | 18.6 MB (1,081 rows) | Raw decision request/response JSON. Keep local with `14–30d` retention + compression; **only `jev_hourly` and `jev_breaker_events` stay on Postgres**. |
| `geminiThoughtSignatures` (`kv`) | — | ~16.6 MB (9,574 entries) | Short-lived cache (most expired). Keep SQLite; prune expired TTL `7d` + cap `10,000`. |
| Config & transactional tables (`settings`, `providerConnections`, `combos`, `apiKeys`, `mcp*`, `chatSessions`, `agentWorkflows`, `agentAutomations`, skills config) | — | small | Sensitive, low-latency, transactional; never depend on cloud free tier (matches FR-001). |
| `storage_outbox` | — | small (currently **747 rows** stuck) | Local durable retry queue for Tier 1 Postgres entities only. |

### 3. Out of Scope for 049 (Tracked Separately)

- **`~/.9router-dev/db/memory.sqlite` (~2.8 GB)**: LangGraph `checkpoints` (642k rows, 2.2 GB) + `writes` (1.55M rows, 513 MB) across 20 threads. Not `agent_memories`; needs its own retention/cleanup spec.
- **Old disk backups** (`db/*.bak-*` ~761 MB, `db/backups/` ~2.3 GB): retain 1–2 verified recent backups, delete older copies to reclaim ~3 GB on disk.
- **Future optional upgrade (if full cloud payload history is ever wanted)**:
  - **Cloudflare R2** (10 GB free, 0 egress) for compressed `requestDetails` / `modelAgentRuns` / `jevLogs` blobs with metadata pointers in SQLite/Postgres; OR
  - **Supabase Pro** ($25/mo, 8 GB DB) if zero-compromise cloud Postgres is preferred.

---

## Technical Context

**Language/Version**: JavaScript/Node.js ≥22.5 (Next.js 16 app, ESM scripts); browser UI unchanged.

**Primary Dependencies**: Existing Next.js app, `better-sqlite3` (optional native adapter), `pg` (optional dependency, lazy-loaded, required only when direct `DATABASE_URL` is set), existing Supabase REST helper `src/lib/db/supabaseRest.js`; no new infrastructure.

**Storage**:
- **Local SQLite** (`DATA_DIR`, `~/.9router-dev/db/data.sqlite`): primary for Tier 2 heavy tables + config/transactional tables + `kv` + `storage_outbox`.
- **Supabase Postgres** (Free 500 MB, via REST RPCs or direct pooler `DATABASE_URL`): primary for Tier 1 small relational/aggregate/operational tables only.

**Testing**: Vitest under `tests/unit/*.test.js` (`cd tests && npx vitest run <paths>`), mocked Supabase REST fetch for routing/fallback/RPC tests, in-memory SQLite temp DB for repos/migration; live smoke against the already-running server on port **20128** (never start a second server); `npx eslint` on changed files.

**Target Platform**: Self-hosted/local Node.js server (port 20128), Next.js API/dashboard, CLI maintenance scripts on macOS/Linux.

**Performance Goals**: No chat/request fail-open regression; Tier 1 accounting uses one transactional DB/RPC call per request; during a remote-store outage ≥99.9% chat requests still succeed via local fallback/outbox; Supabase DB stays **< 300 MB** soft target (**< 400 MB** hard guard).

**Constraints**: No new infrastructure; secrets are never logged; preserve existing request payload redaction/truncation; canonical Supabase tables are `snake_case`; migration/cleanup must be backup-before-delete; SQLite `VACUUM` only during controlled maintenance window; never start a new port; preserve fail-open constitution.

---

## Constitution Check

- **I. Provider-Agnostic Engine**: PASS — Changes stay within `src/lib/db/**`, `src/lib/jevLogs.js`, `src/lib/skillPickStats.js`, `scripts/**`, and `src/app/api/health/**`. No `open-sse/` engine or translator changes.
- **II. Format Fidelity Through Translators**: PASS — No provider format translators or model strings change.
- **III. Fail-Open, Degrade Gracefully**: PASS — Storage failures never fail chat/API. Tier 1 entities use durable SQLite fallback + outbox resync with `pg → REST RPC` fallback and connection-error backoff. Tier 2 heavy entities write locally to SQLite with bounded retention.
- **IV. Config-Driven, Never Hardcoded**: PASS — Per-entity offload targets driven by `src/lib/db/storage/entities.js` + env (`STORAGE_OFFLOAD_ENABLED`, `DATABASE_URL`, `JEV_SUPABASE_URL`/key, per-entity overrides, retention env vars).
- **V. Evidence-Verified Change**: PASS — Verified live via `supabase-mcp` (631 MB total, `request_details` 546 MB), unit tests, eslint, health check on port 20128, and post-cleanup byte-size measurements.

---

## Revised Implementation Phases

### Phase A — Stop Bleeding & Fix Live Supabase Quota / Outbox Incident (Immediate)
1. **Route Tier 2 heavy entities back to SQLite by default** in `src/lib/db/storage/entities.js` and `src/lib/db/storage/resolver.js`:
   - Set default backend to `sqlite` (opt-in remote only when explicitly enabled via env override) for: `requestDetails`, `modelAgentRuns`, `usageHistory`, `jevLogs`.
   - Keep Tier 1 entities on Postgres/Supabase: `usageDaily`, `lifetimeCounter`, `tokenSaverHourly`, `promptInstructionHourly`, `skillPickHourly`, `mcpCallHourly`, `jevHourly`, `jevBreakerEvents`, `agentMemories`, `comboTraces`, `agentRuns`, `agentRunInterventions`, `agentWorkflowRuns`, `delegationAlerts`, `agentWorkflowTriggerEvents`.
2. **Fix `pg → REST RPC` fallback & connection-error backoff** (from `re-evaluation-2026-12-30.md` §4):
   - Update hourly counter repos (`tokenSaverRepo.js`, `promptInstructionRepo.js`, `skillPickStats.js`, `mcpCallRepo.js`, `jevLogs.js`) so when `DATABASE_URL` fails (`ENOTFOUND`, `ECONNREFUSED`, `ETIMEDOUT`, etc.), `sendRemote()` falls back to Supabase REST RPC instead of throwing into outbox forever.
   - Extend `markBackendError` in `src/lib/db/storage/resolver.js` to apply backoff on connection/DNS errors, not only schema/404 config errors.
   - Ops option (owner): switch `DATABASE_URL` in `.env` to Supabase Supavisor **pooler** IPv4 URI (or unset it to use REST RPC directly).
   - Drain and verify `storage_outbox` drops to `0` pending rows.
3. **Reclaim Supabase quota (631 MB → < 100 MB)** *(requires explicit owner confirmation + backup if needed)*:
   - Stop writes to `public.request_details` first (Step 1).
   - Confirm whether `public.request_details` (546 MB) can be truncated/cleared on Supabase; optionally also truncate/prune `public.jev_logs` (11 MB), `public.model_agent_runs` (1.7 MB), `public.usage_history` (728 kB), and apply 7–14d retention on `public.agent_workflow_trigger_events` (50 MB).
   - Drop obsolete `*_archive_049` tables (~0.8 MB) once confirmed unused.
   - Re-measure via `pg_database_size(current_database())` — target **< 100 MB**.

### Phase B — Local SQLite Lifecycle (Prevent Unbounded Growth)
1. **Independent scheduled retention** (do not rely on write-path triggers that freeze legacy tables):
   - Run periodic prune in `src/lib/db/storage/worker.js` for:
     - `requestDetails`: enforce `observabilityMaxRecords` (recommend `100–200`) and tighter `observabilityMaxJsonSize` (recommend `128–256 KB/field`).
     - `modelAgentRuns`: enforce both **age-cap (14–30d, preserve active `queued`/`running`)** and **row-cap (e.g. 10–20k)**.
     - `usageHistory`: prune rows older than `90d` (keep `usageDaily` + hourly + `lifetimeCounter` forever on Supabase).
     - `jevLogs`: prune rows older than `14–30d`.
     - `comboTraces`: keep `100` latest rows (already working).
     - `kv` scope `gemini_thought_signatures`: prune expired TTL `7d` + cap `10,000`.
2. **Payload compression (optional but recommended for SQLite size)**:
   - Gzip-compress large JSON/text payloads on `requestDetails.data`, `modelAgentRuns.prompt/requests/output`, and `jevLogs.request/response`.
3. **Backup + controlled cleanup + `VACUUM`**:
   - Take timestamped consistent backup (`sqlite3 data.sqlite ".backup '...'"`).
   - During maintenance window on port **20128**, run cleanup + `VACUUM` to reclaim freelist (521 MB+) and pruned legacy payloads.

### Phase C — Update Migration CLI, Health Telemetry & Quota Guardrails
1. **Update `scripts/migrate-heavy-storage.mjs`**:
   - Remove `requestDetails`, `modelAgentRuns`, `usageHistory`, and `jevLogs` from default bulk-migrate entity list (keep selectable only behind explicit flag with a size warning for paid/Pro Postgres targets).
   - Focus default migration/verify on Tier 1 entities only.
2. **Add Supabase size/health visibility in `/api/health`** (`src/lib/db/storageBackend.js`, `src/app/api/health/route.js`):
   - Report `storage.tier` per entity (`postgres_tier1` vs `sqlite_local`) so operators clearly see intentional local tables vs degraded fallbacks.
   - Surface `storage_outbox` pending count and alert if outbox grows continuously or Postgres hits connection backoff.
3. **Add doc updates for sibling spec files** (once owner approves the revised split):
   - `spec.md`: revise FR-002/FR-003 and SC-002 to reflect the 500 MB Free-tier constraint.
   - `data-model.md`: mark `request_details`, `model_agent_runs`, `usage_history`, `jev_logs` as local-by-default (`sqlite`) and optional for Pro/direct Postgres.
   - `tasks.md`: replace bulk-copy tasks for the 4 heavy tables with Phase A/B tasks above.

---

## Target Outcome Summary

| Metric | Before (2026-12-30) | After Revised Plan |
|---|---|---|
| Supabase DB size | **631 MB** (over 500 MB limit!) | **~15–70 MB** (< 15% of 500 MB) |
| Largest Supabase table | `request_details` (546 MB) | `agent_workflow_trigger_events` (≤ 50 MB, 7–14d cap) |
| `storage_outbox` stuck rows | **747 rows** (growing, `ENOTFOUND`) | **0 rows** (REST RPC fallback + pooler fix) |
| Local SQLite (`data.sqlite`) | **~2.76 GB** (521 MB freelist) | Controlled via retention + compression + `VACUUM` |
| Config & transactional tables | SQLite | SQLite (unchanged) |

---

## Rollback / Safety Notes

- `STORAGE_OFFLOAD_ENABLED=false` routes all Tier 1 entities back to SQLite without disabling `agent_memories`.
- Never truncate/drop `public.request_details` or run SQLite cleanup/`VACUUM` without explicit owner confirmation and verified backup where history is needed.
- Never start a second server/port; live verification uses existing port **20128**.
- For full payload history beyond local disk, evaluate **Cloudflare R2** (10 GB free) or **Supabase Pro** (8 GB DB) in a separate spec.
