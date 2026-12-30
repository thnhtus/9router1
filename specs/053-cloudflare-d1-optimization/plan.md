# Implementation Plan: Cloudflare D1 Optimization & Optional Offload Backend

**Branch**: `053-cloudflare-d1-optimization` | **Date**: 2026-12-30 | **Spec**: [spec.md](file:///Users/thanhtu1/persona/9router1/specs/053-cloudflare-d1-optimization/spec.md)

**Input**: Feature specification from `/specs/053-cloudflare-d1-optimization/spec.md`

## Summary

Tối ưu trực tiếp cách `cloud/` Worker sử dụng Cloudflare D1 (tách `machine_providers` để cập nhật atomic từng provider, bổ sung bảng rollup `usage_hourly` ghi fail-open qua `ctx.waitUntil`, giới hạn kích thước `requestCache` trong isolate) và tùy chọn bổ sung `d1Rest.js` làm backend offload Tier 1 (`postgres > supabase > d1 > sqlite`) cho app Next.js chính mà vẫn giữ transactional tables & heavy raw logs trên SQLite local.

## Technical Context

**Language/Version**: JavaScript (ESM) — Cloudflare Workers runtime (`compatibility_date = "2024-09-23"`, `nodejs_compat`) cho `cloud/`; Node.js/Bun (Next.js 16) cho `src/`.

**Primary Dependencies**:
- `cloud/`: Wrangler / Cloudflare D1 binding (`env.DB`), `open-sse` shared translators.
- `src/`: built-in `fetch`, `AbortSignal.timeout`, existing `src/lib/db/storage/*` (`resolver.js`, `outbox.js`, `observabilityQueue.js`, `mapping.js`).

**Storage**:
- Cloudflare D1 (`proxy-db`, binding `DB`) cho `cloud/`.
- Local SQLite (`bun:sqlite` / `better-sqlite3` / `node:sqlite` / `sql.js`) + optional remote Postgres / Supabase REST / D1 REST API cho `src/`.

**Testing**: Vitest (`vitest.config.mjs`) với mock D1 binding (`prepare().bind().first()/all()/run()`) và mock `fetch` cho D1 REST API.

**Target Platform**: Cloudflare Workers (`cloud/`) + self-hosted Node.js/Bun server (`src/`).

**Project Type**: Dual-component (edge worker + Next.js web/proxy app).

**Constraints**:
- Fail-open: lỗi D1 không bao giờ làm fail request LLM proxy chính.
- Backward-compatible: dual-read `machines.data` cũ trong giai đoạn chuyển tiếp.
- Không đẩy raw heavy payloads (`requestDetails`, `modelAgentRuns`, `jevLogs`, `usageHistory`) sang D1.
- Không tạo/hardcode secret trong repo; dùng env server-side (`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_D1_DATABASE_ID`, `CLOUDFLARE_API_TOKEN`).

**Scale/Scope**:
- Phục vụ tối ưu `cloud/` Worker hiện có + opt-in Tier 1 offload cho các bảng rollup nhỏ.
- Chưa tạo D1 database trên tài khoản Cloudflare hiện tại (`databases: []` kiểm tra qua Cloudflare MCP ngày 2026-12-30).

## Constitution Check

- **Local-first & Fail-open**: Đạt — transactional tables giữ trên SQLite local; D1 ghi usage qua `ctx.waitUntil` và ghi Tier 1 qua `durable_sqlite_outbox` / `bounded_memory_queue`.
- **Zero Regression / Backward Compatibility**: Đạt — dual-read `machines.data` trước khi chuyển hoàn toàn sang `machine_providers`.
- **Minimal Blast Radius**: Đạt — Phase 1–3 chỉ sửa `cloud/` và thêm unit test; Phase 4 (P3) độc lập trong `src/lib/db/`.

## Project Structure

### Documentation (this feature)

```text
specs/053-cloudflare-d1-optimization/
├── spec.md              # Feature specification
├── plan.md              # This file
└── tasks.md             # Actionable tasks by user story
```

### Source Code (repository root)

```text
cloud/
├── wrangler.toml                          # D1 database binding (proxy-db) — cập nhật database_id sau khi tạo D1
├── migrations/
│   ├── 0001_init.sql                      # Bảng machines hiện có
│   └── 0002_machine_providers_and_usage.sql  # [NEW] Bảng machine_providers + usage_hourly + indexes
└── src/
    ├── index.js                           # [MODIFY] Thêm route GET /sync/:machineId/usage (optional)
    ├── handlers/
    │   ├── sync.js                        # [MODIFY] Dual-read/write machine_providers + /sync/:machineId/usage
    │   ├── chat.js                        # [MODIFY] Dùng updateMachineProvider() + ghi usage rollup qua ctx.waitUntil
    │   └── cleanup.js                     # [MODIFY] Xóa orphan machine_providers + usage_hourly quá retention
    └── services/
        ├── storage.js                     # [MODIFY] Atomic provider CRUD + bounded requestCache eviction
        └── usage.js                       # [NEW] Upsert/query usage_hourly fail-open

src/lib/db/                                # (Phase 6 / US4 - P3, optional)
├── d1Rest.js                              # [NEW] Cloudflare D1 HTTP REST client
└── storage/
    ├── d1Remote.js                        # [NEW] Wrapper entity-level cho D1 (markBackendSuccess/Error)
    ├── resolver.js                        # [MODIFY] Thêm fallback backend "d1" sau "supabase"
    └── storageBackend.js                  # [MODIFY] Báo cáo d1 health telemetry

.env.example                               # [MODIFY] Document CLOUDFLARE_* optional env vars (P3)

tests/unit/
├── cloud-storage-d1.test.js               # [NEW] Test atomic provider updates, dual-read, cache eviction, cleanup
├── cloud-usage-hourly.test.js             # [NEW] Test usage_hourly upsert & fail-open behavior
└── d1-offload-resolver.test.js            # [NEW] Test d1Rest + resolver priority/backoff/fallback
```

**Structure Decision**: Giữ nguyên ranh giới giữa `cloud/` (Cloudflare Worker) và `src/lib/db/` (Next.js app). Toàn bộ P1/P2 nằm gọn trong `cloud/`, P3 mở rộng `src/lib/db/` theo đúng pattern của `supabaseRest.js` + `storage/remote.js`.

## Rollout Phases

1. **Provisioning (manual / MCP gate)**: Tạo D1 database `proxy-db` trên Cloudflare account `cfe28d4cd54f3fd22050f9d1c3b183a2`, điền `database_id` vào `cloud/wrangler.toml`, chạy `0001_init.sql` và `0002_machine_providers_and_usage.sql`.
2. **US1 (P1 - MVP)**: Migration + atomic `machine_providers` + dual-read + cập nhật `chat.js` / `sync.js` / `cleanup.js` + tests.
3. **US2 (P2)**: `usage_hourly` service + hook `ctx.waitUntil` trong `chat.js` + endpoint đọc usage + tests.
4. **US3 (P2)**: Bounded `requestCache` với TTL & FIFO eviction trong `cloud/src/services/storage.js` + tests.
5. **US4 (P3 - optional)**: `src/lib/db/d1Rest.js` + `storage/d1Remote.js` + tích hợp `resolver.js` / `storageBackend.js` + `.env.example` + tests.

## Complexity Tracking

Không có vi phạm Constitution nào cần ngoại lệ.
