# Data Model: Provider Sniffer Billing Evidence Accuracy

**Feature**: `051-sniffer-evidence-accuracy`
**Date**: 2026-12-30
**Storage reality**: Provider Sniffer data is stored as JSON rows in the existing `kv` table under scope `providerSniffer` (`providers` = array, `settings` = object) via `makeKv("providerSniffer")`. **This feature adds optional JSON fields only — no SQL migration, no new table.** Raw page content is cached in process memory and is never written to SQLite.

All new fields are optional and additive so pre-feature records, older server code, and the existing 17 tests remain valid.

---

## 1. Entity overview

```text
SnifferProvider (existing record, extended)
├── catalogProfile?        CatalogDirectoryProfile   (NEW, capped)
├── freeCheck?             BillingVerdict            (EXTENDED additively)
│   ├── evidence           string ≤1500              (existing, unchanged)
│   ├── sources?           EvidenceSourceRef[]        (NEW, capped)
│   ├── quotes?            EvidenceQuote[]            (NEW, capped)
│   ├── facts?             BillingFacts               (NEW, capped)
│   ├── conflicts?         string[]                   (NEW, capped)
│   ├── completeness?      EvidenceCompleteness       (NEW)
│   └── cache?             CacheReport                (NEW)
└── (status / installedAt / addedAt / ... unchanged)

EvidenceBundle (transient per check; not stored whole)
├── providerId, collectedAt, mode
├── sources: CollectedSource[]     (full text lives only in memory cache)
├── selectedChunks: EvidenceChunk[]
├── facts, conflicts, completeness
└── cache: CacheReport

EvidenceCacheEntry (in-memory only)
└── key=source URL → { text, via, fetchedAt, expiresAt, chars }

EvaluationCase (test fixture, not runtime data)
└── tests/fixtures/provider-sniffer/cases/<id>/{page.html, expected.json}

SnifferSettings (existing KV object, extended)
└── evidenceMode?, evidenceTtlHours?, evidenceMaxSources?, evidenceMaxChars?
```

---

## 2. `CatalogDirectoryProfile`

Third-party curated attributes copied from `free-llm.com/catalog.json` during scan. Stored on the provider as `provider.catalogProfile`.

| Field | Type | Source / meaning | Validation |
|---|---|---|---|
| `freeTier` | `"truly_free" \| "trial_credits" \| string` | catalog `free_tier` | optional string; unknown values preserved as-is, never mapped to a verdict |
| `signupRequirement` | `"no" \| "registration" \| "phone_verification" \| "credit_card" \| string` | catalog `signup_requirement` | optional string |
| `verified` | `boolean` | catalog `verified` | coerced boolean; default `false` when missing |
| `needs` | `string[]` | catalog `needs` | array of strings; default `[]`; cap 10 items |
| `credits` | `string \| number \| null` | catalog `credits` | preserved as scalar; stringified only for display |
| `creditsDuration` | `string \| null` | catalog `credits_duration` | ≤ 200 chars |
| `rateLimit` | `string \| null` | catalog `rate_limit` | ≤ 300 chars (also mirrored into existing `notice`) |
| `dailyLimit` | `string \| null` | catalog `daily_limit` | ≤ 600 chars (also mirrored into `notice`) |
| `detailUrl` | `string \| null` | catalog `url` (curated detail page) | must be `http(s)` and pass the public-URL gate before fetch |
| `catalogUpdatedAt` | `string \| null` | catalog top-level `updated_at`/`generated_at` | ISO-ish string, not validated strictly |
| `mappedAt` | `string` | when this profile was written | ISO timestamp, server-generated |

**Merge rules**

- On scan, a new profile object replaces the previous `catalogProfile` for a catalog provider (the catalog is authoritative for its own attributes), but **never** writes `status`, `installedAt`, `addedAt`, `freeCheck`, or operator notes.
- Manual providers (not from catalog) have no `catalogProfile`.
- The profile is a **prior**, not a verdict: it is rendered into judge context and shown in the UI, but `passesFreeGate` does not read it.

**Size cap**: serialized `catalogProfile` ≤ 2 KB; long limit strings are truncated at the field limits above.

---

## 3. Evidence collection entities (transient + persisted summary)

### 3.1 `EvidenceSourceKind` / retrieval `via`

- `kind`: `"provider-page" | "pricing" | "curated-detail" | "discovered-page" | "search-discovered"`.
- `via`: `"browser" | "reader" | "static" | "gateway:<providerId>" | "cache" | "rea" | "none"`.

### 3.2 `CollectedSource` (transient; full text in bundle/cache)

| Field | Type | Notes |
|---|---|---|
| `url` | `string` | final URL after redirects (validated public) |
| `requestedUrl` | `string` | original URL before redirect |
| `kind` | `EvidenceSourceKind` | |
| `via` | `string` | retrieval/extraction method that produced usable text |
| `status` | `"ok" \| "empty" \| "failed" \| "blocked" \| "skipped"` | |
| `chars` | `number` | retained text length |
| `fetchedAt` | `string` | ISO timestamp |
| `error` | `string?` | ≤ 300 chars, no secrets |
| `text` | `string?` | full extracted text; **not persisted** on the provider |

### 3.3 `EvidenceChunk`

A relevance-selected fragment sent to the judge and used for quotes.

| Field | Type | Notes |
|---|---|---|
| `sourceUrl` | `string` | attribution |
| `sourceKind` | `EvidenceSourceKind` | |
| `heading` | `string?` | nearest section heading (e.g. "Pricing", "FAQ") |
| `text` | `string` | ≤ 2 000 chars per chunk |
| `score` | `number` | billing-relevance score (internal) |
| `containsTable` | `boolean` | table/tier structure retained |

**Selection rule**: score by billing intent terms and table/plan structure; keep the highest-scoring chunks until the evidence budget (default 12 000 chars) is filled; always keep chunks containing affirmative/negated card/payment statements and pricing tables; preserve source labels. Blind prefix truncation is not used for the judge input.

### 3.4 `EvidenceQuote` (persisted)

| Field | Type | Validation |
|---|---|---|
| `text` | `string` | 40–280 chars, trimmed, secret-redacted |
| `sourceUrl` | `string` | required |
| `sourceKind` | `EvidenceSourceKind` | |
| `signal` | `"card-required" \| "no-card" \| "trial-card" \| "pricing" \| "other"` | deterministic label |

Cap: **3 quotes** per verdict.

### 3.5 `BillingFacts` (persisted, all optional arrays/strings)

| Field | Type | Meaning |
|---|---|---|
| `cardRequiredForApi` | `boolean \| null` | affirmative API-billing requirement detected |
| `cardRequiredForPlayground` | `boolean \| null` | card mentioned only for playground/demo |
| `trialRequiresCard` | `boolean \| null` | trial/credits gated by card |
| `noCardStatement` | `string?` | best explicit no-card sentence (redacted) |
| `billingStatement` | `string?` | best affirmative billing sentence (redacted) |
| `pricingSignals` | `string[]` | ≤ 5 short price/limit/plan snippets, ≤ 160 chars each |
| `catalogSignals` | `object?` | compact `{ freeTier, signupRequirement, verified }` copied from profile |

### 3.6 `Conflict` markers

`conflicts: string[]` — short codes, cap 5, e.g.:

- `"catalog-free-vs-site-card"`
- `"playground-free-vs-api-card"`
- `"trial-credits-vs-no-card"`
- `"sources-disagree"`

### 3.7 `EvidenceCompleteness`

```ts
{
  hasPricingContent: boolean,   // pricing/plan/table signal present
  hasBillingStatement: boolean, // explicit card/payment sentence present
  hasNoCardStatement: boolean,
  sourceCount: number,          // successful sources
  decisive: boolean,            // enough for a confident judge/verdict
  reason?: string               // e.g. "no-evidence" | "all-sources-failed" | "thin-content"
}
```

### 3.8 `CacheReport`

```ts
{ enabled: boolean, hits: number, misses: number, bypassed: boolean, ttlHours: number }
```

---

## 4. Extended `BillingVerdict` (`provider.freeCheck`)

The existing object shape is preserved (`freeUsable`, `confidence`, `source`, `judgeModel`, `evidence`, `evidenceSource`, `checkedAt`, `attempts`, optional `error`, `judgeChoice`, `freeTier`, `auditReason`). Additive fields:

| Field | Type | Cap / rule |
|---|---|---|
| `sources` | `EvidenceSourceRef[]` | ≤ 6 refs: `{ url, kind, via, status, chars, fetchedAt }` (no full text) |
| `quotes` | `EvidenceQuote[]` | ≤ 3 |
| `facts` | `BillingFacts` | one object |
| `conflicts` | `string[]` | ≤ 5 |
| `completeness` | `EvidenceCompleteness` | one object |
| `cache` | `CacheReport` | one object |
| `evidenceVersion` | `1` | allows future shape changes |

**Size budget**: `freeCheck` serialized ≤ **12 KB** total (including the legacy 1 500-char `evidence`). If a cap is exceeded, drop in order: `pricingSignals` → older `quotes` beyond 1 → `sources` beyond 3 → truncate `evidence` to 1 500 (existing cap). Never drop `freeUsable/source/confidence/checkedAt`.

### Verdict state transitions (unchanged policy)

```text
                         evidence + judge chain
 (none) ───────────────────────────────────────► yes | no | unknown
   ▲                                              │    │     │
   │ manual audit                                 │    │     │
 audit:manual (free|ignore|unknown)               │    │     │
                                                  │    ▼     ▼
                                                  │ status=ignored (no)
                                                  ▼
                                       passesFreeGate? (unchanged rule)
                                       jev:/judge: confidence ≥ 0.6
                                       OR audit:manual freeTier=free
```

- `freeUsable="no"` → route sets `provider.status="ignored"` (existing behavior, unchanged).
- `yes` from `jev:`/`judge:` ≥ 0.6 → gate passes; heuristic `yes` never passes.
- New evidence fields do **not** alter `passesFreeGate`.

---

## 5. `EvidenceCacheEntry` (in-memory)

```ts
Map<string, { text: string; via: string; fetchedAt: number; expiresAt: number; chars: number }>
```

- Key: normalized source URL (strip tracking params, lowercase host, preserve path).
- Defaults: TTL **12 h**, max **256** entries, max **20 000** chars/entry.
- On read: miss if absent or `Date.now() > expiresAt`; expired entry deleted.
- On write: evict expired, then oldest-`fetchedAt` until within capacity.
- `forceRefresh` bypasses reads and overwrites after fetch.
- Cache is best-effort: any error behaves as a miss; no cache error may fail a check.
- Process memory only → empty after restart (documented; repeat-run metric measured within one server lifetime).

---

## 6. `SnifferSettings` extensions

Existing `{ autoScan, lastScanAt }` gains optional fields with server-side defaults merged on read:

| Key | Type | Default | Validation |
|---|---|---|---|
| `evidenceMode` | `"free" \| "auto" \| "enhanced"` | `"auto"` | unknown → `"auto"` |
| `evidenceTtlHours` | `number` | `12` | clamp 1–72 |
| `evidenceMaxSources` | `number` | `6` | clamp 2–10 (base + curated + discovered) |
| `evidenceMaxChars` | `number` | `12000` | clamp 4000–24000 |
| `evidenceDiscovery` | `boolean` | `true` | same-site link discovery |
| `evidenceSearchDiscovery` | `boolean` | `true` | only acts when a search provider is configured |

Settings are stored in the same KV `settings` object; no migration (missing keys fall back to defaults).

---

## 7. `EvaluationCase` fixture model

```text
tests/fixtures/provider-sniffer/cases/<case-id>/
├── page.html        # saved provider page (or page.md for reader output)
├── page.md?         # optional reader/markdown capture
└── expected.json
```

`expected.json`:

```json
{
  "id": "card-required-pricing-table",
  "tags": ["card-required", "table", "pricing"],
  "sourceUrl": "https://example.com/pricing",
  "billingSignal": "no",
  "freeUsable": "no",
  "mustContain": ["credit card"],
  "mustNotForceNo": false,
  "tableRowsExpected": 3,
  "notes": "Pricing table with a required payment method column"
}
```

- `billingSignal` = expected deterministic signal; `freeUsable` = expected end verdict **only** for cases with a stubbed/recorded judge (offline corpus otherwise scores extraction + signal, not the live model).
- Corpus index: `tests/fixtures/provider-sniffer/corpus.json` listing case ids + strata (`truly_free`, `trial_credits`, `credit_card`, `phone`, `negation`, `playground-vs-api`, `table`, `dynamic`).
- Baseline and post reports are generated JSON + Markdown in the spec folder; fixtures are the durable regression asset.

---

## 8. Backward compatibility

- Old provider records without `catalogProfile`/new `freeCheck` fields render exactly as before; the client treats missing arrays as empty.
- Old `freeCheck` objects (only `evidence` string) remain valid.
- The route response is a superset; no field is renamed or removed.
- No change to the `kv` schema, SQL migrations, or the `providers` array envelope.
