# Contract: Cache Strategy Selection

**Module**: `open-sse/services/universalPromptCache.js`  
**Feature**: 038-universal-prompt-cache  
**Date**: 2026-12-18

---

## Interface

```js
/**
 * Select the optimal caching strategy for a request.
 * Pure function — no side effects, no network calls, no DB access.
 * MUST NOT throw; on any error returns NONE strategy.
 *
 * @param {RequestContext} ctx
 * @param {ProviderCapability} capability
 * @returns {CacheStrategy}
 */
export function selectStrategy(ctx, capability)
```

### RequestContext

```js
{
  provider: string,          // resolved provider id
  model: string,             // resolved model id
  tenantId: string,          // isolation key (required, non-empty)
  sessionId?: string,        // optional session identifier
  systemPrompt?: string,     // raw system prompt text
  tools?: object[],          // tool schema array
  messages: object[],        // conversation messages
  isStreaming: boolean,
  hasToolCalls: boolean,     // request contains tool calls/results
  isDeterministic?: boolean, // caller-declared determinism; default true for non-streaming non-tool
  sourceFormat: string       // client format
}
```

### CacheStrategy (return)

```js
{
  kind: 'NATIVE' | 'EXACT' | 'PREFIX' | 'SEMANTIC' | 'NONE',
  provider: string,
  model: string,
  capability: ProviderCapability,
  selectedAt: number,        // epoch ms
  reason: string,            // human-readable
  // Strategy-specific metadata:
  nativeMarker?: { field: string, target: string },  // when kind === NATIVE
  fingerprint?: {                                     // when kind !== NONE
    provider: string,
    model: string,
    tenantId: string,
    systemHash: string,
    toolsHash: string,
    conversationPrefixHash: string,
    sourceFormat: string
  }
}
```

---

## Precedence Rules

| Order | Condition | Result |
|-------|-----------|--------|
| 1 | `capability.support === 'yes'` && `capability.mode !== 'none'` | `NATIVE` |
| 2 | `!isStreaming && !hasToolCalls && isDeterministic` | `EXACT` |
| 3 | `messages.length >= 2` && stable system/tools hashes | `PREFIX` |
| 4 | `semanticEnabled === true` && semantic eligible | `SEMANTIC` |
| 5 | fallback | `NONE` |

**Hard exclusions** (checked before all):
- `hasToolCalls === true` → `EXACT` and `SEMANTIC` are forbidden (FR-003); only `NATIVE` or `NONE` allowed.
- `isStreaming === true` → `EXACT` forbidden.
- `tenantId` missing/empty → `NONE` (fail-safe).

---

## Failure Semantics

- Any thrown error → catch, log warning, return `{ kind: 'NONE', reason: 'selection_error: ...' }`.
- Invalid `capability` object → treat as `UNKNOWN_CACHE_CAPABILITY` (`support: 'unknown'`, `mode: 'passthrough'`).
- **Never** block the request path.

---

## Contract Tests

- `tests/unit/universal-prompt-cache.test.js`:
  - Anthropic capability → `NATIVE` with marker metadata
  - OpenAI capability → `NATIVE` auto
  - No-cache provider + deterministic request → `EXACT`
  - Tool-call request → never `EXACT`/`SEMANTIC`
  - Streaming request → never `EXACT`
  - Empty tenantId → `NONE`
  - Thrown capability error → `NONE` (fail-open)
