# Phase 0 Research: Per-Member Thinking Configuration in Combo

**Feature**: 047-combo-thinking-config · **Date**: 2026-12-29 · **Input**: plan.md Technical Context

All NEEDS CLARIFICATION items from plan.md are resolved below. No unresolved unknowns remain.

---

## D1 — Storage shape: sibling `thinking` map vs mutating `models`

**Unknown**: How to store a per-member thinking level in the combo row.

**Decision**: Add a single nullable `thinking TEXT` column on `combos`, holding JSON `{ <memberModelString>: <level|null> }`. `models` stays `string[]`.

**Rationale**:
- `models` is a `string[]` referenced by ~30 call sites (`comboHealth`, `comboTracesRepo`, `comboTraces`, `combo.js` routing/bench/fairness/drop, API routes, dashboard). Mutating it to `{model, thinking}[]` would require touching every reader and risk subtle regressions.
- A sibling `thinking` map keyed by member model string is additive, null-safe, and preserves backward compatibility (FR-006): missing column / NULL value = "inherit request-level".
- `getComboModels()` still returns `string[]`; a new `thinkingMapForModel(models, thinking)` (T009, `src/lib/db/repos/comboThinking.js`) returns the filtered per-member level map.

**Alternatives considered**:
- Mutate `models` to `{model, thinking}[]` — rejected: large diff, breaks ~30 readers.
- Per-member array parallel to `models` (`thinkingLevels[i]` aligned by index) — rejected: positional alignment breaks when a member is removed/reordered; model-string key is stable across reordering.

**Evidence**:
- `src/lib/db/repos/combosRepo.js:41` `resolveComboModels` reads `models` array.
- `src/lib/db/repos/combosRepo.js:275` `comboHealth` uses `combo.models.length` for per-model cooldown (positional, by index) — a sibling map avoids changing this.
- `tests/unit/combo-credit-fallback.test.js` constructs `combo` objects with `models` string arrays and asserts `combo.models.length === 2` after credit-fallback — so `models` must remain a plain string array.

---

## D2 — Injection point: where per-member thinking is applied

**Unknown**: Where in the combo flow to apply the per-member override.

**Decision**: Inject in `handleComboChat` (`open-sse/services/combo.js`), in the member dispatch loop, before `provider.complete()`. Each member's `body` is cloned and `applyThinking()` is called with the member's own `thinking` level.

**Rationale**:
- `handleComboChat` is the single dispatch loop shared by auto-rotation and orchestrate (plan-execute delegates here). All members are dispatched through it.
- `applyThinking()` is already called in `open-sse/translator/index.js:138` (and `chatCore.js:285` for codex passthrough) — reusing it (via per-member body intent) keeps format fidelity (Principle II).
- All four combo entry points (`handleComboChat`, `handleFusionChat`, `handleOrchestrateChat`, `handlePlanExecuteChat`) resolve each dispatched member's level from the same per-member map via `getComboByName(comboName)` + `thinkingMapForModel(combo.models, combo.thinking)`.

**Alternatives considered**:
- Apply in `chat.js` before `handleComboChat` — rejected: `chat.js` only knows request-level thinking, not per-member; per-member resolution belongs in `handleComboChat` via `getComboByName(comboName)` + `thinkingMapForModel(combo.models, combo.thinking)`.

**Evidence**:
- `open-sse/services/combo.js` `handleComboChat`: loops members, picks `member.provider` + `member.model`, clones `body` per member (`bodyForModel`), then `provider.complete(bodyForModel, { signal, options, comboModel })`.
- `open-sse/translator/concerns/thinkingUnified.js:47` `applyThinking(input, provider, model, level)` normalizes level and rewrites body in provider format.
- `open-sse/translator/concerns/thinkingUnified.js:24` `getThinkingLevels(provider, model)` returns `null` for unsupported (used to detect non-thinking members).

---

## D3 — Thinking-value vocabulary

**Unknown**: Which values are valid for per-member thinking.

**Decision**: Per-member level is one of the levels from `getThinkingLevels(provider, model)`, or `null` / `"auto"` (both meaning "inherit request-level").

**Rationale**:
- Reuses the existing vocabulary so `applyThinking()` works unchanged and format fidelity holds.
- `auto`/`null` collapse to "no override" (FR-001/FR-004); the UI can show them as the "Inherit" option.

**Alternatives considered**:
- A separate enum — rejected: diverges from `getThinkingLevels(provider, model)` and would need its own normalization.

**Evidence**:
- `thinkingUnified.js:24` `getThinkingLevels(provider, model)` returns `null` for non-thinking models, else the level array (provider-native order).
- `tests/unit/thinking-unified.test.js` documents the exact per-provider shape.

---

## D4 — Override precedence (request-level disabled + per-member level)

**Unknown**: When request-level `enable_thinking: false` / `reasoning_effort: "none"` but a member has `thinking: "high"`, which wins?

**Decision**: Per-member config with a specific level always wins. `auto`/`null` (inheriting) members respect the request-level state.

**Rationale**:
- The user explicitly chose a per-member level; that is a deliberate opt-in that should not be silently discarded by a request-level default (matches Q1 recommendation).
- Inheriting members (`auto`/`null`) have no explicit choice, so they follow the request-level state (matches Q2 recommendation).

**Alternatives considered**:
- Request-level disable wins — rejected: silently discards explicit per-member choice (Q1 option B), which is surprising.

**Evidence**:
- Spec Q1/Q2 resolved 2026-12-29.

---

## D5 — Unsupported-member handling (non-thinking models in the combo)

**Unknown**: What happens when a combo member's model does not support thinking but has `thinking: "high"`.

**Decision**: `getThinkingLevels(provider, model)` returns `null` → the member's `thinking` field is stripped from its request body (no provider 4xx risk), a debug log is emitted, no cooldown/bench penalty, member is not dropped.

**Rationale**:
- `applyThinking()` for a non-thinking level is a no-op or strips the field; forcing a thinking field on a non-reasoning model risks a 4xx (Principle III fail-open).
- No penalty: the user configured the combo; a single non-thinking member should not degrade the whole chain.

**Alternatives considered**:
- Cooldown/drop the non-thinking member — rejected: over-punitive; the request itself is not at fault.

**Evidence**:
- `thinkingUnified.js:24` `getThinkingLevels(provider, model)` null-check.
- Spec US2 + FR-005 + EC-001.

---

## D6 — Cache-key invalidation

**Unknown**: How to include per-member thinking config in the response-cache key.

**Decision**: Compute `MD5(JSON.stringify(thinkingMapSorted))` where `thinkingMapSorted` is the per-member thinking map with keys sorted. This hash is included in the cache-key builder. Changing any per-member level changes the hash → cache miss → fresh fetch.

**Rationale**:
- A raw JSON.stringify of an unsorted object is order-sensitive (two semantically identical maps could differ by key order). Sorting keys makes the hash stable (FR-007).
- MD5 is used elsewhere in the codebase for cache keys (existing pattern).

**Alternatives considered**:
- Include the raw JSON in the key — rejected: unsorted → flaky cache; MD5 over sorted keys is deterministic.

**Evidence**:
- `open-sse/services/combo.js` cache-key builder (existing, for combo responses).
- Spec FR-007 + Q3 resolved 2026-12-29 (MD5, JSON.stringify, per-member keyed by model string).

---

## D7 — Fusion orchestrator path

**Unknown**: The fusion orchestrator does not call `handleComboChat` per-member; how does it honor per-member thinking?

**Decision**: All combo entry points in `open-sse/services/combo.js` — `handleComboChat`, `handleFusionChat`, `handleOrchestrateChat`, `handlePlanExecuteChat` — resolve each dispatched member's level from the same `thinkingMapForModel(combo.models, combo.thinking)` map (via `getComboByName(comboName)`) and apply it per dispatch through the shared per-member thinking wrapper.

**Rationale**:
- One shared per-member resolution wrapper reused by all four entry points preserves format fidelity and avoids a fusion-only code path that silently drops per-member config.

**Alternatives considered**:
- Leave fusion untouched — rejected: would make per-member config apply only to rotation, not fusion, which is inconsistent with US1.

**Evidence**:
- `open-sse/services/combo.js` fusion orchestrator (separate loop from `handleComboChat`).

---

## Consolidated open items

None. All D1–D7 are decided. `/speckit.plan` Phase 0 is complete; `/speckit.tasks` may run without clarification.