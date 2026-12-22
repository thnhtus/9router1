# Research: Request-Shaping Fixes for Combo Failed Rate

All research resolved internally; grounded in source.

## R1: `request-scoped 4xx` definition

**Decision**: `requestScoped = true` iff `checkFallbackError(status, errorText)` matches no rule in `ERROR_RULES` and `status` is in `[400, 500)` excluding `401/402/403/429`. See `open-sse/services/accountFallback.js` (`checkFallbackError`): the loop over `ERROR_RULES` runs first; unmatched 4xx (other than 401/402/403/429) returns `{ shouldFallback: false, cooldownMs: 0, requestScoped: true, kind: ERROR_KIND.REQUEST }`.

**Rationale**: A 400 caused by the request itself (context overflow, malformed body, unsupported parameter) says nothing about the credential, so cooling the account would remove a healthy connection from rotation. Per spec 023, request-scoped faults MUST NOT touch member health (no failStreak/errSeq/bench). This matches the observed error corpus: `max_tokens must be at most N`, `DEGRADED function cannot be invoked`, Cloudflare `oneOf ...` schema mismatch, `Bad Request`, etc.

**Alternatives considered**:
- Treat every unmatched 4xx as account-scoped: rejected — would lock healthy accounts for requests that other models could serve.
- Treat only 400/413 as request-scoped: rejected — 422 (unsupported param) and other unmatched 4xx are the same class.

## R2: `estimated tokens` definition

**Decision**: `estimateRequestPromptTokens(body)` from `open-sse/services/contextLimitPrecheck.js`: tokens = `ceil(textChars / 4 + schemaChars / 5)` where
- `textChars` = chars of `system`/`instructions`/`systemInstruction` + per message: 12 (MESSAGE_OVERHEAD_CHARS) + content chars + `tool_calls` JSON length,
- `schemaChars` = JSON length of `tools`/`functions` arrays (+ 256 if JSON serialization throws).
Returns 0 when there is no text and no schema.

**Rationale**: This is the existing, dependency-free heuristic already used by `applyContextLimitPrecheck`; the feature reuses it rather than adding a tokenizer dependency (constitution IV: stdlib/optional deps only).

**Alternatives considered**:
- Provider tokenizers (tiktoken etc.): rejected — new dependency, offline-unavailable in standalone mode.
- Exact token count via upstream call: rejected — would add a round-trip per request.
