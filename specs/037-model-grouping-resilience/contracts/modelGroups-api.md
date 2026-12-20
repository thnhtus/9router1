# Contracts: `modelGroups.js` Public API

Module: `src/lib/modelGroups.js`  
Import path (from `open-sse/`): `@/lib/modelGroups.js`  
Import path (from `tests/`): `../../src/lib/modelGroups.js`

---

## `computeFingerprint(fullId: string, provider?: string | null): ModelFingerprint`

Computes the grouping fingerprint for a single model.

**Parameters**:
- `fullId` — normalized model ID (`"provider/model"` or bare `"model"`).
- `provider` — optional; used if `fullId` has no `/` prefix.

**Returns**: `ModelFingerprint` (see `data-model.md`).

**Behavior**:
- Calls `getCapabilitiesForModel(provider, model)` (sync, never throws).
- Calls `matchCatalog(fullId, catalog)` + `costTier(fullId, catalog)` (sync, cached).
- Derives `capSig`, `accuracyTier`, `contextBucket`, `groupKey`.
- All fields are present even on missing catalog (`accuracyTier = "unknown"`).

**Error**: Never throws. All internal lookups are wrapped.

---

## `buildModelGroups(servedModels: string[]): Promise<ModelGroup[]>`

Groups a list of model IDs into equivalence classes.

**Parameters**:
- `servedModels` — array of full model IDs (e.g. `["anthropic/claude-sonnet-4", "openai/gpt-4o"]`).

**Returns**: `ModelGroup[]` — one group per unique `groupKey`. Each group has `members: ModelFingerprint[]` ordered by descending `fit`.

**Behavior**:
- Calls `computeFingerprint` for each model.
- Buckets by `groupKey`.
- Within each group, members sorted by `fit` descending (highest quality first).

**Error**: Never throws. Individual fingerprint failures are skipped (model excluded from groups).

---

## `pickEquivalentFallback(options: FallbackOptions): Promise<FallbackDecision>`

Picks the best fallback model from a candidate pool.

**Parameters** (`FallbackOptions`):
```typescript
interface FallbackOptions {
  targetModel: string;          // the failed model
  candidateModels: string[];    // remaining healthy candidates
  exclude: Set<string> | string[]; // models already tried / unavailable
  role?: "planning" | "execute" | "tool-calling" | "vision" | null;
  minContext?: number;          // optional minimum context window override
}
```

**Returns**: `Promise<FallbackDecision>` — see `data-model.md`.

**Selection algorithm** (in priority order):
1. Same `groupKey` as target → `reason: "same-group"`
2. Same `capSig` + `contextBucket`, lower `accuracyTier` → `reason: "degrade:tier (X->Y)"`
3. Same `capSig`, context ≥ target's context (any bucket above) → `reason: "degrade:ctx/tier"`
4. No peer → `chosen: null`, `reason: "no-equivalent-peer"`

**Constraints**:
- `chosen` MUST NOT be in `exclude`.
- `chosen` MUST have `contextWindow >= target.contextWindow` (SC-001).
- `chosen` MUST preserve hard capability flags (V, P, A, Vi).
- If `role` is specified, candidate pool is pre-filtered by `matchesRole`.

**Error**: Never throws. Returns `{chosen: null, reason: "no-equivalent-peer"}` on any internal error.

---

## `filterModelsByRole(models: string[], role: Role, opts?: FilterOptions): Promise<RoleFilterResult>`

Filters a model list to those matching a routing role.

**Parameters**:
- `models` — array of full model IDs.
- `role` — `"planning" | "execute" | "tool-calling" | "vision"`.
- `opts` — `{ minContext?: number, minPlanningContext?: number }` (defaults: `minContext=32000`, `minPlanningContext=160000`).

**Returns**: `RoleFilterResult` — see `data-model.md`.

**Role matching rules**:
| Role | Condition |
|------|-----------|
| `planning` | `caps.reasoning === true` AND `caps.contextWindow >= minPlanningContext` |
| `execute` | `caps.tools === true` OR `caps.contextWindow >= minContext` |
| `tool-calling` | `caps.tools === true` |
| `vision` | `caps.vision === true` |

**Fail-open**: If 0 models match, `fallbackToAll: true` and `models` is the full input list (SC-003).

**Error**: Never throws.

---

## `matchesRole(fp: ModelFingerprint, role: Role, opts?: { minContext?: number, minPlanningContext?: number }): boolean`

Pure predicate for testing / trace.

---

## `groupKeyToLabel(groupKey: string): string`

Human-readable label for trace / dashboard display.  
Examples:
- `"VRTP::premium::200k-800k"` → `"vision+reasoning+tools+pdf / premium / 200k-800k"`
- `"base::unknown::<128k"` → `"no-special-caps / unknown-tier / <128k"`

---

## Integration Contracts (existing modules patched)

### `open-sse/services/combo.js`
- **New import**: `import { pickEquivalentFallback, computeFingerprint } from "@/lib/modelGroups.js";`
- **New behavior in retry loop**: before trying the next model in original order, call `pickEquivalentFallback`. If `chosen` is non-null, use it (log FallbackDecision to trace). If `null`, continue original order.
- **Trace addition**: `comboTrace.markComboMember` gains optional fields `{ groupKey, fallbackReason }`.

### `open-sse/services/systemoneRouter.js`
- **New import**: `import { filterModelsByRole } from "@/lib/modelGroups.js";`
- **New behavior**: when resolving smart choice for `plan-execute` planner phase, call `filterModelsByRole(models, "planning")` before ranking.
- **Fail-open**: `fallbackToAll` → use full model list (no behavioral change).

### `open-sse/services/smartAutoPool.js`
- **New import**: `import { filterModelsByRole } from "@/lib/modelGroups.js";`
- **New behavior**: before augmenting combo with smart pool models, filter by role if combo type is `plan-execute`.

### `open-sse/services/comboTrace.js`
- **New fields in trace event**: `groupKey?: string`, `fallbackReason?: string`, `fallbackFrom?: string`, `fallbackTo?: string`.

---

## Configuration (v1 — code constants, v2 — settings panel)

| Constant | Default | Description |
|----------|---------|-------------|
| `CONTEXT_BUCKETS` | `[128000, 200000, 800000]` | Bucket boundaries |
| `TIER_RANK` | `{free:0, cheap:1, mid:2, premium:3, unknown:4}` | Degradation order |
| `MIN_PLANNING_CONTEXT` | `160000` | Minimum context for `planning` role |
| `MIN_EXECUTE_CONTEXT` | `32000` | Minimum context for `execute` role |
