# Quickstart: Model Grouping Resilience

## Prerequisites

- 9router1 dev server running (`npm run start:standalone`, port 20128)
- At least 2 LLM providers configured with valid API keys
- A combo configured with ≥3 members from the same provider family (for fallback demo)

## Verify: Unit Tests

```bash
# Run modelGroups unit tests
npx node --test tests/unit/modelGroups.test.js
```

Expected: all tests pass. Check specific assertions:
- `computeFingerprint("anthropic/claude-sonnet-4")` returns correct capSig / tier / ctxBucket
- `buildModelGroups(["anthropic/claude-sonnet-4", "openai/gpt-4o"])` groups correctly
- `pickEquivalentFallback` returns same-group peer when available
- `filterModelsByRole` filters correctly and fails open

## Verify: Integration — Combo Fallback

### Scenario 1: Same-group fallback

1. Configure a combo with members:
   - `anthropic/claude-sonnet-4` (primary)
   - `anthropic/claude-sonnet-4-20250514` (peer, same capSig + tier + ctxBucket)
   - `openai/gpt-4o` (different group)

2. Simulate: disable or rate-limit the first model's API key.

3. Trigger:
```bash
curl -s http://localhost:20128/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"my-combo","messages":[{"role":"user","content":"Hello"}]}'
```

4. Check trace:
```bash
# In combo trace / logs, verify:
#   fallback: {from: "anthropic/claude-sonnet-4", to: "anthropic/claude-sonnet-4-20250514", reason: "same-group"}
```

Expected: second member (same-group peer) is chosen before the third (different group).

### Scenario 2: Tier degradation

1. Configure a combo with:
   - `anthropic/claude-sonnet-4` (premium tier)
   - `anthropic/claude-haiku-3` (mid tier, same capSig, same ctxBucket)

2. Disable sonnet-4 key.

3. Trigger the same request.

4. Check trace: `reason: "degrade:tier (premium->mid)"`.

Expected: haiku-3 is chosen (degraded but compatible), request succeeds.

### Scenario 3: No equivalent peer

1. Configure a combo with:
   - `anthropic/claude-sonnet-4` (premium, V+R+T+P, 200k-800k)
   - `openai/gpt-4o-mini` (cheap, T only, <128k)

2. Disable sonnet-4.

3. Trigger the request.

4. Check trace: `reason: "no-equivalent-peer"`.

Expected: gpt-4o-mini is NOT chosen by group logic (incompatible caps + tier). Original order fallback applies (gpt-4o-mini tried last, may fail if caps are hard requirement).

### Scenario 4: Role filtering — planning

1. Configure a smart pool with:
   - `anthropic/claude-sonnet-4` (reasoning, 200k context)
   - `openai/gpt-4o-mini` (tools, 128k context)
   - `google/gemini-1.5-pro` (reasoning, 800k+ context)

2. Route a `plan-execute` task.

3. Check that planner phase uses only `reasoning=true` models with context ≥ 160k:
   - `claude-sonnet-4` ✓ (200k)
   - `gemini-1.5-pro` ✓ (800k+)
   - `gpt-4o-mini` ✗ (excluded from planning role)

## Verify: No Regression

```bash
# Run existing combo tests
npx node --test tests/unit/combo-*.test.js
```

Expected: all 296 existing tests pass (no behavioral change for single-member combos).

## Verify: Performance

```bash
# Measure fingerprint computation
node -e "
const { computeFingerprint } = require('../../src/lib/modelGroups.js');
const t0 = performance.now();
for (let i = 0; i < 1000; i++) computeFingerprint('anthropic/claude-sonnet-4');
console.log('p50:', performance.now() - t0, 'ms / 1000 calls');
"
```

Expected: < 1ms per call (SC-004: <20ms p95 for full group resolution with 20 models).
