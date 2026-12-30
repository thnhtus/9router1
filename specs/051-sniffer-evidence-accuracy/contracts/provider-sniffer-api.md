# Contract: Provider Sniffer API (additive changes)

**Feature**: `051-sniffer-evidence-accuracy`
**Surface**: existing route `src/app/api/provider-sniffer/route.js` — **no new route file and no change to `/v1/web/*`**.
**Auth/posture**: unchanged. Dashboard cookie session with the same protection as neighboring dashboard APIs; the route keeps `export const dynamic = "force-dynamic"`. No API-key/bearer auth is added.

All changes are **additive**: existing request fields, response fields, action names, status codes, and the `{ error }` error envelope are preserved. Unknown actions still return `400 { error }`.

---

## 1. `GET /api/provider-sniffer`

Unchanged envelope:

```json
{ "providers": [/* SnifferProvider */], "settings": { }, "stats": { } }
```

Additive provider fields (may be absent on old records):

- `catalogProfile?: CatalogDirectoryProfile` — see [../data-model.md](../data-model.md#2-catalogdirectoryprofile).
- `freeCheck?: BillingVerdict` — existing object plus optional `sources`, `quotes`, `facts`, `conflicts`, `completeness`, `cache`, `evidenceVersion`.

`stats` shape is unchanged. The response remains a superset; clients that ignore unknown fields behave as before.

---

## 2. `POST /api/provider-sniffer`

`Content-Type: application/json`. The dispatcher keeps all existing actions (`add`, `verify`, `checkFree`, `checkFreeAll`, `audit`, `updateStatus`, `generateDraft`, `install`, `logo`, `crawlLogos`, `scan`, `delete`). Only the following are extended.

### 2.1 `checkFree` — extended

**Request**

```json
{
  "action": "checkFree",
  "id": "openrouter",
  "evidence": "optional REA/agent-provided text",
  "evidenceSource": "rea",
  "forceRefresh": false
}
```

| Field | Required | Behavior |
|---|---|---|
| `id` | yes | provider id; `404 { error }` if missing/unknown (unchanged) |
| `evidence` | no | Explicit evidence text. When present and non-empty, collection and the evidence cache are skipped (existing REA path); `evidenceSource` defaults to `"rea"`. |
| `evidenceSource` | no | Existing label, default `"rea"` for explicit evidence. |
| `forceRefresh` | no | Default `false`. When `true`, cached source content is bypassed and sources are refetched; the fresh verdict/evidence replaces the stored one. Ignored when explicit `evidence` is supplied. |

**Response `200`**

```json
{
  "ok": true,
  "verdict": {
    "freeUsable": "yes | no | unknown",
    "confidence": 0.82,
    "source": "jev:oc/jev-1.13-free | judge:<model> | heuristic | audit:manual | no-evidence",
    "judgeModel": "oc/jev-1.13-free",
    "evidence": "≤1500 char excerpt (unchanged field)",
    "evidenceSource": "fetch | rea",
    "checkedAt": "2026-12-30T12:00:00.000Z",
    "attempts": [{ "model": "oc/jev-1.13-free", "error": "..." }],

    "evidenceVersion": 1,
    "sources": [
      { "url": "https://openrouter.ai/models?order=newest", "kind": "pricing",
        "via": "reader", "status": "ok", "chars": 3812, "fetchedAt": "..." }
    ],
    "quotes": [
      { "text": "No credit card required ...", "sourceUrl": "https://openrouter.ai/...",
        "sourceKind": "pricing", "signal": "no-card" }
    ],
    "facts": {
      "cardRequiredForApi": false,
      "cardRequiredForPlayground": null,
      "trialRequiresCard": false,
      "noCardStatement": "...",
      "billingStatement": null,
      "pricingSignals": ["..."],
      "catalogSignals": { "freeTier": "truly_free", "signupRequirement": "no", "verified": true }
    },
    "conflicts": [],
    "completeness": {
      "hasPricingContent": true, "hasBillingStatement": false, "hasNoCardStatement": true,
      "sourceCount": 2, "decisive": true
    },
    "cache": { "enabled": true, "hits": 1, "misses": 2, "bypassed": false, "ttlHours": 12 }
  },
  "provider": { "/* updated SnifferProvider */": "" }
}
```

**Behavioral rules**

- When `verdict.freeUsable === "no"`, the route sets `provider.status = "ignored"` exactly as today.
- The route persists the whole verdict object (additive fields included) via the existing KV write.
- Collection/judge failures are captured **inside** the verdict (`source:"heuristic"|"no-evidence"`, `attempts`, `error`) and still return `200`; the route returns `500 { error }` only for unexpected dispatcher/storage errors.
- Response time may be higher than a plain judge call because collection runs first; callers MUST tolerate the existing long timeout behavior. No new server-sent events are introduced.

### 2.2 `checkFreeAll` — extended (additive flag only)

**Request**

```json
{ "action": "checkFreeAll", "forceRefresh": false }
```

- `forceRefresh` is passed to each per-provider check; default `false`.
- The response shape is **unchanged**:

```json
{ "ok": true, "results": { "checked": 0, "skipped": 0, "yes": 0, "no": 0, "unknown": 0 } }
```

- Already-`yes` providers remain skipped (existing semantics). Per-provider errors are counted as `unknown` and the loop continues (existing behavior). This batch endpoint still writes once at the end; the dashboard combined flow continues to use sequential single `checkFree` calls for per-provider persistence/progress.

### 2.3 `scan` — response unchanged, stored records enriched

**Request**: `{ "action": "scan" }`.
**Response (unchanged)**: `{ "ok": true, "added": number, "scanned": number, "updatedAt": string }`.

After the scan, catalog providers carry `catalogProfile` (see data model). Existing operator state and `addedAt` are preserved. The scan itself does **not** run free checks.

### 2.4 `updateSettings` — OPTIONAL additive action (only if a settings control is built)

The v1 evidence tuning defaults are code constants with optional KV overrides; no settings UI is required by the spec. If an operator control is added, the same route accepts a whitelisted patch:

```json
{ "action": "updateSettings",
  "settings": { "evidenceMode": "auto", "evidenceTtlHours": 12,
                "evidenceMaxSources": 6, "evidenceMaxChars": 12000,
                "evidenceDiscovery": true, "evidenceSearchDiscovery": true } }
```

**Response**: `{ "ok": true, "settings": { /* merged settings */ } }`.

Validation: unknown keys are dropped; values are clamped/coerced per [data-model §6](../data-model.md#6-sniffersettings-extensions); non-whitelisted keys (e.g. `lastScanAt` is server-managed) are ignored or preserved, never replaced by client input. Without this action, editing the KV `settings` object directly is the operator override path.

---

## 3. Client → server usage contract (dashboard)

- Combined **Scan Free-LLM** flow stays client-orchestrated: `scan` → `crawlLogos` → GET list → sequential `checkFree` per id. The only change is the optional `forceRefresh` on the manual **Re-check fresh** button; the combined flow uses default caching.
- The detail modal reads the additive `freeCheck.sources/quotes/facts/conflicts/completeness/cache` and `catalogProfile`; it MUST render gracefully when any are absent (old records).
- The client MUST NOT send provider credentials or API keys to any evidence endpoint; evidence collection uses server-side provider configuration only.

## 4. Compatibility / non-goals

- No field is renamed or removed; `freeCheck.evidence` remains a ≤1500-char string.
- No new public `/v1` endpoint and no change to web-fetch/search API contracts.
- No authentication or CORS change.
- The install action's `409` gate response and `force: true` override are unchanged.
