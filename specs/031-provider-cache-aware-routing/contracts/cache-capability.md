# Contracts: Provider Cache-Aware Routing

Internal module contracts (this is a library/service repo, no new public HTTP API). Each contract names exact paths so tasks can be written against it.

## 1. `getCacheCapability(provider, model) → CacheCapability`

**Module**: `open-sse/providers/capabilities.js` (new export)

```ts
type CacheCapability = {
  support: "yes" | "no" | "unknown";
  mode: "auto" | "passthrough" | "none";
  marker: "anthropic-ephemeral" | "cache-key" | "none";
  markerLimit: number | null;
  markerTargets: Array<"system" | "tools" | "messages">;
  ttl: "ephemeral" | "1h" | null;
  usage: { cached: string[]; creation: string[]; inputInclusive: boolean } | null;
};
```

**Behaviour**
- Unknown provider or absent `cache` block → `{ support: "unknown", mode: "passthrough", marker: "none", markerLimit: null, markerTargets: [], ttl: null, usage: null }`.
- Model-level override layers on the provider record (same lookup order as `getCapabilitiesForModel`: exact model, then vendor-stripped base model).
- `provider` accepts aliases (`cmc` → `commandcode`) the way `getCapabilitiesForModel` already does.

**Fail-open**: never throws on malformed registry data; returns the unknown record.

## 2. `resolvePromptCachePolicy({ provider, model }) → ResolvedPolicy`

**Module**: `open-sse/config/responseCacheConfig.js` (new export) or a small helper beside it

```ts
type ResolvedPolicy = {
  enabled: boolean;
  capability: CacheCapability;
  source: "provider-override" | "global" | "default";
};
```

**Behaviour**
- `enabled = overrides[provider] ?? getResponseCachePolicy().autoPromptCache ?? true`.
- `source` reports which level decided (used by the UI toggle and logs).
- Existing `getResponseCachePolicy()` output is unchanged (no regressions for response cache).

## 3. `applyPromptCachePolicy(body, ctx) → body`

**Module**: `open-sse/translator/concerns/cacheAnchor.js` (new file)

```ts
type Ctx = {
  provider: string;
  model: string;
  format: string;        // FORMATS value of the final request body
  sessionSeed?: string;
  policy: ResolvedPolicy;
};
```

**Behaviour**

| Capability | Action |
|---|---|
| `support: "no"` | Strip every marker (`cache_control`, `prompt_cache_key` added by the gateway) from the body. |
| `support: "unknown"` | No-op: keep client markers, add none. |
| `support: "yes"`, `mode: "passthrough"` | Keep client markers; add none. |
| `support: "yes"`, `mode: "auto"`, `marker: "anthropic-ephemeral"` | Count client markers (format-aware), anchor remaining quota via the existing format helper. |
| `support: "yes"`, `mode: "auto"`, `marker: "cache-key"` | Set `prompt_cache_key = sessionSeed` when absent. |

- `policy.enabled === false` → no anchoring, but the `support: "no"` strip still applies.
- Mutates and returns `body` (same style as the existing anchors), or returns a new object if the format requires it.
- Never throws; on any error returns `body` unchanged.
- Client markers are counted after translation, in the final format (Claude: `countCacheControlBlocks`; OpenAI: extended `countOpenAIMarkers`).

## 4. `createCacheUsageExtractor(capabilityUsage) → (raw) => BuildUsageArgs`

**Module**: `open-sse/translator/concerns/usage.js` (new export, used by `USAGE_EXTRACTORS`)

```ts
type BuildUsageArgs = {
  promptTokens: number; completionTokens: number; totalTokens: number;
  cachedTokens?: number; cacheCreationTokens?: number; reasoningTokens?: number;
};
```

**Behaviour**
- Reads the first present field from `usage.cached` and `usage.creation`.
- `inputInclusive: true` → `promptTokens = input`; otherwise `promptTokens = input + cached + creation`.
- Clamps `cached + creation` to `promptTokens`; keeps the raw values on `out.rawCache` for the request details.
- No fields present → returns only prompt/completion/total (so `buildUsage` emits no cache details, matching FR-009).

## 5. Settings contract

`open-sse/config/response-cache` HTTP route (`src/app/api/response-cache/route.js`)

- PATCH accepts `promptCacheProviderOverrides` (object of `providerId → boolean`).
- GET returns it alongside the existing policy fields.
- Invalid values are ignored (existing `parseBool` behaviour).

## 6. UI contract

`src/app/api/v1/models/info/route.js` model payload:

```js
promptCache: { support, mode }   // omitted when support is "unknown"? No: always present.
```

`ModelsCard.js` `ModelRow` renders one badge from that field with i18n labels:
- `yes` + `auto` → "Caching · auto"
- `yes` + `passthrough` → "Caching · on request"
- `no` → "No caching"
- `unknown` → "Unknown"
