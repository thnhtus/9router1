# Contract: Combo Health API

**Date**: 2026-12-11

Existing routes, no new endpoint.

## GET /api/combos

Response (unchanged shape):

```json
{
  "combos": [ { "id": "...", "name": "worker", "models": ["oc/..."], "kind": null } ],
  "health": {
    "worker": {
      "oc/glm-5.3-flash-free": {
        "failStreak": 0,
        "removedAt": null,
        "removedKind": null,
        "lastError": "...",
        "lastErrorAt": "2026-12-10T13:45:00.000Z",
        "kind": "transient",
        "deprecated": false,
        "blocked": true,
        "benchUntil": 1796978277178,
        "benchRemainingMs": 317000
      }
    }
  }
}
```

Guarantees:

- `blocked === true` iff `benchUntil > now`.
- A removed member has `removedAt` non-null and `removedKind` set to the class that caused removal.
- Entries only exist for members with some state (`failStreak > 0`, removed, benched, last error, or deprecated).

## POST /api/combos/{id}/health/restore

Request: `{ "model": "oc/..." }` → clears the member's health, records a `restore` audit event, returns `{ success: true, combo, model, health }`.

Errors: 400 for a missing/oversized model, 404 for an unknown combo id.
