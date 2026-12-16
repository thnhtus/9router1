# Phase 0 Research: Provider Cache-Aware Routing

**Date**: 2026-12-15
**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

This document records what the codebase already does (verified by reading the code), the provider capability matrix to fill from public documentation, and the open technical decisions with their resolutions.

## 1. Current state in the codebase (verified)

### 1.1 Request side

| Where | Behaviour |
|---|---|
| `open-sse/handlers/chatCore.js:487-500` | Gated on `getResponseCachePolicy().autoPromptCache !== false`. If final format is Claude → `anchorClaudeCache(body)`. Else if provider is `openrouter` AND model matches Claude/Gemini → `anchorOpenRouterCache(body)`. Also injects `prompt_cache_key = sessionSeed` for `openai`, `codex`, or OpenAI-Responses targets when absent. |
| `open-sse/translator/formats/claude.js` | `countCacheControlBlocks`, `capCacheControlBlocks` (hard 4-marker budget, head anchors held: last system block + last cacheable tool), `anchorClaudeCache`, deferral-aware tool anchoring. |
| `open-sse/translator/formats/openai.js:142-208` | `isOpenRouterCacheModel` (anthropic/ or claude- or google/ or gemini-), `countOpenAIMarkers`, `markOpenAIMessageTail`, `anchorOpenRouterCache` (≤4 markers, system/developer tails then last assistant). |
| `open-sse/translator/formats/openai.js:9-16` | `filterToOpenAIFormat(body, { preserveCacheControl })` strips `cache_control` by default; four DashScope-backed registry entries opt in (`alicode`, `alicode-intl`, `alims-intl`, `alitp-intl` via `transport.quirks.preserveCacheControl`). |
| `open-sse/translator/request/openai-to-claude.js:99-181` | Also marks the last assistant message and the last tool with `cache_control` (`ttl: "1h"`) during translation. |
| `open-sse/translator/request/openai-responses.js:470` | Keeps `prompt_cache_key` when present on the body. |
| `open-sse/executors/codex.js:474-476` | Injects `prompt_cache_key` from `_currentSessionId` when absent. |
| `open-sse/executors/opencode.js:181` | Treats a non-empty `prompt_cache_key` as a stable-prefix signal. |
| `open-sse/executors/kimchi.js` | Strips `cache_control` before sending. |

**Gaps**: the policy is a hardcoded `if/else` chain; `anchorOpenRouterCache` hardcodes model name heuristics; there is no stripping for providers that reject markers but are not routed through `filterToOpenAIFormat`; no per-provider override; no capability surface.

### 1.2 Usage side

| Where | Behaviour |
|---|---|
| `open-sse/translator/concerns/usage.js` | `USAGE_EXTRACTORS` per provider: `claude` (folds cache read + creation into prompt), `gemini`, `kiro`, `ollama`, `commandcode` (reads `cachedTokens \| cached_tokens \| cache_read_input_tokens`, `cacheCreationTokens \| cache_creation_input_tokens`). `buildUsage` emits `prompt_tokens_details.cached_tokens` / `cache_creation_tokens` only when > 0. |
| `open-sse/handlers/chatCore/requestDetail.js:108` | `formatDoneLine` reads `cache_read_input_tokens ?? cached_tokens ?? prompt_tokens_details.cached_tokens`. |
| `open-sse/handlers/chatCore/requestDetail.js:126-145` | `saveUsageStats` → `canonicalizeUsage` stores one convention (prompt_tokens cache-inclusive) before `saveRequestUsage`. |
| `open-sse/handlers/chatCore/sseToJsonHandler.js:289-337` | Rebuilds usage for the non-streaming path, summing cache read + creation into prompt tokens with a comment that `input_tokens` EXCLUDES cached tokens on cache-capable upstreams. |
| `open-sse/providers/pricing.js` | Pricing rows carry `cached` and `cache_creation` rates (e.g. `claude-sonnet-4-6: cached 0.30`). |
| `src/app/(dashboard)/dashboard/usage/components/{RequestDetailsTab,CacheTab}.js` | Display canonical fields. |

**Gaps**: extractors cover only five provider kinds; every other provider falls through to a generic path; cache-inclusive vs cache-exclusive is handled ad hoc; no distinction between an upstream prompt-cache hit and 9Router's own response-cache hit in stats.

## 2. Provider capability matrix (to fill from public docs)

The capability record is data in the provider registry. Each row must be backed by a public source (provider docs / API reference) before it is marked `yes`; otherwise it stays `unknown`.

| Provider (registry id) | Support | Marker style | Limit | Positions | TTL | Usage fields (read / creation) | Input semantics | Source |
|---|---|---|---|---|---|---|---|---|
| anthropic / claude | yes | anthropic-ephemeral | 4 | system, tools, messages | ephemeral, 1h | `cache_read_input_tokens` / `cache_creation_input_tokens` | cache-exclusive input | Anthropic prompt caching docs |
| openrouter (Claude/Gemini) | yes | anthropic-ephemeral | 4 | messages | ephemeral | provider-dependent | cache-exclusive | OpenRouter caching docs |
| openai / codex / responses | yes | cache-key | n/a | body | n/a | `prompt_tokens_details.cached_tokens` | cache-inclusive | OpenAI prompt caching docs |
| gemini | yes | cache-key (implicit) | n/a | body | n/a | `cachedContentTokenCount` | cache-inclusive | Google Gemini caching docs |
| commandcode | unknown | none | n/a | n/a | n/a | `cachedTokens`, `cached_tokens`, `cache_read_input_tokens` | unknown (assumed inclusive) | CommandCode API reference (undocumented) |
| alicode / alicode-intl / alims-intl / alitp-intl | yes (passthrough) | anthropic-ephemeral | unknown | content blocks | ephemeral | provider-dependent | unknown | DashScope docs |
| deepseek | yes | cache-key | n/a | n/a | n/a | `prompt_cache_hit_tokens` | cache-exclusive (miss is a separate counter) | https://api-docs.deepseek.com/guides/kv_cache/ |
| kimi (Moonshot) | yes | cache-key | n/a | n/a | 5m / 1h write TTL | `cached_tokens` | cache-inclusive | https://platform.moonshot.ai/docs/guide/use-context-caching-feature-of-kimi-api |
| z-ai (GLM) | yes | cache-key | n/a | n/a | n/a | `cached_tokens` | cache-inclusive | https://qcode.cc/en/prompt-caching-claude-gpt-deepseek-compared |
| xai (Grok) | yes | cache-key | n/a | n/a | n/a | `cached_tokens` | cache-inclusive | https://docs.grok.com/developers/advanced-api-usage/prompt-caching |
| groq | yes | cache-key | n/a | n/a | n/a | `cached_tokens` | cache-inclusive | https://console.groq.com/docs/prompt-caching (gpt-oss models) |
| cerebras | yes | cache-key | n/a | n/a | n/a | `cached_tokens` | cache-inclusive | https://inference-docs.cerebras.ai/capabilities/prompt-caching |
| fireworks | yes | cache-key | n/a | n/a | n/a | `prompt_tokens_details.cached_tokens` | cache-inclusive | https://docs.fireworks.ai/guides/prompt-caching |
| together | yes | cache-key | n/a | n/a | n/a | `prompt_tokens_details.cached_tokens` or `cached_tokens` | cache-inclusive | https://docs.together.ai/docs/inference/chat/prompt-caching |
| every other registry entry | unknown | none | n/a | n/a | n/a | none | n/a | default |

**Rule**: fill this table during implementation phase 0 with a source link per row; anything unverified stays `unknown`, which behaves as *pass through client markers, add none*.

## 3. Decisions

### 3.1 Capability record location

- **Decision**: a `cache` block in each provider registry entry (`open-sse/providers/registry/*.js`), read through `getCacheCapability(provider, model)` in `open-sse/providers/capabilities.js`.
- **Rationale**: the registry is already the single per-provider data source and is code-generated into `registry/index.js`; capabilities.js already layers per-model overrides on top.
- **Alternatives rejected**: a new standalone `cacheCapabilities.js` map (duplicates provider identity, drifts); `quirks` only (too flat for marker style/limit/usage fields).

### 3.2 Marker policy dispatch

- **Decision**: `applyPromptCachePolicy(body, { provider, model, format, sessionSeed })` in `open-sse/translator/concerns/cacheAnchor.js`, called once from `chatCore.js`; delegates to the existing format helpers (`anchorClaudeCache`, `anchorOpenRouterCache`/generic) instead of duplicating them.
- **Rationale**: keeps format-specific logic in format modules (Constitution II), removes the hardcoded provider/model chain from chatCore.
- **Precedence** (clarified): per-provider override > global `autoPromptCache` > default/env.
- **Marker conflict** (clarified): count client markers first; the gateway only fills `markerLimit - clientCount` remaining slots.

### 3.2.1 Quota counting detail

Client markers are counted in the target wire format after translation, not in the incoming format. For Claude-format bodies this is `countCacheControlBlocks` (system + tools + messages). For OpenAI-format bodies it is `countOpenAIMarkers` extended to count system/message content blocks. The gateway's own anchoring runs after translation and after the token-saver passes (as today, `chatCore.js:485-491`), so it sees the final body.

### 3.3 Usage normalisation

- **Decision**: keep `USAGE_EXTRACTORS` per provider, but add a generic factory `cacheUsageExtractor({ cached, creation, inputInclusive })` so the field names come from the capability record; bespoke extractors stay only where the math differs (claude folds, gemini derives candidates).
- **Canonical form**: `prompt_tokens` cache-inclusive, `prompt_tokens_details.cached_tokens` = cache read, `prompt_tokens_details.cache_creation_tokens` = cache write (existing convention in `canonicalizeUsage`).
- **Clamp**: if `cached > prompt`, clamp to `prompt` and keep the raw value in the request details so an upstream math bug is visible, never a negative non-cached count.

### 3.4 Capability surfacing

- **Decision**: extend the existing models API payload (`src/app/api/v1/models/info/route.js` already copies `capabilities`, `contextWindow`) with `promptCache: { support, mode }`; the dashboard renders a badge in `ModelsCard.js` `ModelRow`.
- **Rationale**: dashboard must not import `open-sse/` registry data (Constitution I); `info/route.js` is the existing capability channel.
- **i18n**: new labels go in `public/i18n/literals/*.json` per `010-i18n-full-implementation`.

### 3.5 Statistics separation

- **Decision**: response-cache hits already carry `cached: true`, `layer` and `status: "cached"` in chatCore's response (`open-sse/handlers/chatCore.js:551-577`). Upstream prompt-cache hits carry `prompt_tokens_details.cached_tokens` on a non-cached response. The Cache tab groups them as separate series; no response-cache logic changes (FR-013).

## 4. Testing strategy

- `tests/unit/prompt-cache-stability.test.js` already covers OpenRouter anchoring + commandcode extraction → extend.
- `tests/unit/alicode-cache-control-2069.test.js` covers `preserveCacheControl` → must keep passing unchanged.
- `tests/unit/defer-loading-cache-control.test.js`, `claude-cache-*` cover Claude anchoring → must keep passing.
- `tests/unit/cached-token-*.test.js`, `usage-concern.test.js`, `extract-usage-cache-shapes.test.js` cover usage → extend with per-provider fixtures.
- New: `tests/unit/cache-capability.test.js` (record lookup + defaults), `tests/unit/cache-anchor-policy.test.js` (dispatch, strip, quota, precedence), `tests/unit/cache-usage-generic.test.js` (factory, inclusive/exclusive, clamp).
- Translator fixtures: one request fixture per marker style under `tests/translator/`; review golden snapshot diffs rather than blind update.
- Baseline scripts in `tests/__baseline__/` must be re-run and reviewed if request shapes change.

## 5. Risks

| Risk | Mitigation |
|---|---|
| Provider docs drift | Capability is data with `unknown` default; correctable without code. |
| Marker placement changes token counts → golden churn | Reviewed diffs; fixture per style. |
| Double counting cost | One canonical form + inclusive/exclusive fixtures + clamp. |
| Stripping markers the upstream actually accepts | Only strip when capability is explicitly `no`; `unknown` passes through. |
| Scope creep into response cache | FR-013: no response-cache behaviour change; only stats labelling. |
