# Data Model: Model Grouping Resilience

No new persistent storage. All entities are in-memory, per-request.

## Entities

### `ModelFingerprint`
Computed per model, per request. Not persisted.

| Field | Type | Source | Description |
|-------|------|--------|-------------|
| `model` | string | input | Normalized `provider/model` full ID |
| `provider` | string | split of `model` | Provider namespace |
| `caps` | object | `getCapabilitiesForModel()` | Merged capabilities (catalog + defaults) |
| `capSig` | string | derived from `caps` | Compact capability signature (e.g. `"VRTP"`) |
| `accuracyTier` | string | `costTier()` + `fitScore()` | `"free" \| "cheap" \| "mid" \| "premium" \| "unknown"` |
| `contextBucket` | string | `caps.contextWindow` | `"<128k" \| "128k-200k" \| "200k-800k" \| "800k+"` |
| `groupKey` | string | composite | `${capSig}::${accuracyTier}::${contextBucket}` |
| `fit` | number | `fitScore()` | L3-L4 quality fit (0-100, -1 = unknown) |
| `isFree` | boolean | derived | `accuracyTier === "free"` |
| `role` | string \| null | config or inference | `"planning" \| "execute" \| "tool-calling" \| "vision" \| null` |

### `ModelGroup`
An equivalence class of fingerprints sharing the same `groupKey`.

| Field | Type | Description |
|-------|------|-------------|
| `groupKey` | string | The composite key |
| `members` | `ModelFingerprint[]` | All models in this group |
| `size` | number | `members.length` |
| `bestPeer` | `ModelFingerprint` | Highest-fit member (used as representative) |

### `FallbackDecision`
Returned by `pickEquivalentFallback`.

| Field | Type | Description |
|--------|------|-------------|
| `chosen` | string \| null | Full model ID chosen, or `null` if no peer found |
| `reason` | string | `"same-group" \| "degrade:tier (X->Y)" \| "degrade:ctx/tier" \| "no-equivalent-peer"` |
| `degraded` | boolean | `true` when a lower tier or larger context was needed |
| `fromGroupKey` | string | GroupKey of the failed target |
| `toGroupKey` | string \| null | GroupKey of the chosen model |

### `RoleFilterResult`
Returned by `filterModelsByRole`.

| Field | Type | Description |
|--------|------|-------------|
| `models` | `ModelFingerprint[]` | Models matching the role |
| `excluded` | `ModelFingerprint[]` | Models that didn't match (for trace) |
| `fallbackToAll` | boolean | `true` when 0 models matched → caller must use full list |

## Relationships

```
ModelFingerprint  ──belongs to──►  ModelGroup (via groupKey)
ModelGroup        ──has──►         1..N ModelFingerprint
FallbackDecision  ──references──►  ModelFingerprint (from + to)
RoleFilterResult  ──references──►  ModelFingerprint[]
```

## Validation Rules

- `capSig` MUST be non-empty (minimum `"base"` when all caps false and no thinking)
- `contextBucket` MUST be one of the 4 fixed values
- `accuracyTier` MUST be one of 5 values (including `"unknown"`)
- `groupKey` MUST match regex `^[A-Za-z0-9:+,-]*::(free|cheap|mid|premium|unknown)::(<128k|128k-200k|200k-800k|800k\+)$`
- `FallbackDecision.chosen` MUST be a model NOT in the `exclude` set
- `FallbackDecision.chosen` MUST have contextWindow ≥ target's contextWindow (SC-001)

## State Transitions (per request lifecycle)

```
[combo request received]
  → compute fingerprint for each member
  → group members by groupKey
  → for each member in ordered list:
      try member
      on failure:
        → pickEquivalentFallback(target, remaining, exclude)
        → if chosen: use chosen, log FallbackDecision
        → if null: continue to next in original order
  → all exhausted: markComboMember + return error
```

## Lifecycle Scenarios

### SC-01: Happy path
1. Combo has [A, B, C] where A and B share groupKey, C is different.
2. A fails (timeout).
3. `pickEquivalentFallback(A, [B, C], {A})` → B is same-group → `chosen: B, reason: "same-group"`.
4. B succeeds.
5. Trace: `{fallback: {from: "A", to: "B", reason: "same-group"}}`.

### SC-02: No same-group peer, degrade allowed
1. Combo has [A, B] where A is tier `premium`, B is tier `mid`, same capSig + ctxBucket.
2. A fails (quota).
3. `pickEquivalentFallback(A, [B], {A})` → B is same capSig+ctx, tier drops → `chosen: B, reason: "degrade:tier (premium->mid)"`.
4. B succeeds.

### SC-03: No equivalent peer at all
1. Combo has [A, B] where A is `VRTP::premium::200k-800k`, B is `base::cheap::<128k`.
2. A fails.
3. `pickEquivalentFallback(A, [B], {A})` → B missing hard caps (V, P) → no peer → `chosen: null, reason: "no-equivalent-peer"`.
4. Caller continues original order; B is tried but fails capability check downstream.

### SC-04: Catalog missing
1. Model D not in LLM Stats catalog.
2. `accuracyTier(D)` → `"unknown"`.
3. D groups with other unknown-tier models of same capSig + ctxBucket.
4. Routing proceeds normally (SC-003: missing catalog never blocks).
