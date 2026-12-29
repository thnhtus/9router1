# Contract: Per-Member Thinking Configuration in Combo

**Feature**: 047-combo-thinking-config · **Date**: 2026-12-29

This contract defines the externally observable behavior of the per-member thinking
configuration feature: the combo API surface, runtime request injection, cache-key
behavior, and UI. Implementations and tests must satisfy every clause.

---

## C1 — Combo API contract (`/api/combos`, `/api/combos/[id]`)

### C1.1 POST `/api/combos`

Request body accepts an optional `thinking` field:

```json
{
  "name": "my-combo",
  "models": ["openai/gpt-5", "anthropic/claude-sonnet-4.5"],
  "kind": null,
  "thinking": { "openai/gpt-5": "high", "anthropic/claude-sonnet-4.5": null }
}
```

- `thinking` omitted or `null` → combo persists with `thinking = null` (all members inherit request-level).
- `thinking` object → persisted exactly (JSON-serialized); keys are member model strings.
- Invalid shape (non-object) → server treats as `null` (fail-open) or returns 400 — implementation choice, but must not crash.
- GET `/api/combos` returns the combo including its `thinking` field.

### C1.2 PUT `/api/combos/[id]`

- Accepts the same `thinking` field; updates preserve existing `thinking` when not supplied (no reset on unrelated edits).
- Setting a member's level to `null` (or removing a key) removes the override for that member.

### C1.3 Backward compatibility

- Existing combos (no `thinking` column value / NULL) load with `thinking = null`. Every per-member resolution falls back to request-level behavior; upstream requests for such combos are byte-identical to pre-feature behavior.

---

## C2 — Runtime contract: per-member thinking injection (`handleComboChat`)

Given the combo's `thinking` map `{ "<memberModelString>": <level|null> }` resolved via `getComboByName(comboName)` + `thinkingMapForModel(combo.models, combo.thinking)`:

1. For each member dispatched in the combo loop, resolve its `thinking` level:
   - member entry is a specific level (e.g. `"high"`) → **override** request-level thinking.
   - member entry is `null` / `"auto"` / absent → **inherit** request-level thinking (existing behavior, unchanged).
2. Injection uses the existing `applyThinking()` path (provider-native format arrives through the translator). No new format rewrite.
3. **Precedence**: per-member specific level wins even when the request sets `enable_thinking: false` / `reasoning_effort: "none"`. `auto`/`null` members respect the request-level disabled state.
4. **Unsupported member**: if `getThinkingLevels(provider, model)` returns `null`, or the member's capabilities report `reasoning: false`, the thinking config is ignored (no thinking fields injected), a debug log `Member {model} has no thinking support; thinking stripped` is emitted, and the request succeeds with no health/bench/cooldown penalty.
5. **Per-attempt**: failover attempts apply the selected member's own config (the rotated member uses its own entry, not the failed member's).
6. **Routing invariance**: per-member thinking config does not change ordering, fairness, bench, drop, or capability reordering decisions.

---

## C3 — Cache-key contract

- The combo request cache key includes a hash of the per-member thinking map.
- Hash = `MD5(JSON.stringify(sortedEntries))` where `sortedEntries` maps each member model string to its level, keys sorted lexicographically.
- `thinking = null` / empty → the key uses marker `thinking_inherit` (no hash).
- Changing any member's thinking level changes the hash and therefore the cache key (old entry no longer matches; response is recomputed).

---

## C4 — UI contract (combo editor)

- Each member row in the combo editor has a thinking-level control (dropdown).
- Options: `Auto` (default) plus the member's valid levels from `getThinkingLevels(provider, model)`.
- Selecting a level persists that level in the combo's `thinking` map; selecting `Auto` removes the member's key.
- A member that does not support reasoning shows a disabled control displaying `—`.
- The member's display shows the configured level (e.g. `gpt-5 (high)`); `Auto` shows no suffix.
- Saved config survives reload and is returned by the combo API.
- If the request-level thinking is disabled but per-member configs are present, the UI shows the warning: `Request-level thinking disabled; per-member configs still apply`.

---

## C5 — Existing vocabulary / fail-open invariants

- Valid per-member levels are exactly those returned by `getThinkingLevels(provider, model)` (reuse existing machinery; no new levels).
- Any error resolving thinking config, capabilities, or the map is swallowed (fail-open): the request proceeds with request-level behavior unchanged.
- No new dependency; no hand-editing of the generated provider registry.