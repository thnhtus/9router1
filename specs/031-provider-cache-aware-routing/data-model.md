# Data Model: Provider Cache-Aware Routing

**Feature**: 031-provider-cache-aware-routing
**Date**: 2026-12-15

## 1. Provider cache capability (registry data)

Lives in `open-sse/providers/registry/<provider>.js` as an optional `cache` block. Absent = `unknown`.

```js
cache: {
  support: "yes" | "no" | "unknown",     // default "unknown"
  mode: "auto" | "passthrough" | "none", // auto = gateway anchors; passthrough = keep client markers; none = strip
  marker: "anthropic-ephemeral" | "cache-key" | "none",
  markerLimit: 4,                       // max markers per request; null for cache-key
  markerTargets: ["system", "tools", "messages"],
  ttl: "ephemeral" | "1h" | null,
  usage: {
    cached: ["cached_tokens"],           // field names, in priority order
    creation: ["cache_creation_tokens"],
    inputInclusive: true,               // true = prompt_tokens already contains cached
  },
}
```

**Rules**
- `support: "no"` → markers stripped before sending (FR-004).
- `support: "unknown"` → client markers pass through unchanged, gateway adds none (FR-012).
- `support: "yes"` + `mode: "auto"` → gateway anchors up to `markerLimit`, client markers counted first (FR-005).
- `support: "yes"` + `mode: "passthrough"` → keep client markers, add none (DashScope-style providers today).
- Model-level overrides layer on the provider-level record, mirroring `getCapabilitiesForModel` in `open-sse/providers/capabilities.js`.

## 2. Resolved cache policy (runtime)

Produced per request by the policy resolver; not persisted.

```js
{
  enabled: boolean,      // auto-marking on/off for this request
  capability,            // the record above, after defaults + overrides
  source: "provider-override" | "global" | "default",
}
```

**Resolution order** (clarified, FR-010): per-provider override → global `autoPromptCache` → default/env (`RESPONSE_CACHE_AUTO_PROMPT_CACHE`, default true).

## 3. Canonical usage (stored)

Already the storage convention (`canonicalizeUsage` in `open-sse/handlers/chatCore/requestDetail.js`):

```js
{
  prompt_tokens,                          // cache-inclusive
  completion_tokens,
  prompt_tokens_details: {
    cached_tokens,                        // cache read
    cache_creation_tokens,                // cache write
  },
  completion_tokens_details: { reasoning_tokens },
}
```

**Rules**
- Cache-exclusive upstreams are converted: `prompt_tokens = input + cached + creation` before storage.
- `cached_tokens` is clamped to `prompt_tokens`; the raw upstream value is kept in the request details for diagnosis.
- Providers that report nothing → `cached_tokens = 0`, never absent-as-error (FR-009).

## 4. Policy settings (persisted)

In settings (read by `open-sse/config/responseCacheConfig.js`):

| Key | Env fallback | Default | Meaning |
|---|---|---|---|
| `responseCacheAutoPromptCache` (`autoPromptCache`) | `RESPONSE_CACHE_AUTO_PROMPT_CACHE` | `true` | global auto-marking |
| `promptCacheProviderOverrides` | none | `{}` | map provider id → boolean, wins over global |

## 5. API/UI projection

`src/app/api/v1/models/info/route.js` model payload gains:

```js
promptCache: { support: "yes" | "no" | "unknown", mode: "auto" | "passthrough" | "none" }
```

Dashboard `ModelsCard.js` `ModelRow` renders: `Caching · auto`, `Caching · on request`, `No caching`, `Unknown`.

## Relationships

- One provider → one capability record → many models (model overrides).
- One request → one resolved policy → at most `markerLimit` markers.
- One response → one canonical usage → one usage row → aggregated in the Cache tab, where upstream prompt-cache hits and 9Router response-cache hits are separate series.
