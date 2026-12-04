# Phase 0 Research — Orchestration Auto-Role Assignment

Resolves the unknowns from [plan.md](./plan.md) Technical Context. Each item records the question, the
evidence found in the repository, and the decision with its rationale.

---

## Summary

| # | Question | Decision |
|---|---|---|
| R1 | When does labelling run? | Side effect of `{action:"sync"}` + explicit `{action:"autolabel"}`. No scheduler. |
| R2 | How to separate auto from manual labels? | Second + third KV key (`rolesAuto`, `autoLabelOff`) — no schema migration. |
| R3 | Label → catalog category map? | `ROLE_CATEGORIES` beside `LEVEL_CATEGORIES`. |
| R4 | How does `open-sse/` get ranking logic? | Injected `assign` / `pickPlanner` callbacks (Constitution I). |
| R5 | Does `unknown` price earn `cheap-fast`? | No — `free`/`cheap` only; `unknown` stays assignment-eligible. |
| R6 | Where does explainability live? | Extra field on the existing in-memory combo-trace attempt. |
| R7 | What is "stale"? | `CATALOG_FRESH_MS = 7 days`. |
| R8 | Does adding `need` break old plans? | No — optional, lenient parse, round-robin terminal fallback. |
| R9 | Where do new constants live? | Exported from `src/lib/llmStats.js`. |
| R10 | Test strategy? | New `tests/unit/llm-stats-roles.test.js`; existing orchestrate test = regression gate. |

## R1 — Where does automatic labelling run?

**Question**: scheduler, on-read, or side effect of an existing action?

### Evidence (R1)
- `src/app/api/llm-stats/route.js:96-103` — `POST {action:"sync"}` already fetches the catalog and calls
  `writeCatalog(models, source)`. That is the only place ranking data changes.
- `src/lib/llmStats.js:123` `writeCatalog` is the sole writer of the `catalog` KV key.
- There is no cron/scheduler in the repo; the app is a local single-user server started by the operator.

**Decision**: no scheduler. Derive labels (a) as a side effect of `{action:"sync"}`, right after
`writeCatalog`, and (b) on demand through a new `{action:"autolabel"}` action. Both call one function,
`deriveRoles(catalog)`. A model's labels therefore can never be newer or older than the catalog they
were derived from, which is exactly what FR-009 and FR-017 need.

**Rejected**: on-read derivation inside `GET` — it would recompute on every dashboard poll and would make
"the user suppressed auto-labelling for this model" impossible to persist meaningfully.

---

### R2 — How are automatic labels separated from manual ones without a migration?

**Question**: new table, new column, or a second KV key?

### Evidence (R2)
- `src/lib/llmStats.js:246-247` — `readRoles()/writeRoles()` use `kvGet("roles", {})` / `kvSet`, i.e.
  scope `llmStats`, key `roles`, value `{ "<model>": "<role>" }`.
- `src/lib/llmStats.js:228-241` — `kvGet`/`kvSet` are generic over any key: `SELECT value FROM kv WHERE
  scope = ? AND key = ?` and an upsert. Adding a key needs no DDL.
- `src/lib/db/migrations/` exists but a migration for two small maps would be ceremony.

**Decision**: three keys under the existing `llmStats` scope.
| Key | Owner | Shape |
|---|---|---|
| `roles` | user only (unchanged) | `{ "<model>": "<label>" }` |
| `rolesAuto` | automatic only | `{ "<model>": ["<label>", ...] }` |
| `autoLabelOff` | user only | `{ "<model>": true }` |

`effectiveRoles(models)` merges them: user label first (it always wins), then automatic labels not already
present, capped at `MAX_AUTO_LABELS = 3` **automatic** labels so a user label can never be crowded out.
FR-008 is satisfied structurally: no automatic code path ever calls `writeRoles`.

**Rejected**: extending the `roles` value to `{ role, source }` — that breaks the shape the dashboard form
(`src/app/(dashboard)/dashboard/model-stats/page.js:148` `post("Save roles", { roles })`) posts, and would
let a full-map save from the UI silently delete automatic labels.

---

### R3 — How does the closed vocabulary map onto catalog category names?

**Question**: which catalog categories qualify a model for `coding` / `reasoning` / `agent` / `chat`?

### Evidence (R3)

`src/lib/llmStats.js:193`:
```js
export const LEVEL_CATEGORIES = {
  "L1-L2": ["general", "language", "knowledge"],
  "L3-L4": ["code", "reasoning", "agents", "tool_calling"],
};
```
`scoreRanks` (`src/lib/llmStats.js:180`) returns `[[category, topPercent], ...]` sorted best-first, and
skips categories with fewer than `MIN_CATEGORY_SIZE = 20` catalog values (noise guard).

**Decision**: add `ROLE_CATEGORIES` beside `LEVEL_CATEGORIES`, keyed by product label:
| Label | Catalog categories (best rank wins) |
|---|---|
| `coding` | `code` |
| `reasoning` | `reasoning` |
| `agent` | `tool_calling`, `agents` |
| `chat` | `general`, `language`, `knowledge` |

`cheap-fast` is not a capability: it is derived from `costTier` (see R5). Every automatic label maps to a
category list that already exists in `LEVEL_CATEGORIES`, so a model labelled `coding` is by construction
the model `fitScore(entry, catalog, "L3-L4")` also rates highly — the two views cannot disagree.

**Rejected**: inventing new catalog categories (the ranking source is external and read-only).

---

## R4 — How does assignment reach `open-sse/` without importing `src/`?

**Question**: Constitution I forbids `open-sse/` importing `src/`; the ranking helpers live in `src/`.

### Evidence (R4)
- `src/sse/handlers/chat.js:242-263` already injects `handleSingleModel`, `judgeModel`, `plannerModel`,
  `tuning` and `profiles` into `handleOrchestrateChat`.
- `open-sse/services/combo.js:1615` signature accepts all of them as plain parameters.
- `open-sse/services/combo.js:1482` `parsePlan(text, max, workers = [])` is called once, at
  `open-sse/services/combo.js:1683`.

**Decision**: inject two pure functions, no new import:
```js
// src/sse/handlers/chat.js
assign: (need, subtasks, workers) => pickWorkerFor(...),   // per subtask
pickPlanner: () => pickPlanner(models, catalog),           // only when no explicit planner
```
`chat.js` builds them from `readCatalog()` + `effectiveRoles()` once per request (it already calls
`getRoutingProfiles(comboModels)` at that point, so the catalog is already loaded — no extra fetch).

Both are optional. When absent (`undefined`), `handleOrchestrateChat` behaves exactly as today: planner
pick, then round-robin. That single default is what makes FR-019 and US2-AC5 true without a flag.

---

## R5 — Does the `unknown` price tier earn `cheap-fast`?

This is the spec's open `[NEEDS CLARIFICATION]` (FR-005).

### Evidence (R5)

`src/lib/llmStats.js:154-163`:
```js
export function costTier(modelId, entry) {
  if (isFreeModel(modelId)) return "free";
  const p = entry?.inPrice;
  if (p == null) return "unknown";   // ← not "cheap"
  if (p <= 0.5) return "cheap";
  ...
}
```
So the code already refuses to call an unknown price "cheap" — it gives it its own tier. But
`LEVEL_TIERS` (`src/lib/llmStats.js:281-286`) *does* admit `unknown` at levels 3 and 4, and `pickByLevel`
falls back to "best of the rest" when no allowed tier exists (`src/lib/llmStats.js:308`).

**Decision**: `cheap-fast` requires tier `free` or `cheap` **only**. `unknown` is not labelled cheap —
we would be advertising a cost claim the catalog cannot support, and `cheap-fast` is user-visible. An
unknown-priced model still participates in assignment at every level through the existing ladder
(`LEVEL_TIERS[3]`/`[4]` include `unknown`) and through the level-agnostic fallback when nothing cheaper is
eligible. The spec's FR-005 wording should be read as resolved by this decision: "free **or** cheap", with
`unknown` explicitly excluded from `cheap-fast` and explicitly retained in assignment eligibility.

**Why this does not weaken `SC-003`/FR-014**: a low-difficulty subtask prefers `free`/`cheap`; unknown-tier
models are only reached when nothing free/cheap fits, which is strictly better than today's round-robin.

---

## R6 — How is explainability transported to the dashboard?

**Question**: new SQLite table, extend `usageHistory`, or extend the in-memory combo trace?

### Evidence (R4)
- `open-sse/services/comboTrace.js:6-20` — `startComboTrace(combo, strategy, models)` builds a run with an
  `attempts` array (`{ model, status, code, reason, ms, cost, tokens }`), stored in a process-local ring of
  `MAX = 50` runs, one attempt per subtask for orchestrate (`open-sse/services/combo.js:1686-1687`
  `startComboTrace(comboName, "orchestrate", subtasks.map((s) => s.worker))`).
- The comment at `open-sse/services/comboTrace.js:1-2` records the deliberate ponytail choice: process-local
  ring, "persist to SQLite if history is needed".
- `saveRequestUsage` already attaches cost per attempt via `recordComboCost` (`comboTrace.js:43-52`).

**Decision**: extend the existing per-attempt object with an `assignment` field —
`{ need, label, rankTop, tier, proposed, resolution }` — and surface it through the same endpoint the
Fallback Chain card already reads. No new table, no migration, no second persistence path. Because the ring
holds the last 50 runs, US3's "open the request detail" works for the runs the operator actually just made;
older runs are deliberately out of scope (documented in Assumptions).

**Rejected**: a new SQLite `orchestrationAssignment` table — it would need a migration, a repo file, and
retention policy for a diagnostic that is only useful minutes after the run.

---

## R7 — What counts as "stale" ranking data (FR-019 / FR-017)?

### Evidence (R7)

`writeCatalog` stamps `fetchedAt` (`src/lib/llmStats.js:123-127`); the dashboard already
renders it (`src/app/api/llm-stats/route.js:88` `fetchedAt: catalog?.fetchedAt || null`).

**Decision**: `CATALOG_FRESH_MS = 7 * 864e5` (7 days), exported beside the other thresholds.
Past that, or with no catalog, assignment is skipped (planner pick → round-robin) and the dashboard shows
"ranking data stale — refresh". Seven days matches the existing 7-day usage window used for the model list
(`src/app/api/llm-stats/route.js:33-34`) so the dashboard has one notion of "recent".

---

## R8 — Does the planner contract change break existing plans?

### Evidence (R8)

`open-sse/services/combo.js:1492-1504` `parsePlan` is lenient — non-array `subtasks` → `[]`;
an unknown `worker` → `workers[i % workers.length]`. `tests/unit/combo-orchestrate.test.js:11-15` and
`:88-92` send plans **without** a `need` field and assert the round-robin / planner-choice outcomes.

**Decision**: `need` is optional. Absent `need`, or a `need` outside the closed vocabulary, means "no
requirement" → the planner's named worker is honoured (`workers.includes(s.worker)`), then round-robin.
Existing tests keep passing unchanged, which is also the regression gate for this feature.

---

## R9 — Where do the new constants live (Constitution IV)?

**Decision**: all in `src/lib/llmStats.js`, exported, adjacent to `LEVEL_CATEGORIES` / `LEVEL_TIERS` /
`FIT_SPREAD`:

```js
export const ROLE_VOCAB = ["coding", "reasoning", "agent", "chat"];        // cheap-fast is tier-derived
export const ROLE_CATEGORIES = { coding: ["code"], reasoning: ["reasoning"],
                                 agent: ["tool_calling", "agents"],
                                 chat: ["general", "language", "knowledge"] };
export const AUTO_TOP_PERCENT = 10;   // FR-003
export const MAX_AUTO_LABELS = 3;     // FR-006
export const CHEAP_FAST_TIERS = ["free", "cheap"];                         // FR-005 (R5)
export const CATALOG_FRESH_MS = 7 * 864e5;                                 // R7
```
No literal appears in `open-sse/services/combo.js`: that file only ever sees the injected functions.

---

### R10 — Test strategy

| Layer | File | What it proves |
|---|---|---|
| Pure label derivation | new `tests/unit/llm-stats-roles.test.js` | `deriveRoles` top-10% boundary, `chat` fallback, `cheap-fast` tiers, cap at 3, withdrawal on refresh, suppression, user-label precedence (FR-003…FR-011, SC-005) |
| Pure assignment | same file | `pickWorkerFor` capability match → fit → tier ceiling → tie-break cheaper → load spreading; falls back to `null` when not in the catalog (FR-012…FR-016) |
| Planner default | same file | `pickPlanner` returns the best reasoning fit, and `null` when nothing is ranked (FR-018) |
| Engine integration | existing `tests/unit/combo-orchestrate.test.js` | unchanged call-order assertions still green (R8 regression gate); add cases: planner `need` respected, `assign` absent → today's behaviour, overrule recorded |
| Route | `tests/unit/llm-stats-route.test.js` (only if route logic is extracted into a helper) | `{action:"autolabel"}` writes `rolesAuto`; `{action:"sync"}` recomputes; `{suppressAutoLabel}` toggles |

Judged against `tests/__baseline__/known-fails.txt`; no new entry may be added to that file.
