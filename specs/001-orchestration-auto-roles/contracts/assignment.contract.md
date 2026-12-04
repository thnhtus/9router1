# Assignment contract (internal, pure functions)

Two pure functions exported from `src/lib/llmStats.js` and injected into
`open-sse/services/combo.js:1615` `handleOrchestrateChat` from `src/sse/handlers/chat.js`, following the
existing injection pattern used for `handleSingleModel` and `profiles`. `open-sse/` never imports them
(Constitution I).

Neither function performs I/O, mutates its arguments, or throws.

---

## `pickWorkerFor`

```js
/**
 * @param {object} input
 * @param {"coding"|"reasoning"|"agent"|"chat"|null} input.need   capability required, or null
 * @param {number} input.level                                    task level 1..4 (getTaskLevel)
 * @param {string} input.proposed                                 worker the planner named, or null
 * @param {string[]} input.workers                                combo roster, in order
 * @param {Array} input.catalog                                   catalog models (readCatalog().models)
 * @param {Record<string,string[]>} input.roles                   effective labels { model: string[] }
 * @param {Record<string,number>} input.load                      how many subtasks each worker already has
 * @param {Set<string>} [input.exclude]                           models that just failed / are cooling down
 * @returns {{worker: string, label: string|null, rankTop: number|null, tier: string|null,
 *            resolution: "planner-kept"|"ranking-driven"|"overruled"|"fell-back"|"no-need",
 *            reason: string|null} | null}
 */
export function pickWorkerFor(input)
```

Returns `null` when ranking cannot participate: no catalog, catalog stale
(`Date.now() - fetchedAt > CATALOG_FRESH_MS`), fewer than two rostered workers matched in the catalog, or
`need == null`. **The caller must treat `null` as "no opinion" and keep today's behaviour** — planner pick
then round-robin. This is the FR-019 escape hatch and must never be turned into an error.

### Selection ladder (first rule that yields a candidacy wins)

1. **Eligible set** — workers in `catalog`, minus `exclude`, with `tier ∈ LEVEL_TIERS[level]`
   (`src/lib/llmStats.js:281-286`). If the eligibility filter empties the set, drop the tier filter
   (never drop the exclude filter into an empty worker list).
2. **Capability filter** — keep workers whose effective `roles[w]` contains `need`.
   If that subset is empty, fall back to the whole eligible set and set `resolution = "fell-back"`.
3. **Best rank** — among the survivors, take the smallest `ranksTop[need]` when the label contains `need`,
   otherwise the highest `fitScore(entry, catalog, band)` for the level's band. Rank and fit are
   interchangeable here on purpose: both are monotone in the same catalog data.
4. **Spread** — accept every survivor within `FIT_SPREAD = 10` of the best (same rule as `pickByLevel`
   at `src/lib/llmStats.js:296-312`), then:
   - prefer the cheapest tier present in that spread (`free` < `cheap` < `mid` < `premium` < `unknown`),
   - then the worker with the lowest `load[w]`,
   - then the first in roster order (deterministic; no randomness — assignment must be reproducible in tests).
5. **Resolution**
   - `proposed == null` → `"ranking-driven"`
   - `proposed === chosen` → `"planner-kept"`
   - otherwise → `"overruled"`, with
     `reason = "need=<need> → <chosen> (label=<label>, top <rankTop>%, tier=<tier>) over <proposed>"`

### Explicit non-goals

- Does not call any model, network, or KV.
- Does not decide *whether* to decompose — that stays the planner's job.
- Does not enforce price fairness across the whole run beyond the incrementing `load` map; budget
  enforcement stays in `combo.js:1675-1682` (`maxTokens`).

---

## `pickPlanner`

```js
/**
 * @param {string[]} workers
 * @param {Array} catalog
 * @param {Record<string,string[]>} roles
 * @returns {string|null} the worker with the best reasoning fit; null when nothing is ranked
 */
export function pickPlanner(workers, catalog, roles)
```

Rules

1. Rank `workers` by `fitScore(entry, catalog, "L3-L4")`, descending, restricted to workers whose labels
   include `reasoning`; if that subset is empty, use every catalogued worker.
2. Break ties by cheaper tier, then roster order.
3. Return `null` when no worker is in the catalog or the catalog is stale — the caller then keeps
   `workers[0]` (today's behaviour at `combo.js:1617`).

Used only when the combo has no explicit planner (`settings.comboStrategies[name].judgeModel` empty —
`src/sse/handlers/chat.js:260`). An explicit planner always wins; the UI must show which of the two is in
effect (FR-027).

---

## `effectiveRoles`

```js
/**
 * @param {string[]} models
 * @returns {Promise<Record<string, string[]>>} model → deduped labels, user first, automatic after
 */
export async function effectiveRoles(models)
```

Merge order per model: `labelsManual` (from `roles`) then `labelsAuto` (from `rolesAuto`, omitted when
suppressed via `autoLabelOff`). Manual and automatic entries with the same name collapse into one. Never
throws: a KV read failure yields `{}` (fail-open, Constitution III).

---

## `deriveRoles`

```js
/**
 * @param {Array} catalog                 catalog.models
 * @returns {Promise<Record<string, string[]>>} model → automatic labels (persisted to rolesAuto)
 */
export async function deriveRoles(catalog)
```

Implements `data-model.md` → Label derivation. Reads `autoLabelOff` and skips suppressed ids. Writes
`rolesAuto` wholesale (a full recompute, so withdrawn labels disappear — FR-009). Never reads or writes
`roles` (FR-008).
