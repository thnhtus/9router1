# Contract: `GET /api/combos/traces`

**Route**: `src/app/api/combos/traces/route.js`  
**Auth**: same as existing (dashboard cookie auth posture unchanged). `dynamic = "force-dynamic"`.  
**Date**: 2026-12-17

## Response (additive changes only)

```json
{
  "runs": [
    {
      "id": 42,
      "combo": "auto",
      "strategy": "plan-execute",
      "status": "answered",
      "cost": 0.0012,
      "attempts": [ /* unchanged shape */ ],
      "startedAt": 1766000000000,
      "endedAt": 1766000012500,
      "level": "L3",
      "levelSource": "heuristic"
    }
  ],
  "now": 1766000013000,
  "byLevel": {
    "L1": { "count": 3, "avgMs": 1200, "maxMs": 2100 },
    "L2": { "count": 0, "avgMs": null, "maxMs": null },
    "L3": { "count": 5, "avgMs": 23400, "maxMs": 30500 },
    "L4": { "count": 1, "avgMs": 41200, "maxMs": 41200 },
    "unknown": { "count": 2, "avgMs": 800, "maxMs": 900 }
  },
  "byComboLevel": {
    "auto": { "L3": { "count": 4, "avgMs": 23000, "maxMs": 30500 } }
  }
}
```

Field rules:
- `runs[].level`: `"L1"|"L2"|"L3"|"L4"|null` (legacy traces → `null`).
- `runs[].levelSource`: `"router"|"fast-path"|"heuristic"|null`.
- `byLevel`: always contains keys `L1`,`L2`,`L3`,`L4`,`unknown` (zero-count buckets may be omitted; consumers handle absent as 0/—). `avgMs`/`maxMs` are `null` when count is 0.
- `byComboLevel[<combo>]` is a `byLevel`-shaped map for that combo's runs.
- Elapsed ms per run = `(endedAt ?? now) - startedAt`.
- Bucket for runs with `level == null` is `unknown`.
- All existing fields (`runs[]` shape, `now`) are unchanged (FR-009). Old consumers reading only `runs`/`now` are unaffected (SC-004).

## Error behaviour
- Never throws for missing/legacy data; malformed attempts/level values → bucket `unknown` / `level: null`.
- If the trace store is empty: `{ runs: [], now, byLevel: <all zero/empty>, byComboLevel: {} }`.
