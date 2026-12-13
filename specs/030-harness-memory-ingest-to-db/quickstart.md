# Quickstart: Harness Memory Ingest

**Feature**: 030-harness-memory-ingest-to-db

## Bật/tắt

```bash
# Phía Pi (client): tắt mirror entries, turn ingest vẫn chạy
export NINEROUTER_MEMORY_INGEST=0

# Phía 9router (server): tắt qua setting memoryHarnessIngest=false
# (mặc định true)
```

## Gọi thử endpoint

```bash
curl -s http://127.0.0.1:20128/api/v1/memory/ingest \
  -H 'Content-Type: application/json' \
  -d '{
    "sessionId": "test-session-1",
    "harness": "pi",
    "entries": [
      { "kind": "memory_write", "target": "long_term", "mode": "append",
        "content": "#decision Chọn Postgres cho data-plane" },
      { "kind": "scratchpad", "action": "done", "content": "BUG-002 budget notes" }
    ]
  }'
# → {"ok":true,"accepted":2,"skipped":0,"memories":[{"id":"...","type":"semantic","status":"approved"},{"id":"...","type":"working","status":"approved"}]}
```

## Kiểm chứng

```bash
# API memory: các row của harness pi
curl -s 'http://127.0.0.1:20128/api/memory?ownerId=harness:pi&limit=20' | jq '.memories[] | {type, content, status: .metadata.status, kind: .metadata.kind}'

# Nếu DATABASE_URL được set, kiểm tra row nằm trên Postgres
# (dùng psql hoặc dashboard storage backend: agentMemories → postgres)
psql "$DATABASE_URL" -c 'select owner_id, type, metadata->>'"'"'kind'"'"' k, left(content,60) from "agentMemories" where owner_id='"'"'harness:pi'"'"' order by created_at desc limit 5;'
```

## Test tự động

```bash
npx vitest run tests/unit/memory-ingest.test.js tests/unit/harness-entries.test.js
npx eslint src/app/api/v1/memory/ingest src/lib/memory extensions/pi
npx next build --webpack
```
