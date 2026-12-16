# Implementation Plan: Provider Cache-Aware Routing & Usage Surfacing

**Branch**: `031-provider-cache-aware-routing` | **Date**: 2026-12-15 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/031-provider-cache-aware-routing/spec.md`

## Summary

Make prompt caching a per-provider capability instead of a handful of hardcoded exceptions. The plan:

1. Add a **cache capability record** per provider (data, in the existing provider registry `transport.quirks` / a new `cache` block) describing support state, marker style, marker limit, marking mode and usage field shapes.
2. Route **request-side marking** through one policy function (replacing the Claude-only / OpenRouter-only branches in `chatCore`), which anchors markers for providers that accept them and strips them for providers that do not.
3. Normalise **usage fields** through the existing per-provider usage extractors, adding the missing shapes and fixing cache-inclusive vs cache-exclusive double counting.
4. Surface the capability in the **model list UI** and the recorded numbers in the **request details / cache dashboard**.
5. Extend the existing `autoPromptCache` preference with **per-provider overrides**.

All of it rides existing seams: `open-sse/providers/registry/*`, `open-sse/config/providers.js` quirks, `open-sse/translator/formats/{claude,openai}.js` anchoring helpers, `open-sse/translator/concerns/usage.js` extractors, `open-sse/handlers/chatCore.js` policy gate, `open-sse/config/responseCacheConfig.js` settings.

## Technical Context

**Language/Version**: JavaScript (ESM), Node.js; Next.js app shell + standalone `open-sse/` engine.

**Primary Dependencies**: `open-sse/` engine (translators, executors, provider registry), Next.js dashboard, SQLite usage store.

**Storage**: SQLite for usage/request details; provider registry files for capability metadata; settings for policy.

**Testing**: Vitest (`tests/unit`, `tests/translator` fixture-based). Golden translator snapshots + baseline JSON (`tests/__baseline__`) must be reviewed when request shapes change.

**Target Platform**: Local gateway / desktop app, macOS primary.

**Project Type**: Web service + dashboard (single project, engine/app split).

**Performance Goals**: Marking and usage normalisation are O(number of messages) per request; no measurable latency added (target: < 1 ms per request on typical 100-message bodies).

**Constraints**: Fail-open on every cache path; `open-sse/` must never import from `src/app/`; no provider-specific branch hardcoded in translator bodies (use registry data).

**Scale/Scope**: ~100 providers in the registry, ~10 with prompt-cache support today, ~40 with pricing entries; feature must be data-driven so adding a provider is a registry edit, not a code change.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- **I. Provider-Agnostic Engine** ✅ All changes live in `open-sse/`; dashboard only reads an API-exposed capability field.
- **II. Format Fidelity Through Translators** ✅ Marking stays in format modules (`formats/claude.js`, `formats/openai.js`) and translators; no inline rewrites in executors.
- **III. Fail-Open, Degrade Gracefully** ✅ FR-011 makes this explicit; every helper returns the body unchanged on error.
- **IV. Config-Driven, Never Hardcoded** ✅ Capability lives in registry data; policy in config, not `if (provider === "...")`.
- **V. Evidence-Verified Change (NON-NEGOTIABLE)** ✅ Each phase has its own tests; provider facts must be backed by documented upstream behaviour (recorded in research.md with sources).

## Project Structure

### Documentation (this feature)

```text
specs/031-provider-cache-aware-routing/
├── spec.md              # /speckit.specify output (done)
├── plan.md              # this file
├── research.md          # Phase 0: provider cache matrix + field shapes
├── data-model.md        # Phase 1: capability record + usage canonical form
├── quickstart.md        # Phase 1: manual verification per provider
├── contracts/           # Phase 1: registry schema, settings keys, UI field
├── checklists/
│   └── requirements.md
└── tasks.md             # /speckit.tasks output
```

### Source Code (repository root)

```text
open-sse/
├── providers/
│   ├── registry/*.js          # add `cache` block to providers that support caching
│   └── capabilities.js        # expose cache capability next to existing caps
├── config/
│   ├── providers.js           # quirks surface (preserveCacheControl today)
│   └── responseCacheConfig.js # autoPromptCache + per-provider overrides
├── translator/
│   ├── formats/claude.js      # anchorClaudeCache, countCacheMarkers (exists)
│   ├── formats/openai.js      # anchorOpenRouterCache, anchorGenericCache (extend)
│   ├── concerns/usage.js      # USAGE_EXTRACTORS: add/fix provider shapes
│   └── request/*.js           # pass-through of markers where the wire format allows
├── handlers/
│   ├── chatCore.js            # replace hardcoded branch with policy dispatch
│   └── chatCore/requestDetail.js # canonicalizeUsage + display
└── services/responseCache.js

src/app/(dashboard)/dashboard/
├── providers/…                # model list badge
└── usage/components/{RequestDetailsTab,CacheTab}.js
```

**Structure Decision**: Single project, engine + dashboard. All caching logic stays in `open-sse/`; the dashboard only renders fields returned by the existing API. New tests go to `tests/unit` (behaviour) and `tests/translator` (fixtures) as required by the constitution.

## Phases

### Phase 0 — Research (facts, not guesses)

Deliverable: [research.md](./research.md) with a provider × capability matrix and exact usage field shapes (written; matrix rows are filled from public docs during implementation and stay `unknown` until sourced).

For each provider in the registry that offers prompt caching, record from **public provider documentation** (link each source):

| Column | Meaning |
|---|---|
| support | yes / no / unknown |
| marker style | `anthropic-ephemeral` block marker, `openai-auto` (no marker needed), `cache-key` (`prompt_cache_key`), `none` |
| marker limit | max markers per request (e.g. 4 for Anthropic) |
| marker position | allowed blocks (system / tools / message content) |
| TTL support | whether a TTL value is accepted |
| usage fields | raw field names for cache read and cache creation |
| input semantics | cache-inclusive or cache-exclusive |

Known starting points already in the code today (verify, don't assume): Claude-format targets and OpenRouter Claude/Gemini get block markers; OpenAI/Codex/Responses get `prompt_cache_key`; DashScope-backed providers (`alicode`, `alicode-intl`, `alims-intl`, `alitp-intl`) preserve client markers. CommandCode's extractor already reads `cachedTokens | cached_tokens | cache_read_input_tokens`.

If a provider's behaviour cannot be documented, mark it `unknown` and apply the conservative rule (pass through client markers, place none automatically).

### Phase 1 — Capability data model

Deliverable: [data-model.md](./data-model.md) + [contracts/cache-capability.md](./contracts/cache-capability.md) (both written).

- Add a `cache` block to the provider registry entry shape:
  ```
  cache: {
    support: "yes" | "no" | "unknown",
    mode: "auto" | "passthrough" | "none",   // auto = gateway anchors, passthrough = client markers kept
    marker: "anthropic-ephemeral" | "cache-key" | "none",
    markerLimit: 4,
    markerTargets: ["system", "tools", "messages"],
    ttl: "ephemeral" | "1h" | null,
    usage: { cached: [...fieldNames], creation: [...fieldNames], inputInclusive: true },
  }
  ```
- A single accessor (e.g. `getCacheCapability(provider, model)`) in `open-sse/providers/capabilities.js` returns the record, falling back to `unknown` and layering model-level overrides like the existing capability lookup does.
- Keep `quirks.preserveCacheControl` working; the new block supersedes it but must not break the four DashScope providers.

### Phase 2 — Request-side policy (User Story 2)

Deliverable: one dispatch point, provider-agnostic. Precedence settled in clarify: per-provider override > global `autoPromptCache` > default/env; client markers are preserved first and the gateway only fills the remaining quota.

- New module `open-sse/translator/concerns/cacheAnchor.js` (or extend `formats/openai.js`) exporting `applyPromptCachePolicy(body, { provider, model, format, sessionSeed })`:
  - `support !== "yes"` → strip markers (unless `mode === "passthrough"` and the wire format accepts them).
  - `marker === "anthropic-ephemeral"` → reuse `anchorClaudeCache` logic, respecting `markerLimit` and preserving client markers.
  - `marker === "cache-key"` → set `prompt_cache_key` from `sessionSeed` when absent.
  - Unknown → no-op.
- Replace the branch in `chatCore.js` (currently `finalFormat === CLAUDE` / `provider === "openrouter"` / OpenAI-Codex-Responses) with a single call, gated by the resolved policy (per-provider override > `autoPromptCache`).
- Markers must never alter content: strip/serialize correctly in `filterToOpenAIFormat` (already supports `preserveCacheControl`).

### Phase 3 — Usage normalisation & cost (User Story 3)

Deliverable: canonical usage everywhere.

- Extend `USAGE_EXTRACTORS` in `open-sse/translator/concerns/usage.js` so every provider whose payload carries cache fields has an extractor entry, driven by the Phase 1 `usage` record where possible (a generic extractor parameterised by field names + input semantics).
- Fix double counting: `canonicalizeUsage` stores `prompt_tokens` cache-inclusive; ensure cache-exclusive upstreams are converted before storage and that `cached_tokens > prompt_tokens` is clamped.
- Pricing: confirm `open-sse/providers/pricing.js` has `cached` rates for the models that report cache; add the entries where missing (documented as a data task).
- Display: `formatDoneLine`, `RequestDetailsTab`, `CacheTab` already read canonical fields; verify they show read vs creation separately and that a 9Router response-cache hit is distinguishable from an upstream prompt-cache hit.

### Phase 4 — Capability surfacing in the UI (User Story 1)

Deliverable: model list shows caching state.

- Expose the capability through the existing models API payload (`src/app/api/.../models` response) rather than importing registry data into the dashboard.
- Model list/detail badge in `ModelsCard.js` `ModelRow` (decided: the model row is where the user looks before sending, and `info/route.js` already carries `capabilities`/`contextWindow` next to it): `Caching · auto` / `Caching · on request` / `No caching` / `Unknown`.
- Text in `i18n` (the repo has a full i18n spec `010-i18n-full-implementation`; follow its literal files `public/i18n/literals/*.json`).

### Phase 5 — Per-provider policy override (User Story 4)

Deliverable: settings extension.

- `responseCacheConfig.js`: add `promptCacheProviderOverrides` (map provider → boolean), env fallback, and merge order global → provider.
- Expose in `/api/response-cache` (or `/api/settings`) and the `ResponseCacheCard.js` toggle area.
- Default empty (behaviour unchanged). Resolution order: per-provider override → global `autoPromptCache` → default/env (`RESPONSE_CACHE_AUTO_PROMPT_CACHE`).

### Phase 6 — Verification & QA

- Unit tests per phase (`tests/unit`), fixture tests (`tests/translator`) for each marker style, and usage-shape fixtures per provider.
- Golden snapshots: regenerate and *review* the diff (`tests/translator/__snapshots__`, `tests/__baseline__`) rather than blind-updating.
- Manual verification per provider from [quickstart.md](./quickstart.md) with real credentials (record provider, model, turn 2 cache hit).
- Full gates: `npx tsc --noEmit` (dashboard), eslint, `vitest run`, plus the repo's baseline scripts.

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|---------------------------------------|
| New `cache` block in registry entries | Capability differs per provider and changes over time | A single hardcoded list would violate Constitution IV and rot silently |
| Generic field-name-driven usage extractor | ~10 providers, each with different field names | One bespoke extractor per provider duplicates logic and drifts |
| Per-provider policy override | Upstreams can regress; operators need a kill switch | Relying on the global toggle disables caching everywhere |

## Risks

- **Provider docs drift** → capability is data with an `unknown` default, correctable without code.
- **Marker placement changes token counts** → golden snapshot churn; reviewed diffs required.
- **Double counting cost** → explicit canonical form + tests with cache-inclusive and cache-exclusive fixtures.
- **Scope creep into response cache** → settled in clarify: upstream prompt cache only; the response cache is touched only to label its hits distinctly in statistics (FR-013).
