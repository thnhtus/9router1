# Contract: Cache v2 (HTTP Headers, SSE Replay & Management API)

**Feature**: `005-cache-v2-upgrade` | **Date**: 2026-12-07

## 1. Request Control Headers (Chat Endpoints `/v1/*`)

| Header | Values | Behavior |
|--------|--------|----------|
| `Cache-Control` | contains `no-cache` or `no-store` | Forces cache bypass (`x-9router-cache: bypass`, `reason=header_bypass`). |
| `x-9router-cache-bypass` | `1` or `true` | Forces cache bypass (`x-9router-cache: bypass`, `reason=header_bypass`). |

## 2. Response Observability Headers (Chat Endpoints `/v1/*`)

| Header | Values | When Emitted |
|--------|--------|--------------|
| `x-9router-cache` | `hit` \| `miss` \| `bypass` | Always when `responseCacheEnabled === true`; omitted when disabled. |
| `x-9router-cache-layer` | `l1` \| `l2` | Emitted on `hit` to indicate RAM L1 or SQLite L2 source. |
| `x-9router-cache-age` | integer seconds (`>= 0`) | Emitted on `hit`: `Math.max(0, Math.floor((Date.now() - cached.createdAt) / 1000))`. |

## 3. Synthetic SSE Replay Formats (`stream: true` Cache Hit)

### 3.1 `FORMATS.OPENAI` (Chat Completions)
Emits chunked `data: <json>\n\n` frames followed by `data: [DONE]\n\n`:
1. Role + content/reasoning delta chunk (`object: "chat.completion.chunk"`, `choices[0].delta: { role: "assistant", content, reasoning_content }`, `finish_reason: null`)
2. Finish chunk (`choices[0].delta: {}`, `finish_reason: "stop"`, `usage` when `stream_options?.include_usage` or cached usage exists)
3. Terminal sentinel `data: [DONE]\n\n`

### 3.2 `FORMATS.CLAUDE` (Anthropic Messages)
Emits `event: <type>\ndata: <json>\n\n` frames:
1. `message_start` (with cached `usage` zeroed or preserved as metadata)
2. `content_block_start` / `content_block_delta` (`thinking_delta` if thinking present, `text_delta` for content) / `content_block_stop`
3. `message_delta` (`stop_reason: "end_turn"`)
4. `message_stop`

### 3.3 `FORMATS.OPENAI_RESPONSES` (Responses API)
Emits `event: <type>\ndata: <json>\n\n` frames:
1. `response.created`
2. `response.output_text.delta`
3. `response.completed` (carrying assembled `response` object)

## 4. Management API (`/api/response-cache`)

### `GET /api/response-cache`
Returns `200 OK` (`Cache-Control: no-store`) with `ResponseCacheStatsV2` JSON (see `data-model.md`).

### `PATCH /api/response-cache`
Request body (all fields optional):
```json
{
  "enabled": true,
  "ttlMs": 300000,
  "maxEntries": 200,
  "maxBodyBytes": 2097152,
  "streamEnabled": true,
  "singleflightEnabled": true,
  "l2Enabled": true,
  "maxDiskBytes": 52428800,
  "ignoreFields": ["user", "metadata", "prompt_cache_key"]
}
```
Validation:
- `enabled`, `streamEnabled`, `singleflightEnabled`, `l2Enabled`: must be `boolean` if provided (`400` otherwise).
- `ttlMs`, `maxEntries`, `maxBodyBytes`, `maxDiskBytes`: must be positive finite numbers if provided (`400` otherwise), clamped to policy bounds.
- `ignoreFields`: must be `string[]` (trimmed non-empty strings) if provided (`400` otherwise).
- Persists to `settings` via `updateSettings`, updates `globalThis` override immediately, and returns `200 OK` with updated `ResponseCacheStatsV2`.

### `DELETE /api/response-cache`
Clears L1 RAM store, resets runtime counters, and purges all rows from SQLite `responseCache` table. Returns `200 OK` with `{ cleared: true, ...ResponseCacheStatsV2 }`.
