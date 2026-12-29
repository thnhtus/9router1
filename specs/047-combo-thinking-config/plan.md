# Implementation Plan: Per-Member Thinking Configuration in Combo Auto

**Branch**: `047-combo-thinking-config` | **Date**: 2026-12-29 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/047-combo-thinking-config/spec.md`

## Summary

Add an optional per-member `thinking` config to combos so each member of a combo can override the request-level `reasoning_effort`/`thinking` setting (or inherit it). Members that do not support thinking are gracefully stripped. The config is stored as a JSON map on the `combos` row keyed by member model string (no new schema beyond the new `thinking` TEXT column), surfaced via a per-member dropdown in the combo editor, injected into the per-member request body at dispatch (all combo entry points in `handleComboChat`/fusion/orchestrate/plan-execute via a shared wrapper), and included in the response-cache key so changing it invalidates stale responses. Reuses the existing `getThinkingLevels(provider, model)`/`applyThinking()` machinery and `parseSuffix` vocabulary.

## Technical Context

**Language/Version**: JavaScript (Node.js ESM) — backend/engine in `open-sse/`, `src/`; UI + API routes in Next.js (`src/app/`, `src/shared/components/`, `src/lib/`)

**Primary Dependencies**: Existing only — Next.js, existing combo repo/DB layer, existing `getThinkingLevels(provider, model)`/`applyThinking()`. No new dependency.

**Storage**: SQLite `combos` table. Adds one nullable `thinking TEXT` column (JSON map `{model: level|null}`). No migration of existing rows — NULL = "no per-member config" (inherit). Existing `models` stays `string[]` (backward compatible).

**Testing**: existing Vitest suite; new tests under `tests/unit/combo-thinking-parse.test.js`, `combo-thinking-injection.test.js`, `combo-thinking-unsupported.test.js`, `combo-thinking-ui.test.js`, `combo-thinking-picker.test.js`, `combo-thinking-cache.test.js` (per-member injection + non-thinking stripping + UI + cache key). Regression gate `node tests/__baseline__/verify-no-regression.mjs`. Lint `npx eslint <changed files>`.

**Target Platform**: local/self-hosted Node server (Next.js app) + dashboard UI.

**Project Type**: web application (gateway engine `open-sse/` + Next.js dashboard/API `src/`).

**Performance Goals**: per-member thinking injection adds only a synchronous object lookup + body clone per member (already fail-open). Cache key adds one MD5 over a small JSON map.

**Constraints**: fail-open everywhere (missing/invalid thinking config never throws, never fails requests); no client payload mutation; no new DB migration beyond the single nullable column; per-member never alters combo routing/fairness/bench/drop logic.

**Scale/Scope**: 6 user stories (US-001…US-006) + acceptance scenarios; touches `combosRepo.js`, `schema.js`, `migrations/018`, combo API routes, `combo.js` (handleComboChat + fusion/orchestrate/plan-execute paths; reads `combo.thinking` via `getComboByName(comboName)`), `src/app/(dashboard)/dashboard/combos/page.js` (local `ComboFormModal`/`ModelItem` UI picker), cache-key path. The shared `src/shared/components/ComboFormModal.js` (used by `CoworkToolCard`) is out of scope for this feature.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

**Pre-Phase 0 gate (2026-12-29)**: PASS with research conditions. Read `open-sse/AGENTS.md` (binding for `open-sse/` edits) and `docs/ARCHITECTURE.md` (request lifecycle/fallback). No extension hooks (`.specify/extensions.yml` absent).

**Post-Phase 1 re-check (2026-12-29)**: PASS. Design artifacts `research.md`, `data-model.md`, `contracts/combo-thinking-contract.md`, `quickstart.md` do not contradict Principles I–V.

- **I. Provider-Agnostic Engine — PASS.** Thinking config is read from the combo repo via `getComboByName(comboName)` (already imported by `open-sse/services/combo.js`) and applied to a per-member clone of the request body before dispatch; no new parameter is threaded through `chat.js`, no `src/app`/dashboard import is added into `open-sse/`, and the existing request flow (`chatCore` → translator) is unchanged.
- **II. Format Fidelity Through Translators — PASS.** Thinking values use the existing `getThinkingLevels(provider, model)` vocabulary and `applyThinking()` normalization; no inline format rewrite.
- **III. Fail-Open, Degrade Gracefully — PASS.** All new read paths default missing data to "inherit"; per-member injection is wrapped in try/catch and never throws; members without thinking support are stripped silently.
- **IV. Config-Driven, Never Hardcoded — PASS.** Thinking levels come from `getThinkingLevels(provider, model)`; no new model/provider literals; no hand-edit of generated registry; no new dependency.
- **V. Evidence-Verified Change — PASS (gates wired in tasks).** Tasks T030/T031 name concrete commands: `cd tests && npx vitest run unit/combo-thinking-*.test.js`, `npx eslint <changed files>`, `node tests/__baseline__/verify-no-regression.mjs`, and live smoke `curl -s http://localhost:20128/api/combos` (reusing the running port, no new server). See quickstart.md for full scenarios.

No violations. Complexity Tracking: empty (no justified violations).

## Project Structure

### Documentation (this feature)

```text
specs/047-combo-thinking-config/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   └── combo-thinking-contract.md
└── checklists/requirements.md
```

### Source Code (repository root)

```text
9router1/
├── src/lib/db/repos/combosRepo.js        # read/write `thinking` field
├── src/lib/db/migrations/018-combo-thinking-config.js   # ADD COLUMN thinking TEXT
├── src/lib/db/schema.js                   # combos.thinking column
├── src/app/api/combos/route.js            # POST: accept thinking
├── src/app/api/combos/[id]/route.js       # PUT: accept thinking (already passes body through)
├── src/app/(dashboard)/dashboard/combos/page.js  # local ComboFormModal + ModelItem: per-member thinking picker (shared src/shared/components/ComboFormModal.js unchanged — out of scope)
├── open-sse/services/combo.js             # handleComboChat injects per-member thinking
└── open-sse/translator/concerns/thinkingUnified.js  # reuse applyThinking (no change)
```

Test files: `tests/unit/combo-thinking-{parse,injection,unsupported,ui,picker,cache}.test.js`.

**Structure Decision**: Extend the existing combos table with a nullable `thinking TEXT` JSON column rather than mutating the `models` array shape (keeps `models` as `string[]`, which is referenced by ~30 call sites). The `thinking` map is keyed by member model string. This is the smallest change that satisfies FR-001 while preserving backward compatibility (FR-006).

## Complexity Tracking

No violations. Empty.

## Design Summary (Phase 0/1 outputs)

- **research.md**: 6 resolved decisions — storage shape (sibling `thinking` map, not mutating `models`), injection point (`handleComboChat` dispatch loop), thinking-value vocabulary (reuse `getThinkingLevels`), override precedence (per-member wins over request-level disabled), cache key (MD5 over per-member thinking map), unsupported-member handling (strip + debug log, no penalty).
- **data-model.md**: `Combo.thinking` shape, `parseComboThinking`/`thinkingMapForModel` helper contract (`src/lib/db/repos/comboThinking.js`), migration 018, validation rules, edge cases.
- **contracts/combo-thinking-contract.md**: API contract (POST/PUT combo accepts `thinking`), runtime contract (handleComboChat injects per-member thinking), cache-key contract (MD5 hash), UI contract (per-member dropdown).
- **quickstart.md**: runnable scenarios per user story + global assertions + live smoke on 20128.
- **tasks.md**: NOT created by /speckit.plan (Phase 2 output of /speckit.tasks).