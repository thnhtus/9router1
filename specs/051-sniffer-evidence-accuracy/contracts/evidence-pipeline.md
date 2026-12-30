# Contract: Evidence Collection & Classification Pipeline (internal)

**Feature**: `051-sniffer-evidence-accuracy`
**Scope**: app-side modules under `src/lib/provider-sniffer/` plus the existing `src/lib/providerSniffer.js` barrel. This is an **internal module contract** between the route, the barrel, and the new helpers — not a public HTTP API.

The pipeline preserves the existing entry points used by the route and tests:

- `scanFreeLlmCatalog()`
- `checkFreeUsable(candidate, opts)`
- `passesFreeGate(provider)`
- `billingHeuristic(text)`, `htmlToText(html)` (existing exports, behavior preserved)

---

## 1. Data flow

```text
scanFreeLlmCatalog
  └─ buildCatalogProfile(src) ──► provider.catalogProfile

checkFreeUsable(candidate, opts)
  ├─ if opts.evidence (REA) ──► use it directly (no collection/cache)
  └─ collectEvidence(candidate, { forceRefresh, settings })
        ├─ buildSourcePlan(candidate)         base + curated detail + discovered URLs
        ├─ for each URL (bounded, polite):
        │     cache.get → sourceFetchers.fetchSource(url) → cache.set
        ├─ extractHtmlEvidence / reader text
        ├─ discoverBillingUrls (same-site anchors; optional search)  [bounded]
        ├─ selectChunks (relevance + tables + budget)
        ├─ detectBillingSignal + extractQuotes/Facts
        └─► EvidenceBundle
  ├─ buildJudgeState(candidate, bundle)       includes catalog profile + selected chunks
  ├─ JUDGE_CHAIN (unchanged order/fallback)
  ├─ context-aware billing override (D5)
  └─ final verdict + sources/quotes/facts/conflicts/completeness/cache
```

**Hard invariant**: `collectEvidence` and every helper it calls MUST NOT throw to `checkFreeUsable`; failures become `status:"failed"` sources and/or `completeness.reason`. `checkFreeUsable` retains its current "always resolves to a verdict object" contract.

---

## 2. Module contracts

### 2.1 `evidenceCache.js`

```ts
createEvidenceCache({ ttlHours = 12, maxEntries = 256, maxChars = 20000 })
  .get(url: string): CachedSource | null          // expired/missing → null (and deletes)
  .set(url: string, value: { text, via }): void   // truncates text to maxChars; evicts LRU/oldest
  .has(url): boolean
  .clear(): void
```

- Key normalization: lowercase host, strip `www.`? — **do not** strip `www.` if it changes origin; only remove tracking params (`utm_*`, `ref`, `gclid`, `fbclid`) and trailing slash for path-empty URLs.
- Time source injectable (`now?: () => number`) for tests.
- All methods fail safe: a cache error behaves as a miss/no-op.

### 2.2 `htmlEvidence.js`

```ts
htmlToStructuredText(html: string, baseUrl: string): {
  text: string,                 // table-aware, list/card-preserving readable text
  tables: Array<{ rows: string[][]; markdown: string }>,
  jsonLd: unknown[],            // parsed application/ld+json blocks (invalid blocks skipped)
  links: Array<{ href: string; text: string }>,
}

detectBillingSignal(text: string): {
  signal: "affirmative-card" | "no-card" | "mixed" | "unknown",
  matches: Array<{ phrase: string; kind: "billing" | "no-card"; negated: boolean; sentence: string }>,
}

selectChunks(input: {
  sources: Array<{ url: string; kind: string; text: string; tables?: Table[] }>,
  budgetChars: number,
}): EvidenceChunk[]

extractQuotes(chunks: EvidenceChunk[], limit = 3): EvidenceQuote[]
extractFacts(chunks: EvidenceChunk[], catalogProfile?): BillingFacts
redactSecrets(text: string): string
```

Rules:

- `htmlToText` (existing export) stays unchanged; the new converter is additive and used by the static/browser extraction path.
- Table serialization emits one line per row with cell separators (` | `) and a header separator where `<th>` exists, preserving column order; nested tables are flattened depth-first without dropping cells.
- `detectBillingSignal` evaluates each match within its sentence/window. Negation cues within ~60 chars before the phrase (`no`, `not`, `never`, `without`, `don't`, `doesn't`, `isn't`, `aren't`, `won't`, `unlikely`) or question/FAQ/nav context mark a mention `negated:true`. An affirmative API-billing clause (including the second clause of a playground/API contrast) yields `affirmative-card`.
- `redactSecrets` masks common key patterns (e.g. `sk-...`, `AIza...`, `Bearer ...`, long hex/base64 credentials) before quotes/persistence/third-party send.

### 2.3 `catalogProfile.js`

```ts
buildCatalogProfile(src: CatalogJsonProvider): CatalogDirectoryProfile
catalogDetailEvidence(profile): { url: string; kind: "curated-detail" } | null
parseCuratedDetail(html: string, providerId: string, providerName: string):
  { summary: string | null; providerSection: string | null; jsonLdDescription: string | null }
```

- Field mapping and caps per [data-model §2](../data-model.md#2-catalogdirectoryprofile).
- Detail parsing MUST isolate provider-specific content: prefer JSON-LD `description`; when parsing the shared comparison table, select the row/section whose link or text matches the provider slug/name and MUST NOT merge other providers' rows into this provider's evidence.

### 2.4 `pageDiscovery.js`

```ts
discoverSameSiteBillingUrls(input: {
  baseUrls: string[];
  pages: Array<{ url: string; links: Array<{ href: string; text: string }> }>;
  maxExtra?: number;            // default 2
}): string[]                    // absolute, de-duped, public-URL validated

discoverViaSearch(query: string, ctx: SearchContext): Promise<string[]>
```

- Link scoring terms: `pricing`, `price`, `plan`, `billing`, `payment`, `credit`, `free`, `faq`, `docs`, `documentation`, `signup`, `sign-up`, `account`.
- Same-site only (same registrable host or subdomain of the provider's own host); drop anchors, mailto/tel, assets, and already-selected URLs.
- `discoverViaSearch` dynamically reuses `handleSearchCore` + configured credentials; returns `[]` on any absence/error. Query form: `site:<host> pricing OR billing OR "credit card"`.
- Total extra pages ≤ `evidenceMaxSources - base count` and never > 2 discovery hops (v1 = one hop from known pages).

### 2.5 `sourceFetchers.js`

```ts
assertFetchableUrl(rawUrl: string): URL          // throws on non-http(s)/private/metadata literal
fetchSource(url: string, ctx: FetchContext): Promise<{
  text: string | null; via: string; status: "ok"|"empty"|"failed"|"blocked"; error?: string;
}>
fetchViaBrowser(url): Promise<string | null>     // existing renderLocalText behavior
fetchViaReader(url): Promise<string | null>      // existing GET https://r.jina.ai/<url> contract
fetchViaStatic(url): Promise<string | null>      // safe static fetch + structured conversion
fetchViaConfiguredGateway(url, settings): Promise<{ text: string; via: string } | null>
```

Ordering / compatibility:

- The zero-configuration per-URL order remains **browser → hosted reader GET → static**, preserving the test-visible first global fetch `https://r.jina.ai/<encoded-url>` when browser rendering is unavailable.
- Gateway providers are invoked only in `auto` rescue/enrichment (weak/empty free bundle) or `enhanced` mode; the default green path performs no credential scan before the first reader GET.
- Every fetch has the existing timeouts; redirects are re-validated through `assertFetchableUrl`.
- `assertFetchableUrl` uses the synchronous literal guard from `@/shared/utils/ssrfGuard.js` (`assertPublicUrl`) so unit tests stay offline; the DNS-resolving guard is optional in the production static path.

### 2.6 `collectEvidence.js`

```ts
collectEvidence(candidate: SnifferProvider, opts?: {
  forceRefresh?: boolean;
  settings?: Partial<SnifferSettings>;
  cache?: EvidenceCache;         // injectable for tests
  now?: () => number;
}): Promise<EvidenceBundle>
```

`EvidenceBundle` (transient):

```ts
{
  providerId: string,
  collectedAt: string,
  mode: "free" | "auto" | "enhanced",
  sources: CollectedSource[],
  chunks: EvidenceChunk[],
  combinedText: string,          // labeled chunks joined, ≤ evidenceMaxChars
  facts: BillingFacts,
  conflicts: string[],
  completeness: EvidenceCompleteness,
  cache: CacheReport,
}
```

- URL plan order: curated detail (if present) is collected **after** the provider's own base URLs so the existing first-fetch contract for plain candidates is unchanged; base URLs = `[pricingUrl, website, /pricing]` as today; then ≤ 2 discovered.
- Per-provider source fetch concurrency ≤ 2 (politeness); the provider batch itself stays sequential.
- `combinedText` is what `checkFreeUsable` slices to the judge budget; each chunk is prefixed with its source label.
- When all sources fail: return an empty bundle with `completeness.reason = "all-sources-failed"`; `checkFreeUsable` maps this to the existing `no-evidence`/heuristic behavior rather than throwing.

---

## 3. Judge integration contract

`checkFreeUsable(candidate, opts)` keeps its signature and returned base fields. Internally:

1. Explicit `opts.evidence` → current REA behavior (`evidenceSource: opts.evidenceSource || "rea"`), no cache/collection.
2. Otherwise call `collectEvidence`; use `bundle.combinedText` as evidence and attach the bundle's `sources/quotes/facts/conflicts/completeness/cache` to the returned verdict.
3. Judge state text gains a clearly delimited **Catalog reference (third-party claim, verify against evidence)** block from `candidate.catalogProfile` when present; the judge question and `JUDGE_CHAIN` are unchanged.
4. Override logic:
   - `detectBillingSignal(evidence).signal === "affirmative-card"` AND judge choice ≠ `"no"` → existing safety override to `no` (source `heuristic`, keep `judgeChoice`).
   - Negated/question-only matches MUST NOT trigger the override.
   - Final all-judges-down fallback still calls `billingHeuristic(evidence)`; heuristic results never pass `passesFreeGate`.
5. Returned object stays JSON-serializable and within the 12 KB persisted cap (truncation order in data-model §4).

---

## 4. Test doubles / determinism contract

- Modules MUST accept injected `cache`, `fetch` (via existing global stub), and `now` so tests need no network.
- Dynamic imports of `open-sse/handlers/fetch`, search, and auth MUST be catchable; tests can leave them unmocked and the adapter resolves to `null`/`[]`.
- Existing mocks (`kvStore`, `lazyRuntime`, `browserExecutableCheck`, `@/sse/services/model`) continue to work because browser/model code paths keep importing the same modules.
- Fixture-based extraction tests read local files only; any test that performs real network or real judge calls MUST be opt-in (the eval script's `--live-judge` / `--live-fetch` flags), never part of the default vitest run.
