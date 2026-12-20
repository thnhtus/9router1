# Implementation Plan: Model Grouping for Routing Resilience

**Branch:** `feature/037-model-grouping-resilience`  
**Spec:** `specs/037-model-grouping-resilience/spec.md`

---

## Technical Context

| Aspect | Decision |
|--------|----------|
| Language | JavaScript (ESM), Node 20+ |
| Framework | Custom 9router codebase (Fastify + Worker threads) |
| Key Files | `open-sse/services/combo.js`, `open-sse/services/smartAutoPool.js`, `open-sse/services/systemoneRouter.js`, `src/lib/llmStats.js`, `open-sse/providers/capabilities.js` |
| Testing | Custom unit tests in `tests/unit/`, existing combo tests (296 passing) |
| Deployment | Standalone server (`npm run start:standalone`), Workers via Wrangler |

---

## Constitution Check

| Principle | Compliance |
|-----------|------------|
| YAGNI - no unrequested abstractions | ✅ Single utility file, no interfaces/factories |
| Stdlib first | ✅ Uses Map, Array, no new deps |
| Fail-open | ✅ Every integration point has fallback to original behavior |
| Deletion over addition | ✅ Only adds grouping logic, doesn't modify existing ordering |
| Boring over clever | ✅ Deterministic fingerprint, fixed buckets, simple scoring |

---

## Phase 0: Research (Already Complete)

All NEEDS CLARIFICATION resolved in spec:
- Group key format: `capSig::accTier::ctxBucket`
- Fallback scope: Combo + Plan-Execute + Plan-Orchestrator (Option C)
- Capability signature: hard caps (V, P, A, Vi) + soft (R, T, S, ImO, AuO) + thinking
- Accuracy tier: costTier from llmStats → premium/mid/cheap/free/unknown
- Context buckets: `<128k`, `128k-200k`, `200k-800k`, `800k+`

---

## Phase 1: Data Model & Contracts

### Entities

```javascript
// ModelFingerprint (computed per request, not persisted)
{
  fullId: "anthropic/claude-sonnet-4",
  provider: "anthropic",
  model: "claude-sonnet-4",
  caps: { vision: true, reasoning: true, tools: true, pdf: false, ... },
  capSig: "VRTS",          // V=vision, R=reasoning, T=tools, S=search
  accTier: "premium",      // premium/mid/cheap/free/unknown
  ctxBucket: "200k-800k",  // <128k / 128k-200k / 200k-800k / 800k+
  contextWindow: 200000,
  groupKey: "VRTS::premium::200k-800k",
  fitL1L2: 0.92,
  fitL3L4: 0.88,
  isFree: false
}

// ModelGroup (aggregation of fingerprints)
{
  groupKey: "VRTS::premium::200k-800k",
  sample: ModelFingerprint,
  members: [ModelFingerprint, ...]
}

// FallbackResult
{
  model: "google/gemini-1.5-pro",
  reason: "same-group" | "similar-group" | "any-available",
  detail: { score: 85, group: "VRTS::premium::800k+" }  // for similar-group
}
```

### Contracts (Internal Functions)

```javascript
// src/lib/modelGroups.js - Public API
computeFingerprint(fullId, provider?) => ModelFingerprint
buildAllGroups(servedModels[]) => Promise<ModelGroup[]>
filterByRole(groups[], role: "planning"|"execute"|"tool-calling") => ModelGroup[]
pickFallbackPeer(failedFp, groups[], exclude=Set) => FallbackResult | null
resolveFallback(comboModels[], failedModel, trace?) => Promise<string | null>
filterPoolForRole(models[], role) => Promise<string[]>

// Integration contracts (no signature change, behavior augmented)
handleComboChat({..., attemptTimeoutMs}) // calls resolveFallback on each failure
handlePlanExecuteChat({..., workerTimeoutMs}) // calls filterPoolForRole for planner/worker/synthesizer
augmentModelsWithSmartPool(models, role?) // calls filterPoolForRole when role provided
raceSmartChoice(body, models, role?) // calls filterPoolForRole when role provided
```

---

## Phase 2: Task Breakdown

### Task 1: Create `src/lib/modelGroups.js` (Core Utility)
**Priority:** P0  
**Estimate:** 2h  

**Steps:**
1. Create file with imports from `capabilities.js` and `llmStats.js`
2. Implement `capabilitySignature(caps)` - hard caps first (V,P,A,Vi), then soft (R,T,S,ImO,AuO), then thinking format
3. Implement `accuracyTier(entry, fullId, caps)` - costTier fallback to heuristic
4. Implement `contextBucket(ctx)` - fixed 4 buckets
4. Implement `computeFingerprint(fullId, provider?)` - returns ModelFingerprint
5. Implement `buildAllGroups(servedModels)` - groups by groupKey
6. Implement `filterByRole(groups, role)` - planning/execute/tool-calling filters
7. Implement `pickFallbackPeer(failedFp, groups, exclude)` - same-group → similar-group → any
8. Implement `similarityScore(a, b)` - capSig match=100, tier diff=-10, ctx diff=-5
9. Implement `resolveFallback(comboModels, failedModel, trace)` - main combo integration
10. Implement `filterPoolForRole(models, role)` - for smart routing

**Self-check (runnable):**
```javascript
// tests/unit/modelGroups.test.js
import { computeFingerprint, buildAllGroups, pickFallbackPeer, filterByRole, resolveFallback } from "@/src/lib/modelGroups.js";

const mockModels = [
  "anthropic/claude-sonnet-4",      // V+R+T+S, premium, 200k
  "openai/gpt-4o",                   // V+R+T+S, premium, 128k
  "google/gemini-1.5-pro",           // V+R+T+S, premium, 1M
  "anthropic/claude-haiku-3",        // V+R, mid, 200k
  "openai/gpt-4o-mini",              // V+T, cheap, 128k
];

test("fingerprint: sonnet-4 vs gpt-4o same capSig, diff ctxBucket", () => {
  const a = computeFingerprint("anthropic/claude-sonnet-4");
  const b = computeFingerprint("openai/gpt-4o");
  console.assert(a.capSig === b.capSig, "capSig match");
  console.assert(a.ctxBucket !== b.ctxBucket, "ctxBucket differs");
  console.assert(a.groupKey !== b.groupKey, "groupKey differs");
});

test("grouping: builds correct groups", async () => {
  const groups = await buildAllGroups(mockModels);
  console.assert(groups.length >= 3, "at least 3 groups");
});

test("fallback: fail sonnet-4 -> peer same group if exists", async () => {
  const groups = await buildAllGroups(mockModels);
  const failed = computeFingerprint("anthropic/claude-sonnet-4");
  const pick = pickFallbackPeer(failed, groups, new Set(["anthropic/claude-sonnet-4"]));
  console.assert(pick?.reason === "same-group" || pick?.reason === "similar-group", pick?.reason);
});

test("role filter: planning requires reasoning+context>=128k", async () => {
  const groups = await buildAllGroups(mockModels);
  const planning = filterByRole(groups, "planning");
  const ids = planning.flatMap(g => g.members.map(m => m.fullId));
  console.assert(ids.every(id => !id.includes("gpt-4o-mini")), "excludes non-reasoning");
});
```

**Acceptance:** All self-checks pass, no lint errors.

---

### Task 2: Integrate with `handleComboChat` Failover (combo.js)
**Priority:** P0  
**Estimate:** 1.5h  

**Location:** `open-sse/services/combo.js` → `handleComboChat` function, inside the failover loop (around line 1550+ where `attemptErrors.push` and `markComboMember` are called)

**Changes:**
1. Import: `import { resolveFallback } from "@/src/lib/modelGroups.js";`
2. In the failover `catch` / timeout / error block (after `markComboMember` call):
   ```javascript
   // After marking member health, try group-aware fallback
   if (health && i < rotatedModels.length - 1) {
     const fallbackModel = await resolveFallback(rotatedModels, modelStr, trace);
     if (fallbackModel && fallbackModel !== rotatedModels[i + 1]) {
       // Inject fallback model at next position (or replace if already there)
       const nextIdx = rotatedModels.indexOf(fallbackModel);
       if (nextIdx > i + 1) {
         rotatedModels.splice(i + 1, 0, fallbackModel);
         log.info("COMBO", `group-fallback: injected ${fallbackModel} after ${modelStr} (reason: same-group/similar)`);
       }
     }
   }
   ```
3. Ensure `trace.note("group-fallback", { from: modelStr, to: fallbackModel, reason })` is called for observability

**Key constraint:** Must NOT break existing ordering (fairness, demotion, bench, context precheck). The injection happens AFTER the current model fails, before the next loop iteration picks `rotatedModels[i+1]`.

**Test:** Run existing combo tests (296 pass) + new test in `tests/unit/combo-group-fallback.test.js`

---

### Task 3: Integrate with Plan-Execute Phases (combo.js)
**Priority:** P0  
**Estimate:** 1h  

**Location:** `open-sse/services/combo.js` → `handlePlanExecuteChat` function (search for `handlePlanExecuteChat`)

**Changes:**
1. Import: `import { filterPoolForRole } from "@/src/lib/modelGroups.js";`
2. Before calling `pickPlanner`/`pickWorker`/`pickSynthesizer` (or where models are selected for each phase):
   ```javascript
   // Filter planner models: need reasoning + context >= 128k
   const plannerModels = await filterPoolForRole(availableModels, "planning");
   // Filter worker models: need reasoning + tools, context >= 64k
   const workerModels = await filterPoolForRole(availableModels, "execute");
   // Filter synthesizer models: same as planner or execute
   const synthesizerModels = await filterPoolForRole(availableModels, "planning");
   ```
3. Pass filtered lists to the phase selection logic

**Test:** Verify plan-execute still works with model "auto" (end-to-end trace)

---

### Task 4: Integrate with Smart Routing (smartAutoPool.js + systemoneRouter.js)
**Priority:** P1  
**Estimate:** 1h  

**Files:**
- `open-sse/services/smartAutoPool.js` → `augmentModelsWithSmartPool`
- `open-sse/services/systemoneRouter.js` → `raceSmartChoice` / `orderModelsByChoice`

**Changes:**
1. `smartAutoPool.js`:
   ```javascript
   import { filterPoolForRole } from "@/src/lib/modelGroups.js";
   
   export async function augmentModelsWithSmartPool(models, options = {}) {
     const { role } = options;
     if (role) {
       return await filterPoolForRole(models, role);
     }
     // ... existing logic
   }
   ```
2. `systemoneRouter.js`: Pass `role` from request body/task level to `raceSmartChoice` and `orderModelsByChoice`, which then call `filterPoolForRole`

**Test:** Smart routing with L3-L4 task selects only reasoning models

---

### Task 5: Trace Logging & Observability
**Priority:** P1  
**Estimate:** 0.5h  

**Location:** `open-sse/services/comboTrace.js` (or inline in combo.js)

**Add to trace:**
- `groupKey` for each model tried
- `fallbackReason` when group-fallback triggers: "same-group" | "similar-group" | "any-available"
- `similarityScore` for similar-group picks

**Format:**
```javascript
trace.note("group-fallback", {
  from: failedModel,
  to: fallbackModel,
  reason: "same-group",
  fromGroup: failedFp.groupKey,
  toGroup: fallbackFp.groupKey,
  score: 95
});
```

---

### Task 6: Settings / Config (Optional, for v2)
**Priority:** P2  
**Estimate:** 0.5h  

**File:** Settings DB key `modelGrouping`

```json
{
  "enabled": true,
  "fallbackStrategy": "same-group-then-similar",
  "contextBuckets": [128000, 200000, 800000],
  "capabilityWeights": { "vision": 20, "reasoning": 15, "tools": 15, "search": 5 },
  "maxGroupsPerCombo": 10
}
```

**Integration:** Read in `modelGroups.js` at module init, fallback to defaults.

---

### Task 7: Run Full Test Suite
**Priority:** P0  
**Estimate:** 0.5h  

```bash
# Run existing tests
npm test -- tests/unit/combo-plan-execute.test.js
npm test -- tests/unit/combo-*.test.js

# Run new tests
npm test -- tests/unit/modelGroups.test.js
npm test -- tests/unit/combo-group-fallback.test.js

# Lint
npm run lint

# Build
npm run build
```

---

## Gates

| Gate | Criteria |
|------|----------|
| **Unit tests** | All modelGroups tests pass; existing 296 combo tests pass |
| **Integration** | `handleComboChat` failover uses group-aware fallback; plan-execute phases filter by role |
| **Observability** | Trace shows `groupKey` and `fallbackReason` |
| **Performance** | No measurable latency added (<2ms per request for grouping) |
| **Fail-open** | If modelGroups throws, original behavior preserved (try/catch at each call site) |

---

## Rollback Plan

If any integration causes regression:
1. Revert the specific integration patch (Task 2, 3, or 4)
2. `modelGroups.js` remains as standalone utility (no side effects)
3. Feature flag: `modelGrouping.enabled = false` in settings (Task 6)

---

## Dependencies

| Task | Depends On |
|------|------------|
| Task 2 | Task 1 (resolveFallback) |
| Task 3 | Task 1 (filterPoolForRole) |
| Task 4 | Task 1 (filterPoolForRole) |
| Task 5 | Task 2, 3, 4 (trace calls) |
| Task 6 | Task 1 (config read) |
| Task 7 | All above |

---

## Estimated Total Effort

| Phase | Hours |
|-------|-------|
| Task 1: Core Utility | 2.0 |
| Task 2: Combo Failover | 1.5 |
| Task 3: Plan-Execute | 1.0 |
| Task 4: Smart Routing | 1.0 |
| Task 5: Trace/Observability | 0.5 |
| Task 6: Settings (optional) | 0.5 |
| Task 7: Test Suite | 0.5 |
| **Total** | **7.0h** |

---

## Next Steps

1. **Start Task 1** - Create `src/lib/modelGroups.js` with self-checks
2. **Run self-checks** to verify grouping logic
3. **Task 2** - Patch `handleComboChat` failover
4. **Task 3** - Patch `handlePlanExecuteChat` phase model selection
5. **Task 4** - Patch smart routing
6. **Task 5, 6** - Observability + settings
7. **Task 7** - Full test run

---

*Generated from spec `specs/037-model-grouping-resilience/spec.md`*