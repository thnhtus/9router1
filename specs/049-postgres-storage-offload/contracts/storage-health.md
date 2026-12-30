# Contract: Storage health endpoint

**Endpoint**: `GET /api/health` (existing, port 20128)
**Feature**: `049-postgres-storage-offload`

Existing fields (`ok`, `storage.postgres`, `storage.supabase`, `storage.sqlite`, `heavyTables`) remain backward-compatible. Add per-entity actual status and migration/fallback telemetry.

## Response shape (additive)

```json
{
  "ok": true,
  "storage": {
    "postgres": { "enabled": false, "healthy": false, "error": null },
    "supabase": { "enabled": true },
    "sqlite": { "enabled": true, "fileBytes": 0 },
    "offload": { "enabled": true, "mode": "auto" },
    "entities": {
      "requestDetails": {
        "backend": "supabase",
        "fallbackPolicy": "bounded_memory_queue",
        "healthy": true,
        "lastError": null,
        "lastErrorAt": null,
        "lastSuccessAt": "2026-12-29T00:00:00.000Z",
        "fallbackCount": 0,
        "queueDepth": 0,
        "queueCapacity": 500,
        "outboxPending": 0
      },
      "usageHistory": {
        "backend": "supabase",
        "fallbackPolicy": "durable_sqlite_outbox",
        "healthy": true,
        "lastError": null,
        "fallbackCount": 0,
        "outboxPending": 0
      }
    },
    "migration": {
      "status": "not_started | in_progress | verified | cleaned",
      "lastRunAt": null,
      "lastVerifyAt": null,
      "entities": {
        "requestDetails": { "status": "copied", "cursor": null, "processed": 0, "copied": 0, "skipped": 0, "failed": 0 }
      }
    },
    "heavyTables": { "agentMemories": "supabase", "requestDetails": "supabase" }
  }
}
```

## Semantics

- `backend` in `entities` MUST reflect the resolver's actual chosen backend (`postgres` | `supabase` | `sqlite`) given current env, cached availability/health state, and `STORAGE_OFFLOAD_ENABLED`. Resolver caches missing-table/RPC configuration errors with a backoff window (reported via `lastError`) so runtime does not retry 404 on every request.
- `fallbackPolicy` MUST be `durable_sqlite_outbox` or `bounded_memory_queue` per entity registry; queue/outbox values reflect current runtime counters.
- `healthy=false` + `lastError` when remote table/RPC missing or write fails; no swallowed errors.
- `migration.status`/entity status read from SQLite `_meta` keys populated by `scripts/migrate-heavy-storage.mjs`.
- Health endpoint MUST stay fast (no blocking remote queries beyond existing storage health checks); runtime counters in memory, migration status from local DB.
- Secrets/contents MUST NOT appear in health output; only table/entity names/error summaries.
- `heavyTables` maps logical entity names to resolved backend for backward compatibility, derived from resolver rather than raw env check; retain legacy aliases `usage`→`usageHistory` and `mcpCalls`→`mcpCallHourly` alongside canonical keys so existing consumers keep working.
