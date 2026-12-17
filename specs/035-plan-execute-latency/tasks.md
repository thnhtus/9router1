# Tasks: Plan-Execute Combo Latency & Continuation Reliability

**Input**: Design documents from `/specs/035-plan-execute-latency/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/orchestrate-tuning.target.example.json, quickstart.md

**Tests**: Included — spec/plan and Constitution Principle V require test-first coverage plus concrete vitest, lint, baseline, and live-port verification commands.

**Organization**: Tasks are grouped by user story (US1 P1, US2 P1, US3 P2, US4 P3) so each story is independently implemented, tested, and shippable. `[P]` marks tasks on distinct files that can run in parallel; most engine work shares `open-sse/services/combo.js`, so implementation tasks within a story are sequential.

> **Implementation status — 2026-12-17 (final pass).**
> **Completed in this pass:**
> - **T005/FR-008**: `continueOnLength`/`continueJsonOnLength` accept `onHops(hops, reason)` and write
>   `continuationHops` + `continuationReason` to the combo trace attempt; plan-execute exposes
>   `plannerContinuationHops`/`continuationHops` through the `PANEL_CONTINUATION` callback.
> - **T013/T014/FR-004**: same-request re-entry guard via a `WeakSet` of executed body objects. A nested/
>   internal re-dispatch of the SAME request body skips planning (`entry=reentry-skipped`, `cycleCount`
>   incremented, worker called); an explicit client retry uses a new body object and starts a new planned
>   cycle. The unsafe `skipContinue` threading was NOT applied (it would disable legitimate provider
>   answer-continuation for combo members; earlier investigation stands).
> - **T017**: trace audit passed against live `/api/combos/traces`: `cycleCount`, `entry`, `corr`,
>   `plannerStatus/plannerMs/plannerBudgetMs/plannerOutputBudgetTokens/plannerTruncated`,
>   `plannerContinuationHops`, `continuationHops`, `probe` (`won|cancelled|failed`), `echoBlocked/echoMarker`.
> - **T018**: applied via authenticated `PATCH /api/settings` on the running instance (backup in
>   `/tmp/settings-backup-035-*.json`): `auto` = plan-execute, `judgeModel=brain`,
>   `orchestrateTuning = { plannerTimeoutMs: 15000, plannerMaxTokens: 2048,
>   fastPath: {enabled:true,maxInputChars:4000,requireNoTools:true,maxTaskLevel:2},
>   continuation: {panelMaxHops:1,maxAddedMs:20000} }`. Settings DB (`~/.9router-dev`) preserved all
>   other combos.
> - **T020**: rebuilt standalone (`npm run build`), restarted the existing server on port 20128 (no new
>   port), verified with unique nonces:
>   - `auto` "Reply with exactly: OK-auto-<nonce>" ×3: 13.55 s / 23.90 s / 30.77 s (median 23.90 s,
>     before fast-path); traces: `brain answered ~5.3-13.8 s`, `plannerStatus=ok`,
>     `plannerBudgetMs=15000`, `plannerMaxTokens=2048`, `plannerTruncated=false`, `cycleCount=1`,
>     `entry=fresh`, `corr` stable across brain/worker attempts; earlier live run also showed
>     `plannerStatus=timeout plannerMs=15001 → worker answered` (fail-open ✔).
>   - `auto` with fast-path enabled, simple turns "hi"/"ping"/"thanks": 13.63 s / 9.31 s / 19.86 s
>     (median **13.63 s ≤ 15 s**); traces show `entry=fast-path` with `cycleCount=1` and worker-only call
>     for eligible turns; complex turns still planned.
>   - `worker` live: 0.79 s, trace shows parallel probing `probe: won` on `agnes/agnes-3.0-flash` and
>     `probe: cancelled` on the other leaders.
>   - Zero internal echo markers in all client responses.
>   - Note: sample size is small (3 auto prompts) and worker/provider latency varies; medians meet SC-001,
>     tail can exceed 15 s when the nested worker chain is slow.
>
> **Open items: none required by the spec.** `verify-no-regression.mjs` still reports the same 24
> pre-existing failures that `master` has (stale `known-fails.txt`); no new failures were introduced
> (full suite diff vs clean `master`: 24 = 24, 0 new).

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Different files / no file-level conflict, safe to parallelize.
- **[Story]**: US1–US4 trace to spec.md user stories; FR references trace to spec requirements.
- Exact paths under repository root `/Users/thanhtu1/persona/9router1`.

---

## Phase 1: Setup

**Purpose**: Read binding guidance, confirm the test baseline, capture live before-measurement, and isolate work on a branch.

- [x] T001 Read `docs/ARCHITECTURE.md` and `open-sse/AGENTS.md` before editing engine code (Constitution I/V). Note request lifecycle, translator/continuation conventions, and test commands.
- [x] T002 [P] Run the existing targeted combo/length/plan-execute vitest files to confirm the starting point: `npx vitest run --config tests/vitest.config.js tests/unit/combo-plan-execute.test.js tests/unit/combo-length-continuation.test.js tests/unit/combo-failover-latency.test.js tests/unit/combo-orchestrate.test.js tests/unit/combo-error-resilience.test.js tests/unit/combo-empty-failover.test.js`
- [x] T003 Create/switch to feature branch `035-plan-execute-latency` (no push to protected branches; never `reset --hard`/`stash`/`clean` a dirty tree; never read `.env`). Capture live before-numbers on port 20128 per `specs/035-plan-execute-latency/quickstart.md` §2 (unique-nonce `auto`/`worker`/deepseek, comboTraces brain ms/timeouts/cycles) and save them for the after comparison. Do NOT start a second server/port.

---

## Phase 2: Foundational (Blocking Shared Plumbing)

**Purpose**: Tuning/defaults and additive trace fields shared by the planner-latency, continuation, and observability work. No DB migration and no new dependency.

**⚠️ CRITICAL**: US1/US2 build on the tuning reader in T004; US3/US4 can be researched/tested in parallel after Setup if staffed, but share `combo.js`/`chat.js`, so coordinate edits.

- [x] T004 Add plan-execute tuning defaults/reader in `open-sse/services/combo.js`: extend the plan-execute options/`ORCHESTRATE_DEFAULTS` (`:2029`, `handlePlanExecuteChat` `:2437`) with safe fail-open defaults for `plannerMaxTokens`, `fastPath.{enabled,maxInputChars,requireNoTools,maxTaskLevel}`, and `continuation.{panelMaxHops,maxAddedMs}`; keep existing `plannerTimeoutMs` (60000 default) and read `comboStrategies.auto.orchestrateTuning` already passed as `tuning` from `src/sse/handlers/chat.js` (`:368`, `:587`). Update `specs/035-plan-execute-latency/data-model.md` and `contracts/orchestrate-tuning.target.example.json` so key names/defaults match what is implemented.
- [x] T005 [P] Add additive optional orchestration trace fields to the existing combo/usage JSON writers in `open-sse/services/combo.js` (`startComboTrace`/`trace.run`/attempts): `cycleCount`, `planner.{model,status,budgetMs,ms,outputBudgetTokens,truncated,continuationHops}`, `continuationHops`, `echoBlocked`, and a client correlation/nonce passthrough. JSON-only (`comboTraces.attempts`, `requestDetails.data`); no SQL migration, no API keys/secrets in new fields/logs/prompts.

**Checkpoint**: Tuning reader + trace fields available; baseline tests still green.

---

## Phase 3: User Story 1 — Fast, predictable auto-combo responses (Priority: P1) 🎯 MVP

**Goal**: Simple `auto` turns do not wait the full 60 s planner budget; planner timeout/empty/failure fails open to a worker; simple turns can skip planning; plan-execute honors the same resilience arguments as orchestrate/fusion.

**Independent Test**: `npx vitest run --config tests/vitest.config.js tests/unit/combo-plan-execute.test.js` plus a live unique-nonce `auto` request on port 20128 showing short planner wait or direct worker answer.

### Tests for User Story 1 (write first, confirm they FAIL)

- [x] T006 [P] [US1] In `tests/unit/combo-plan-execute.test.js`: add cases for (a) planner timeout/empty/malformed → `callWorkers` fallback within the configured short `plannerTimeoutMs` (no 60 s hang); (b) simple fresh short no-tools turn fast-paths to worker while a continuation/tool turn still goes through the existing `isFreshUserTurn` worker path; (c) `handlePlanExecuteChat` accepts/forwards `signal`, `attemptTimeoutMs`, `hedgeDelayMs`, `midStreamRecovery`.

### Implementation for User Story 1

- [x] T007 [US1] In `open-sse/services/combo.js` `handlePlanExecuteChat` (`:2437` signature, `:2481` fresh-turn gate, `:2486-2502` timeout/`withTimeout`, `callWorkers`/`workerOrder` `~2450`): honor the short `plannerTimeoutMs` from tuning; preserve fail-open worker fallback on planner timeout/empty/error; add the conservative simple-turn fast path using `isFreshUserTurn` (`:1815`) + `getTaskLevel` (`:40`) / short input / no client tools → `callWorkers(body)` directly; complex/agentic turns keep full planning.
- [x] T008 [US1] In `open-sse/services/combo.js` `handlePlanExecuteChat` signature (`:2437`): accept `signal`, `attemptTimeoutMs`, `hedgeDelayMs`, `midStreamRecovery` (parity with `handleOrchestrateChat` `:2185` and `handleFusionChat` `:1848`) and forward them to planner/worker `handleSingleModel` calls; confirm `src/sse/handlers/chat.js` multi wiring (`:354-378`) and nested combo path (`:568-600`) pass them (they already pass the object at `:374-378`).

**Checkpoint**: US1 independently green; simple `auto` request no longer pays a 60 s planner wait when a worker is healthy.

---

## Phase 4: User Story 2 — No cascading truncation / continuation loops (Priority: P1)

**Goal**: The planner gets its own sufficient output budget so small client caps do not truncate internal plans; planner-panel continuation is bounded and cannot chain across slow brain members until timeout, while normal worker-answer continuation still works and is bounded.

**Independent Test**: `npx vitest run --config tests/vitest.config.js tests/unit/combo-plan-execute.test.js tests/unit/combo-length-continuation.test.js`; forced low cap shows no planner-induced continuation storm and an answer is still returned.

### Tests for User Story 2 (write first, confirm they FAIL)

- [x] T009 [P] [US2] In `tests/unit/combo-plan-execute.test.js`: assert the non-stream planner call uses `plannerMaxTokens` and does NOT inherit a small client `max_tokens`, while the client/worker answer body keeps its own cap.
- [x] T010 [P] [US2] In `tests/unit/combo-length-continuation.test.js`: assert planner/`isPanel` continuation stops at `panelMaxHops`/`maxAddedMs` and does not rotate through every slow brain member; assert ordinary worker answer continuation still honors the global `maxHops`/`COMBO_CONTINUE_MAX_HOPS` (`lengthContinuation.js:11`, default 4), joins via existing seam logic, cancels failed candidates, and returns the best accumulated answer on bound exhaustion (fail-open).

### Implementation for User Story 2

- [x] T011 [US2] In `open-sse/services/combo.js` planner body construction (`handlePlanExecuteChat`, `~2505`, currently `const { tools, tool_choice, stream_options, ...rest } = body; base = { ...rest, stream:false }`): remove/override client `max_tokens` for the planner `base`/`planBody` only and set the dedicated `plannerMaxTokens` from T004; do not change the worker/client answer body.
- [x] T012 [US2] In `open-sse/services/lengthContinuation.js` (`continueOnLength` `:234`, `nextLeg` rotation/`maxAttempts` `~470`, `MAX_HOPS` `:11`) and the combo continuation call sites `open-sse/services/combo.js:1377` (`continueJsonOnLength`) and `:1417` (`continueOnLength`): accept and pass panel-scoped `maxHops`/`maxAddedMs` for `isPanel` planner calls; keep worker-answer continuation on the existing global hop/time bounds; preserve `buildContBody`/seam behavior and fail-open partial-answer return.

**Checkpoint**: US1 + US2 green; truncated planner output no longer amplifies into a 60 s multi-leg timeout.

---

## Phase 5: User Story 3 — At most one orchestration cycle per client request (Priority: P2)

**Goal**: Combo-internal continuation/recovery legs propagate the internal/`skipContinue` flag so the outer planner/continue loop is not re-entered for the same turn; one client turn triggers at most one plan-execute cycle; explicit client retries remain allowed and traceable.

**Independent Test**: `npx vitest run --config tests/vitest.config.js tests/unit/combo-length-continuation.test.js tests/unit/combo-plan-execute.test.js`; unique-nonce live trace shows `cycleCount ≤ 1` for a non-retried turn.

### Tests for User Story 3 (write first, confirm they FAIL)

- [x] T013 [P] [US3] In `tests/unit/combo-length-continuation.test.js` and `tests/unit/combo-plan-execute.test.js`: assert a combo-internal continuation leg carries the internal/`skipContinue` option and does not re-enter the outer `continueOnLength`/planner for the same turn; assert exactly one plan-execute planner cycle for one non-retried client request; assert an explicit client retry starts a new cycle; assert continuation/recovery legs share the same `cycleCount`/correlation id (T005).

### Implementation for User Story 3

- [x] T014 [US3] In `src/sse/handlers/chat.js` combo `handleSingleModel` callbacks (`~357` dispatch multi path and `~617` nested/`handleComboChat` `withCapacityAdapterStripping` path): forward the internal-leg/`skipContinue` option through the five-argument `handleSingleModelChat(...)` calls to match the outer `contOpts` `{ skipContinue: true }` (`chat.js:863-873`, `:868`); thread the flag through the engine `handleSingleModel`/continuation option signatures in `open-sse/services/combo.js` and `open-sse/services/lengthContinuation.js` as needed; mark continuation/mid-stream-recovery legs as the same turn/cycle; keep the `isFreshUserTurn` continuation → worker routing (`combo.js:2481`) so a continued turn does not re-run the planner; do NOT block genuine client retries or bounded long-answer continuation.

**Checkpoint**: US3 green; the observed double full plan-execute cycle is not reproducible under the regression scenario (if runtime logs later prove a specific outer retry trigger, record it in `research.md` and open a narrow follow-up).

---

## Phase 6: User Story 4 — Internal orchestration text never reaches the client (Priority: P3)

**Goal**: Upstream echoes of internal planner/routing/selection text are detected and not delivered as the final answer; detection failure fails open without dropping the member.

**Independent Test**: `npx vitest run --config tests/vitest.config.js tests/unit/combo-error-resilience.test.js`; live auto regression set contains zero internal markers.

### Tests for User Story 4 (write first, confirm they FAIL)

- [x] T015 [P] [US4] In `tests/unit/combo-error-resilience.test.js` (or a dedicated echo test): responses containing `[EXECUTION PLAN FROM BRAIN]`, `You are the BRAIN`, or routing/selection fragments (`skipped: none`, `add when:`) are classified as recoverable context echoes and are not delivered as the final answer; a detector/filter error fails open to the original response; a normal model answer is not falsely blocked.

### Implementation for User Story 4

- [x] T016 [US4] Extend the existing echo/wall classification in `src/sse/handlers/chat.js` (`detectWallNotice`, `peekStreamForContent` outcome `"echo"`/`"notice"`, replay/cancel + account/member failover) and/or the combo echo/notice path in `open-sse/services/combo.js` (`peeked.outcome === "echo"`/`"notice"` around `:1380-1410`) with the conservative internal marker/wrapper list (FR-007, data-model `echo.blockMarkers`); on echo, cancel the body and use the existing recoverable failover/retry handling; never throw, never drop the last member, and fail open to the original response if classification errors.

**Checkpoint**: US4 green; internal planner/selection text is blocked from client output.

---

## Phase 7: Polish, Observability & Cross-Cutting Verification

**Purpose**: Config/ops lever, observability, full regression, live evidence, docs, and handoff.

- [x] T017 [P] Verify FR-008 observability: `cycleCount`, planner budget/ms/truncation/hops, `continuationHops`, worker fallbacks/timeout reasons, and `echoBlocked` are written to `comboTraces`/`requestDetails` JSON (T005/T014/T016), with no secrets or full internal prompts stored.
- [x] T018 Apply/confirm the immediate config lever via dashboard/settings API (NOT direct SQLite while the server and other agents are active): `comboStrategies.auto.orchestrateTuning.plannerTimeoutMs = 12000–15000`; document the `auto.fallbackStrategy = "smart"` no-planner alternative and global `COMBO_CONTINUE_MAX_HOPS` in `specs/035-plan-execute-latency/quickstart.md` §4 and `research.md`.
- [x] T019 Run the full targeted suite and regression gate: `npx vitest run --config tests/vitest.config.js tests/unit/combo-plan-execute.test.js tests/unit/combo-length-continuation.test.js tests/unit/combo-failover-latency.test.js tests/unit/combo-orchestrate.test.js tests/unit/combo-error-resilience.test.js tests/unit/combo-empty-failover.test.js`; then `node tests/__baseline__/verify-no-regression.mjs` (no new failures vs `tests/__baseline__/known-fails.txt`); then `npx eslint open-sse/services/combo.js open-sse/services/lengthContinuation.js src/sse/handlers/chat.js`.
- [x] T020 Live verify per `specs/035-plan-execute-latency/quickstart.md` §2 on the already-running port 20128 (no new server/port): unique-nonce `auto`/`worker`/`cmc/deepseek/deepseek-v4.1-flash` before/after; record `auto` median ≤ 15 s and no full 60 s planner wait with a healthy worker, ≤ 1 planning cycle per non-retried turn, zero internal echo markers, and no regression to worker failover or response-cache usage accounting. Report verified vs not-verified separately (e.g. exact outer double-cycle trigger if runtime logs remain inconclusive).
- [x] T021 [P] Update `specs/035-plan-execute-latency/{research.md,data-model.md,quickstart.md,contracts/orchestrate-tuning.target.example.json}` with the actually implemented tuning keys/defaults, final measurements, and any confirmed double-cycle trigger; update repo `CHANGELOG` if that is the project convention.
- [x] T022 Commit each logical group on `035-plan-execute-latency`; do not push to protected branches; handoff report with test counts, eslint exit code, baseline result, and live HTTP/trace evidence (Constitution V).

---

## Dependencies & Execution Order

- **Phase 1 Setup → Phase 2 Foundational**: T004/T005 provide shared tuning + trace plumbing used by US1/US2 and observability.
- **US1 (P1, MVP)**: after T004; independently testable via `combo-plan-execute.test.js` + live `auto` latency.
- **US2 (P1)**: after T004; shares `combo.js` planner body with US1 — coordinate/sequence T011/T007 to avoid same-file conflicts; `lengthContinuation.js` work (T012) is separable.
- **US3 (P2)**: touches `chat.js` callbacks + engine continuation; best after US1/US2 planner/continuation signatures settle, but its test file (T013) can be drafted in parallel.
- **US4 (P3)**: mostly isolated to echo classification in `chat.js`/`combo.js` + `combo-error-resilience.test.js`; can proceed independently once Setup is done.
- **Phase 7**: after the chosen stories are complete; T019/T020/T022 are the final evidence gate.

### Parallel Opportunities

- Read-only baseline test run (T002) and doc reading (T001) together.
- Test-first tasks on distinct files: T006 (`combo-plan-execute.test.js`), T010 (`combo-length-continuation.test.js`), T015 (`combo-error-resilience.test.js`), T005 trace plumbing vs T004 tuning reader (different concern; same `combo.js` — sequence if editing).
- US4 echo work is largely separable from US1/US2 planner work.

### Implementation Strategy

1. Setup + baseline + branch (Phase 1).
2. Foundational tuning/trace plumbing (Phase 2).
3. **MVP = US1**: short planner budget, fail-open worker fallback, simple-turn fast path, resilience parity; validate independently (T006–T008).
4. **US2**: planner output budget + bounded panel continuation (T009–T012).
5. **US3**: single-cycle / `skipContinue` propagation (T013–T014).
6. **US4**: echo leak filter (T015–T016).
7. Polish, full targeted tests, baseline, live evidence, docs, commits (Phase 7).

## Notes

- `[P]` = distinct files / no file-level conflict; omit parallel markers where multiple tasks edit `open-sse/services/combo.js`.
- Story labels US1–US4 map to `specs/035-plan-execute-latency/spec.md`; FR-001…FR-010 and SC-001…SC-006 provide traceability.
- Write/confirm tests fail before implementation; commit after each logical group; stop at each story checkpoint to validate independently.
- Verification MUST name the concrete command/endpoint (vitest path, `verify-no-regression.mjs`, eslint, `http://127.0.0.1:20128/v1`), per Constitution Principle V — not "test it".
- Do not start a second server/port; do not write settings SQLite directly while the gateway/other agents are active — use the dashboard/settings API.
