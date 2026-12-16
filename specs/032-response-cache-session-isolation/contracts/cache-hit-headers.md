# Contract: Cache Hit Response Headers

**Feature**: 032-response-cache-session-isolation
**Applies to**: non-streaming JSON replay, streamed SSE replay, and forced SSE→JSON responses served from the response cache.

## Headers on a hit

| Header | Example | Meaning |
|--------|---------|---------|
| `x-9router-cache` | `hit` | Set only when the response came from the cache. |
| `x-9router-cache-layer` | `l1`, `l2`, `semantic` | Where the entry was found. |
| `x-9router-cache-age` | `12` | Seconds since the entry was created. |
| `x-9router-cache-model` | `gemini-2.5-flash` | **New.** Model that produced the cached answer. |
| `x-9router-cache-provider` | `gemini` | **New.** Provider that produced the cached answer. |

## Headers on a miss / bypass

| Header | Value | Meaning |
|--------|-------|---------|
| `x-9router-cache` | `miss` | Request was cache-eligible but no entry matched; upstream answer stored on success. |
| `x-9router-cache` | `bypass` | Cache skipped (`x-9router-cache-bypass: 1`, `Cache-Control: no-cache`/`no-store`, disabled, route rule, tool request, streaming disabled). |

## Guarantees

1. A hit for a request whose `model` differs from the entry's origin model cannot occur (key and semantic predicate both enforce it).
2. Two requests with different session ids never share an entry.
3. After a runtime scope change, no entry written under the previous scope is served.
4. The replayed body is byte-identical to what the origin client would have received in its `sourceFormat`.
