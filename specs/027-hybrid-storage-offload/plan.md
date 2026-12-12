# Implementation Plan: Hybrid Storage Offload (SQLite + Postgres Supabase)

**Branch**: `027-hybrid-storage-offload` | **Date**: 2026-12-12 | **Spec**: specs/027-hybrid-storage-offload/spec.md

**Input**: Feature specification from `/specs/027-hybrid-storage-offload/spec.md`

## Summary

Giảm tải SQLite bằng cách offload các bảng heavy/append-only (jevLogs, jevHourly, jevBreakerEvents, agentMemories, mcpCalls, usage, codeModeRuns) sang Postgres (DATABASE_URL) → fallback Supabase REST (JEV_SUPABASE_URL) → fallback SQLite. Transactional data (settings, providers, keys, combos, users, mcpServers) giữ trên SQLite. Pattern fail-open đã có sẵn ở agentMemoriesRepo và jevLogs; cần mở rộng + health endpoint + migration.

## Technical Context

**Language/Version**: JavaScript (Node.js), Next.js 16
**Primary Dependencies**: better-sqlite3 (SQLite), pg (Postgres, lazy), fetch (Supabase REST)
**Storage**: SQLite (primary, transactional) + Postgres/Supabase (heavy data-plane)
**Testing**: Vitest (tests/unit)
**Target Platform**: Node.js server (localhost + remote)
**Performance Goals**: p95 latency không tăng > 5%; SQLite size tăng < 20% cho 10k request
**Constraints**: fail-open (không block request khi backend down); không push raw prompts/responses; idempotent upsert
**Scale/Scope**: ~7 heavy tables, ~6 transactional tables giữ SQLite

## Constitution Check

- Principle III (fail-open): offload là best-effort, fallback SQLite. ✅
- Principle V (evidence): mỗi task có test. ✅
- Không thêm dependency mới (pg đã có, fetch built-in). ✅

## Project Structure

```text
specs/027-hybrid-storage-offload/
├── plan.md
├── spec.md
├── tasks.md
└── checklists/requirements.md

src/lib/db/
├── postgres.js              # isPostgresEnabled, pgQuery, getPgPool (existing)
├── supabaseRest.js          # NEW: REST client cho JEV_SUPABASE_URL
├── storageBackend.js        # NEW: abstraction + health per-table
└── repos/
    ├── agentMemoriesRepo.js # existing (supabaseEnabled)
    ├── mcpCallRepo.js       # add offload
    ├── usageRepo.js         # add offload (if exists)
    └── codeModeRunsRepo.js  # add offload

src/lib/jevLogs.js           # existing (pushJevMetrics)
src/app/api/health/route.js  # extend: per-table backend health
src/lib/db/migrate.js        # add Postgres/Supabase schema migration
```

## Phases

### Phase 0: Research & Baseline
- Xác nhận env vars, schema hiện có trên Supabase, baseline SQLite size.

### Phase 1: Foundational (Supabase REST client + storage backend abstraction)
- Tạo `supabaseRest.js` (fetch wrapper với apikey/Authorization, upsert).
- Tạo `storageBackend.js` (per-table backend selection + health).

### Phase 2: US1 — Offload heavy tables
- Mở rộng pattern sang mcpCallRepo, usageRepo, codeModeRunsRepo.
- Migration script tạo schema trên Postgres/Supabase.

### Phase 3: US2 — Giữ transactional data trên SQLite (verify, không đổi)
- Audit đảm bảo config tables không đi qua offload.

### Phase 4: US3 — Health endpoint + control
- Extend `/api/health` với per-table backend status.
- Hot-reload env/config toggle.

### Phase 5: Polish & Tests
- Unit tests cho fallback, idempotent push, health endpoint.
- Integration test end-to-end.

### Phase 7: Supabase REST fallback cho các repo còn thiếu

8 repos đã có Postgres fallback nhưng thiếu Supabase REST fallback (agentRuns, agentWorkflows, modelAgentRuns, comboTraces, delegationAlerts, requestDetails, promptInstruction, tokenSaver). Thêm theo pattern mcpCallRepo.js: import supabaseRest, thêm nhánh `if (supabaseEnabled())` sau `isPostgresEnabled()`, fallback SQLite.

Plus skillPickHourly, memoryRelations, memoryEvents (tạo repo nếu chưa có).

Tests unit cho fallback + idempotent.

### Phase 8: SQLite Performance (WAL + busy_timeout)

Bật WAL mode và busy_timeout trong driver/adapter để giảm write contention khi concurrent. Quick win, không đổi schema.

### Phase 9: Read path Supabase cho heavy repos

Các repos đã có write-path push lên Supabase (Phase 7) nhưng read path chỉ Postgres/SQLite. Thêm Supabase REST read branch (supabaseGet) với fallback SQLite, để Supabase-only (không DATABASE_URL) đọc được dữ liệu.

### Phase 10: Integration test & verification

Chạy 10k request, đo SQLite size + latency p95, verify fallback khi Supabase down.

### Phase 11: RLS Policies (Security)

Thêm RLS policies trên các heavy tables để anon/authenticated bị block, service role bypass (đã default). Tạo policy "service role only" hoặc per-user policies.

### Phase 12: Hot-reload env (verify)

Xác nhận supabaseRest/storageBackend đọc env động (đã implement). Thêm test.

### Phase 13: Read path Supabase cho heavy repos

Thêm supabaseGet read branch vào các repos còn thiếu (comboTraces, requestDetails, delegationAlerts, agentRuns, ...).

### Phase 14: Dashboard widget

UI component hiển thị storage backend status từ /api/health.

### Phase 15: Vector search optimization

Đảm bảo agentMemories embedding insert qua Supabase REST convert đúng vector type; test match_agent_memories RPC.
