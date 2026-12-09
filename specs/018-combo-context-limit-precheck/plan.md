# Implementation Plan: Combo Context Limit Pre-Check & Adaptive Limit Learning

**Branch**: `018-combo-context-limit-precheck` | **Date**: 2026-12-09 | **Spec**: [spec.md](file:///Users/thanhtu1/persona/9router1/specs/018-combo-context-limit-precheck/spec.md)

## Summary

Add a lightweight, provider-aware prompt-token pre-check and adaptive 400-error limit learner for combo dispatch (`handleComboChat`). Small-context models (e.g. `gh/gpt-3.5-turbo-0613`, `gh/gpt-4o-mini` at 12,288 tokens on GitHub Copilot) stay in combos for small requests, while large prompts (~38K tokens) automatically skip or demote them without wasting upstream round-trips or penalizing combo health.

## Technical Context

**Language/Version**: JavaScript (ES Modules, Node.js)
**Primary Dependencies**: Existing `open-sse` services (`combo.js`, `capabilities.js`, `copilotModels.js`, `comboTrace.js`)
**Storage**: In-memory runtime `Map` for learned/catalog per-`(provider, model)` prompt limits (process-scoped, zero DB migration required)
**Testing**: Vitest (`npx vitest run tests/unit/...`)
**Project Type**: Existing Next.js + `open-sse` proxy router

## Project Structure

### Documentation (this feature)

```text
specs/018-combo-context-limit-precheck/
├── spec.md
└── plan.md
```

### Source Code Changes

```text
open-sse/
├── services/
│   ├── contextLimitPrecheck.js   # NEW: token estimator, per-(provider, model) limit registry,
│   │                             #      400 error parser/learner, and combo candidate filter/reorder
│   ├── copilotModels.js          # MODIFY: register Copilot max_prompt_tokens into prompt limit registry
│   └── combo.js                  # MODIFY: apply pre-check ordering/skip in handleComboChat + learn on 400
└── tests/unit/
    └── combo-context-limit-precheck.test.js  # NEW: unit tests for estimation, pre-check, learning, fallback guard
```

## Design Decisions

1. **Dedicated helper module `open-sse/services/contextLimitPrecheck.js`**:
   - Keeps `combo.js` (already ~1900 lines) clean and makes the estimator, limit registry, and 400-parser independently testable.
2. **Heuristic token estimator (`estimateRequestPromptTokens(body)`)**:
   - Sums serialized/text lengths across `system`, `messages`, `input`, `contents`, and `tools` / `functions`.
   - Uses conservative ~4 chars/token for plain text and ~5 chars/token for JSON-heavy `tools` schemas (calibrated against observed `232,757 chars -> 37,997 tokens`).
   - Fast `O(N)` string length scan, no tokenizer dependency.
3. **Provider-scoped limit resolution (`getEffectivePromptLimit(provider, model)`)**:
   - Priority order:
     1. Learned runtime limit from upstream 400 responses (`learnedLimits.get("provider/model")`)
     2. Provider catalog limit (e.g. from `copilotModels.js` `capabilities.limits.max_prompt_tokens`)
     3. Known provider-specific static caps (e.g. `github` legacy/mini 12,288 caps for `gpt-3.5-turbo*` and `gpt-4o-mini*`)
     4. Explicit `contextWindow` from `capabilities.js` (only when not falling back blindly, or treated as upper bound)
4. **Two-tier filtering in `applyContextLimitPrecheck(models, estimatedTokens)`**:
   - `fit`: `estimatedTokens < limit * 0.85` (stays in original position)
   - `tight`: `limit * 0.85 <= estimatedTokens <= limit * 1.25` (demoted after `fit` candidates)
   - `oversized`: `estimatedTokens > limit * 1.25` (marked skipped unless all candidates are oversized, in which case highest-limit candidates are retained)
5. **Learn-on-400 in `handleComboChat`**:
   - When `result.status === 400` (or `upstreamStatus === 400`), parse `errorText` via `learnPromptLimitFromError(provider, model, errorText)` matching patterns like `exceeds the limit of (\d+)` and `maximum context length is (\d+) tokens`.
   - Do not penalize `markComboMember` for pre-flight skipped models.
