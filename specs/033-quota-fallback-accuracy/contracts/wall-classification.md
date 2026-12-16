# Contract — Wall Classification (quota-related block messages)

Applies to `open-sse/services/quota/wall.js` (`classifyWall`, `parseWall`, `wallReading`) and the `fallback.readings[]` entry with `origin: "quota-wall"`.

## Classification precedence

1. **Auth/credential wording** (401/403/unauthorized/token expired/invalid key/cookie invalid/…): kind `auth` → **never** rendered as a quota wall (`wallReading` returns null).
2. **Quota/allowance/credit/limit wording**: kind `allowance` (numeric allowance parsed) or `payment` (`insufficient credit(s)`, `credits exhausted`, `top up`, `billing`, 402 …) → **quota wall**, even when the upstream status is 403/402. A named allowance outranks the payment check.
3. **Rate-limit wording** (`429`, `rate limit`, `too many requests`, `throttle`): kind `throttle`.
4. **Non-quota model/resource errors** — `model not found`, `does not exist`, `not activated`, `unknown model`, `not supported`, `invalid request`, `context length`, `bad request` (400/404 family): **no wall** — `parseWall` returns `null`; the tracker falls back to the next lane (`local-usage` or `unavailable`).
5. **Unrecognised block text with no quota/rate-limit signal**: **no wall** (previously defaulted to throttle).

## Reset extraction

- Reset instant precedence unchanged: message-named reset → persisted cooldown (`rateLimitedUntil`) → earliest active model lock. Never invented; `resetAtMs` null when unknown.

## Reading shape (`fallback.readings[]`, `origin: "quota-wall"`)

- fields per spec 008: `supported: true`, `quotas` (only when a numeric allowance is named — used=limit, total=limit), `resetAt`, `recordedAt`, `lapsed`, `message`, `detail { kind, limit, unit, window }`.
- A live wall names the block; a race between wall and other lanes keeps precedence wall → header → budget → usage.
- No quota-wall reading may be produced for a connection whose last error is a non-quota model/config/auth message.

## Required test matrix (unit)

| lastError text (summary) | status | expected |
|---|---|---|
| "account has not activated the model X" | 404 | no wall (`parseWall` → null) |
| "The requested model does not exist" | 404 | no wall |
| "The requested model is not supported" | 400 | no wall |
| "Unknown model: ..." | 400 | no wall |
| "Insufficient credits. Please top up" | 402 | wall kind payment |
| "MODEL_NOT_IN_PLAN: ... available in Pro" | 403 | wall (payment/allowance per content, not auth) |
| "Insufficient user quota, remaining: $0" | 403 | wall |
| "The usage limit has been reached" | 429 | wall throttle |
| "Invalid API key / unauthorized / token expired" | 401/403 | auth → not rendered |
| "daily limit of 60 free-model requests, resets at 00:00 UTC" | 429 | allowance limit=60 unit=requests window=day reset 00:00 UTC |
