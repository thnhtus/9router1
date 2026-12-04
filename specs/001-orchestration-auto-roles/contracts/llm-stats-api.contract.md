# `/api/llm-stats` contract (existing route, additive changes)

Route: `src/app/api/llm-stats/route.js`. Cookie-authenticated like its neighbours
(`export const dynamic = "force-dynamic"` already present).

Changes are additive: every existing field keeps its name, type and meaning so
`src/app/(dashboard)/dashboard/model-stats/page.js` keeps working while the new fields are adopted.

---

## GET

### Response — new fields only

```jsonc
{
  "hasKey": true,
  "fetchedAt": "2026-12-04T09:00:00.000Z",
  "catalogSize": 203,
  "catalogFresh": true,                 // NEW  now - fetchedAt <= CATALOG_FRESH_MS
  "catalogAgeMs": 3600000,              // NEW  null when never fetched
  "source": "mcp",
  "combos": [ /* unchanged */ ],
  "models": [
    {
      "id": "gh/claude-sonnet-4-5",
      // ... existing fields unchanged: provider, name, stats, tier,
      //     suggestedRole, role, profile, ranks, combos, usage7d ...
      "ranksTop": { "code": 3, "reasoning": 8, "general": 41 },   // NEW  "top N%", lower = better
      "fit": { "L1-L2": 91, "L3-L4": 87 },                        // NEW  SAME numbers as `profile`
      "matched": true,                                            // NEW  false = NOT IN CATALOG ("not ranked")
      "labelsManual": ["reasoning"],                              // NEW
      "labelsAuto": ["coding", "cheap-fast"],                     // NEW  empty when suppressed
      "labels": ["reasoning", "coding", "cheap-fast"],            // NEW  effective union, manual first
      "autoLabelOff": false                                       // NEW
    }
  ]
}
```

Rules

- `role` (existing) remains the manual label only, so any client that posts it back round-trips safely.
- `matched === false` ⇒ `labelsAuto` is `[]` and `labels` equals `labelsManual`. The UI must render
  "not ranked yet" for such rows with the inline refresh action (FR-025) — a disabled control needs its
  reason on the surface, never only in a tooltip.
- `catalogFresh === false` ⇒ the UI must show a staleness banner and, per FR-019,
  orchestration is running on today's behaviour.

---

## POST

Existing bodies are unchanged: `{apiKey}` → save key; `{roles}` → save manual labels; `{action:"sync"}` →
fetch catalog. Two new bodies and one behaviour change:

### `{ action: "autolabel" }` (NEW)

Recomputes automatic labels from the stored catalog. No network call.

| Case | Status | Body |
|---|---|---|
| catalog present | 200 | `{ ok: true, labelled: 42, skipped: 3, fetchedAt: "<catalog fetchedAt>" }` |
| no catalog | 400 | `{ error: "No ranking data yet — run sync first" }` |
| catalog stale | 200 | same as present, plus `{ stale: true }` (labels are still derived; staleness is a routing concern) |

### `{ action: "sync" }` (behaviour change)

Unchanged response shape, but after `writeCatalog()` the route MUST call `deriveRoles(models)` in the same
request. On derivation failure the response stays `200` and gains
`{ labelError: "<message, ≤200 chars>" }` — a catalog sync must never fail because labelling failed
(Constitution III).

### `{ suppressAutoLabel: { id: "<model>", off: true|false } }` (NEW)

| Case | Status | Body |
|---|---|---|
| `off: true` | 200 | `{ ok: true, id, autoLabelOff: true }` — also clears `rolesAuto[id]` |
| `off: false` | 200 | `{ ok: true, id, autoLabelOff: false }` — labels reappear on the next derivation |
| unknown `id` | 200 | same as above; the map simply has no entry yet (harmless, no validation of membership) |
| `off` not boolean, or `id` missing/empty | 400 | `{ error: "id and boolean off required" }` |
| `id` longer than 200 chars | 400 | `{ error: "id too long" }` (matches the existing 200-char cap on role keys) |

### `{ roles }` (unchanged behaviour, one guard)

Saves manual labels exactly as today (`src/app/api/llm-stats/route.js:104-111`). It MUST NOT touch
`rolesAuto` or `autoLabelOff`, and it is the only writer of `roles` (FR-008). Keys capped at 200 chars,
values at 60, as today.

---

## Error surface

Every handler wraps its work and returns `500 { error }` on the outer catch, `400` for malformed input, and
`502` for upstream (catalog-source) failures — matching the current implementation. New failure modes
(derivation error, KV write failure) degrade to a warning field and never change orchestration's behaviour.
