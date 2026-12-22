# Contracts: Request-Shaping Pre-Check Integration (existing engine APIs consumed by the feature)

Module: `open-sse/services/contextLimitPrecheck.js`, `open-sse/services/accountFallback.js`, `open-sse/services/combo.js`

These are existing, stable engine APIs the feature wires together. No signature changes.

---

## `estimateRequestPromptTokens(body: object): number`

Estimates prompt tokens from the request body (heuristic: text chars / 4 + schema chars / 5).

**Parameters**:
- `body` — request body (OpenAI/Responses/Anthropic/Gemini shapes).

**Returns**: `number` (0 when no text and no schema).

---

## `getEffectivePromptLimit(provider: string, model: string): number | null`

Returns the effective prompt token limit for `(provider, model)`: runtime-learned limit → provider override → capability `contextWindow`; `null` when unknown.

---

## `checkFallbackError(status: number, errorText: string, backoffLevel?: number, provider?: string | null): { shouldFallback: boolean, cooldownMs: number, newBackoffLevel?: number, requestScoped?: boolean, kind?: string }`

Classifies an upstream error: account-scoped (quota/credential/transient, with cooldown) vs request-scoped (unmatched 4xx except 401/402/403/429 → `requestScoped: true`).

---

## `isMemberBenched(comboName: string, model: string, now?: number): boolean`

Whether `model` is currently benched (bench window active) for the combo.

**Note**: after the feature, member health/bench state is keyed by model (shared across nested combos) — callers should read state via the model-keyed store rather than per-combo lookup.
