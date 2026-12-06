# Implementation Plan: Automatic Response Cache

**Branch**: `003-auto-response-cache` | **Date**: 2026-12-05 | **Spec**: [spec.md](./spec.md)
**Input**: Feature specification from `/specs/003-auto-response-cache/spec.md`

## Summary

Add an opt-in, in-memory response cache for non-streaming chat completions so identical eligible requests return the stored provider response without calling the upstream provider. The feature is a small, fail-open layer inside `open-sse/` (a `responseCache` service + a guarded lookup/store in `handleChatCore`) that reuses the existing request-normalization point (`finalBody`) and the existing usage/logging path. Streaming, tool-calling/agentic, and error responses are never cached (FR-003/FR-004).

## Technical Context

**Language/Version**: JavaScript (ESM, Node >= 22.5; Next.js 16 app present but engine is standalone)
**Primary Dependencies**: none new (Node built-ins + existing `open-sse/` utilities: `log`, `usageTracking`, `error`)
**Storage**: in-process memory (`Map`) only for v1; no DB schema/migration; usage stats remain in existing SQLite/usage stores (`src/lib/usageDb.js`)
**Testing**: vitest (`cd tests && npx vitest run <path>`); lint `npx eslint <changed-files>`
**Target Platform**: Linux/macOS server (Next.js + standalone `open-sse`), existing dev port 20128
**Project Type**: web app with a standalone SSE/translation engine (`open-sse/`) + Next.js dashboard (`src/`)
**Performance Goals**: cache hit avoids the upstream provider call entirely and returns in-process (< a few ms overhead); miss path adds only a hash + one Map get/set
**Constraints**: fail-open (cache errors never break a request); no secrets in keys/logs; no new deps; no hardcoded provider lists; do NOT open a new dev port; opt-in by default (no behavior change when disabled)
**Scale/Scope**: single-node, single-process cache (per instance); bounded by `maxEntries` (default 200) + `maxBodyBytes` (default 2 MiB) + TTL (default 5 min); v1 covers non-streaming text-only `/v1/chat/completions` (no tool/agentic signals)

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- **I. Provider-Agnostic Engine** — PASS. Cache lives in `open-sse/services/responseCache.js` + a hook in `open-sse/handlers/chatCore.js`. No import from `src/app/`, no Next.js API, no dashboard state. Request still flows `src/app/api/v1/*` → `src/sse/handlers/chat.js` → `open-sse/handlers/chatCore.js` → executors/translator; cache is a pre-execute short-circuit inside `chatCore` (same layer that already owns fallback/usage), which is the justified skip of the executor on a HIT only.
- **II. Format Fidelity Through Translators** — PASS (N/A to translation). Feature does not add/modify any translator or format mapping; it stores/returns the already-translated response body verbatim. No `register()`/translator import changes.
- **III. Fail-Open, Degrade Gracefully** — PASS. All cache operations are wrapped try/catch and return `null`/no-op on error (miss behavior). Cache never throws into the request path; upstream errors remain non-cacheable; hit path still records usage/log. Matches "request-body mutators / routing enhancements MUST be fail-open".
- **IV. Config-Driven, Never Hardcoded** — PASS. Policy (enabled/ttl/maxEntries/maxBytes) read from env via a small config module with defaults; no provider list, no new dependency, no hand-edited registry.
- **V. Evidence-Verified Change (NON-NEGOTIABLE)** — PASS (plan commits to it). Will run `cd tests && npx vitest run unit/response-cache.test.js unit/chatcore-response-cache.test.js` and `npx eslint <changed-files>`; will live-verify against the already-running instance on port 20128 (no new port). Completion report will separate verified vs not verified. Baseline judged by `tests/__baseline__/verify-no-regression.mjs` if needed.

**Post-Phase-1 re-check**: no violations introduced by the design below (single service + one handler hook + one config + tests; no new dep, no DB migration, no translator change). Complexity Tracking remains empty.

## Project Structure

### Documentation (this feature)

```text
specs/003-auto-response-cache/
├── plan.md              # This file
├── research.md          # Phase 0 output
├── data-model.md        # Phase 1 output
├── quickstart.md        # Phase 1 output
├── contracts/
│   └── response-cache.openapi.yaml   # Phase 1 output (behavior contract)
└── tasks.md             # Phase 2 output (/speckit.tasks - NOT created here)
```

### Source Code (repository root)

```text
open-sse/
├── config/
│   └── responseCacheConfig.js      # NEW: defaults + env parsing (enabled/ttl/maxEntries/maxBytes)
├── services/
│   └── responseCache.js            # NEW: key build, bypass decision, get/put/evict/stats (fail-open)
└── handlers/
    └── chatCore.js                 # EDIT: lookup before executor.execute; store after success

src/
└── lib/
    └── usageDb.js                  # OPTIONAL small edit: accept cacheHit marker (so usage reflects hits)

tests/
└── unit/
    ├── response-cache.test.js              # NEW: key stability, bypass matrix, TTL/evict, fail-open
    └── chatcore-response-cache.test.js     # NEW: hit skips provider, miss stores, tool/stream bypass
```

**Structure Decision**: Single engine feature. All runtime logic stays under `open-sse/` (Principle I). Only an optional one-line usage marker touches `src/lib/` (existing store). No new `src/app/` route and no DB migration.

## Phase 0 — Research (summary)

See [research.md](./research.md). Decisions:
- **Cache key** = deterministic SHA-256 over a normalized envelope `{ provider, model, sourceFormat, apiKeyId, body }` where `body` is `finalBody` minus volatile fields (`stream`, transient ids). Never hash raw secrets; use the resolved credential/connection identity already in scope.
- **Storage** = in-process `Map` with TTL + `maxEntries` (default 200) + `maxBodyBytes` (default 2 MiB) LRU eviction (touch on hit, oldest-first + lazy expiry on read). Pattern mirrors existing `_voicesCache` TTL Map.
- **Hook point** = `chatCore.js` after `finalBody` is built (line ~480) and before `executor.execute`; store only on `providerResponse.ok` + non-stream + no tool_calls in the normalized response.
- **Bypass** = streaming, `tool_calls` / function/tool outputs in request or response, agentic/mcp paths, error status, or cache disabled.
- **Fail-open** = every cache fn catches and returns null/false; hit path falls back to normal provider flow on any reconstruction error.
- **Observability** = counters (hits/misses/bypasses/evictions) + `x-9router-cache: hit|miss|bypass` response header + log line `[RESPONSE_CACHE]`.

## Phase 1 — Design

### 1.1 Config (`open-sse/config/responseCacheConfig.js`)

```js
export function getResponseCachePolicy() {
  return {
    enabled: parseBool(process.env.RESPONSE_CACHE_ENABLED, false),           // default OFF
    ttlMs: parseIntClamped(process.env.RESPONSE_CACHE_TTL_MS, 300000, 1000, 86400000),
    maxEntries: parseIntClamped(process.env.RESPONSE_CACHE_MAX_ENTRIES, 200, 1, 10000),
    maxBodyBytes: parseIntClamped(process.env.RESPONSE_CACHE_MAX_BODY_BYTES, 2 * 1024 * 1024, 1024, 50 * 1024 * 1024),
  };
}
```
(Reuse the existing env parsing style used elsewhere in `open-sse/config/`; no new dep.)

### 1.2 Service (`open-sse/services/responseCache.js`)

Public surface (all fail-open):
- `buildResponseCacheKey({ provider, model, sourceFormat, credentials, body }) -> string|null` — stable JSON stringify of the normalized envelope (sorted keys; drop `stream`/`stream_options`; include `connectionId|id|accountId|apiKeyId|name` as identity, NOT the secret) then SHA-256 hex.
- `shouldBypassResponseCache({ clientRequestedStreaming, body }) -> { bypass: boolean, reason }` — true for disabled, streaming, or tool/agentic signals (`tools`, `tool_choice`, `tool` messages/blocks); `responseHasToolCalls(bodyObj)` checks response `tool_calls`/`function_call`/`tool_use`.
- `getCachedResponse(key) -> { body, status, headers, createdAt, expiresAt, bytes } | null` — returns null on miss/expired/disabled; LRU-touches on hit; bumps `hits`/`misses`/`evictions`.
- `recordCachedResponse(key, { body, status, headers }) -> boolean` — stores only 2xx non-tool JSON bodies within `maxBodyBytes`; evicts expired/oldest until under `maxEntries`.
- `noteCacheBypass(reason)` — increments `bypasses` counter.
- `getResponseCacheStats() -> { hits, misses, bypasses, evictions, size, enabled, ttlMs, maxEntries, maxBodyBytes }`.
- `clearResponseCache()` — clears store and resets counters (for tests).
- `buildCachedJsonResponse(cached)` — builds `Response` with `x-9router-cache: hit`.

Data shape stored per entry: `{ body: <json string>, status: 200, contentType, cachedAt, expiresAt, bytes }`. (Store the exact response JSON string to guarantee byte-identical replay for JSON bodies.)

### 1.3 Handler hook (`open-sse/handlers/chatCore.js`)

Insertion points (exact, minimal):

1. **Lookup (before execute, after `finalBody` is known, ~line 480):**
   - compute `cacheEnabled/config/key/bypassReason`.
   - if eligible: `cached = getCachedResponse(key)`; on hit:
     - build a `Response` from cached JSON, set `x-9router-cache: hit`;
     - `trackPendingRequest(model, provider, connectionId, false)`; `appendRequestLog({..., status:"200 OK (cache)"})`; `saveUsageStats` with zero-cost/cache-hit marker; `saveRequestDetail` minimal; `log.info("[RESPONSE_CACHE] hit ...")`; return the Response.
   - on miss: continue to existing execute path (mark `cacheMiss=true`).

2. **Store (after successful non-stream response is produced):**
   - in the `!clientRequestedStreaming` branch, after `handleNonStreamingResponse` returns a success result (or inside it via a passed-in hook) capture the final JSON body and call `putCachedResponse(key, { body, status:200, contentType:"application/json" })`.
   - guard: only when `cacheMiss && !bypass && response ok && no tool_calls`.

3. **Never cache:** streaming path, error returns, tool-call responses, `is_error`/non-200.

Pseudo (conceptual, not final code):
```js
const cacheCfg = getResponseCacheConfig();
const cacheKey = buildResponseCacheKey({ provider, model, sourceFormat, credentials, body: finalBody });
const bypass = shouldBypassCache({ enabled: cacheCfg.enabled, clientRequestedStreaming, body: finalBody });
if (!bypass.bypass && cacheKey) {
  const hit = getCachedResponse(cacheKey);
  if (hit) { /* record usage/log; return cached Response */ }
}
// ... existing execute ...
// after non-stream success & no tool_calls: putCachedResponse(cacheKey, payload)
```

All wrapped in try/catch => on any cache error, log warn and proceed as miss (fail-open).

### 1.4 Usage/log signaling

- Add `x-9router-cache: hit|miss|bypass` header on the returned response (safe, no secret).
- Append `(cache-hit)` to the done/log line when hit; record `status:"200 OK (cache)"` in request log.
- Optional: extend `saveUsageStats`/usage record with `cacheHit: true` so stats can distinguish (small, additive; default false). If schema touch is needed, keep it additive (no migration break) — else skip and rely on log/status.

### 1.5 Contracts

See [contracts/response-cache.openapi.yaml](./contracts/response-cache.openapi.yaml). It documents the externally observable contract: identical non-streaming POST yields identical body; hit adds `x-9router-cache: hit`; streaming is unchanged (SSE).

### 1.6 Test plan (maps to spec)

- `tests/unit/response-cache.test.js`
  - key stable for identical normalized input; key differs for different model/provider/identity/body (FR-006).
  - bypass matrix: disabled, streaming, request has tools, response has tool_calls, non-200 (FR-003/FR-004/FR-011).
  - TTL expiry => miss; maxEntries/maxBytes eviction; fail-open on bad input (FR-008/FR-009).
- `tests/unit/chatcore-response-cache.test.js` (mock executor/usageDb)
  - miss then hit: executor called once, second returns cached body + `x-9router-cache: hit` (US1).
  - streaming request bypasses (US2).
  - tool-call response not stored; next request calls provider (US2).
  - cache get/put throwing => provider still called (fail-open, edge case).

Verification commands (to run at implementation time):
```bash
cd tests && npx vitest run unit/response-cache.test.js unit/chatcore-response-cache.test.js
npx eslint open-sse/config/responseCacheConfig.js open-sse/services/responseCache.js open-sse/handlers/chatCore.js
```
Live (existing port, after opt-in): two identical non-stream curls to `http://localhost:20128/v1/chat/completions` -> second has `x-9router-cache: hit`.

## Complexity Tracking

> No constitution violations. Table intentionally empty.

| Violation | Why Needed | Simpler Alternative Rejected Because |
| --------- | ---------- | ------------------------------------ |
