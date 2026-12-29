# Internal Behavior Contract: Stream Failover & Terminal-Error Normalization

**Feature**: `044-stream-failover-normalization`
**Date**: 2026-12-28
**Audience**: Implementation (`/speckit.tasks`) and review. This is an internal engine/observability contract, not a new public REST API. No new dashboard route or auth surface is added (Constitution: dashboard APIs remain cookie-authenticated; this feature adds none).

Reference paths are repo-relative. Existing functions are reused; signatures below describe the contract, not final code.

---

## C1. Pre-commit abnormal terminal → failover (direct and combo routes)

**Applies to**: `open-sse/services/combo.js` `handleComboChat` 2xx candidate loop; direct/single-model chat already enters it with `models` + `handleSingleModel` + `fallbackPool`.

Given a candidate upstream returns HTTP 2xx and an SSE/JSON body, the existing peek (`peekComboResponse` → `peekStreamForContent`) yields one of `content | empty | notice | echo` plus `finishReason`/`text`/`timedOut`/`error`.

| Peek/terminal signal | Classification | Required behavior |
|---|---|---|
| Usable text or completed/streaming tool-call delta | `content` | Commit; `markComboMember(success)`; return `continueOnLength(wrapMidStreamRecovery(...))`. No added latency beyond existing peek deadline. |
| Quota/allowance wall (`notice` or JSON `noticeTextFromBody`) | QUOTA | Cancel body, `markComboMember(QUOTA, resetAtMs)`, trace, rotate. |
| Echoed harness/context (`echo`) | TRANSIENT | Cancel body, health-mark, trace, rotate. |
| Empty / reasoning-only / `insufficient_system_resource` / unknown abnormal `other`/`failed`, no completed tool call | TRANSIENT/abnormal empty | If `isNoRetryFinish` (safety) and no other provider → preserve block/refusal response; else cancel body, `markComboMember(TRANSIENT, "empty generation (<reason>)")`, `injectGroupFallback`, `continue`. |
| Peek/attempt timeout, reconstruction error, zero-content non-SSE JSON | 504/502 TRANSIENT | Existing timeout/peek-error/zero-content branches; health-mark; group fallback; `continue`. |
| Non-2xx / thrown error | `checkFallbackError(status,text,0,provider)` | `shouldFallback` + `cooldownMs`/`kind`/`requestScoped`/`deprecated`/`retryAfter`/`upstreamStatus`; rotate account/worker/peer; request-scoped 4xx returns the real error without cooling a healthy credential; 401/402/403/404/410/429 follow existing credential/model/quota rules. |
| All candidates exhausted / route down / last candidate | final failure | Existing final-failure path; client gets the last real normalized error with `upstream_status` + retry-after, or the preserved legitimate safety empty response. Never an infinite loop; respect cooldown/model-lock/breaker/route-down and max attempts. |

**No new parallel retry loop** in `chatCore.js`/`streamingHandler.js`. Reuse `handleComboChat`, `peekStreamForContent`, `reconstructStream`, `isNoRetryFinish`, `checkFallbackError`, `markComboMember`, `injectGroupFallback`, `wrapMidStreamRecovery`.

**WIP boundary**: `combo.js` and `comboTrace.js` have uncommitted user changes. Prefer zero edits there by returning existing outcomes from `emptyFailover.js`/classifiers. If last-candidate terminal normalization strictly requires an additive call site in `combo.js`, it MUST be a minimal, clearly flagged addition that preserves every existing branch and the user's WIP; never revert/rewrite. Record it in `tasks.md` and the completion report.

---

## C2. Post-commit terminal error (no transparent rotation)

**Applies to**: `open-sse/handlers/chatCore/streamingHandler.js`, `open-sse/utils/stream.js`, `open-sse/utils/streamHelpers.js`, `open-sse/handlers/chatCore.js`.

- Commit boundary = first non-empty assistant `delta.content` or tool-call/tool-use input delta. Reasoning/thinking and role frames do not commit.
- After commit, account/worker switching is forbidden (duplicate/partial side effects). Existing `pipeWithDisconnect(providerResponse, transformStream, streamController, onAbortTerminal, stallTimeoutMs)` handles transport abort/stall via `onAbortTerminal = (message) => buildStreamErrorBytes(GATEWAY_TIMEOUT, message, sourceFormat)` (Responses passthrough uses `buildAbortedResponsesTerminalBytes`).
- **Extension**: a clean-but-abnormal terminal — `finishReason` in retryable-abnormal set (`other`/`insufficient_system_resource`/`failed`/incomplete) with no completed tool call/usable answer, or `aborted`/`degenerationTripped`, or empty content without valid usage — MUST end with the same normalized error terminal (retryable message) where today the transform may just close, and MUST be health-marked (TRANSIENT / `"mid-stream drop"` / QUOTA wall). Do not inject an error frame on healthy `stop`/`tool_calls`/`length`/`content_filter`.
- Incomplete tool calls are not executed (arguments not finalized); the agent/client retries the turn; no partial file/tool side effect.
- Error bytes reuse `buildStreamErrorBytes` / `createErrorResult` / `unavailableResponse` / `errorResponse`; untrusted upstream text is sanitized/clamped (no raw HTML/verbatim secrets). Fail-open: terminal-error/logging faults are caught and never break a valid stream (FR-016).

---

## C3. Classification vocabulary

**Applies to**: `open-sse/translator/schema/finishReasons.js`, `open-sse/services/emptyFailover.js`, `open-sse/config/errorConfig.js`, `open-sse/services/accountFallback.js` (re-export/helper only if needed).

- Keep `NO_RETRY_EMPTY_FINISH = { content_filter }` and translator-mapped refusal/recitation as the explicit non-retry safety class.
- Add `INSUFFICIENT_SYSTEM_RESOURCE = "insufficient_system_resource"` and abnormal/unknown handling (`OTHER`/`failed`/`incomplete`) plus `isRetryableAbnormalFinish(reason)`: returns retryable/abnormal for capacity/unknown-abnormal/incomplete terminals, false for `content_filter`/refusal and normal `stop`/`tool_calls`/`length`. Bare `"other"` is abnormal only with no completed answer/tool call (structural), never a broad substring rule.
- `errorConfig.ERROR_RULES`: add capacity/resource-exhausted wording (`insufficient_system_resource`, `insufficient system resource`, resource exhausted) consistent with existing `capacity`/`overloaded` QUOTA backoff. Preserve provider-specific codex/codebuddy rules and all status rules. `checkFallbackError` default TRANSIENT and request-scoped 4xx behavior unchanged.
- No new hardcoded model/provider strings outside `config/` + `translator/schema/`; no new dependency; registry/generated provider files untouched.

---

## C4. Completion evidence contract

**Applies to**: `open-sse/utils/stream.js`, `open-sse/handlers/chatCore/streamingHandler.js`, `open-sse/handlers/chatCore/requestDetail.js`, `src/lib/db/repos/requestDetailsRepo.js`.

- `onStreamComplete` payload adds `finishReason: state.finishReason` (and optional `terminalError`); existing `{ content, thinking, hasToolCalls, aborted }` preserved.
- `buildOnStreamComplete` upserts the same `streamDetailId` request-detail:
  - healthy: `status:"success"`, content/thinking/usage as today;
  - abnormal/aborted/exhausted: `status:"error"` with `response.{ finishReason, aborted, hasToolCalls, incompleteToolCall, upstreamStatus, error, status }` and sanitized `providerResponse`;
  - failover-then-success: final delivered row `success`; per-attempt failures remain in combo trace/health/logs, not duplicated full bodies.
- `buildRequestDetail(base, overrides)` already supports `status/response/providerResponse/tokens/latency/...overrides`; the streaming completion call passes the terminal fields via the existing `{ id: streamDetailId }` override/merge. Repo upsert (`ON CONFLICT(id) DO UPDATE`) persists them into `data` JSON; no migration.
- Redaction/size: `sanitizeHeaders`, message clamp, `truncateField` max JSON size; no secrets/raw full streams. Logging is best-effort (`.catch(() => {})`) and fail-open.
- `provider="harness:pi"` telemetry rows are out of scope; upstream evidence lives on the proxy/combo request-detail rows.

---

## C5. Non-regression and scope

- Healthy `stop`/`tool_calls`/`length`/`content_filter` streams: no added error frame, no added full-buffer latency, no behavior change. Existing `peekStreamForContent` deadline fail-open and `continueOnLength` behavior preserved.
- Existing combo strategies (fallback/round-robin/smart/fusion/orchestrate), fairness, health sharing, group fallback, quota/credential fallback and length continuation keep working; shared classification must not change their outcomes except turning previously opaque abnormal terminals into explicit rotation/error/evidence.
- Non-chat handlers (image, TTS, video, embeddings, search/fetch, STT) and the separate `cli/` artifact are out of scope.
- Internal faults in classification/logging/error-normalization degrade to current behavior; they never drop a valid response (Constitution III, FR-016).
