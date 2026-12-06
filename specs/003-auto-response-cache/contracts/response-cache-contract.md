# Contract: Response Cache (internal engine)

**Type**: internal module contract (no new HTTP route). The feature is transparent to `/v1/chat/completions` clients except an optional diagnostic header.

## Module: `open-sse/services/responseCache.js`

### `buildResponseCacheKey(input) -> string | null`
Builds a deterministic key. Returns `null` (=> bypass) if required identity is missing.

```js
input = {
  apiKey: string | undefined,        // raw key OR pre-hashed; never logged
  apiKeyHash: string | undefined,    // preferred when available
  connectionId: string | undefined,  // routed account/connection id
  provider: string,
  model: string,                     // resolved upstream model
  sourceFormat: string,
  body: object                       // finalBody (post-translate/inject)
}
```

Rules: includes access-identity scope (FR-003); deterministic for identical input (FR-002); no secret material in the returned key.

### `shouldBypassResponseCache(ctx) -> { bypass: boolean, reason: string | null }`

```js
ctx = {
  clientRequestedStreaming: boolean,
  body: object             // request body (for tool/agentic signals)
}
```

Bypass reasons (stable strings, used for stats/log): `disabled | streaming | tool_request | error`. (`responseHasToolCalls(bodyObj)` guards response storage against `tool_calls` / `function_call` / `tool_use`.)

### `getCachedResponse(key) -> CacheEntry | null`
- Returns entry when present and not expired (`expiresAt > now`); refreshes LRU order on hit.
- Expired entry is deleted and counted as eviction + miss.

### `recordCachedResponse(key, value) -> boolean`

```js
value = { status: 200, body: object, headers?: Record<string,string> }
```
- Returns `false` when disabled, non-2xx, `responseHasToolCalls(body)`, or serialized bytes > `maxBodyBytes`.
- Enforces TTL + `maxEntries` (default 200) + `maxBodyBytes` (default 2 MiB) by pruning expired and oldest entries.

### `getResponseCacheStats() -> Stats`
Returns counters snapshot (see data-model).

## Handler integration contract (`open-sse/handlers/chatCore.js`)

1. After `finalBody` + routing target resolved, before `executor.execute(...)`:
   - if not bypass: `key = buildResponseCacheKey(...)`; `lookup = getCachedResponse(key)`
   - on hit: increment `usage.cacheHit` path, return `new Response(entry.body, { status: entry.status, headers: { 'Content-Type':'application/json', 'x-9router-cache':'hit' } })` and **do not call provider**.
2. On miss (non-streaming path only): after successful 200 JSON response with no tool calls, `putCachedResponse(key, ...)`.
3. Any cache error => log warn, continue as miss/bypass (fail-open, FR-007).

## HTTP surface (observable contract)

- No new endpoints.
- `POST /v1/chat/completions` (and equivalent chat entry) behavior unchanged except:
  - on eligible hit: response body is the stored JSON; header `x-9router-cache: hit` is present; no upstream provider call.
  - on miss/bypass: header MAY be `x-9router-cache: miss|bypass:<reason>` (diagnostic, optional).

## Non-goals / exclusions
- No streaming cache replay.
- No cross-process/distributed cache.
- No caching of tool-call / agentic / error responses.
