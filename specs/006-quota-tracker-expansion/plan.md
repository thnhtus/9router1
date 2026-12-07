# Implementation Plan: Quota Tracker Expansion — all active providers

**Branch**: `006-quota-tracker-expansion` | **Date**: 2026-12-07 | **Spec**: [spec.md](spec.md) | **Branch pointer**: `.specify/feature.json` → `specs/006-quota-tracker-expansion`

## Summary

Quota tracker hiện chỉ phủ **29/130** active provider (thiếu 101, trong đó 18 provider có endpoint quota/balance thật đã catalog). Mở rộng theo **ba nguồn quota** (account-quota, rate-limit-header, unavailable) với **envelope thống nhất + field additive**, giữ backward-compat cho `GET /api/usage/[connectionId]` và `GET /api/providers/client`, mở UI để render "not available" state. Không bịa số, không scrape web dashboard, không gọi admin-only key.

## Technical Context

**Language/Version**: Node.js ≥22.5 (ESM, `import`), TypeScript KHÔNG (repo là JS) — app dùng Next.js 16 App Router, engine riêng `open-sse/`.

**Primary Dependencies**: Next.js 16, Zod, React 19, lucide-react, `lucide-react` icons; không thêm dependency mới.

**Storage**: Không có server quota table (verified). Quota fetch live per-connection; cache phía client (`localStorage` key `quotaCacheData` — `src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js`). Thêm: bounded in-memory rate-limit-header cache (process-local, TTL 10 min, max 1000 entry) trong `open-sse/` (open-sse không import app code → fail-open, không persisted).

**Testing**: Vitest, package độc lập `tests/` (không import app code). `cd tests && npx vitest run <path>`. Known baseline: `unit/claude-usage-refresh.test.js` 1/2 (known-fail), `unit/open-sse/chatCore/execute.js` 14/27, `unit/open-sse/combo-executors.js` 12/50.

**Target Platform**: macOS/Linux desktop Next.js app; dev instance đang chạy tại `http://127.0.0.1:20128` (PID 93257, port 20128) — **không mở port mới**.

**Project Type**: web-service (Next.js monorepo, dual package root `./` + `./open-sse`).

**Performance Goals**: coverage check (130-provider enumeration) < 1s; per-connection quota fetch giữ nguyên timeout hiện có; rate-limit-header cache zero-upstream-call (chỉ đọc header đã có từ request gần nhất).

**Constraints**:
- open-sse **không import** `src/app` (constitution §4 — verified: `rg "src/app" open-sse/` → no import).
- Fail-open: lỗi quota phải return `supported:false` + `reason`, không crash chat.
- Additive-only: response mới không bỏ field cũ (constitution §9 no silent data loss).
- Registry flags là nguồn data (constitution §6 — không hardcode provider list).

**Scale/Scope**: 130 active providers; 29 already have handler; ~18 có endpoint thật (catalog `docs/quota-tracker-active-inventory.json`); 52 apikey + 35 freeTier chủ yếu chỉ có rate-limit-headers.

## Constitution Check

Gates (theo `.specify/memory/constitution.md`, không version → active):

| § | Rule | Plan compliance |
|---|------|-----------------|
| 1 | Evidence-verified | Mọi task có acceptance (run/test/live evidence); không "should work". Live smoke trên port 20128 hiện có. |
| 3 | No hardcoded secrets | Không thêm secret; admin-only key (OpenAI/Anthropic admin) **không implement** (Q1). |
| 4 | open-sse independent | Normalizer/header-cache/route-logic đặt trong `open-sse/`; app route chỉ re-export. Không import `src/app`. |
| 5 | No data-loss on error | Cache header TTL + fail-open; lỗi quota không xoá/quá-trì dữ liệu hiện có; additive fields. |
| 6 | Config/registry driven | `usage`/`usageApikey` flags + map source từ registry; không viết `if(provider==='groq')` mới. |
| 7 | Minimal scope | Chỉ quota tracker; không chạm prompt injection, chat, routing. |
| 8 | No silent data loss | Unsupported vẫn expose `supported:false`+`reason`, không bỏ entry. |
| 9 | No breaking API | Additive fields; legacy `quotas` object giữ nguyên; client cache cũ đọc được. |

**GATE status: PASS** — không violation cần justification.

## Project Structure

### Documentation (this feature)
```
specs/006-quota-tracker-expansion/
├── plan.md              # this file
├── research.md          # Phase 0
├── data-model.md        # Phase 1
├── quickstart.md        # Phase 1
├── clarifications.md    # /speckit.clarify
├── tasks.md             # /speckit.tasks (separate)
└── contracts/
    ├── quota-response.md
    └── providers-client-contract.md
```

### Source Code (concrete paths, no placeholders)
```
open-sse/
├── services/usage.js       # EXISTING dispatcher (USAGE_HANDLERS + getUsageForProvider) — keep API
├── services/usage/normalize.js      # NEW: normalizeUsage(raw, ctx) → envelope v1
├── services/quotaSources.js         # NEW: resolveQuotaSource(provider) → account-quota|rate-limit-header|unavailable
├── utils/rateLimitHeaderCache.js    # NEW: bounded in-memory header cache (TTL 10min, max 1000)
└── providers/registry/*.js          # flag edits: add `features.usageRateLimit:true` (config-driven)
src/app/
├── api/usage/[connectionId]/route.js  # edit: return normalized envelope + unsupported
├── api/providers/client/route.js      # edit: usageSource + include unsupported-eligible
└── (dashboard)/dashboard/quota/…      # edit UI: Supported/Unavailable badge + reason
scripts/
└── regenerate-quota-inventory.mjs   # NEW (does not exist yet): regenerate docs/quota-tracker-active-inventory.{json,md}
                                     #     and emit `usageSource` per entry
tests/unit/
├── quota-normalizer.test.js            # open-sse/services/usage/normalize.js
├── quota-source-matrix.test.js         # inventory × registry flags → exactly one source
├── rate-limit-header-cache.test.js     # TTL + eviction + no cross-connection bleed
└── quota-coverage-two-way.test.js      # SC-001: inventory ids ↔ providers-client ids
```

**Structure Decision**: Follows existing dual-root (app `src/app` + engine `open-sse`) — engine code in `open-sse`, thin app routes, shared flags in `src/shared/constants/providers.js`. No new package.

## Phase Batches (implementation order)

- **Batch 1 (P1 core, must-have)**: normalizer + source-resolution + envelope + additive route fields + `usageSource` on client route.
- **Batch 2 (P2 surface)**: UI badge/reason + include unsupported-eligible providers on quota page + two-way inventory check test.
- **Batch 3 (P2 source)**: rate-limit-header cache + capture in chat handler + `usageRateLimit` registry flags + groq-style adapters.
- **Batch 4 (P3 handlers)**: wire 5–10 quick-win live endpoints (deepseek, grok-5h, openrouter already; survey + implement the ~18 with documented real endpoints readable by stored key).
- **Batch 5 (P3 proof)**: inventory refresh + 130/130 coverage report + live smoke on port 20128.

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|--------------------------------------|
| In-memory header cache (new module) | rate-limit headers chỉ có sau request thật; không có quota endpoint; cần state server-side bounded | Rejected: read header on-demand = impossible (header chỉ tồn tại trong response đã gửi); rejected: new DB table (contradicts clarification Q3 + over-scope) |

> Note: Clarification Q3 "extend existing quota table" assumed a server quota table exists; repo verification shows **no** quota table (quota is live + client localStorage cache). Resolved as client cache + in-memory header cache, matching Q3 intent (no new persisted table, additive, backward-compatible).
