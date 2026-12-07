# Phase 0 Research: Cache v2 Upgrade (Gói A + Gói B)

**Feature**: `005-cache-v2-upgrade` | **Date**: 2026-12-07 | **Spec**: [spec.md](./spec.md)

## 1. Gói A — Prompt Cache Optimization Findings

### 1.1 Dynamic System Injection Before `cache_control`
- **Observed in `open-sse/rtk/systemInject.js:222-235`:** `injectClaudeSystem()` currently locates `lastCacheIdx` (the last system block carrying `cache_control`) and calls `sys.splice(lastCacheIdx, 0, block)` — inserting dynamic prompts (Caveman, Ponytail, CustomPrompt) **before** the cached breakpoint. Because Anthropic hashes the exact prefix up to each `cache_control` block, inserting or mutating text before `lastCacheIdx` invalidates the entire cached system prefix.
- **Decision:** Append dynamic non-static prompt blocks **after** `lastCacheIdx` (or when `anchorClaudeCache` runs later in `chatCore.js:431`, ensure `anchorClaudeCache` places the 1h `cache_control` on the last *static* system block when dynamic blocks are tagged, or place dynamic instructions in a trailing unmarked block after the anchored system block). Tagging injected dynamic blocks (e.g. an internal non-wire symbol or strip-before-send flag stripped cleanly before HTTP send) lets `anchorClaudeCache` keep the 1h breakpoint on the last static block while dynamic instructions sit right after it without busting the cached prefix.

### 1.2 Per-turn Caveman Flip-Flopping
- **Observed in `open-sse/handlers/chatCore.js:335-338`:** `injectCaveman(translatedBody, finalFormat, cavemanLevel)` runs conditionally on `lossySaverAllowed`, which depends on per-turn Jev `smartSignal?.level`. In multi-turn coding sessions, alternating between turns where `lossySaverAllowed` is true vs false causes Caveman text to appear and disappear in `system`, busting KV cache on every transition.
- **Decision:** Track per-session Caveman lock state in an in-memory bounded LRU map (keyed by `sessionSeed`, TTL 1h, max 2000 sessions): once a session starts with Caveman active (or inactive), keep that same decision for subsequent turns of the same session unless settings change globally.

### 1.3 Context Budget Sliding Window vs Epoch/Watermark Folding
- **Observed in `open-sse/services/contextBudget.js:1-24, 137-214`:** `applyContextBudget()` currently folds every tool result older than `keepToolResults = 8` on every turn once `estimateTokens(body) > budgetTokens`. On turn `N+1`, tool result `N-8` newly crosses the boundary and gets truncated, mutating the historical prefix and invalidating the provider's KV cache on every single turn.
- **Decision:** Introduce an optional `epoch` / watermark mode (default enabled when `contextBudgetEnabled !== false`):
  - Track `{ watermarkIndex, epochTokens }` per `sessionId` in a bounded LRU map.
  - Only advance `watermarkIndex` (fold/drop older rounds) when `estimateTokens(body)` exceeds `budgetTokens` (or `budgetTokens * 1.15` hysteresis after an initial fold), and fold up to a target low-watermark (e.g. `budgetTokens * 0.75`).
  - On subsequent turns while `estimateTokens(body) <= budgetTokens`, reuse the **exact same `watermarkIndex`** so the folded historical prefix stays byte-identical across turns.

### 1.4 `prompt_cache_key` Propagation & Injection
- **Observed in:**
  - `open-sse/executors/codex.js:475-477` already injects `body.prompt_cache_key = this._currentSessionId`.
  - `open-sse/translator/request/openai-responses.js:247` explicitly runs `delete result.prompt_cache_key;` and `open-sse/translator/formats/responsesApi.js:208` also deletes `result.prompt_cache_key`.
- **Decision:** Preserve `prompt_cache_key` in `openai-responses.js` / `responsesApi.js` when targeting OpenAI / Responses-compatible upstreams (and continue stripping only for executors that reject it, like `grok-cli` / `codex` `prompt_cache_retention` rules). In `chatCore.js` (or `default.js` executor), inject `prompt_cache_key: sessionSeed` when `sessionSeed` is present and the target provider supports OpenAI/Responses prompt caching.

### 1.5 OpenRouter & Non-Passthrough `cache_control` + `commandcode`
- **Observed in:**
  - `open-sse/handlers/chatCore.js:431`: `if (passthrough && clientTool === "claude") anchorClaudeCache(translatedBody);` — non-passthrough requests targeting Claude (`targetFormat === FORMATS.CLAUDE`) rely on `openai-to-claude.js` without `anchorClaudeCache`'s 4-marker budget guard & `defer_loading` cleanup.
  - `open-sse/translator/formats/openai.js:9-16`: `preserveCacheControl` is already supported in `openai.js` formatting for DashScope/Alicode, but OpenRouter Claude/Gemini models don't auto-anchor `cache_control` on OpenAI-format requests.
  - `open-sse/translator/concerns/usage.js:61-65`: `USAGE_EXTRACTORS.commandcode` only reads `inputTokens`, `outputTokens`, `totalTokens`.
- **Decision:**
  1. Run `anchorClaudeCache` whenever `finalFormat === FORMATS.CLAUDE` (not only `passthrough && clientTool === "claude"`).
  2. For `provider === "openrouter"` when `model` matches Claude (`anthropic/` or `claude-`) or Gemini (`google/` or `gemini-`), convert string `system`/last user/assistant blocks to multipart with `cache_control: { type: "ephemeral" }` (respecting `preserveCacheControl: true` and <= 4 markers).
  3. Extend `USAGE_EXTRACTORS.commandcode` to extract `cachedTokens` (`cachedTokens ?? cached_tokens ?? cache_read_input_tokens`) and `cacheCreationTokens` (`cacheCreationTokens ?? cache_creation_input_tokens`).

---

## 2. Gói B — Response Cache v2 Findings

### 2.1 Streaming Replay Cache (`stream: true`, non-tool)
- **Observed in `open-sse/handlers/chatCore/streamingHandler.js` & `open-sse/utils/stream.js`:** Streaming responses pass through `TransformStream` in `stream.js` and invoke `onStreamComplete(contentObj, usage, ttftAt)` when the SSE stream closes cleanly.
- **Decision:**
  - In `shouldBypassResponseCache`, allow `clientRequestedStreaming === true` when `policy.streamEnabled === true` (still bypass if `requestHasToolSignals(body)` is true).
  - On stream **MISS**: pass a lightweight tap callback to `streamingHandler` (or `onStreamComplete`) that only stores the assembled response (`{ content, thinking, usage, model, id }`) if the stream completed with HTTP 200, had zero tool calls (`!contentObj?.toolCalls?.length`), and serialized size `<= maxBodyBytes`.
  - On stream **HIT**: `buildCachedStreamResponse(cached, sourceFormat)` generates a `ReadableStream` emitting valid SSE events for `FORMATS.OPENAI` (`chat.completion.chunk` + `[DONE]`), `FORMATS.CLAUDE` (`message_start`, `content_block_start`, `content_block_delta`, `content_block_stop`, `message_delta`, `message_stop`), or `FORMATS.OPENAI_RESPONSES` (`response.created`, `response.output_text.delta`, `response.completed`) with `x-9router-cache: hit`, `x-9router-cache-layer`, and `x-9router-cache-age`.

### 2.2 Hybrid L1 (RAM) + L2 (SQLite) Architecture
- **Constitution Principle I constraint:** `open-sse/` MUST NOT import from `src/`.
- **Decision:** Mirror the `installCatalogSource` pattern in `src/instrumentation.js`:
  - `open-sse/services/responseCache.js` exposes `installResponseCacheStore({ get, set, del, clear, stats, prune })`.
  - `src/lib/db/migrations/004-response-cache.js` creates table `responseCache` in `data.sqlite` (compatible with `better-sqlite3`, `node:sqlite`, `bun:sqlite`, `sql.js`).
  - `src/lib/db/repos/responseCacheRepo.js` implements all SQLite reads/writes/LRU disk-cap eviction (`maxDiskBytes`, default 50 MiB) and is registered during `src/instrumentation.js` boot.
  - If `open-sse` runs standalone without Next.js DB attached, `responseCache.js` operates seamlessly in L1 RAM-only mode (fail-open).

### 2.3 Singleflight In-Flight Coalescing
- **Decision:** Maintain `inflight: Map<key, Promise<SharedResult>>` on `globalThis.__9routerResponseCacheState`.
  - Only coalesce when `policy.singleflightEnabled === true` and request is cache-eligible (`!bypass`).
  - Leader executes upstream, resolves shared `{ body, status, headers, usage, cost }` (cloned per waiter so downstream mutations cannot cross-contaminate), and always deletes `inflight.delete(key)` in `finally`.
  - If leader fails or returns non-cacheable tool_calls/error, waiters fall back fail-open (either receive the error or execute independently).

### 2.4 Request Controls, Key Normalization & Savings Telemetry
- **Headers:** Check `request.headers` (passed via `clientRawRequest?.headers` or `headers` arg in `handleChatCore`) for `cache-control` containing `no-cache`/`no-store` or `x-9router-cache-bypass: 1|true`.
- **Normalization:** `normalizeBody(body, ignoreFields)` drops `stream`, `stream_options`, plus configured `ignoreFields` (default `["user", "metadata", "prompt_cache_key"]`) before SHA-256 hashing.
- **Savings Telemetry:** Persist `usage` (`prompt_tokens`, `completion_tokens`) and `savedCost` on each cache entry; increment `savedPromptTokens`, `savedCompletionTokens`, `savedCost`, `l1Hits`, `l2Hits`, `singleflightJoined` on every hit.
