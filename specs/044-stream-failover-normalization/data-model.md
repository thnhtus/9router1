# Phase 1 Data Model: Stream Failover and Terminal-Error Normalization

**Feature**: `044-stream-failover-normalization`
**Date**: 2026-12-28

No relational schema migration is required: turn records are stored in the schemaless `requestDetails.data` JSON column (`src/lib/db/repos/requestDetailsRepo.js`, upsert by `id`), and health/cooldown state already exists on provider connections and combo member health. This document defines the **JSON/enum contracts** the feature reads, classifies and writes. Field names follow existing code; optional additions are marked **(new)**.

---

## 1. Stream attempt terminal outcome

The structural decision produced by `peekStreamForContent` / `scanSSEBuffer` (`open-sse/services/emptyFailover.js`) and consumed by the combo candidate loop.

| Outcome | Meaning | Committed to client? | Existing combo action |
|---|---|---|---|
| `content` | Usable answer text or a real tool-call delta was released (deadline fail-open also commits) | yes | mark member healthy; return stream via length-continuation / mid-stream recovery |
| `empty` | Stream ended with no usable content/tool call (reasoning-only, empty 200, abnormal/unknown finish, capacity finish) | no | `isNoRetryFinish`? last candidate? otherwise cancel body, health-mark, rotate `continue` |
| `notice` | Quota/allowance/entitlement wall streamed as text | no | cancel wall body, QUOTA health-mark, rotate |
| `echo` | Echoed harness/context block instead of an answer | no | cancel body, TRANSIENT health-mark, rotate |
| `timeout` / `peek-error` / `zero-content-json` | Attempt or peek deadline, reconstruction fault, or non-SSE zero-content JSON | no | TRANSIENT/504/502 health-mark, optional group fallback, rotate |
| `mid-stream-drop` | Post-commit abort/stall/broken upstream after content began | already yes | `wrapMidStreamRecovery.onBroken` health-mark `"mid-stream drop"`; terminal error bytes; no byte rotation |

**Finish-reason classification** (`open-sse/translator/schema/finishReasons.js` + `emptyFailover.js`):

- `NO_RETRY_EMPTY_FINISH` = `{ content_filter }` (plus refusal/recitation stop reasons mapped to the no-retry safety class by translators). Safety blocks are **not** rotated and do not cool healthy credentials.
- **(new)** `RETRYABLE_ABNORMAL_FINISH` / `isRetryableAbnormalFinish(reason)`: `insufficient_system_resource`, Responses `failed`/`incomplete` without completed output, Gemini/OpenAI unknown `other`/`OTHER` only when no answer or completed tool call exists, and empty/reasoning-only terminals. These are transient/capacity/abnormal and fail over pre-commit.
- Normal terminals: `stop`, `length`, `tool_calls` (and provider equivalents) are successful/expected; `length` keeps existing continuation behavior.

State transition (pre-commit):

```text
attempt start
  -> 2xx + SSE peek
       content?            -> COMMIT -> stream to client -> mid-stream ok | drop/abort/abnormal-finish
       empty/notice/echo/  -> NOT COMMITTED -> classify -> health mark -> next candidate / group fallback
       timeout/peek error
  -> non-2xx / throw
       checkFallbackError(status,text) -> shouldFallback? cooldown/kind/requestScoped
            rotate account/worker/peer  |  request-scoped 4xx -> return real error, do not cool credential
  -> candidates exhausted / last no-retry -> final normalized error or preserved empty response
```

Post-commit transition:

```text
COMMITTED -> pipeWithDisconnect / transform stream
   ok terminal (stop/tool_calls/length/content_filter) -> done, success log
   abort | stall timeout | broken pipe | abnormal clean terminal (other/insufficient/incomplete tool)
        -> buildStreamErrorBytes(status, message, sourceFormat) terminal frame (OpenAI error+[DONE] | Claude event:error)
        -> health mark (TRANSIENT / mid-stream drop / QUOTA)
        -> onStreamComplete({ aborted:true, finishReason, hasToolCalls, ... }) -> error/partial requestDetail upsert
        -> no transparent retry; incomplete tool call not executed; client/agent may safely retry
```

---

## 2. Failover decision

From `checkFallbackError(status, errorText, backoffLevel, provider)` (`open-sse/services/accountFallback.js` + `open-sse/config/errorConfig.js`).

| Field | Type | Meaning |
|---|---|---|
| `shouldFallback` | boolean | Whether account/worker/peer rotation or cooldown applies |
| `cooldownMs` | number | Account/model lock or route cooldown duration (`getQuotaCooldown` exponential for 429/quota; fixed TRANSIENT/QUOTA/CREDENTIAL/MODEL values) |
| `newBackoffLevel` | number? | Incremented backoff for rate-limit/quota rules |
| `kind` | `credential` \| `quota` \| `model` \| `network` \| `transient` \| `request` | Health/breaker classification; request-scoped 4xx pass `kind=null` to `markComboMember` so a healthy credential is not cooled |
| `requestScoped` | boolean? | 4xx client error (context overflow, malformed body, unsupported parameter): credential healthy, do not rotate/cool; return real error |
| `deprecated` | boolean? | Model-deprecation rule (410/decommissioned): permanent model drop |
| `retryAfter` / `resetAtMs` | string/number? | Upstream-provided or computed reset time (`formatRetryAfter`, `wallResetMs`) |
| `upstreamStatus` | number? | True provider status preserved through synthetic 503 (`unavailableResponse(..., extraFields)`) |

**New/extended rule (design)**: `ERROR_RULES` text rule for `insufficient_system_resource` / `insufficient system resource` / resource-exhausted capacity wording → QUOTA or TRANSIENT backoff consistent with existing `capacity`/`overloaded` rules. Unknown bare `"other"` is **not** a substring text rule (too broad); it is handled by structural finish classification.

**Health side effects**: `markComboMember(comboName, model, failed, dead, dropFails, kind, errorText, { deprecated, resetAtMs })`; route-level transport breaker `markRouteDown/isRouteDown/clearRouteDown` for network-route failures; model locks `modelLock_<model>` / `modelLock___all`. Bounded by candidate list, `fallbackPool`, attempt timeout and existing cooldown — never infinite retry.

---

## 3. Streaming completion payload and request-detail record

### `onStreamComplete` payload — `open-sse/utils/stream.js` (~line 199)

Current:

```json
{ "content": "<accumulated assistant text>", "thinking": "<reasoning text>", "hasToolCalls": false, "aborted": false }
```

**(new) additive fields**:

- `finishReason`: terminal OpenAI/Claude/Responses finish/stop reason from stream state (`state.finishReason`, already tracked at `stream.js:566-585`).
- `terminalError`: optional sanitized `{ message, status, retryable }` when the transform/watchdog detects an abnormal clean terminal or abort, if readily available; otherwise the handler derives it from `aborted` + `finishReason` + empty/tool state.

`buildOnStreamComplete(contentObj, usage, ttftAt)` (`open-sse/handlers/chatCore/streamingHandler.js`) maps this to `buildRequestDetail(...)` and upserts the same `streamDetailId` row that began as `status:"success", response.type:"streaming"`.

### Persisted `requestDetails.data` JSON (existing columns: id, timestamp, provider, model, connectionId, status)

```jsonc
{
  "id": "<streamDetailId>",
  "provider": "commandcode | cmc | ...",
  "model": "deepseek/deepseek-v4.1-flash | cmc/deepseek/deepseek-v4.1-flash",
  "connectionId": "<account id or null>",
  "sessionId": "<harness session or null>",
  "timestamp": "<ISO>",
  "status": "success | error",          // CHANGED: abnormal/aborted/exhausted -> "error"; recovered failover -> final success
  "latency": { "ttft": 0, "total": 0 },
  "tokens": { "prompt_tokens": 0, "completion_tokens": 0 },
  "request": { "model": "...", "stream": true, "messages": [ ... ], "tools": [ ... ] },
  "providerRequest": "<final/translated body or null; streaming placeholder on in-progress>",
  "providerResponse": "<sanitized content | error/finish summary>",
  "response": {
    "content": "<text or [Empty streaming response]>",
    "thinking": "<reasoning or null>",
    "type": "streaming",
    // NEW optional terminal evidence:
    "finishReason": "other | insufficient_system_resource | tool_calls | ...",
    "aborted": false,
    "hasToolCalls": false,
    "incompleteToolCall": false,
    "upstreamStatus": 200,
    "attempts": 1,
    "error": "<sanitized real message>",
    "status": 200
  },
  "traceId": null
}
```

Rules:

- Terminal failure (post-commit abort/abnormal, or pre-commit exhausted/last-no-retry): `status:"error"` with `response.error`, `finishReason`, `aborted`, `hasToolCalls`, upstream status when known.
- Failover-then-success: delivered row `status:"success"`; rotation attempts/errors are visible via combo trace / `attemptErrors` / health events and logs; the final reply is not falsely an error. Where the combo trace already records per-attempt failures, the request-detail need not duplicate full bodies.
- Redaction: `request.headers` authorization/x-api-key/cookie/token/api-key removed (`sanitizeHeaders`); error messages clamped/sanitized; `truncateField` max JSON size (default 4096 KB); no secrets, no full raw upstream bodies.
- `provider="harness:pi"` rows remain client telemetry with empty `providerResponse`; upstream evidence is the proxy `commandcode`/combo request-detail. No cross-mirror.

---

## 4. Terminal client error contract

Reuse `buildStreamErrorBytes(status, message, sourceFormat)` (`open-sse/utils/streamHelpers.js`, already used by `onAbortTerminal`) and/or `createErrorResult` / `unavailableResponse` / `errorResponse` (`open-sse/utils/error.js`).

- **Post-commit SSE**: OpenAI-family → `data: {"error":{"message":"...","type":"server_error","code":"..."}}` then terminal/`[DONE]`; Claude/Anthropic Messages → `event: error` shape; Responses passthrough → its `response.failed` terminal bytes (`buildAbortedResponsesTerminalBytes`). Status context: stall/abort `504` (`HTTP_STATUS.GATEWAY_TIMEOUT`), upstream non-SSE/5xx `502`/upstream status, capacity `429`/`503` with retry-after.
- **Pre-commit exhausted / last candidate**: standard JSON error result with real upstream message, `upstream_status` extra field and `retryAfter`/reset time, instead of a raw empty 200 that the client maps to a generic unknown finish. Preserve existing last-candidate behavior where manufacturing a 5xx would be wrong for a legitimate no-retry empty (content_filter/refusal) — those return the block/refusal, not a retryable error.
- Message must be actionable and retryability-honest (e.g. upstream capacity/abnormal terminal, retry; safety block, do not retry; request-too-large, fix request). Never echo untrusted upstream HTML verbatim (existing non-SSE handler strips tags and clamps length).

---

## 5. Validation rules mapped to spec

- FR-001/002: detection only pre-commit; commit boundary = first non-empty `delta.content` or `delta.tool_calls`/tool-use input delta; reasoning/role frames do not commit.
- FR-003/004: classification sets above; safety `content_filter`/refusal/recitation never rotated; request-scoped 4xx not credential-rotated; capacity/transient/network/unknown-abnormal are.
- FR-005/006/007: rotation bounded by candidates/fallbackPool/cooldown/breaker; exhausted → normalized unavailable/error with last real reason + retry-after.
- FR-009/010: post-commit error terminal; incomplete tool call not executed; safe client retry; no duplicate side effects.
- FR-011/012/013/017: error/attempt/finish evidence persisted and redacted; recovered failover logged as final success; best-effort logging never breaks streaming.
- FR-014/015/016: healthy `stop`/`tool_calls`/`length`/`content_filter` streams unchanged; non-chat modalities untouched; internal faults fail open to current behavior.
