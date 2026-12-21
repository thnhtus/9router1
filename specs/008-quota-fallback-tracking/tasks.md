# Tasks: Quota Fallback Tracking

**Input**: Design documents from `/specs/008-quota-fallback-tracking/`

**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/quota-response-v2.md](contracts/quota-response-v2.md), [contracts/connection-budget.md](contracts/connection-budget.md), [quickstart.md](quickstart.md)

**Tests**: INCLUDED (constitution V, evidence-verified change). Unit tests live under `tests/unit/`; run with `cd tests && npx vitest run <path>`. Lint changed files with `npx eslint <files...>`. Live evidence on the already-running instance `http://127.0.0.1:20128` — never open a second port. No new entries may appear in `tests/__baseline__/known-fails.txt`.

**Organization**: Tasks are grouped by user story so each story is independently implementable and testable. Lanes are a layer stack: the live `account-quota` read always wins when it yields numbers; the three fallback lanes are consulted only when it does not (research R1).

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: US1 / US2 / US3 (omitted in Setup, Foundational, Polish)
- Every task names a concrete file path.

## Path Conventions

Dual root: Next.js app under `src/`, provider-agnostic engine under `open-sse/` (engine MUST NOT import `src/app/`). Tests in the independent `tests/` package → `cd tests && npx vitest run <path>`.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: read-only baselines and shared constants that later phases assert against; establish the zero-regression gate before any code changes.

- [ ] T001 [P] Capture the pre-change baseline for the 29 supported providers into `/tmp/quota-baseline-before.json` per [quickstart.md](quickstart.md) S0 (`/api/usage/[id]` per connection), so SC-007 can be proved by diff afterwards.
- [ ] T002 [P] Record the current coverage count (`node scripts/quota-coverage-check.mjs --json` → expected today: 29 `account-quota`, 0 `rate-limit-header`, 101 `unavailable`) under a "Baseline (verified)" heading in [research.md](research.md).
- [ ] T003 [P] Confirm the baseline gate is green: `cd tests && npx vitest run unit/quota-contract-conformance.test.js unit/quota-source-matrix.test.js` passes, and note the current set in `tests/__baseline__/known-fails.txt` (no new entries expected).

**Checkpoint**: Baseline captured; regression gate understood; no code changed.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: shared response vocabulary, constants, and pure helpers that every user story depends on. Build these first; they are imported by all lanes.

- [ ] T004 Add the response-level `source` vocabulary in `open-sse/services/quota/normalize.js`: keep `QUOTA_SOURCE` (3 capability values) **unchanged** (research R6) and add a separate response vocabulary `account-quota | rate-limit-header | quota-wall | local-budget | unavailable` plus a `READING_ORIGIN` export. Add fallback-block passthrough to `normalizeUsage`/`makeQuotaEnvelope` so a new optional `fallback` field reaches the envelope and is **omitted when empty** (data-model E1/E7, contract rule 5/6).
- [ ] T005 [P] Create `src/shared/constants/connectionBudget.js`: `CONNECTION_BUDGET_PERIODS` (`daily | monthly`), `CONNECTION_BUDGET_MAX` (token/cost ceilings), `CONNECTION_BUDGET_UNSET` defaults, and `QUOTA_WINDOWS` — mirroring `src/shared/constants/keyLimits.js` posture (data-model E4).
- [ ] T006 [P] Create `src/shared/utils/connectionBudget.js` (pure, no DB): `validateConnectionBudgetInput(input)` (reject non-object/unknown keys/non-finite/negative/over-max/non-integer `tokens`/bad `period`; `budget:null` or `{}` ⇒ unset; `declaredAt` set server-side only), plus `connectionBudgetPeriodStart(period, now)` and `connectionBudgetNextReset(period, start)` reusing the same period helpers as `src/shared/utils/keyLimits.js` (data-model E4; contract `connection-budget.md` §2).
- [ ] T007 Add `readConnectionUsage(connectionId, since)` to `src/lib/db/repos/usageRepo.js`: aggregate `usageHistory` on `idx_uh_conn` for `promptTokens`/`completionTokens`/`cost`/request-count since `since`; returns `null`/zeros on an unreadable window so callers stay fail-open (plan Storage; data-model E4/E5).

**Checkpoint**: Shared vocabulary, constants, pure validators, and the one new indexed read are in place and importable by all three lanes.

---

## Phase 3: User Story 1 — Wall lane (Priority: P1) 🎯 MVP

**Goal**: A blocked provider explains its wall and when it lifts. Parse the block message already persisted on the connection (`lastError` / `errorCode` / `lastErrorAt` / `rateLimitedUntil` / `modelLock_*`) into `{limitText, resetAt, classification}` and render a "blocked until …" reading instead of "Quota is not available" (data-model E3; FR-001..FR-006).

**Independent Test** (spec.md): Take any connection with a recorded wall (e.g. "daily limit of 60 free-model requests … resets at 00:00 UTC"), open the quota page, and confirm the row shows the wall reason + a reset countdown rather than the unavailable message.

### Tests for User Story 1

- [ ] T008 [P] [US1] Create `tests/unit/quota-wall-parse.test.js` covering `open-sse/services/quota/wall.js`:
  - a message naming a numeric allowance + an absolute UTC reset ⇒ `kind=allowance`, `allowanceText` set, `resetAtMs` resolved;
  - a 429 with no named allowance ⇒ `kind=throttle`, `resetAtMs=null` (never invent a reset, FR-006);
  - an authentication rejection (401/403/unauthorized) ⇒ **not** a quota wall (FR-005), auth surfaced but excluded from quota readings;
  - `Retry after N seconds`, `next rolling 7-day period …`, `daily free allocation of N` patterns each resolve `resetAtMs` via `noticeResetMs` (research R2);
  - unparsable input yields a wall with no numbers but never throws (constitution III);
  - a reset instant already in the past AND a later recorded success ⇒ the wall is suppressed (FR-004).

### Implementation for User Story 1

- [ ] T009 [US1] Create `open-sse/services/quota/wall.js` (pure engine module, no `src/` import, no DB, never throws): `classifyWall(errorText, errorCode, now?)` returning `kind` (`allowance | throttle | payment | auth`) and `parseWall(data, now?)` returning `{ kind, allowanceText, resetAtMs, suppressed }`. Reuse `noticeResetMs` from `open-sse/services/responseNormalize.js`; add the three wall-specific reset/allowance patterns from research R2. Auth-classified walls MUST map to `errorCode:"auth"`, never `unsupported` (contract rule 3).
- [ ] T010 [US1] In `open-sse/services/quota/fallback.js` add `wallReading(wall, connection)` that turns a parsed wall into a `READING_ORIGIN.QUOTA_WALL` reading (buckets from `makeBucket()`, `resetAt`, human `message`); a wall with no named allowance still yields `supported:true` because it carries status + reset (data-model E1 validation).
- [ ] T011 [US1] Wire the wall lane into `src/sse/services/connectionQuotaStatus.js` (`collectFallbackReadings` / `badgeReading`): call `parseWall` on `connection.data`, include the wall reading in the stack, and order it first (most restrictive, research R1/R7).
- [ ] T012 [US1] In `src/app/api/usage/[connectionId]/route.js` promote the wall lane to the response when the live `account-quota` read produced nothing usable: set `source:"quota-wall"`, `supported:true`, and attach the `fallback` block (contract `quota-response-v2.md`).

**Checkpoint**: US1 independently testable — a wall-named connection renders its reason + reset countdown instead of the unavailable message.

---

## Phase 4: User Story 2 — Local budget lane (Priority: P2)

**Goal**: Operator-declared per-connection token/cost budget with a daily/monthly period, measured against `usageHistory` rows that already carry `connectionId`; refuse routed requests when exhausted and resume automatically on rollover (data-model E4; FR-010..FR-015).

**Independent Test** (spec.md / quickstart S2): Declare a small budget on a disposable connection, re-read the quota row (a `budget_*` bucket with `used`/`total`), send traffic to watch `used` grow, then exercise the gate (expect 402 naming the budget + period + reset).

### Tests for User Story 2

- [ ] T013 [P] [US2] Create `tests/unit/connection-budget.test.js` covering:
  - `validateConnectionBudgetInput` reject/accept cases (bad period, negative, over-max, non-integer tokens, unknown key, `null`/`{}` ⇒ unset, `declaredAt` always server-set);
  - `src/sse/services/connectionBudget.js` `getConnectionBudgetState`/`getConnectionBudgetUsage`/`partitionByBudget`: a declared budget under limit ⇒ allowed; at/over limit ⇒ over-budget with `used`/`resetsAt` computed from `readConnectionUsage` + `connectionBudgetPeriodStart`; **fail-open** (FR-015) — an unreadable/corrupt budget keeps every candidate;
  - period rollover lifts the gate with an injected `now` (SC-004);
  - `budgetExhaustedResponse` returns a 402 body naming the budget, period, and reset instant.

### Implementation for User Story 2

- [ ] T014 [US2] Create `src/sse/services/connectionBudget.js` (app-side DB glue, not engine): `getConnectionBudgetState`, `getConnectionBudgetUsage` (indexed aggregate over `usageHistory` cached ~5 s), `partitionByBudget(connections)` and `budgetExhaustedResponse(overBudget)`, all fail-open. Use `readConnectionUsage` (T007) and `connectionBudgetPeriodStart`/`connectionBudgetNextReset` (T006).
- [ ] T015 [US2] In `open-sse/services/quota/fallback.js` add `budgetReading(budgetState, usage)` producing a `READING_ORIGIN.LOCAL_BUDGET` reading (`budget_tokens`/`budget_cost` buckets with `used`/`total`/`resetAt`; an undeclared budget yields information-only usage with `total=null`, FR-014).
- [ ] T016 [US2] In `src/app/api/providers/[id]/route.js` validate `providerSpecificData.budget` on `PUT` before persisting: call `validateConnectionBudgetInput` (T006); reject invalid input with HTTP 400 `{error:"<field>: <reason>"}` (never silently repair); `budget:null`/`{}` removes the declaration; set `declaredAt` server-side; return `toProviderConnectionResponse(updated)` so the UI re-renders without a second fetch (contract `connection-budget.md` §2).
- [ ] T017 [US2] Enforce the budget at connection selection in `src/sse/services/auth.js` (`getProviderCredentials`): add a `partitionByBudget` predicate after the model-lock check; if every candidate is over budget, mark the result `budgetResponse` (a 402 with the `budgetExhaustedResponse` message); fail-open on any read error so a budget never removes a working candidate (research R4; FR-013/FR-015).
- [ ] T018 [US2] Render the budget lane in `src/app/(dashboard)/dashboard/usage/components/ProviderLimits/index.js` + `src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js`: when the active lane is `local-budget`, show `used/total` with a progress bar and a "declared locally" origin label; expose the per-row budget editor that `PUT`s `/api/providers/[id]` with `providerSpecificData.budget` (tokens/cost/period) and re-renders from the response; keep budget values distinct from provider-quota values when both exist (FR-012).

**Checkpoint**: US2 independently testable — a declared budget shows on the tracker within one refresh, `used` grows after forwarded traffic, the gate returns 402 and lifts on rollover, and no budget never fabricates a total.

---

## Phase 5: User Story 3 — Header lane (Priority: P3)

**Goal**: Record the `x-ratelimit-*` / `anthropic-ratelimit-*` headers that already ride on every upstream response into a TTL cache keyed by `connectionId`, and surface the latest snapshot with its age; never issue an extra upstream request to refresh (data-model E5; FR-020..FR-024; research R5).

**Independent Test** (spec.md / quickstart S3): Send one normal request to a header-emitting provider, read the quota row — `source:"rate-limit-header"` with `requests`/`tokens` buckets and a growing `ageMs`; before any request, the same connection reports `reason:"no_request_seen_yet"` (FR-023), and the reading is marked stale beyond the advisory window.

### Tests for User Story 3

- [ ] T019 [P] [US3] Extend `tests/unit/rate-limit-header-cache.test.js` to cover:
  - `recordRateLimitHeaders` stores a snapshot keyed by `connectionId` (TTL 10 min, max 1000, LRU-ish eviction); `null`/`undefined` connection ⇒ no-op; a snapshot with no recognisable header ⇒ not recorded (returns `null`);
  - a read past `expiresAt` deletes and returns `null` (staleness, FR-021);
  - `ageMs` is surfaced and the advisory `HEADER_STALE_AFTER_MS` (2 min) marks the reading stale before the hard TTL;
  - recording is fail-open and never alters or delays the upstream response (FR-024);
  - `getRateLimitSnapshot` + the `rate-limit-header` reading builder in `open-sse/services/quota/fallback.js` (buckets from header values, `observedAt`, `ageMs`).

### Implementation for User Story 3

- [ ] T020 [US3] In `open-sse/handlers/chatCore.js` call `recordRateLimitHeaders(connectionId, providerResponse?.headers)` at the response boundary (both success and error), wrapped in try/catch and non-blocking (fire-and-forget), so no request path is delayed (research R5; FR-024).
- [ ] T021 [US3] In `open-sse/services/quota/fallback.js` add `headerReading(snapshot, now)` producing a `READING_ORIGIN.RATE_LIMIT_HEADER` reading (`requests`/`tokens` buckets, `resetAt`, `ageMs`, stale flag) and include it in the layer stack ordered between wall and budget (research R1).
- [ ] T022 [US3] In `src/sse/services/connectionQuotaStatus.js` include the header lane via `getRateLimitSnapshot`; when a connection has no snapshot yet, surface `reason:"no_request_seen_yet"` instead of `unavailable` (FR-023; data-model E5).
- [ ] T023 [US3] In `src/app/api/usage/[connectionId]/route.js` set `source:"rate-limit-header"` when the live `account-quota` read is empty and a snapshot exists; surface the snapshot's `ageMs` in the `fallback` block (contract `quota-response-v2.md`).

**Checkpoint**: US3 independently testable — a header-emitting connection shows remaining/total with observation age, "no request seen yet" before any traffic, and the tracker refresh issues **zero** extra upstream requests (SC-005).

---

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**: lane layering precedence, envelope compatibility, UI badge rendering, performance budget, lint, and live/backwards-compat evidence.

- [ ] T024 [P] In `open-sse/services/quota/fallback.js` implement the layer-stack composition `composeFallback(readings)` / `readingEnvelope`: emit every lane that has data (1..3 entries) into `fallback.readings`, pick the most restrictive lane as `fallback.primary` = top-level `source` (precedence `quota-wall → rate-limit-header → local-budget`, research R1/R7; FR-031), and **omit the whole `fallback` object when no lane has data** (data-model E7; SC-007).
- [ ] T025 [P] Render fallback + badge precedence in `src/app/(dashboard)/dashboard/usage/components/ProviderLimits/index.js` + `src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js`: `originLabel(source)` badge for all five response `source` values; the rendered row MUST show the fallback reading whenever a channel has data even when the envelope keeps `supported:false` (FR-030) and merge `data.fallback.readings` into quota rows only when the primary is absent (research R7); ensure no credential/key/token/cookie appears in any rendered value (FR-033).
- [ ] T026 [P] Create `tests/unit/quota-fallback-layering.test.js` covering `composeFallback`/`readingEnvelope` precedence (wall beats header beats budget; `account-quota` live read wins and only fills `fallback`); that `fallback` is absent (key not present, not `null`) when empty or when no lane has data; that the seven pre-existing envelope fields (`plan, quotas, message, supported, source, errorCode, updatedAt`) are unchanged byte-for-byte for `source=="account-quota"` rows (contract `quota-response-v2.md` rules 5/6; SC-007/FR-032); and that no lane issues an upstream request (FR-035/SC-005).
- [ ] T027 [P] Assert the performance budget (SC-005/SC-006): a quota page render for 28 connections issues 0 extra upstream requests and the budget check adds at most one indexed aggregate query per provider per request (cached ~5 s); encode as a micro-benchmark/aggregate-count assertion in `tests/unit/quota-fallback-layering.test.js`.
- [ ] T028 [P] Run the full new test suite: `cd tests && npx vitest run unit/quota-wall-parse.test.js unit/connection-budget.test.js unit/quota-fallback-layering.test.js unit/rate-limit-header-cache.test.js unit/quota-contract-conformance.test.js unit/quota-source-matrix.test.js`.
- [ ] T029 [P] Lint all changed files: `npx eslint open-sse/services/quota/normalize.js open-sse/services/quota/wall.js open-sse/services/quota/fallback.js open-sse/services/usage/rateLimitHeaderCache.js open-sse/handlers/chatCore.js src/lib/db/repos/usageRepo.js src/sse/services/connectionBudget.js src/sse/services/auth.js src/sse/services/connectionQuotaStatus.js src/shared/constants/connectionBudget.js src/shared/utils/connectionBudget.js "src/app/api/usage/[connectionId]/route.js" "src/app/api/providers/[id]/route.js" "src/app/(dashboard)/dashboard/usage/components/ProviderLimits/" tests/unit/quota-wall-parse.test.js tests/unit/connection-budget.test.js tests/unit/quota-fallback-layering.test.js tests/unit/rate-limit-header-cache.test.js`.
- [ ] T030 Verify no regression against `tests/__baseline__/known-fails.txt`: run `node tests/__baseline__/verify-no-regression.mjs <current-results.json>` and confirm the known-fail list has not grown.
- [ ] T031 Verify live behaviour on the running gateway `:20128` (no new port) following [quickstart.md](quickstart.md) S1–S7: wall rows show reason + countdown; budget rows show used/total + "declared locally"; header rows show remaining/total + age; SC-007 baseline diff (S5) reports `SC-007 OK` for the 29 supported providers.
- [ ] T032 Update `CHANGELOG.md` with a conventional-commit entry for quota fallback tracking.

**Checkpoint**: All three lanes layered correctly, envelope backwards-compatible, lint clean, baseline unregressed, and live tracker renders origin-labelled quota status for all 101 previously-"unavailable" providers with zero extra upstream requests.

---

## Dependencies & Execution Order

### Phase Dependencies
- **Phase 1 (Setup)**: read-only baselines; blocks nothing but must run first to establish SC-007 proof.
- **Phase 2 (Foundational)**: BLOCKS all user stories — shared source vocabulary (T004), budget constants/helpers (T005–T006), and the `readConnectionUsage` repo read (T007).
- **Phase 3 (US1, P1)**: MVP — needs Phase 2 (T004/`makeBucket`). No dependency on US2/US3.
- **Phase 4 (US2, P2)**: needs Phase 2 (T006/T007) and shares the `fallback.js` stack with US1 (T010 → T015, same file, sequential).
- **Phase 5 (US3, P3)**: needs Phase 2 (T004) and shares the `fallback.js` stack (T010 → T021). Header cache already exists; only call sites + reading builder are new.
- **Phase 6 (Polish)**: depends on all user stories; composes the layer stack and proves compatibility.

### Within Each User Story
- Tests (T008, T013, T019) written before or alongside implementation.
- Engine pure modules (`wall.js`, `fallback.js`, `rateLimitHeaderCache.js`) before app-side glue (`connectionBudget.js`, `connectionQuotaStatus.js`) before routing/UI.

### Parallel Opportunities
- T005, T006 (Phase 2 constants/utils) are independent of each other and of T004/T007.
- Test tasks T008, T013, T019 can be authored in parallel (separate files).
- Within a story, `fallback.js` tasks (T010 → T015 → T021) must be **sequential** (same file); US1/US2/US3 may otherwise proceed in parallel.
- Polish T028, T029, T030 can run in parallel once all stories are merged.
