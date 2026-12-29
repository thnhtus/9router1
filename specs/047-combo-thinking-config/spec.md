# Specification: Per-Member Thinking Configuration in Combo Auto

**Feature**: `config thinking per model trong combo` — Allow configuring thinking level per member in a `combo.models` array, with per-member override that can override request-level `reasoning_effort`/`thinking`, and graceful handling when a member model does not support thinking.

**SPEC FILE**: `specs/047-combo-thinking-config/spec.md`

---

## 1. Overview & Context

The `combo auto` system combines multiple provider/model members to route requests. Currently, thinking/configuration is applied at the request level (`reasoning_effort`, `thinking` settings). This specification adds the ability to configure thinking level per member in `combo.models`, enabling fine-grained control over which members use thinking and at what level.

### Core Problem

- Request-level `reasoning_effort` applies uniformly to all members → some members may not support thinking, causing errors or degraded experience
- No way to have one member use "high" thinking while another uses "none" or "low"
- When a member model doesn't support thinking, the system either errors out or silently falls back without explicit user control

### Business Value

- Users can optimize cost/quality tradeoff per member (e.g., cheap member = no thinking, premium member = high thinking)
- Better routing decisions: send complex queries to members that support deep thinking
- Improved user experience: explicit control instead of silent fallbacks

---

## Clarifications

### Session 2026-12-29

- Q: If request-level `enable_thinking: false` but a member has `thinking: "high"`, should the per-member level still apply? → A: Yes, per-member always wins (user explicitly chose); system applies thinking for that member regardless of request-level disable.
- Q: Should there be a difference between member having `thinking: "auto"` vs `thinking: null` in the config? → A: Keep as-is, both map to request-level; UI distinguishes by showing "Inherit" vs "Auto" labels.
- Q: What hash function and fields are included in the thinking config hash for cache invalidation? → A: MD5 of JSON.stringify of per-member thinking values (keyed by member model string).

## 1.1 Out of Scope (Explicit Exclusions)

- **Global per-model thinking setting** (across all combos): out of scope; operators tune per combo only
- **New thinking levels or wire formats**: no new vocabulary; reuse existing `parseSuffix` / `applyThinking` machinery
- **Backend capability discovery**: no new capability detection; reuse `getCapabilitiesForModel` / `getThinkingLevels`
- **Data migration**: existing combos without thinking config load unchanged (treated as inherit)
- **Provider-level thinking settings (`providerThinking`)**: unchanged; this spec adds per-member override on top, doesn't modify provider-level config
- **Cost accounting changes**: per-member thinking does not alter cost calculation; costs still based on actual tokens used
- **Multi-tenant scoping of per-combo thinking (US-007)**: combos are a local/single-tenant store; per-tenant namespacing/isolation and boot warnings are out of scope

## 2. Functional Requirements

### FR-001: Per-Member Thinking Level Configuration
- The combo config must support a `thinking` field per member in `combo.models` array
- Each member's `thinking` field can be: `null` (inherit), `"auto"` (request default), or a specific level string from the model's valid levels
- Configuration format per member:
  ```json
  {
    "model": "gpt-5",
    "thinking": "high" | "medium" | "low" | "minimal" | "auto" | null
  }
  ```

### FR-002: Precedence Hierarchy
- Per-member `thinking` level **overrides** request-level `reasoning_effort` / `thinking` setting
- If member has `thinking: null` → use request-level setting
- If member has `thinking: "auto"` → use request-level setting (explicit passthrough)
- If member has a specific level (e.g., `"high"`) → use that level, ignoring request-level

### FR-003: Member Model Without Thinking Support
- When a member's model does not support thinking (`getThinkingLevels(provider, model)` returns `null` or empty valid levels):
  - The system must **strip** thinking-related fields from the request for that member (no thinking fields sent; the member's slot does NOT fall back to request-level thinking)
  - No error/4xx response → graceful degradation
  - Log debug message: `"Member {model} has no thinking support; thinking stripped"`

### FR-004: UI Picker for Member Thinking
- UI must provide a per-member thinking level selector (dropdown) in the combo configuration panel
- Dropdown options derived from `getThinkingLevels(provider, model)` for each member
- `Auto` option in UI = maps to `null`/`inherit` in config (uses request-level setting)
- Members with `reasoning: false` / no thinking support → dropdown disabled, shows `"—"` (not supported)
- Member label shows a `(level)` suffix (e.g. `gpt-5 (high)`) when a specific level is configured; `Auto`/inherited shows no suffix
- Round-trip: saved config persists across reloads

### FR-005: Request Construction with Per-Member Thinking
- When building the request for combo, for each member selected for dispatch the gateway MUST resolve the effective thinking intent per FR-002 (precedence) and apply it through the existing provider-native thinking translation path (no new wire format):
  1. Specific per-member level → use it as the member's thinking intent (even when request-level disables thinking — FR-002, EC-003)
  2. `null` / `"auto"` → inherit the request-level thinking intent unchanged
  3. Unsupported member (`getThinkingLevels(provider, model)` returns null) → no thinking fields sent; FR-003 canonical log
- The final per-member request contains thinking only for members that support thinking.

### FR-006: Combo-Level Fallback
- If **no member** has a per-member thinking level configured → entire combo falls back to request-level `reasoning_effort`/`thinking` setting (existing behavior preserved)
- If **all members** have `thinking: null` → same as above, request-level applies to all

### FR-007: Cache Key Shape-Awareness
- Combo request cache keys must include per-member thinking configuration hash
- If thinking config changes → cache invalidated (new key)
- Cache key thinking hash = MD5 of JSON.stringify of per-member thinking values (keyed by member model string)
- If thinking config is `null`/inheriting → cache key includes marker `thinking_inherit` (no per-member override)

### FR-008: Failover / Attempt Tracking (044 integration)
- When combo failover occurs (044 stream-failover-normalization), the new member inheriting the slot preserves its own `thinking` config
- If failover switches to a member without thinking support → system strips thinking for that attempt, logs the FR-003 canonical debug message
- Config is **not** reset on failover; each member retains its own setting

### FR-009: Observability of Applied Per-Member Thinking
- For each member dispatched in a combo turn, the gateway MUST record the effective thinking decision (per-member level applied, inherited from request-level, or stripped as unsupported) in the existing combo trace / request-details evidence, with no secrets or user PII.

### FR-010: Nested Combo Isolation
- A combo member that is itself a nested combo keeps its own per-member `thinking` config; the outer combo's per-member config MUST NOT propagate into the nested combo's individual members (EC-001). The nested seat may inherit the outer slot's thinking as request-level intent only.

---

## 3. User Stories

### US-001: Cost-Optimized Thinking (Priority: P1)
> As a user, I want the first combo member to use no thinking (cheap) and the second member to use high thinking (quality), so I get balanced cost vs quality.

**Acceptance**: 
- Member 1 config: `{"model": "gpt-4o-mini", "thinking": null}`
- Member 2 config: `{"model": "gpt-5", "thinking": "high"}`
- Request routes to both; member 1 omits thinking, member 2 includes `thinking: high`
- No errors when member 1's model doesn't support thinking

### US-002: Per-Member Thinking Override (Priority: P1)
> As a user, I want to force a specific member to use "medium" thinking regardless of the request-level setting, so that member always reasons at that level.

**Acceptance**:
- Request-level `reasoning_effort: low`
- Member config: `{"model": "gpt-5", "thinking": "medium"}`
- Result: member uses `thinking: medium` (overrides request-level low)
- Other members without config use request-level low

### US-003: Graceful Degradation (Priority: P2)
> As a user, I want the system to gracefully handle members that don't support thinking, so I don't get errors when adding new members to a combo.

**Acceptance**:
- Add a member with model that has `reasoning: false`
- System logs debug message, strips thinking for that member
- Request still succeeds; other members' thinking remains intact

### US-004: UI Configuration (Priority: P3)
> As a user, I want a dropdown per member to select thinking level, so I can configure thinking without editing JSON manually.

**Acceptance**:
- UI shows dropdown next to each member in combo config
- Options: `Auto` + valid levels from `getThinkingLevels(provider, model)` for that model
- `Auto` is pre-selected when member has no explicit config
- Disabled grayed-out option shows `"—"` for non-reasoning models
- Saved selection persists and is used on next request

---

## 4. Success Criteria (Measurable Outcomes)

| ID | Criterion | Target | Verification |
|----|-----------|--------|--------------|
| SC-001 | Per-member thinking config is stored and persisted | Config JSON survives reload | Load combo config, modify member thinking, reload → config retained |
| SC-002 | Per-member override works vs request-level | Member `thinking: "high"` overrides request `reasoning_effort: low` | Test with two members, verify per-member level takes precedence |
| SC-003 | Graceful handling of non-thinking models | Member without thinking support → no error, thinking stripped | Add unsupported model, verify debug log, verify request succeeds |
| SC-004 | UI picker shows correct options | Dropdown options match `getThinkingLevels(provider, model)` for each model | Inspect UI, verify options correspond to model's valid levels |
| SC-005 | Cache key includes thinking config hash | Changing member thinking → new cache key generated | Modify thinking config, verify cache invalidated / new key used |
| SC-006 | Applied per-member thinking decision is observable | Each member attempt records applied/inherited/stripped decision in combo trace/requestDetails, no PII | Inspect trace/requestDetails after a combo turn; assert per-member decision recorded |
| SC-007 | Nested combo keeps its own per-member config | Outer per-member config not projected onto nested combo's members | Nested combo test: inner member uses inner config; outer slot intent applies only at nested seat |

---

## 5. User Stories (Expanded)

### US-005: Nested Combo Preservation (Priority: P2)
> As a user, I want nested combo configs to preserve their per-member thinking settings, so I don't lose configuration when combining combos.

**Acceptance**: 
- Two combos each have per-member thinking configs
- Combining them (via 044 mechanism) preserves each member's thinking setting
- No config is dropped or reset during combination

### US-006: Model Discovery Integration (Priority: P3)
> As a user, I want the UI to show only valid thinking levels for the currently-selected model, so I don't pick an invalid level.

**Acceptance**:
- When user selects a model for a combo member, the thinking dropdown automatically updates to show only that model's valid levels
- If model changes, dropdown refreshes; previously selected level preserved if still valid, otherwise defaults to `Auto`

---

## 6. Edge Cases & Failure Handling

### EC-001: Nested Combo Without Config
- A combo member that is itself a combo (nested) without explicit thinking config → inherits parent's thinking setting for that member slot
- No double-counting of thinking levels

### EC-002: Model String With Thinking Suffix
- Model strings like `gpt-5(high)` already carry a thinking level suffix
- Per-member `thinking` config **overrides** any suffix embedded in the model string
- Suffix is ignored when per-member config is present

### EC-003: Request-Level Thinking Disabled (Clarified 2026-12-29)
- If request-level `enable_thinking: false` or `reasoning_effort: none`:
  - Per-member configs with specific levels (e.g. `thinking: "high"`) are **still honored** — per-member always wins because the user explicitly chose it
  - `auto`/inheriting members (`thinking: null` or `"auto"`) respect the request-level disabled state (no thinking applied)
  - UI shows warning: `"Request-level thinking disabled; per-member configs still apply"`

### EC-004: Combo With Single Member
- A single-member combo follows the same precedence rule as any multi-member combo (FR-002): a specific per-member `thinking` level wins over request-level `reasoning_effort` / `enable_thinking`.
- Member count does not special-case or weaken per-member precedence.
- If the single member has `thinking: null` or `"auto"` → request-level applies.
- If the single member has a specific level → that level is used, even when request-level disables thinking (FR-002, EC-003).

### EC-005: Empty Thinking Config
- If `combo.models` array is empty → no thinking config applied; fall back to request-level
- If `combo.models` has members but no `thinking` fields on any → request-level applies to all

### EC-006: Failover with Thinking Config
- During failover (044), when switching to backup member:
  - Backup member's own `thinking` config is used
  - If backup member has no config → inherits from original member's config if available
  - If neither has config → request-level applies
- Config is **not** cleared or reset during failover

---

## 7. Data Model & Entities

### Combo Member Structure
A combo member is a model string entry in the combo's `models` array. Its optional per-member thinking level lives in a sibling `thinking` map keyed by that same model string (absent key = inherit = `Auto`).

```json
{
  "model": "openai/gpt-5",
  "thinking": null | "auto" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
}
```

> Persisted storage: `models` remains a `string[]`; `"thinking"` here is the resolved view of `thinking[model]`, not an object inside `models`.

**Clarified semantics (2026-12-29)**:
- `null` and `"auto"` both map to request-level thinking; UI labels them "Inherit" and "Auto" respectively for clarity, but behavior is identical
- When a specific level is set (e.g. `"high"`), it overrides request-level `reasoning_effort`/`thinking`/`enable_thinking` — per-member always wins
- `null`/`"auto"` members respect request-level disabled state (no thinking applied when request-level disables thinking)

### Combo Definition Snapshot
```json
{
  "id": "combo-123",
  "name": "Cost-Quality Mix",
  "models": ["openai/gpt-4o-mini", "openai/gpt-5"],
  "thinking": {
    "openai/gpt-4o-mini": null,   // absent/null = inherit (Auto)
    "openai/gpt-5": "high"        // specific level overrides request-level (FR-002)
  }
}
```

Request-level thinking (`reasoning_effort` / `thinking` / `enable_thinking`) is a per-request client field, not a stored combo field; `null`/absent `thinking` entries inherit it.

### Thinking Level Values per Format
| Format | Valid Levels |
|--------|-------------|
| openai | `none`, `minimal`, `low`, `medium`, `high`, `xhigh` |
| claude-adaptive / claude-budget | `none`, `low`, `medium`, `high`, `max` |
| gemini-level | `minimal`, `low`, `medium`, `high` |
| zai / onOff | `none`, `thinking` |
| qwen / base | `none`, `low`, `medium`, `high` |
| kimi | `none`, `low`, `medium`, `high`, `max` |
| deepseek | `none`, `high`, `max` (low/med → high, xhigh → max) |

---

## 8. Assumptions

1. **Model caps are available**: `getCapabilitiesForModel(provider, model)` returns `{reasoning, thinkingFormat, thinkingCanDisable}` for any model
2. **`getThinkingLevels(provider, model)` works**: Returns valid level strings for a given provider+model, or `null` when model has no reasoning capability
3. **Combo config is JSON**: Stored as part of combo definition, alongside model list
4. **Request pipeline already has providerThinking**: The `providerThinking` per-provider setting exists at request level; this spec adds per-member override on top
5. **Cache key shape can be extended**: Existing cache key format allows appending thinking config hash
6. **UI already has combo config panel**: The configuration UI for combo members exists; this spec adds thinking fields to it

---

## 9. Clarification Questions (All Resolved 2026-12-29)

| ID | Question | Impact | Suggested Options |
|----|----------|--------|-------------------|
| Q1 | **Per-member thinking override vs request-level disabled**: If request-level `enable_thinking: false` but a member has `thinking: "high"`, should the per-member level still apply? | **RESOLVED** (2026-12-29) | A: Yes, per-member always wins (user explicitly chose) |
| Q2 | **`"auto"` vs `null` distinction**: Should there be a difference between member having `thinking: "auto"` vs `thinking: null` in the config? Both mean "use request-level", but may have different semantic implications for caching/UI. | **RESOLVED** (2026-12-29) | A: Keep as-is, both map to request-level; UI distinguishes by showing "Inherit" vs "Auto" |
| Q3 | **Cache key hash algorithm**: What hash function and what fields are included in the thinking config hash for cache invalidation? | **RESOLVED** (2026-12-29) | A: MD5 of JSON.stringify of per-member thinking values |

---