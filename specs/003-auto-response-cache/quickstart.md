# Quickstart: Automatic Response Cache

## What this adds

An opt-in, in-memory response cache for **non-streaming** chat completions. When an identical eligible request repeats within the TTL, 9router returns the stored JSON response and **does not call the upstream provider**.

## Enable (existing running instance on :20128)

Set env vars in the environment that runs 9router (no new port):

```bash
export RESPONSE_CACHE_ENABLED=true
export RESPONSE_CACHE_TTL_MS=300000        # 5 min (clamped 1s..24h)
export RESPONSE_CACHE_MAX_ENTRIES=200      # clamped 1..10000
export RESPONSE_CACHE_MAX_BODY_BYTES=2097152  # 2 MiB per entry (clamped 1KiB..50MiB)
```

Defaults: cache is **OFF** (`RESPONSE_CACHE_ENABLED` unset/false) so behavior is unchanged until you opt in.

## Verify (live, manual)

Send the same non-streaming request twice against the already-running dev server:

```bash
# 1st call -> miss (calls provider), header x-9router-cache: miss
curl -s -D - -o /tmp/r1.json http://localhost:20128/v1/chat/completions \
  -H 'Content-Type: application/json' -H 'Authorization: Bearer <key>' \
  -d '{"model":"<provider/model>","stream":false,"messages":[{"role":"user","content":"ping"}]}'

# 2nd identical call -> hit (NO provider call), header x-9router-cache: hit
curl -s -D - -o /tmp/r2.json http://localhost:20128/v1/chat/completions \
  -H 'Content-Type: application/json' -H 'Authorization: Bearer <key>' \
  -d '{"model":"<provider/model>","stream":false,"messages":[{"role":"user","content":"ping"}]}'

diff <(jq -S . /tmp/r1.json) <(jq -S . /tmp/r2.json)   # bodies equivalent
```

Confirm: second response includes `x-9router-cache: hit` and arrives without an upstream call (check server log for `[RESPONSE_CACHE] hit`).

## What is NOT cached (bypass)

- `stream: true` requests (SSE).
- Requests/responses with tool calls or agentic/MCP tool loops.
- Non-2xx / error responses.
- Any request when `RESPONSE_CACHE_ENABLED` is not `true`.

## Run tests (implementation phase)

```bash
cd tests && npx vitest run unit/response-cache.test.js unit/chatcore-response-cache.test.js
npx eslint open-sse/config/responseCacheConfig.js open-sse/services/responseCache.js open-sse/handlers/chatCore.js
```

## Rollback

Unset or set `RESPONSE_CACHE_ENABLED=false` and restart the process. No data migration (memory-only).
