# Phase 0 Research: Direct-Provider Stream Failover and Terminal-Error Normalization

**Feature**: `044-stream-failover-normalization`
**Date**: 2026-12-28
**Method**: Direct read-only inspection of the running gateway source (`open-sse/`, `src/sse/`, `src/app/api/v1/`, `src/lib/db/`), the live SQLite observability store (`~/.9router-dev/db/data.sqlite`), and non-destructive HTTP probes against the already-running instance on port 20128. No code was modified and no server/port was started.

---

## R1. Where pre-commit failover actually lives (corrects the "direct route has no failover" premise)

**Decision**: Do **not** build a new parallel peek/retry/account-rotation loop in `open-sse/handlers/chatCore.js` or `streamingHandler.js`. The universal pre-commit failover orchestrator already exists: `handleComboChat` in `open-sse/services/combo.js` (~line 1013), and direct/single-model chat requests are already executed through it with a model list, `handleSingleModel` executor, `fallbackPool`, health tracking and group-aware peer promotion (`injectGroupFallback`).

**Evidence**:

- `open-sse/services/combo.js:16` imports `peekStreamForContent, reconstructStream, isNoRetryFinish` from `./emptyFailover.js`; `peekComboResponse` (`combo.js:122`) calls `peekStreamForContent(result.body)` and rebuilds the stream with `reconstructStream`.
- The 2xx candidate loop (`combo.js` ~1597–1829) already handles, before committing a candidate to the client:
  - peek timeout / peek reconstruction error / attempt timeout → `markComboMember(... TRANSIENT ...)`, `trace.failed`, optional `injectGroupFallback`, `continue`;
  - non-SSE JSON quota wall / echoed harness context / zero-content JSON → wall/echo/empty branches with `markComboMember` (QUOTA/TRANSIENT) and `continue`;
  - `peeked.outcome === "notice"` / `"echo"` → cancel body, health-mark, `continue`;
  - `peeked.outcome === "content"` → `markComboMember(success)`, `trace.answered`, return `continueOnLength(wrapMidStreamRecovery(peeked.response, { onBroken ... markComboMember(..., "mid-stream drop") }))`;
  - empty terminal → `isNoRetryFinish(peeked.finishReason)` (only `content_filter`), last-candidate / no-other-provider handling, `refusedProvider`, otherwise cancel the discarded body, `markComboMember(TRANSIENT, "empty generation (...)")`, `injectGroupFallback`, `continue`.
- HTTP/transport error path uses `checkFallbackError(effectiveStatus, errorText, 0, provider)` (`combo.js:1860`) returning `{ shouldFallback, cooldownMs, requestScoped, kind, deprecated, retryAfter, upstreamStatus }`, then `markComboMember(comboName, model, true, isDropWorthy, dropFails, requestScoped ? null : kind, errorText, { deprecated, resetAtMs })` and a final-failure path (~1976).
- Entry/funnel: `handleComboChat({ body, models, handleSingleModel, log, comboName, comboStrategy, autoSwitch, sessionSticky, dropFails, signal, attemptTimeoutMs, hedgeDelayMs, midStreamRecovery, ... })`; fusion survivor/judge and normal chat all call it (`combo.js:2389, 2412, 2675, 2859`). Breaker/health rows observed as `brain: cmc/...` and `worker: cheapllm|zro|tokenharbor|...` are combo members/health, and `fallbackPool` is iterated at `combo.js:1029` and `1257`.
- The observed failing route `cmc/deepseek/deepseek-v4.1-flash` runs through the `commandcode` provider connection; the gateway model list also exposes peer workers (`cheapllm/...`, `tokenharbor/...`, `token-harbor/...`, `nara/...`, `zro/...`).

**Rationale**: A second retry engine in `chatCore`/`streamingHandler` would duplicate the existing candidate/account/worker rotation, health/cooldown, group fallback, tracing and length-continuation; risk double failover (two loops retrying the same upstream); and violate Constitution Principle I (provider-agnostic engine, single request lifecycle) and Principle III (degrade through the existing health path, never retry forever). It also collides with the user's active uncommitted WIP in `combo.js`/`comboTrace.js`.

**Alternatives considered**:

1. *New direct-only peek + rotate loop in `chatCore/streamingHandler`, bypassing combo.* Rejected: redundant with `handleComboChat`, double-rotation risk, WIP collision, violates DRY/Principles I & III.
2. *Do nothing in the engine; only change pi/client.* Rejected: the gateway already owns pre-commit failover and terminal normalization; the gap is classification + final-error + evidence, which the engine must close.
3. *Chosen: extend shared classifiers and the existing combo/streaming/logging path with additive, mostly non-WIP edits; avoid editing `combo.js` unless a one-line final-normalization hook is strictly required, and flag it.* Delivers the larger resilience outcome (rotation before commit where safe; clear error + evidence after commit/exhaustion) without a parallel engine.

---

## R2. Classification gaps for `other` / `insufficient_system_resource` / incomplete terminals

**Decision**: Add the missing terminal vocabulary and a shared "retryable abnormal finish" classifier in clean engine modules, and add the capacity wording to the existing error rules. Do not broaden the no-retry set.

**Current vocabulary** (`open-sse/translator/schema/finishReasons.js`, verify exact keys at implementation time): `OPENAI_FINISH` has `stop`, `length`, `tool_calls`, `content_filter`; `RESPONSES_STATUS` has `completed/incomplete/failed`; `GEMINI_FINISH.OTHER = "OTHER"`; `NO_RETRY_EMPTY_FINISH = new Set([OPENAI_FINISH.CONTENT_FILTER])`. `insufficient_system_resource` and a generic unknown/`other` abnormal terminal are not explicitly classified. `emptyFailover.js` is deliberately structural: reasoning/thinking deltas are **not** usable content (`deltaHasClientContent` ignores `reasoning_content`), so a think-then-abort or empty 200 already yields outcome `"empty"` and rotates; `isNoRetryFinish` only blocks `content_filter`.

**Changes (design, not yet implemented)**:

- `finishReasons.js`: add `INSUFFICIENT_SYSTEM_RESOURCE = "insufficient_system_resource"` and, if absent, an abnormal/unknown marker (`OTHER = "other"`, reuse Responses `failed`/`incomplete` where applicable); add `RETRYABLE_ABNORMAL_FINISH` set + `isRetryableAbnormalFinish(reason)` and keep `NO_RETRY_EMPTY_FINISH` as the explicit safety no-retry set (`content_filter`, refusal/recitation mapped by translators). Unknown `"other"` is abnormal only when there is no completed answer/tool call — the structural empty/incomplete signal decides, not the bare enum.
- `emptyFailover.js`: ensure the decision maps (a) reasoning-only-then-terminal, (b) `insufficient_system_resource`, (c) unknown `other`/`failed` with no completed tool call, and (d) a tool-call started but never terminated pre-commit, to the existing failover-able `"empty"`/abnormal outcome (combo already rotates on it), while a legitimate `content_filter`/refusal stays no-retry. No new outcome string that `combo.js` must switch on; reuse `"empty"`/`"notice"`/`"echo"`/`"content"` to avoid WIP edits.
- `open-sse/config/errorConfig.js`: add text rule(s) for `insufficient_system_resource` / `insufficient system resource` / resource-exhausted capacity wording consistent with existing `capacity`/`overloaded` QUOTA backoff rules; keep 401/402/403/404/410/429 status rules and the `requestScoped` 4xx behavior in `accountFallback.checkFallbackError` (healthy credentials are not cooled/rotated for context-overflow/malformed/unsupported request errors). The 403 `Model/provider not recognized: anthropic:<model>` observed from a deliberately wrong short model id is a credential/model routing rule (status 403, long cooldown), not the transient `other` failure; pi sends the full id `cmc/deepseek/deepseek-v4.1-flash`, so it is not the reported bug.

**Rationale**: Structural detection already covers most empty pre-commit cases; explicit vocabulary + rules make capacity/unknown-abnormal deterministic, preserve safety no-retry semantics, and feed both combo rotation and final-error/logging without a second classifier.

**Alternatives**: hardcode DeepSeek-only handling in the `commandcode` executor — rejected (provider-specific, violates Principle IV and the provider-agnostic engine); treat every `other` as retryable forever — rejected (could mask permanent failures and loop); add `insufficient_system_resource` to no-retry — rejected (it is transient capacity, the opposite of a safety block).

---

## R3. Commit boundary and post-commit terminal error

**Decision**: No transparent account/worker switch after assistant content or tool-call argument deltas are committed. Post-commit aborts/stalls already produce terminal error bytes via `pipeWithDisconnect(..., onAbortTerminal, stallTimeoutMs)` and `buildStreamErrorBytes(status, message, sourceFormat)` (`streamingHandler.js`), and `wrapMidStreamRecovery(... onBroken => markComboMember(..., "mid-stream drop"))` records health. Extend this so a *clean but abnormal* terminal (finish `other`/`insufficient_system_resource`, incomplete tool call, empty content with no usage) also (1) emits a normalized retryable error terminal instead of silently ending as `stop`/empty, and (2) is logged as an error with the real finish/abort/tool state. The incomplete tool call is never executed (arguments are not finalized), so client/agent retry is side-effect-safe.

**Rationale**: Once bytes/tool deltas streamed, switching upstreams would duplicate text or partially execute a tool call. SSE provides no safe mid-stream failover; the correct recovery is a clear terminal error + health mark + client-driven retry. This matches spec FR-002/FR-009/FR-010 and edge cases.

**Alternatives**: buffer the whole answer before streaming to enable late retry — rejected (destroys time-to-first-byte and agentic tool UX; the existing peek already fails open on its deadline); silently `[DONE]` on abnormal terminal — rejected (this is the current "Provider finish_reason: other" opacity).

---

## R4. Failure evidence and the `harness:pi` empty rows

**Decision**: The authoritative upstream evidence is the proxy streaming/non-streaming request-detail written by `open-sse/handlers/chatCore/requestDetail.js` + `streamingHandler.js`/`nonStreamingHandler.js` and persisted by `src/lib/db/repos/requestDetailsRepo.js` (upsert by `id`, JSON `data` column; no schema migration). Extend the streaming completion path to record terminal state.

**Current gap**: `stream.js` `onStreamComplete` payload is `{ content, thinking, hasToolCalls, aborted: degenerationTripped }` (`open-sse/utils/stream.js:199-204`); `state.finishReason` exists (`stream.js:566-585`) but is not passed. `buildOnStreamComplete` (`streamingHandler.js`) always saves `status:"success"` with `providerResponse=safeContent`, `response={content,thinking,type:"streaming"}`, and the in-progress row stores `providerResponse:"[Streaming - raw response not captured]"`. An abnormal/aborted/empty terminal is therefore indistinguishable from success in `requestDetails`. The `provider="harness:pi"` rows are pi client-session telemetry mirrored by the harness sync; they intentionally do not carry upstream bodies (`providerResponse/response` are `{}`), and the observed `errorMessage/rawStopReason` live in the pi session JSONL. Mirroring upstream bodies into harness rows is out of scope; the fix is accurate proxy-side logging.

**Changes (design)**:

- `stream.js`: additive `finishReason: state.finishReason` (and, if readily available, a terminal/error flag) in the `onStreamComplete` object. No translator/role/block string changes; reuse schema constants.
- `streamingHandler.js` `buildOnStreamComplete`: compute an abnormal-terminal flag from `aborted`, `finishReason` (via `isRetryableAbnormalFinish`/empty+no-usage), incomplete tool-call state; on abnormal completion upsert the same `streamDetailId` row with `status:"error"` (or a clearly distinguished partial/error status consistent with existing values), `response`/`providerResponse` including `finishReason`, `aborted`, `hasToolCalls`, upstream status when known, and a sanitized message; keep success path unchanged. `buildRequestDetail` already accepts `status`, `response`, `providerResponse`, `tokens`, `latency`, `...overrides` and the repo upserts by id. Redaction (`sanitizeHeaders`) and max-JSON-size truncation already apply; do not log secrets or full raw streams (FR-013).
- Fail-open: logging/terminal-error generation must be wrapped so it never breaks a valid stream (FR-016, Principle III).

**Alternatives**: new DB table/migration — rejected (the schemaless `requestDetails.data` JSON already stores these fields; Constitution requires migrations for schema changes and none are needed); edit the harness telemetry mapper to copy upstream bodies — rejected (separate client-sync concern, no upstream body available there, privacy/size risk).

---

## R5. WIP boundary, git, restart and verification constraints

**Decision**: Isolate edits to clean, non-WIP files where possible; do not overwrite/revert/stash/clean the user's uncommitted work; do not switch branches or start a new server. Verification follows Constitution V.

**WIP files (uncommitted, user-owned)**: `open-sse/services/combo.js`, `open-sse/services/comboTrace.js`, `open-sse/executors/opencode.js`, `open-sse/providers/capabilities.js`, `open-sse/providers/registry/opencode.js`, `specs/013-cache-v3-analytics-upgrade/tasks.md` … `specs/021-chat-workflow-automation/tasks.md`, `tests/unit/opencode-*.test.js`, `.specify/feature.json` (now repointed to 044 by the specify workflow); untracked `specs/043-workflow-delegation-extensions/`, `tests/unit/opencode-models-refresh.test.js`. Clean target files for 044: `open-sse/translator/schema/finishReasons.js`, `open-sse/services/emptyFailover.js`, `open-sse/config/errorConfig.js`, optionally `open-sse/services/accountFallback.js`, `open-sse/utils/stream.js`, `open-sse/utils/streamHelpers.js`, `open-sse/utils/error.js`, `open-sse/handlers/chatCore/streamingHandler.js`, `open-sse/handlers/chatCore/requestDetail.js`, `open-sse/handlers/chatCore.js`, and `tests/unit/*`. If a minimal additive call site in `combo.js` is unavoidable for last-candidate terminal normalization, it must be a small, clearly flagged addition that preserves all existing branches/WIP, and be called out in `tasks.md` and the completion report — never a revert or broad rewrite.

**Git/branch**: Spec Kit created no branch (`create-new-feature.sh` does not run git). The main worktree is on `master` with active sessions and an existing Orca worktree (`/Users/thanhtu1/orca/workspaces/9router1/mullet` on `037-model-grouping-resilience`). Do **not** `git switch`/`checkout -b` in the main worktree (would change branch under another active pi session) and never `reset --hard`/`stash`/`clean`. Branch/worktree choice is operator-controlled; implementation may continue on the current dirty tree additively or in a dedicated worktree. Recorded as a justified process deviation in `plan.md` Complexity Tracking.

**Runtime/restart**: The running gateway is the standalone production build on `127.0.0.1:20128` (`npm run start:standalone` → `DATA_DIR=$HOME/.9router-dev PORT=20128 node .next/standalone/custom-server.js`, PID observed during research). It does not hot-reload `open-sse/`/`src` edits. Do not kill it or open a new port (global rule + Constitution V). Live verification is non-destructive HTTP smoke on 20128; deterministic failover/abnormal-terminal evidence comes from vitest fake-upstream tests. Rebuild/restart to activate code changes is operator-scheduled (`npm run build` then the existing standalone process restarted by the user).

**Test commands (Constitution V; the committed `npm test` Unix workaround MUST NOT be relied on)**:

- Targeted: `cd tests && npx vitest run unit/combo-empty-failover.test.js unit/combo-error-resilience.test.js unit/account-fallback-4xx.test.js` plus new/changed test files; add coverage for finish classification, emptyFailover abnormal/insufficient/other/incomplete-tool-call, errorConfig rule, and streaming completion status/finishReason/error-frame.
- Regression gate: `node tests/__baseline__/verify-no-regression.mjs`; pre-existing red is catalogued in `tests/__baseline__/known-fails.txt` (~938 pass / ~64 fail baseline) plus expected `unit/embeddings.cloud.test.js` (cloud worker dir absent) and `unit/xai-oauth-service.test.js` (5s discovery timeout). New failures are regressions.
- Lint: `npx eslint <changed files>` clean.
- Live smoke (read-only, key from env, never print it): `GET /api/health`, `GET /v1/models`, one normal chat and one tool-call chat on `cmc/deepseek/deepseek-v4.1-flash`; expect 200 + `tool_calls` when healthy. The earlier `403 Model/provider not recognized: anthropic:deepseek-v4.1-flash (reset after 2m)` was reproduced only for the deliberately shortened wrong id `cmc/deepseek-v4.1-flash`; the full id is healthy.

---

## Resolved unknowns

- Direct vs combo routing: direct/single-model chat already traverses `handleComboChat` with an account/worker `fallbackPool`; no parallel engine. (R1)
- Retry boundary: transparent pre-commit only; post-commit = normalized terminal error + health + log + safe client retry. (R3)
- Root cause wording: not asserted as a single vendor code; classify capacity/unknown-abnormal structurally and via shared rules. (R2)
- Storage: no migration; extend the `requestDetails.data` JSON contract and the `onStreamComplete` payload. (R4)
- Branch/restart/WIP: no destructive git, no new port/server; additive clean-file edits, operator-controlled branch/worktree and restart; evidence via vitest + baseline + eslint + non-destructive 20128 smoke. (R5)
