---
description: "Task list for 044-stream-failover-normalization"
---

# Tasks: Direct-Provider Stream Failover and Terminal-Error Normalization

**Input**: Design documents from `/specs/044-stream-failover-normalization/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/internal-behavior.md, quickstart.md

**Tests**: Included. The feature plan, quickstart.md and Constitution Principle V make automated vitest evidence + baseline regression + eslint the verification gate (the committed `npm test` Unix workaround is NOT used; run `cd tests && npx vitest run ...`). New `*-044.test.js` files are additive and avoid the user's WIP test files. Strict red-green TDD is not assumed in this legacy tree; write each test with/after its impl and run it to green.

**Organization**: Tasks are grouped by user story (US1 P1, US2 P1, US3 P2, US4 P3) so each story is independently implementable and testable. Setup/Foundational/Polish phases carry NO story label.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no incomplete dependency)
- **[Story]**: `[US1]`…`[US4]` only for user-story phase tasks
- Every task includes exact repo-relative file paths

## Path Conventions

Single existing monorepo: engine `open-sse/`, thin app glue `src/`, tests `tests/`, specs `specs/`. No new project, service, database, migration, dependency or port.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Load binding context, lock the WIP boundary, and record the pre-change test baseline. No product code changes.

- [ ] T001 Read binding context and lock the WIP isolation boundary before editing: `open-sse/AGENTS.md` (engine conventions), lifecycle/fallback sections of `docs/ARCHITECTURE.md`, and `specs/044-stream-failover-normalization/contracts/internal-behavior.md` + `research.md`. Confirm the user's uncommitted WIP must NOT be reverted/rewritten: `open-sse/services/comboTrace.js`, `open-sse/executors/opencode.js`, `open-sse/providers/capabilities.js`, `open-sse/providers/registry/opencode.js`, `tests/unit/executor-const-guard.test.js`, `tests/unit/opencode-free-tool-choice.test.js`, `tests/unit/opencode-muse-spark-thinking.test.js`, `tests/unit/opencode-models-refresh.test.js` (untracked), `specs/013-cache-v3-analytics-upgrade/tasks.md` … `specs/021-chat-workflow-automation/tasks.md`, `.specify/feature.json`. `open-sse/services/combo.js` is USER WIP: read/verify only, and any change is limited to the single minimal additive hook explicitly flagged in T010/T013.
- [ ] T002 Record pre-change verification baseline: run `cd tests && npx vitest run unit/combo-empty-failover.test.js unit/account-fallback-4xx.test.js` and `node tests/__baseline__/verify-no-regression.mjs`; note the pre-existing red catalogued in `tests/__baseline__/known-fails.txt` plus expected `unit/embeddings.cloud.test.js` (cloud worker dir absent) and `unit/xai-oauth-service.test.js` (5s discovery timeout). Do not modify unrelated WIP tests to force them green.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Additive, behavior-neutral shared vocabulary/config/payload that all stories consume. No rotation or response behavior changes yet.

**⚠️ CRITICAL**: No user-story behavior task begins until this phase is complete.

- [ ] T003 [P] Add terminal finish-reason vocabulary and pure classifier in `open-sse/translator/schema/finishReasons.js`: `INSUFFICIENT_SYSTEM_RESOURCE = "insufficient_system_resource"`; abnormal/unknown terminal set (`OTHER`/`FAILED`/`INCOMPLETE` as already represented by `GEMINI_FINISH.OTHER`/`RESPONSES_STATUS`); export `isRetryableAbnormalFinish(reason)` returning true for capacity/unknown-abnormal/incomplete terminals with no completed output and false for `content_filter`/refusal/recitation and normal `stop`/`tool_calls`/`length`. Keep `NO_RETRY_EMPTY_FINISH = new Set([OPENAI_FINISH.CONTENT_FILTER])`; reuse `toOpenAIFinish` mapping; no new role/block string literals.
- [ ] T004 [P] Add the capacity/resource-exhausted text rule to `open-sse/config/errorConfig.js` `ERROR_RULES`: match `insufficient_system_resource`, `insufficient system resource`, and resource-exhausted wording with QUOTA or TRANSIENT backoff consistent with existing `capacity`/`overloaded` rules. Do NOT change the 401/402/403/404/410/429 status rules, provider-specific codex/codebuddy rules, or the request-scoped 4xx behavior in `open-sse/services/accountFallback.js`.
- [ ] T005 [P] Extend the stream completion payload additively in `open-sse/utils/stream.js` (~line 199-204 `onStreamComplete` object): include `finishReason: state.finishReason` (already tracked around `open-sse/utils/stream.js:566-585`); preserve existing `{ content, thinking, hasToolCalls, aborted }` fields and all transform/translation behavior.
- [ ] T006 Add vitest coverage for the foundational classifier/config in new `tests/unit/abnormal-finish-classification-044.test.js`: `isRetryableAbnormalFinish` true/false matrix; `NO_RETRY` for `content_filter`/refusal; `insufficient_system_resource`/`other`/`failed`/empty classification; `ERROR_RULES` kind/backoff for the new capacity wording; request-scoped 4xx (`checkFallbackError`) remains non-credential-rotating. Depends on T003, T004.

**Checkpoint**: Shared vocabulary, rule and payload field exist with unit coverage; no failover/logging behavior changed.

---

## Phase 3: User Story 1 - Automatic failover before the first reply byte (Priority: P1) 🎯 MVP

**Goal**: A direct/single-model route that fails pre-commit with an abnormal/empty/capacity/abort terminal rotates to another healthy same-model account/worker/peer before any content or tool-call delta is committed; safety blocks and request errors are not rotated; exhausted fallback returns a real normalized error.

**Independent Test**: `tests/unit/us1-precommit-failover-044.test.js` + `tests/unit/us1-failover-pool-044.test.js` and existing `combo-empty-failover`/`account-fallback-4xx` suites: abnormal pre-commit terminals yield failover-able outcomes and rotation to a healthy peer, unhealthy/quota/credential workers are skipped, request-scoped 4xx does not rotate credentials, safety no-retry is preserved, and all-exhausted yields 503/error + retry-after.

### Implementation for User Story 1

- [ ] T007 [US1] Extend structural terminal classification in `open-sse/services/emptyFailover.js` (`inspectSSELine`, `scanSSEBuffer`, internal `contentOutcome`/`decisionOutcome`, and/or re-export `isRetryableAbnormalFinish`): reasoning-only-then-abort, `insufficient_system_resource`, unknown `other`/`failed` with no completed tool call, and a pre-commit incomplete tool terminal map to the existing failover-able `empty`/abnormal decision using ONLY existing outcomes (`empty`/`notice`/`echo`/`content`) — do NOT add a new combo outcome string. Keep `content_filter`/refusal/recitation no-retry via `isNoRetryFinish`/`NO_RETRY_EMPTY_FINISH`; `deltaHasClientContent` must continue to ignore reasoning/thinking deltas. Preserve `peekStreamForContent` fail-open deadline and never throw from the peek path. Depends on T003.
- [ ] T008 [US1] Add `tests/unit/us1-precommit-failover-044.test.js` using `parseSSELine`/`scanSSEBuffer`/peek fixtures: HTTP-200 `insufficient_system_resource` empty choice; reasoning-only abort; unknown `other` finish with no tool call; pre-commit incomplete tool terminal → empty/abnormal + finishReason; `content_filter`/refusal → no-retry; normal content and completed `tool_calls` → `content`. Depends on T007.
- [ ] T009 [US1] Verify and, only if a clean-service gap exists, extend cross-provider same-model rotation and pool health in the existing orchestration. Read/verify the 2xx candidate loop, `fallbackPool`/`rotatedModels`, `injectGroupFallback`, `markComboMember`, `checkFallbackError`, `filterAvailableAccounts` in `open-sse/services/combo.js` (USER WIP — do NOT rewrite, revert, or broadly edit). If healthy same-model peers across provider prefixes are not already eligible, make the minimal additive change in clean services `open-sse/services/accountFallback.js` and/or `open-sse/services/modelGroups.js` so the gateway (a) may use already-configured same-model providers/workers, (b) skips cooldown/quota/credential/route-down workers, (c) adds no credential/upstream automatically, (d) keeps request-scoped 4xx non-rotating. Do NOT add a new parallel retry loop in `chatCore.js`/`streamingHandler.js`. Depends on T004, T007.
- [ ] T010 [US1] Normalize the exhausted/final retryable-abnormal terminal (spec FR-007, US1 acceptance 4, clarification Q2). When the last candidate returns a retryable abnormal/empty/unknown-finish/capacity/abort terminal with no fallback left, produce a normalized terminal error via `open-sse/utils/error.js` (`createErrorResult`/`unavailableResponse`/`errorResponse`) carrying the sanitized real upstream message, `upstream_status`, and `retryAfter`/reset time where available. Preserve safety no-retry block/refusal passthrough (no manufactured 5xx for `content_filter`/refusal/recitation) and preserve fail-open passthrough for an ambiguous empty 200 with no error/abnormal-finish signal (it is still logged per US3). Prefer the clean response/error layer `open-sse/handlers/chatCore.js` + `open-sse/utils/error.js`. IF the only correct insertion is the existing last-empty/final-failure return in `open-sse/services/combo.js`, make the SMALLEST additive, WIP-preserving hook only; do not revert or rewrite `combo.js`/`comboTrace.js`, and explicitly flag the hook in the completion report for operator coordination. Depends on T007, T009.
- [ ] T011 [US1] Add `tests/unit/us1-failover-pool-044.test.js` (mock executor/`handleComboChat` pool, `checkFallbackError`, `markComboMember`, group fallback following `tests/unit/combo-empty-failover.test.js` and `tests/unit/account-fallback-4xx.test.js` patterns): rotate to a healthy same-model peer; skip cooldown/quota/credential/route-down worker; request-scoped 4xx does not rotate/cool a credential; all-exhausted returns 503/error + retry-after + real reason; safety block/refusal is preserved; ambiguous no-signal empty is passed through but classified log-only; attempts are bounded (no infinite loop). Depends on T009, T010.

**Checkpoint**: US1 is independently functional and testable; pre-commit abnormal/direct-route turns fail over before bytes are committed, and exhausted terminals return a real error.

---

## Phase 4: User Story 2 - Clear terminal error and safe retry after commit (Priority: P1)

**Goal**: Once content or tool-call deltas are committed, no transparent byte rotation occurs; an abort/stall/abnormal-clean/incomplete-tool stream ends with a normalized, retryable error terminal and health mark, the incomplete tool call is not executed, and the client/agent can safely retry.

**Independent Test**: `tests/unit/us2-terminal-error-044.test.js`: post-commit abort/abnormal/incomplete-tool emits the normalized error frame and health mark, no tool is executed, healthy completion emits no error frame, and builder/logging faults fail open.

### Implementation for User Story 2

- [ ] T012 [US2] In `open-sse/handlers/chatCore/streamingHandler.js`, detect a post-commit abnormal terminal — `contentObj.aborted`/`degenerationTripped`, `isRetryableAbnormalFinish(finishReason)`, incomplete tool-call state, or empty content with no valid usage — that was NOT already emitted by `pipeWithDisconnect(..., onAbortTerminal, stallTimeoutMs)`. Enqueue normalized error bytes via `open-sse/utils/streamHelpers.js` `buildStreamErrorBytes(status, sanitizedMessage, sourceFormat)` (OpenAI `data: {"error":...}` + terminal/`[DONE]`; Claude `event: error`; Responses passthrough uses `buildAbortedResponsesTerminalBytes` from `open-sse/utils/responsesStreamHelpers.js`); reuse `GATEWAY_TIMEOUT`/upstream status and `open-sse/utils/error.js` message/`upstream_status`/`retryAfter`. Do NOT inject on healthy `stop`/`tool_calls`/`length`/`content_filter`. Wrap detection/frame/enqueue in try/catch fail-open (FR-016). Depends on T003, T005.
- [ ] T013 [US2] Ensure health marking and no partial tool execution for the clean-abnormal terminal: reuse the existing health path (`markComboMember` / `wrapMidStreamRecovery` `onBroken` `"mid-stream drop"` in `open-sse/services/combo.js`, or the stream-layer equivalent in `open-sse/handlers/chatCore/streamingHandler.js` / `open-sse/utils/stream.js`) for TRANSIENT/QUOTA classification; do NOT finalize or execute incomplete `tool_calls` when the transform aborts (`open-sse/utils/stream.js`). `combo.js`/`stream.js` are WIP-adjacent: additive/verify-only, preserve all user WIP, no post-commit transparent account/byte rotation. Depends on T012.
- [ ] T014 [US2] Add `tests/unit/us2-terminal-error-044.test.js` with mocked streams/builders: post-commit abort, abnormal-clean finish, and incomplete tool call each emit the normalized error frame + health mark and do not execute the tool; healthy `stop`/`tool_calls`/`length`/`content_filter` emit no error frame; OpenAI vs Claude/Responses frame selection; error-builder or logging failure fails open without dropping a valid stream. Depends on T012, T013.

**Checkpoint**: US1 + US2 both work independently; the opaque `Provider finish_reason: other` post-commit case becomes a clear, safe, retryable terminal.

---

## Phase 5: User Story 3 - Accurate failure evidence and observability (Priority: P2)

**Goal**: Failed/aborted/retried turns are logged as errors with the real finish reason, stream state, upstream status and sanitized message; recovered failover logs final success; healthy logging and redaction are unchanged.

**Independent Test**: `tests/unit/us3-request-detail-044.test.js`: abnormal/aborted completion persists `status:"error"` + `finishReason`/`aborted`/`hasToolCalls`/`error`; success path unchanged; failover-then-success final row is success; redaction/size limits hold; logging failure does not break the stream.

### Implementation for User Story 3

- [ ] T015 [US3] In `open-sse/handlers/chatCore/streamingHandler.js` `buildOnStreamComplete(contentObj, usage, ttftAt)`: derive an abnormal flag from `contentObj.aborted`, `contentObj.finishReason`, `contentObj.hasToolCalls`, and empty-content/no-usage; upsert the same `streamDetailId` via `saveRequestDetail(buildRequestDetail(...))` with `status: "error"` for terminal abnormal/aborted/exhausted turns and `response` fields `{ finishReason, aborted, hasToolCalls, incompleteToolCall, upstreamStatus, error, status }`; keep the existing success `content`/`thinking`/`usage` path and `providerResponse`/latency/tokens unchanged; a turn that failed over pre-commit and then answered is recorded as final success; keep best-effort `.catch(() => {})` and never log secrets. Reuse `open-sse/handlers/chatCore/requestDetail.js` `buildRequestDetail(base, overrides)` and the `src/lib/db/repos/requestDetailsRepo.js` id upsert/JSON `data` column — no DB migration. Depends on T005, T012.
- [ ] T016 [US3] Verify passthrough and redaction in `open-sse/handlers/chatCore/requestDetail.js` and `src/lib/db/repos/requestDetailsRepo.js`: new `response` fields are stored without stripping, `sanitizeHeaders` and `truncateField` (max JSON size) still apply, and no credentials/full raw upstream bodies are persisted; make a minimal additive change only if a field is actually dropped. Do NOT mirror upstream bodies into `provider="harness:pi"` telemetry rows — that client-session mirror is intentionally out of scope; the proxy/combo request-detail is the authoritative evidence. Depends on T015.
- [ ] T017 [US3] Add `tests/unit/us3-request-detail-044.test.js`: abnormal/aborted completion upserts `status:"error"` with `finishReason`/`aborted`/`hasToolCalls`/`error`; healthy completion stays `success`; recovered failover final delivered row is success; `sanitizeHeaders`/size truncation; `saveRequestDetail` rejection/logging failure does not propagate into the stream. Depends on T015, T016.

**Checkpoint**: US1–US3 independently functional; failed turns are distinguishable from empty successes in logs/dashboard data.

---

## Phase 6: User Story 4 - Consistent classification and no routing regressions (Priority: P3)

**Goal**: Direct and combo paths share one classification; safety/request-scoped rules are consistent; existing combo/failover/length behavior and non-chat modalities do not regress; no new dependency or hardcoded provider logic.

**Independent Test**: Existing combo/failover/account/length vitest suites plus the new 044 files and `tests/__baseline__/verify-no-regression.mjs` stay at/under the known-fail baseline; eslint clean on changed files.

### Implementation for User Story 4

- [ ] T018 [US4] Enforce shared classification reuse and parity: ensure `open-sse/services/emptyFailover.js`, `open-sse/services/accountFallback.js`, `open-sse/handlers/chatCore.js`, and the existing `open-sse/services/combo.js` orchestration consume the `finishReasons`/`errorConfig` classifiers with no divergent local finish strings; request-scoped 4xx does not rotate/cool credentials; safety no-retry is honored; non-chat handlers (`open-sse/handlers/imageGeneration.js`, `tts.js`, `videoGeneration.js`, `embeddings.js`, `search.js`, `fetch.js`, `stt.js`) and the `cli/` artifact are untouched; no new dependency; constants come only from `open-sse/translator/schema/` and `open-sse/config/`; resilience/logging remain fail-open. `combo.js` remains verify/additive-only under the WIP guard. Depends on T007, T012, T015.
- [ ] T019 [US4] Run and, only if parity is missing, extend `tests/unit/combo-empty-failover.test.js`, `tests/unit/combo-error-resilience.test.js`, `tests/unit/combo-failover-latency.test.js`, `tests/unit/combo-failover-latency-034.test.js`, `tests/unit/account-fallback-4xx.test.js`, `tests/unit/combo-credit-fallback.test.js`, `tests/unit/combo-group-fallback.test.js`, `tests/unit/combo-group-fallback-timeout.test.js`, `tests/unit/combo-length-continuation.test.js`; ensure the new `tests/unit/abnormal-finish-classification-044.test.js`, `us1-precommit-failover-044.test.js`, `us1-failover-pool-044.test.js`, `us2-terminal-error-044.test.js`, `us3-request-detail-044.test.js` are included and green. Depends on T018.

**Checkpoint**: All four user stories are independently functional; no regression beyond the catalogued baseline.

---

## Phase 7: Polish & Cross-Cutting Concerns

**Purpose**: Full verification, lint, live smoke, and safe handoff evidence. No broad refactors; do not reformat user WIP.

- [ ] T020 Run the full targeted vitest set from `tests/` (`npx vitest run` on the 044 files plus the combo/failover/account/length suites listed in `specs/044-stream-failover-normalization/quickstart.md`) and `node tests/__baseline__/verify-no-regression.mjs`; compare against `tests/__baseline__/known-fails.txt` and the expected `embeddings.cloud`/`xai-oauth` failures; record pass/fail counts and confirm no NEW failures.
- [ ] T021 Run `npx eslint` on every changed file and fix lint only within those changed files; do not reformat or "fix" WIP files (`open-sse/services/combo.js`, `comboTrace.js`, `executors/opencode.js`, `providers/capabilities.js`, `providers/registry/opencode.js`, `tests/unit/opencode-*.test.js`, `tests/unit/executor-const-guard.test.js`, `specs/013-021/tasks.md`).
- [ ] T022 Non-destructive live smoke against the already-running gateway on `127.0.0.1:20128` only: `GET /api/health`, `GET /v1/models`, one normal chat and one tool-call chat with the full id `cmc/deepseek/deepseek-v4.1-flash` (do not re-trigger the shortened-id 403 cooldown repeatedly). Do NOT start a new port or kill the standalone PID; note that `open-sse/`/`src` edits require an operator-scheduled `npm run build` + restart of the existing standalone process to activate. Record verified vs not-verified in `specs/044-stream-failover-normalization/quickstart.md`.
- [ ] T023 WIP/git safety and completion report: confirm no `git reset --hard`/`stash`/`clean`, no branch switch in the dirty main worktree, no `.env` read, and all user WIP files are preserved; list any additive `combo.js` hook (T010/T013) for operator coordination; do not commit or push unless explicitly requested; update the quickstart verified/not-verified section and report test counts, eslint status, live HTTP statuses, and restart state.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: no dependencies; start immediately.
- **Foundational (Phase 2)**: depends on Setup; BLOCKS all user stories. T003/T004/T005 are additive and parallelizable; T006 tests depend on T003/T004.
- **US1 (Phase 3, P1)**: after Foundational; core failover/classification + pool + exhausted terminal. MVP.
- **US2 (Phase 4, P1)**: after Foundational; primary handler `streamingHandler.js`/`streamHelpers.js` is largely independent of US1's `emptyFailover.js`/`accountFallback.js`, but the shared additive `combo.js` health/final hooks (T010/T013) MUST be serialized/coordinated because `combo.js` is user WIP.
- **US3 (Phase 5, P2)**: depends on T005 payload and T012 terminal classification (US2); logging reuses the same completion path.
- **US4 (Phase 6, P3)**: depends on US1/US2/US3; parity + regression.
- **Polish (Phase 7)**: after all in-scope stories are complete.

### User Story Dependencies

- **US1 (P1)**: Foundational only; no dependency on US2/US3.
- **US2 (P1)**: Foundational + shared classifiers; independently testable with mocked streams; coordinate the single `combo.js` additive hook with US1.
- **US3 (P2)**: Foundational + US2 completion payload/terminal state; independently testable via mocked request-detail.
- **US4 (P3)**: after US1–US3; consistency and regression gate.

### Within Each User Story

- Classifier/helper changes before handler wiring; handlers before logging/evidence; implementation before the story's vitest file; story checkpoint before the next priority.
- New `*-044.test.js` files are separate from user WIP test files and do not conflict.

### Parallel Opportunities

- T003, T004, T005 (`[P]`) touch distinct files and can run together in Foundational.
- After Foundational, US1 core (`open-sse/services/emptyFailover.js`, `accountFallback.js`, `modelGroups.js`) and US2 core (`open-sse/handlers/chatCore/streamingHandler.js`, `open-sse/utils/streamHelpers.js`, `open-sse/utils/responsesStreamHelpers.js`) are different files and can be staffed in parallel, EXCEPT the small additive `combo.js` hook (T010/T013) which is shared with user WIP and must be serialized and flagged.
- New test files (`tests/unit/*-044.test.js`) are independent once their implementation contracts are fixed.
- Polish lint/test/live-smoke steps are sequential verification, not parallel mutation.

---

## Parallel Example: Foundational + US1/US2 cores

```bash
# Foundational additive edits (different files, parallel):
Task: "T003 [P] finishReasons.js vocabulary + isRetryableAbnormalFinish"
Task: "T004 [P] errorConfig.js capacity/resource-exhausted rule"
Task: "T005 [P] stream.js additive finishReason payload"

# After Foundational, different handler areas (parallel, combo.js hook serialized):
Task: "T007 [US1] emptyFailover.js structural abnormal classification"
Task: "T012 [US2] streamingHandler.js post-commit normalized error frame"
```

---

## Implementation Strategy

### MVP First (US1 + shared classifiers)

1. Complete Phase 1 Setup (T001–T002) and Phase 2 Foundational (T003–T006).
2. Complete US1 (T007–T011): pre-commit abnormal detection, healthy same-model failover, exhausted real error.
3. **STOP and validate** US1 with `us1-*` + `combo-empty-failover`/`account-fallback-4xx` vitest.

### Recommended first shippable slice (both P1)

Because the reported symptom is the opaque post-commit `Provider finish_reason: other` plus empty error logs, deliver **US1 + US2 + Foundational** together (T001–T014): failover where safe, and a clear normalized terminal error + safe retry where failover is impossible. US3 (T015–T017) immediately follows to make failures observable; US4 + Polish close parity/regression/live evidence.

### Incremental Delivery

1. Setup + Foundational → classifiers/config/payload ready, baseline green-or-known-red.
2. US1 → pre-commit rotation + exhausted error; independently tested.
3. US2 → post-commit terminal error + no partial tool execution; independently tested.
4. US3 → error evidence/logging; independently tested.
5. US4 + Polish → parity, no-regression, eslint, live 20128 smoke, handoff report.

### Safety / WIP Notes

- `open-sse/services/combo.js` and `open-sse/services/comboTrace.js`, `open-sse/executors/opencode.js`, `open-sse/providers/capabilities.js`, `open-sse/providers/registry/opencode.js`, `tests/unit/opencode-*.test.js`, `tests/unit/executor-const-guard.test.js`, `specs/013-021/tasks.md`, `.specify/feature.json` contain the user's uncommitted work. Do not revert, rewrite, reformat, stash, clean, or switch branches; `combo.js` is verify/additive-only with any hook explicitly flagged (T010/T013).
- No new port/server; live checks reuse the running `127.0.0.1:20128`; restart/rebuild is operator-controlled.
- Do not read `.env`; secrets use `$NINEROUTER_KEY` only and are never printed.
- Commit/push only when the operator explicitly asks; the standing protected-branch/no-force rules remain in effect.

---

## Notes

- `[P]` = different files, no incomplete dependency; `[USx]` = story traceability.
- Every story is independently completable and testable via its `*-044.test.js` and existing suites.
- Avoid same-file conflicts: the only shared orchestration file is `combo.js` (user WIP) — coordinate/serialize its additive hook.
- Stop at each checkpoint to validate independently before the next priority.
