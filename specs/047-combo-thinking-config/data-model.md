# Phase 1 Data Model: Per-Member Thinking Configuration in Combo

**Feature**: 047-combo-thinking-config · **Date**: 2026-12-29 · **Input**: research.md (D1–D7)

## Entities

### Combo (existing, extended)

| Field | Type | Null? | Description |
|-------|------|-------|-------------|
| `id` | TEXT PK | not null | UUID |
| `name` | TEXT UNIQUE | not null | Combo display name |
| `kind` | TEXT | nullable | "auto" / "fallback" / "round-robin" / "smart" |
| `models` | TEXT (JSON array of strings) | not null | Member model strings (unchanged shape) |
| `thinking` | TEXT (JSON object) | nullable | **NEW**: `{ <memberModelString>: <level|null> }` map. NULL = no per-member config (all inherit request-level). |
| `createdAt` | TEXT ISO | not null | |
| `updatedAt` | TEXT ISO | not null | |

**Invariant**: `thinking` is a JSON object keyed by member model string (exactly the strings present in `models`), or `null`. Unknown keys are ignored (fail-open). Values are one of the levels returned by `getThinkingLevels(provider, model)` for that member, or `"auto"` / `null` (both meaning "inherit request-level").

### ComboMember (logical, not a separate table)

A `ComboMember` is a string entry in `combo.models`. The `thinking` map is keyed by that string:

```ts
type ComboMember = string; // e.g. "openai/gpt-5"
type ThinkingMap  = { [memberModel: string]: ThinkingLevel | null };
type ThinkingLevel = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "auto";
```

### ThinkingResolution (request-time, in-memory)

```ts
interface ThinkingResolution {
  memberModel: string;
  perMemberLevel: ThinkingLevel | null; // from combo.thinking[memberModel]
  requestLevel: ThinkingLevel | null;   // from request body (reasoning_effort / thinking / enable_thinking)
  effectiveLevel: ThinkingLevel | null; // perMember ?? requestLevel
  supportedLevels: ThinkingLevel[] | null; // getThinkingLevels(provider, model)
  thinkingApplied: boolean; // whether applyThinking will mutate the body
  reason: "per-member" | "request-level" | "unsupported-member" | "disabled";
}
```

## Migration 018

`src/lib/db/migrations/018-combo-thinking-config.js`:

```js
const migration = {
  version: 18,
  name: "combo-thinking-config",
  up(db) {
    const cols = db.all("PRAGMA table_info(combos)");
    const names = new Set(cols.map((c) => c?.name));
    if (!names.has("thinking")) {
      try { db.exec("ALTER TABLE combos ADD COLUMN thinking TEXT"); } catch { /* schema sync covers fresh DBs */ }
    }
  },
};
export default migration;
```

Registered in `src/lib/db/migrations/index.js` (append + sort).

Schema change in `src/lib/db/schema.js`:

```js
combos: {
  columns: {
    ...
    models: "TEXT NOT NULL",
    thinking: "TEXT",
    createdAt: "TEXT NOT NULL",
    ...
  },
}
```

## Repo changes (`src/lib/db/repos/combosRepo.js`)

- `rowToCombo(row)`: add `thinking: parseJson(row.thinking, null)`.
- `createCombo(data)`: accept `data.thinking`; serialize with `stringifyJson` if present; insert into `thinking` column.
- `updateCombo(id, data)`: accept `data.thinking`; serialize and update.

## Validation rules

1. `thinking` must be a JSON object or `null`.
2. Keys must be strings (member model strings). Unknown keys are ignored (fail-open).
3. Values must be one of the levels returned by `getThinkingLevels(provider, model)` for that member, or `"auto"` / `null`. Invalid values are ignored (fail-open).
4. When `thinking` is `null` or absent, all members inherit request-level thinking (backward compat).
5. When `thinking` is `{}`, same as `null`.

## State transitions

- **Member added to combo**: no entry in `thinking` map (defaults to "inherit").
- **Member removed from combo**: its entry in `thinking` is removed (orphan cleanup).
- **Member model string changes**: old entry is removed, new entry defaults to "inherit".
- **Combo deleted**: `thinking` map is deleted with the combo (cascade via row delete).

## Edge cases (from spec EC-001..EC-006)

- **EC-001 Nested combo**: outer combo's `thinking` map applies only to its direct members; nested combo's own `thinking` map applies to its members. No propagation.
- **EC-002 Model string with suffix**: `provider/model(high)` — per-member `thinking` config overrides the suffix; suffix is ignored when config is present.
- **EC-003 Request-level disabled**: per-member specific levels still apply; `auto`/`null` members respect request-level disabled state.
- **EC-004 Single member**: follows FR-002 precedence — a specific per-member `thinking` level wins over request-level `reasoning_effort` / `enable_thinking` (even when request-level disabled); `null`/`"auto"` inherits request-level.
- **EC-005 Empty thinking config**: no per-member config applied; falls back to request-level.
- **EC-006 Failover**: per-member config is applied per attempt; rotated member uses its own config.

## Cache key integration

The response-cache key (built in `open-sse/handlers/chatCore.js` L535 `buildResponseCacheKey` → `open-sse/services/responseCache.js` L303 `buildKeyEnvelope`; see T026) must include the per-member thinking hash:

```
thinkingHash = crypto.createHash('md5').update(JSON.stringify(Object.keys(thinking).sort().map(k => ({[k]: thinking[k]})))).digest('hex')
```

When `thinking` is null/empty, use the marker `thinking_inherit` instead of the hash.

## API contract (POST/PUT combo)

```json
{
  "name": "my-combo",
  "models": ["openai/gpt-5", "anthropic/claude-sonnet-4.5"],
  "thinking": {
    "openai/gpt-5": "high",
    "anthropic/claude-sonnet-4.5": "medium"
  }
}
```

`thinking` is optional. If omitted, defaults to `null`. If present, must be a JSON object keyed by member model strings.

## UI contract

- Combo editor: `src/app/(dashboard)/dashboard/combos/page.js` (local `ComboFormModal` + `ModelItem`); the shared `src/shared/components/ComboFormModal.js` is out of scope for this feature:
  - Each member row has a thinking dropdown.
  - Options: `Auto` (default) + valid levels from `getThinkingLevels(provider, model)`.
  - `Auto` maps to `null` in the `thinking` map (key removed).
  - Members with `reasoning: false` (or `getThinkingLevels(provider, model)` returns null) show a disabled `—` (not supported).
  - Saved selection persists via the combo API.
  - UI shows warning when request-level thinking is disabled but per-member configs are present.

## Engine contract (`open-sse/services/combo.js`)

`handleComboChat` resolves the combo row via `getComboByName(comboName)` (already imported from `src/lib/db/repos/combosRepo.js`; fail-open if absent) and derives the per-member map with `thinkingMapForModel(combo.models, combo.thinking)` (T009). When dispatching to each member:

1. Look up the member's level from that map (or `null` if absent).
2. If `null`/`"auto"`: do not inject per-member thinking; let request-level apply.
3. If a specific level: clone the member body, set `reasoning_effort = level` and clear conflicting request-level thinking fields (T013), so `captureThinking()`→`applyThinking()` formats it for the target provider (overriding request-level).
4. If `getThinkingLevels(provider, model)` returns `null` (member doesn't support thinking): strip thinking fields, log debug, no penalty.
5. The per-member thinking config is applied **per attempt**: each rotated member resolves and uses its own entry from the map (never the failed member's config; config is not reset/cleared on failover — FR-008).

Member thinking is resolved in `open-sse/services/combo.js` via `thinkingMapForModel(combo.models, combo.thinking)` from `src/lib/db/repos/comboThinking.js` (T009); that helper exposes `parseComboThinking(raw)` for JSON validation and `thinkingMapForModel(models, thinking)` to filter to active members. Per-member level validation/formatting stays with `getThinkingLevels(provider, model)`/`applyThinking()` in `open-sse/translator/concerns/thinkingUnified.js`. No separate `resolveComboMemberThinking()` helper is created.

## Test strategy

- `tests/unit/combo-thinking-parse.test.js`: helper parsing/validation (T010).
- `tests/unit/combo-thinking-injection.test.js`: per-member injection + override precedence (T012).
- `tests/unit/combo-thinking-unsupported.test.js`: unsupported-member stripping, no penalty (T017).
- `tests/unit/combo-thinking-ui.test.js` + `combo-thinking-picker.test.js`: dropdown options, round-trip, disabled state (T020/T021).
- `tests/unit/combo-thinking-cache.test.js`: cache-key hash + inherit marker (T027).
- Existing combo tests must continue to pass (backward compat — string[] models).
- Regression gate: `node tests/__baseline__/verify-no-regression.mjs`.