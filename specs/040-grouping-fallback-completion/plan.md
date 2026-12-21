# Implementation Plan: Complete Model Grouping Wiring Across All Combo Paths

**Branch**: `040-grouping-fallback-completion` | **Date**: 2026-12-21 | **Spec**: `specs/040-grouping-fallback-completion/spec.md`

**Input**: Feature specification from `specs/040-grouping-fallback-completion/spec.md`

## Summary

Hoàn thiện spec 037: hiện tại `handleComboChat` chỉ gọi `injectGroupFallback` trên nhánh HTTP-error response, bỏ sót nhánh timeout và transport-exception; và `handleOrchestrateChat` chưa lọc planner/worker pool theo vai trò. Thay đổi nhỏ, additive, fail-open, không thêm API/settings key.

## Technical Context

**Language/Version**: JavaScript (ESM), Node ≥22.5 (runtime), Next.js 16 (App Router)
**Primary Dependencies**: vitest (unit), eslint; không thêm dependency mới
**Storage**: N/A (không thêm storage; tái dùng `modelGrouping` settings từ spec 037)
**Testing**: `npx vitest run tests/unit/combo-*.test.js tests/unit/modelGroups*.test.js`; lint `npx eslint .` trên file thay đổi; live verify trên port 20128
**Target Platform**: Node server (localhost:20128) + dashboard
**Project Type**: Web app (Next.js) + open-sse engine
**Performance Goals**: overhead grouping/filtering < 20ms p95 mỗi lần fail hoặc chọn pool orchestrate
**Constraints**: fail-open; không thay đổi contract trace; không override lựa chọn tường minh của người dùng; không mở port mới; phạm vi sửa code: `open-sse/services/combo.js` (chính) + `src/lib/llmStats.js` (override pickPlanner pool)
**Scale/Scope**: 2 hàm chính trong `open-sse/services/combo.js` (`handleComboChat`, `handleOrchestrateChat`); test unit tương ứng

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- **I. Provider-Agnostic Engine**: thay đổi chỉ trong `open-sse/services/combo.js` (đã là engine). Tái dùng import `../../src/lib/modelGroups.js` từ spec 037 (exception đã chấp nhận trước đó); không thêm import `src/app/` mới.
- **II. Format Fidelity Through Translators**: N/A — không động translator.
- **III. Fail-Open, Degrade Gracefully**: giữ nguyên fail-open (try/catch, pool rỗng → pool gốc, grouping disabled → hành vi cũ); client abort vẫn dừng request.
- **IV. Config-Driven, Never Hardcoded**: không thêm model list hardcoded; reuse thresholds từ spec 037.
- **V. Evidence-Verified Change**: tests unit + lint + live verify trên :20128.

**Gate status**: PASS (không có violation mới).

## Project Structure

### Documentation (this feature)

```text
specs/040-grouping-fallback-completion/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   └── (N/A — không có interface mới)
└── tasks.md
```

### Source Code (repository root)

```text
open-sse/services/combo.js        # injectGroupFallback call sites + orchestrate role filter
open-sse/services/systemoneRouter.js # raceSmartChoice refactor/remove (no body.role read)
src/lib/llmStats.js               # pickPlanner(pool) optional override (1 line) so ranker can choose within filtered planning pool
tests/unit/combo-*.test.js        # regression + new tests
```

**Structure Decision**: additive change trong file engine hiện có + một override nhỏ ở llmStats cho ranker; không thêm file mới; test regression reuse suite hiện có.

## Complexity Tracking

> **Fill ONLY if Constitution Check has violations that must be justified**

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| Engine `open-sse/services/combo.js` imports grouping/role helpers from `../../src/lib/modelGroups.js`; the orchestrate ranker `pickPlanner(pool)` is implemented in app-side `src/lib/llmStats.js` and injected from `src/sse/handlers/chat.js` (no new `src/app`/Next request or DB import into the engine). | Spec 037/040 grouping, fingerprint, settings and role-filter logic already lives in `src/lib` and is shared with the dashboard; duplicating it into `open-sse` would fork the resolver and drift. The `pickPlanner` pool override keeps ranking app-side while the engine stays call-site agnostic. | Moving all grouping into `open-sse` (large refactor + duplicate catalog/settings access), or hardcoding model groups in the engine (violates config-driven Principle IV). Accepted pre-existing spec 037 coupling; all calls fail-open. |
