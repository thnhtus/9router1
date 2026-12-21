# Research: Model Grouping Resilience

All research resolved internally; no external sources needed.

## R1: `getCapabilitiesForModel` failure mode

**Decision**: Call it unconditionally; it never throws (returns default caps on unknown provider/model).

**Rationale**: Confirmed in source — `open-sse/providers/capabilities.js` wraps all lookups in try/catch and returns `{...DEFAULT_CAPS}` on failure. No I/O. Safe per-request.

**Alternatives considered**:
- Pre-compute once on startup: rejected — combo membership is mutable; a new model added to a combo would have no fingerprint.

---

## R2: `costTier` + `matchCatalog` on missing LLM Stats catalog

**Decision**: `accuracyTier` = `"unknown"` when `matchCatalog` returns null. The model still gets a valid groupKey with `::unknown::` in the tier slot.

**Rationale**: Spec SC-003 (missing catalog never blocks routing). Two models both tier `unknown` with same capSig + ctxBucket still form a group (they're "equally unknown" — safe to substitute).

**Alternatives considered**:
- Skip grouping entirely when catalog missing: rejected — would disable the feature for any user without LLM Stats data.
- Default to `"mid"` tier: rejected — arbitrary; `"unknown"` is more honest and still usable for grouping.

---

## R3: Context bucket boundaries

**Decision**: Fixed 4 buckets: `<128k`, `128k-200k`, `200k-800k`, `800k+`.

**Rationale**:
- 128k = default Claude 3 / GPT-4o standard context (majority of models).
- 200k = Claude 3.5 Sonnet/4, Gemini 1.5 Pro/Flash, GPT-4o (frontier standard).
- 800k+ = Gemini 2.0 Pro, GPT-5, o1/o3 extended (long-context tier).
- FR-004 specifies fixed buckets (no dynamic per-model calculation).
- 4 buckets × ~8 capSig variants × 5 tiers = ~160 theoretical groups; in practice <30 groups for any user's ~20 models.

**Alternatives considered**:
- 2 buckets (`<128k` / `≥128k`): too coarse — a 128k model and a 1M model are not interchangeable for long-context workloads.
- Per-model exact context: too fine — creates one group per model (no fallback value).

---

## R4: Which capabilities go into capSig

**Decision**: capSig = `V:R:T:P:A:Vi:S:Io:Ao` (boolean presence) + `Th:` (thinkingFormat + lock flag).

**Rationale**:
- Hard capabilities (vision, pdf, audioInput, videoInput): MUST match for fallback (data loss risk).
- Soft capabilities (search, imageOutput, audioOutput): included in signature for grouping but allow degradation (FR-006).
- `thinkingFormat`: critical — Anthropic-style thinking blocks ≠ OpenAI-style reasoning; a model with `thinkingFormat: "anthropic"` cannot substitute for one with `"openai"` without breaking the translator chain.
- `thinkingLock`: a locked model (can't disable thinking) is NOT equivalent to one where thinking can be toggled off — the prompt structure differs.
- `contextWindow` and `maxOutput`: NOT in capSig (they're in ctxBucket and tier respectively).

---

## R5: Role definitions

**Decision**:
| Role | Requirement |
|------|-------------|
| `planning` | `reasoning=true` AND `contextWindow ≥ minPlanningContext` (default 160000) |
| `execute` | `tools=true` OR `contextWindow ≥ 32000` |
| `tool-calling` | `tools=true` |
| `vision` | `vision=true` |

**Rationale**:
- FR-008: planning needs reasoning + large context (task spec + full history + output budget).
- 160k threshold: 128k is tight for multi-step planning (history + subtask descriptions + reasoning trace); 160k = "enough headroom".
- `execute` is intentionally broad: any general-purpose model can execute a subtask; the tool-calling requirement is separate.
- `tool-calling` is a strict subset — used when the task output MUST be structured tool calls (not just text).

**Alternatives considered**:
- `execute` = `tools=true` only: rejected — some tasks are pure text execution (write a doc, generate a report) that don't need tools.
- `planning` = `contextWindow ≥ 200k` only: rejected — a model with 200k context but no reasoning capability is a weak planner (needs to plan multi-step work).

---

## R6: Integration with existing fairness/bench ordering

**Decision**: Group-based selection operates on the *already-ordered* model list (post `benchOrdered` + `fairnessOrdered`). The `exclude` set filters out already-tried models.

**Rationale**:
- Health ordering (bench windows, fail streaks) is orthogonal to capability compatibility.
- A benched model that IS a capability-equivalent peer should NOT be preferred over a healthy non-peer.
- Current flow: `rotatedModels` (bench + fairness ordered) → loop tries each → on failure, mark + continue. Group selection inserts BETWEEN the "try" and "continue" decision.

---

## R7: Performance budget (<20ms p95)

**Decision**: Per-request computation is O(N) where N = combo member count (≤20). Each fingerprint: `getCapabilitiesForModel` (sync, ~0.1ms) + `matchCatalog` (sync, ~0.3ms) + `costTier` (~0.1ms). Total: ~0.5ms × 20 = 10ms worst case.

**Rationale**:
- `getCapabilitiesForModel` is a pure lookup (provider → model → cached caps object). No I/O.
- `readCatalog()` returns a module-level cached object (loaded once on first call, reused thereafter).
- `matchCatalog` iterates the catalog array (≤500 entries) with string comparison. ~0.3ms for 500 entries.
- 20ms budget is achievable with 2× margin at N=20.

**Alternatives considered**:
- Pre-compute all fingerprints on combo change: rejected — complexity for minimal gain (N is small).
- Async parallel fingerprinting: overkill — sync calls, no I/O bottleneck.
