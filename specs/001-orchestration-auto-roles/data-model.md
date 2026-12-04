# Phase 1 Data Model — Orchestration Auto-Role Assignment

No SQLite schema change. All state lives in the existing `kv` table (`scope = "llmStats"`) via
`kvGet`/`kvSet` in `src/lib/llmStats.js:228-241`, plus one in-memory structure in
`open-sse/services/comboTrace.js`.

```text
kv(scope="llmStats")
├── key "catalog"       → { fetchedAt: ISO, source: "mcp" | "rest", models: CatalogEntry[] }   (existing)
├── key "apiKey"        → string                                                               (existing)
├── key "roles"         → { [modelId]: string }                    user labels                  (existing)
├── key "rolesAuto"     → { [modelId]: string[] }                  automatic labels             (NEW)
└── key "autoLabelOff"  → { [modelId]: true }                      user suppressions            (NEW)
```

---

## Model Profile

Projection computed per request in `GET /api/llm-stats` (`src/app/api/llm-stats/route.js:70-82`). Not stored.

| Field | Type | Source | Notes |
|---|---|---|---|
| `id` | string | candidate key `${provider}/${model}` | as used everywhere else in the dashboard |
| `ranks` | `{ [category]: number }` | `scoreRanks(entry, catalog)` inverted to `101 - topPercent` | 1–100, 100 = best; already returned today |
| `ranksTop` | `{ [category]: number }` | same, not inverted | "top N%" as shown to humans — NEW |
| `fit` | `{ "L1-L2": number?, "L3-L4": number? }` | `fitScore(entry, catalog, band)` | 0–100; `null` when the band has no ranked category |
| `tier` | `"free" \| "cheap" \| "mid" \| "premium" \| "unknown"` | `costTier(id, entry)` | `src/lib/llmStats.js:154` |
| `matched` | boolean | `matchCatalog(model, catalog.models) != null` | drives "not ranked" (FR-010) — NEW |
| `labelsManual` | string[] | `readRoles()[id]` split on `,` | user source |
| `labelsAuto` | string[] | `readRolesAuto()[id]` | automatic source |
| `labels` | string[] | union, manual first, deduped | effective set |
| `autoLabelOff` | boolean | `readAutoLabelOff()[id] === true` | suppression (FR-011) — NEW |
| `suggestedRole` | string | `suggestRole(entry, catalog)` | existing, kept for backwards compatibility |

### Label

A label is a plain string; the *source* is what makes it interesting.

| Label | Kind | Derivation |
|---|---|---|
| `coding` | capability | `ranksTop.code <= AUTO_TOP_PERCENT` |
| `reasoning` | capability | `ranksTop.reasoning <= AUTO_TOP_PERCENT` |
| `agent` | capability | `min(ranksTop.tool_calling, ranksTop.agents) <= AUTO_TOP_PERCENT` |
| `chat` | capability (fallback) | no other capability label qualified (FR-004) |
| `cheap-fast` | price | `tier ∈ CHEAP_FAST_TIERS` (`free`, `cheap`) — `unknown` excluded (research R5) |

Invariants

1. A model with `matched === false` has no automatic label and never receives `chat` (FR-010).
2. At most `MAX_AUTO_LABELS = 3` automatic labels per model; ordering is strongest-rank first, then
   `cheap-fast` (FR-006).
3. `labelsManual` and `labelsAuto` are disjoint in ownership: only `writeRoles` writes `roles`, only
   `writeAutoRoles` writes `rolesAuto` (FR-008).
4. A suppression (`autoLabelOff[id] === true`) makes `labelsAuto[id]` empty and blocks future writes for
   that id until restored (FR-011 / US3-AC3).

---

## Label Suppression

| Field | Type | Notes |
|---|---|---|
| `modelId` | string | candidate key |
| `off` | boolean | `true` = user turned automatic labelling off |

Stored as a map, so absence means "off = false". Setting `off = true` also clears `rolesAuto[id]`
in the same write, so the dashboard never shows a suppressed label.

---

## Assignment Record

Attached to each attempt in the in-memory combo trace (`open-sse/services/comboTrace.js:6-20`), which
already allocates one attempt per subtask in orchestrate
(`open-sse/services/combo.js:1686-1687`). Process-local, last 50 runs, not persisted.

| Field | Type | Meaning |
|---|---|---|
| `need` | `"coding" \| "reasoning" \| "agent" \| "chat" \| null` | the planner's stated requirement for this subtask |
| `label` | string \| null | the label that justified the pick |
| `rankTop` | number \| null | "top N%" figure used for the pick |
| `tier` | string \| null | price tier of the chosen worker |
| `proposed` | string \| null | the worker the planner named, when it named one |
| `resolution` | `"planner-kept" \| "ranking-driven" \| "overruled" \| "fell-back" \| "no-need"` | how the worker was chosen (FR-021) |
| `reason` | string \| null | one line, populated when `resolution` is `overruled` or `fell-back` |

`resolution` semantics

- `planner-kept` — the planner named a worker and it was also the ranking winner (or `need` was absent and
  the named worker was valid).
- `ranking-driven` — the planner named nobody (or nothing valid) and ranking picked.
- `overruled` — the planner named a worker, ranking picked a different one; `reason` states the winning
  label + rank + tier.
- `fell-back` — no eligible worker matched, so the ladder ran (planner pick, then round-robin).
- `no-need` — `need` absent/invalid, so ranking played no part.

---

## Combo Tuning

Per-combo, stored with the combo's strategy settings (`settings.comboStrategies[name].orchestrateTuning`),
read in `src/sse/handlers/chat.js:261` and merged over
`ORCHESTRATE_DEFAULTS` (`open-sse/services/combo.js:1464-1470`).

| Key | Default | Range enforced | UI |
|---|---|---|---|
| `maxSubtasks` | 6 | 1–12 | number input, FR-026 |
| `plannerTimeoutMs` | 60000 | 5000–600000 | number input (ms) |
| `workerTimeoutMs` | 120000 | 5000–1200000 | number input (ms) |
| `reviewRounds` | 0 | 0–2 (existing cap, `combo.js:1675`) | select 0/1/2 |
| `maxTokens` | 0 (unlimited) | ≥ 0 | number input, 0 = unlimited |

Derived, not stored: effective `maxSubtasks` after level scaling
(`combo.js:1628-1629`: level ≤ 2 → 1, level ≥ 4 → ×2). The UI must show the *configured* value and the
scaled value separately, otherwise a user setting 6 will see 12 subtasks at L4 and call it a bug.

`plannerModel` stays where it is today (`settings.comboStrategies[name].judgeModel`, reused for
orchestrate at `src/sse/handlers/chat.js:260`); the UI must additionally display the resolved planner when
that field is empty — which, after this feature, is a reasoning-fit pick rather than `workers[0]`
(FR-018, FR-027).
