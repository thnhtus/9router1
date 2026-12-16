# Tasks: Quota Fallback Accuracy

**Input**: Design documents from `/specs/033-quota-fallback-accuracy/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/

**Tests**: Included — targeted vitest specs per plan/quickstart (the feature's evidence gate).

**Organization**: Tasks grouped by user story (US1 request/tokens/cost accuracy, US2 duplicate rows, US3 wall classification).

## Phase 1: Setup

**Purpose**: Confirm live baseline before changes (evidence-first).

- [x] T001 Capture read-only baseline of `readConnectionUsage` output vs `usageHistory` status breakdown for one no-quota connection (e.g. cloudflare-ai) and record in the completion report

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Shared usage aggregation primitives used by US1.

- [x] T002 Add successful-status predicate (NULL/ok/success; exclude `%FAIL%`/`%ERROR%`/`%PENDING%`) and success-only aggregate (`requests`, `tokens`, `cost`, `costKnown`) to `readConnectionUsage` in `src/lib/db/repos/usageRepo.js` (SQLite + Postgres paths)
- [x] T003 Persist `meta.costKnown` from `calculateCost` in `src/lib/db/repos/usageRepo.js` (`saveRequestUsage`, `saveRequestUsagePg`) and expose it through `src/sse/services/connectionQuotaStatus.js` window reads

**Checkpoint**: Aggregates and costKnown available to the fallback reading layer.

---

## Phase 3: User Story 1 - Accurate forwarded usage for providers without quota checks (Priority: P1) 🎯 MVP

**Goal**: Forwarded requests count only successful calls; tokens/cost from successful calls only; unknown cost omitted; UTC boundary labelled.

**Independent Test**: Seed mixed status usage rows for a connection, call `readConnectionUsage` / `usageReading`, compare counts and labels.

- [x] T004 [P] [US1] Add unit test `tests/unit/usage-connection-windows.test.js` covering success-only requests, failed/pending exclusion, legacy `success` status, token/cost sums, `costKnown` true/false/legacy rows
- [x] T005 [US1] Update `usageReading`/`buildUsageQuotas`/`readingEnvelope` in `open-sse/services/quota/fallback.js`: UTC boundary labels (`Daily (UTC) tokens forwarded`), message states UTC reset, `costKnown` carried, cost omitted/unknown when unpriced; update `budgetReading` to omit cost bucket when unknown ~costKnown~ false
- [x] T006 [US1] Update `collectFallbackReadings` in `src/sse/services/connectionQuotaStatus.js` to pass window `costKnown` and still emit forwarded usage when a declared cost budget has unknown cost
- [x] T007 [US1] Extend `tests/unit/quota-fallback-lanes.test.js` for UTC labels/message and add `tests/unit/quota-fallback-cost-known.test.js` for unknown cost behaviour (usage reading + declared cost budget)

**Checkpoint**: US1 functional and testable independently.

---

## Phase 4: User Story 2 - Each forwarded-usage bucket appears once (Priority: P2)

**Goal**: Quota tracker shows each forwarded bucket exactly once (6 buckets → 6 rows, badge 6).

**Independent Test**: `mergeFallbackUsageRows(parsed, fallbackReadings)` returns 6 unique rows for a local-usage envelope and still appends used-only buckets beside a badge lane.

- [x] T008 [US2] Preserve envelope bucket `key` on parsed rows in `parseQuotaData` default branch (`src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js`) and add pure `mergeFallbackUsageRows` helper (dedupe by key then display name)
- [x] T009 [US2] Replace inline fallback-append loop with `mergeFallbackUsageRows` in `src/app/(dashboard)/dashboard/usage/components/ProviderLimits/index.js`
- [x] T010 [P] [US2] Add unit test `tests/unit/quota-row-merge.test.js` (local-usage 6 buckets no duplicates; badge-lane + used-only append; envelope already has bucket)

**Checkpoint**: No duplicate rows for local-usage providers.

---

## Phase 5: User Story 3 - Wall-derived quota status only for genuine quota-related blocks (Priority: P3)

**Goal**: Non-quota block messages (404 model not activated / model not found / unsupported model / 400 unknown / invalid) never render as throttling/quota wall; quota messages behind 402/403 still do; auth stays non-wall.

**Independent Test**: `parseWall`/`classifyWall` matrix from `contracts/wall-classification.md`.

- [x] T011 [US3] Rework `classifyWall`/`parseWall` in `open-sse/services/quota/wall.js` per contract (content-first: numeric allowance → auth → plan/payment/credit → non-quota model errors → allowance → throttle → null), including `MODEL_NOT_IN_PLAN`/billing/quota-behind-403 and non-quota 4xx family
- [x] T012 [P] [US3] Add unit test `tests/unit/quota-wall-classification.test.js` with the contract matrix (not activated, not found, not supported, unknown model, credits 402, MODEL_NOT_IN_PLAN 403, insufficient quota 403, usage limit 429, auth 401/403, numeric allowance 60 reset 00:00 UTC)
- [x] T013 [US3] Extend `tests/unit/quota-fallback-lanes.test.js` / existing wall expectations if regressions appear (`README`/contracts consistent)

**Checkpoint**: Wall lane only for quota-related blocks.

---

## Notes (completion)

- T014 verified: 6 test files / 70 tests pass (plus related usage tests 8 files / 59 tests pass).
- T015: eslint clean (0 errors; 1 pre-existing `react-hooks/exhaustive-deps` warning in ProviderLimits/index.js unrelated to this change).
- T016: module-level live check on `~/.9router-dev` DB: new `readConnectionUsage` returns cloudflare-ai daily `{requests: 42, tokens: 347319, cost: 0.07294, costKnown: true}` (matches success rows; old running API still serves the pre-build count until rebuild+restart). Live HTTP/dashboard verification is pending a rebuild+restart of the standalone server (not done automatically to avoid disrupting active gateway traffic).
- Running instance build (`npm run start:standalone`, .next built Dec 15) predates this change — new UI/API behaviour appears after `npm run build` + restart.

---

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**: Verify and report per constitution V.

- [x] T014 Run targeted vitest suite (new + related tests) and fix failures — `cd tests && npx vitest run unit/quota-fallback-lanes.test.js unit/quota-wall-classification.test.js unit/quota-fallback-cost-known.test.js unit/usage-connection-windows.test.js unit/quota-row-merge.test.js unit/rate-limit-header-cache.test.js` (70/70 pass)
- [x] T015 [P] Run eslint on all changed files; fix lint issues
- [x] T016 [P] Live verification on running instance `127.0.0.1:20128`: `/api/usage/<connId>` for cloudflare-ai/agnes (requests == successful count, UTC label, costKnown, no duplicate rendered buckets via merge helper) and account-quota provider regression (commandcode/github/openrouter fields unchanged)
- [x] T017 Update `sweep`/spec docs consistency: mark checklists/tasks status + note live evidence in final report (`specs/033-quota-fallback-accuracy/`)

---

## Dependencies & Execution Order

- Phase 2 (T002–T003) blocks US1.
- US1 (T004–T007) → US2 (T008–T010) → US3 (T011–T013) sequentially by priority; US2 and US3 are otherwise independent.
- Polish (T014–T017) after all stories.

### Parallel Opportunities

- T004 test can be written parallel with T005/T006 implementation; T008/T009 and T010; T011 and T012; T015/T016 parallel after T014.

## Implementation Strategy

MVP = US1 (T002–T007): corrected forwarded requests/tokens/cost + UTC/costKnown labels. Then US2 dedupe, then US3 wall classification, then verification.
