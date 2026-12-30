# Research: Provider Sniffer Billing Evidence Accuracy

**Date**: 2026-12-30
**Feature**: [spec.md](./spec.md) (`051-sniffer-evidence-accuracy`)
**Status**: Technical options analysis + Phase 0 decisions. Sections 1–4 are background; **Section 5 records the resolved architecture decisions (D1–D10) that `plan.md` follows**. The feature contract remains `spec.md`.

---

## 1. Current implementation (code anchors)

All paths in `src/lib/providerSniffer.js` unless noted.

### 1.1 Evidence collection chain

- `gatherBillingEvidence(candidate)` (~L318): builds URL list `[pricingUrl, website, new URL("/pricing", website)]`, de-dupes, takes first **3**, joins chunks as `[url] text`.
- `fetchPageEvidence(u)` (~L296), first non-empty wins (no merge):
  1. `renderLocalText(u)` (~L277): shared headless Chromium via `playwright-core` + `launchChromiumWithFallback` / `resolveSystemChromeExecutable`; context UA; `goto(domcontentloaded, 30s)` + fixed `waitForTimeout(1500)`; returns `document.body.innerText` sliced **4000**; browser closes after 60s idle.
  2. `https://r.jina.ai/<u>` GET with browser UA, 30s timeout, text sliced **4000**.
  3. Raw `fetch(u)` browser UA, 12s timeout → `htmlToText(html)` sliced **2000**.
- `htmlToText` (~L229): regex strip `script/style/noscript`, strip all tags, decode `&nbsp;`/`&amp;`, collapse whitespace. Tables are flattened with no column preservation.
- `checkFreeUsable(candidate, opts)` (~L389):
  - `evidence = String(opts.evidence || await gatherBillingEvidence(candidate)).slice(0, 6000)`; empty → `{ freeUsable:"unknown", source:"no-evidence" }`.
  - `base.evidence = evidence.slice(0, 1500)` — only **1500 chars persisted** on the verdict.
  - Judge chain `JUDGE_CHAIN` (~L337): `oc/jev-1.13-free`, `ocz/jev-1.13-free`, `nace/drex-max`, `ollama/clef-flash`, `cloudflare-ai/@cf/cloudflare/clef-flash`. `judgeOnce` (~L346) calls `handleSystemoneCore` with a single yes/no/unknown question, `timeoutMs: 20000`.
  - Billing override: if judge `choice !== "no"` and `billingHeuristic(evidence) === "no"` → force `freeUsable:"no", source:"heuristic", judgeChoice`.
  - If every judge throws → final `billingHeuristic(evidence)` with `source:"heuristic"`, `judgeModel:null`, `attempts[]`, `error`.
- `billingHeuristic` (~L244):
  - `NO_BILLING_RE = /(no credit card|without a credit card|no card required|no payment required|free forever)/i`
  - `BILLING_RE = /(add (a )?(credit card|billing|payment method)|payment method required|billing required|requires? (a )?(credit card|payment method))/i`
  - Billing wins unconditionally.

### 1.2 Known defect: negation-blind override

`BILLING_RE` matches the phrase inside negated/FAQ/nav text. Example:

> "You don't need to **add a credit card** to start."

contains `add a credit card` → `billingHeuristic` returns `"no"` → the override forces `no` even when the judge answered `yes`. Same risk for FAQ questions ("Do I need to add a credit card?") and nav/button labels. The original comment shows the regex was designed for the mixed case *"no card for playground, add payment for API keys"*, but it does not model negation or context. This is a likely **false-card** source (true free providers marked billing-required → status `ignored`).

### 1.3 Truncation math

Per-page caps 4000/4000/2000; total judge input **6000 chars from the start of the joined chunks**; persisted excerpt **1500**. Because the website chunk is appended before `/pricing`, homepage nav/hero/marketing can consume most of the budget and push the actual pricing table out. "First successful source wins" also means a nav-heavy rendered page blocks cleaner reader output.

### 1.4 Catalog data already downloaded but mostly discarded

`scanFreeLlmCatalog()` (~L504) fetches `https://free-llm.com/catalog.json` (browser UA required — bare undici/curl UA gets Cloudflare 403). The mapped `entry` (~L531) keeps only:

- `id=src.slug`, name, website, constructed `baseUrl` (`base_url + /chat/completions`), `validateUrl` (`/models`), `notice = [rate_limit, daily_limit]`, models (first 12), status, timestamps.

It **discards** `free_tier`, `signup_requirement`, `verified`, `credits`, `credits_duration`, `needs`, `url` (curated detail page), `category`, `openai_compatible`, `key_help_url`.

Catalog snapshot measured 2026-12-30 (`catalog.json`, 101 providers):

| Field | Distribution |
|---|---|
| `free_tier` | 70 `truly_free` · 31 `trial_credits` |
| `signup_requirement` | 41 `registration` · 38 `no` · 13 `phone_verification` · 9 `credit_card` |
| `verified` | 85 true · 16 false |
| `credits` | 35 non-null; `credits_duration` set for 25 |
| `needs` | 100 empty · 1 `account_id` |
| `url` (detail page) | 101/101 |
| `pricing_url` / `docs_url` | 0 / 0 |

Detail page test (`https://free-llm.com/provider/aethercomputee`, browser UA): HTTP 200, 107 KB, server-rendered, one `application/ld+json` `@graph` with provider-specific `description` + `dateModified`, plus a site-wide comparison table containing explicit strings like **"No credit card"** and **"Phone number, no card"**. The shared table lists many providers, so extraction must isolate the target provider's row/section.

Live store context (from 2026-12-30 ops investigation): ~114 stored providers; runtime DB `~/.9router-dev/db/data.sqlite` (~2.76 GB total file, heavy `requestDetails`). Evidence growth must be bounded — see spec 049 storage-offload work.

### 1.5 Storage helpers

`const kv = makeKv("providerSniffer")` (~L142); keys currently only `providers` and `settings` via `READ/WRITE_SNIFFER_PROVIDERS/SETTINGS` (~L144-147). A short-TTL evidence cache can reuse this KV or a dedicated bounded store; decision for plan.

### 1.6 Existing web fetch/search platform (reuse, don't rebuild)

- Core: `open-sse/handlers/fetch/index.js` → `handleFetchCore({ url, format, maxCharacters, provider, providerConfig, credentials, log })`. Providers: **firecrawl, jina-reader, tavily, exa, ollama, tinyfish**. Returns normalized `data.content.{format,text,length}` + `links` + metrics. Core does **not** chain providers.
- HTTP wrapper: `src/sse/handlers/fetch.js` → `handleFetch` / `handleSingleProviderFetch`: auth, `resolveProviderId`, `AI_PROVIDERS[id].fetchConfig`, credential loop + `markAccountUnavailable` fallback across **accounts of one provider**, combo expansion (`handleComboChat`) for cross-provider fallback, SSRF guard `assertPublicUrlResolved`, key access/limits.
- Route: `src/app/api/v1/web/fetch/route.js` (`POST /v1/web/fetch`).
- Search: `src/app/api/v1/search/route.js` → `open-sse/handlers/search/index.js` (`handleSearchCore`). Registry search providers (13): `searxng, linkup, youcom, serper, exa, brave-search, searchapi, glm, google-pse, tavily, xquik, ollama-search, tinyfish`.
- Registry config examples:
  - `open-sse/providers/registry/jina-reader.js`: `fetchConfig.baseUrl=https://r.jina.ai`, formats markdown/text/html, `maxCharacters:200000`, timeout 30s, `freeMonthlyQuota:1000000`.
  - `.../firecrawl.js`: base `https://api.firecrawl.dev/v1/scrape`, `costPerQuery:0.002`, `freeMonthlyQuota:500`, `maxCharacters:200000`.
- `providerSniffer.js` already dynamically imports `@/sse/services/model.js`, `auth.js`, `tokenRefresh.js`, and `open-sse/handlers/systemoneCore.js` inside `judgeOnce`, so calling `handleFetchCore` + `getProviderCredentials` the same way is consistent and avoids import cycles. Note the SSRF guard lives in the HTTP wrapper, not core; sniffer URLs come from catalog/admin, but FR-011 still requires explicit private-address rejection for discovered/redirect targets.

### 1.7 Tests / safety net

- `tests/unit/provider-sniffer-*.test.js` — 5 files, 17 tests, all green at commit `f94dad9c`:
  - `provider-sniffer-judge-fallback.test.js` (primary dead → backup judge; all fail → heuristic; gate accepts `jev:`/`judge:` ≥0.6 only; billing phrase overrides judge yes), `...-check-free-all`, `...-free-check`, `...-install-registry-path`, `...-registry-index`.
- `passesFreeGate(p)` (~L437): requires `freeUsable==="yes"` AND (`audit:manual` + `freeTier==="free"` OR source starts `jev:`/`judge:` with numeric confidence ≥ 0.6). Heuristic never passes.
- The shipped combined scan orchestration lives in `ProviderSnifferClient.js` (`runScanAll`: scan → crawlLogos → GET list → sequential single `checkFree` per id). Each single check persists immediately server-side; the old batch endpoint writes once at the end.

---

## 2. External options landscape (2026-12-30)

| Option | JS render | Table fidelity | Structured output | Cost / license | Fit / note |
|---|---|---|---|---|---|
| Tune hosted reader headers (Jina) | Yes (server-side) | Good markdown tables | No schema | Keyless ~20 req/min; key free token grant; third-party comparisons note free-key terms may be non-commercial — verify current terms | Lowest effort; add `X-Return-Format`/`X-Respond-With: markdown`, `X-Target-Selector`, `X-Wait-For-Selector`, `X-Token-Budget`, `X-Engine`; POST JSON also supported |
| Defuddle + linkedom/jsdom | No (parses fetched HTML) | Has `complex-tables`/`data-table` fixtures; markdown output; schema.org extraction | schema.org/metadata | **MIT** (verified LICENSE in repo clone) | Best Readability replacement for Node; `defuddle/node` accepts any DOM Document; `contentSelector` override; more forgiving than Readability |
| Turndown + GFM plugin | No | Converts `<table>` to GFM tables | — | MIT | Pair with targeted section extraction to preserve plan/column mapping |
| Mozilla Readability | No | Article-oriented; can drop pricing cards/tables | metadata | Apache | Proven but wrong target for pricing pages; benchmark article F1 ~0.825 vs Trafilatura ~0.926 (articles only) |
| Crawl4AI | Full (Playwright) | `DefaultTableExtraction` free ("~95% of cases"), `LLMTableExtraction` for hard tables; markdown/JSON/CSV | CSS/XPath/Regex + LLM strategies | **Apache-2.0**; Python self-host (cloud also offered) | Strong if a Python sidecar is acceptable; adds ops/runtime to a Node repo |
| Firecrawl | Strong + anti-bot | Good markdown/JSON | JSON schema/prompt extraction, `/map`, `/crawl` | Cloud free credits (sources differ 500 one-time vs ~1000/month; internal registry says 500), Hobby ~$16–19/mo; self-host **AGPL-3.0** | Already a registered provider in this repo → least integration for cloud; AGPL matters if self-hosted/network-offered |
| Tavily Extract / Exa Contents | Yes-ish | Clean content | Tavily/Exa structured | Free tiers + paid | Already integrated as fetch providers; good if keys exist |
| Managed browsers (Browserbase/Browserless/ScrapingBee/ZenRows) | Yes + proxies/anti-bot | Depends on extraction layer | Varies | Paid | Only for sites with heavy bot protection |
| SearXNG / search APIs | Discovery only | — | — | SearXNG self-host free (AGPL) or hosted APIs | Solves URL discovery (docs/faq/billing) — often the biggest recall gap |

Sources:

- Jina Reader docs: https://r.jina.ai/docs · https://jina.ai/reader/ · https://docs.jina.ai/api.md · header guide https://agentscamp.com/guides/advanced/jina-reader-api
- Defuddle: https://github.com/kepano/defuddle (MIT)
- Crawl4AI tables: https://docs.crawl4ai.com/core/table_extraction/
- Firecrawl scrape/extract: https://docs.firecrawl.dev/features/scrape · https://www.firecrawl.dev/glossary/web-extraction-apis/extract-data-tables-lists-nested-html-structures
- Comparisons: https://toolhalla.ai/blog/firecrawl-vs-crawl4ai-vs-jina-reader-2026 · https://recatools.com/guides/firecrawl-vs-crawl4ai-vs-jina-reader-vs-browser-use/ · https://brightdata.com/blog/ai/firecrawl-alternatives · https://toolvetter.com/blog/firecrawl-alternatives-crawl4ai-jina-reader-tavily-and-apify/
- Extraction methodology/benchmarks: https://www.zyte.com/blog/how-to-convert-a-website-to-markdown-for-ai-7-methods-compared/ · https://huggingface.co/datasets/murrough-foley/web-content-extraction-benchmark

Key methodological point from Zyte and the benchmark: generic article extractors optimize for prose and can remove pricing grids. The winning design is **targeted billing-section/table extraction first, generic main-content extraction as fallback**, not a simple library swap.

---

## 3. Recommended target architecture (for plan, not normative)

Separate collection → extraction → classification.

1. **Source set**
   - Curated profile fields + curated detail page JSON-LD/summary.
   - Provider pages: pricing location, website, `/pricing`.
   - Same-site link discovery (1 hop, bounded): anchors matching `pricing|plan|billing|payment|credit|faq|docs|signup`.
   - Optional search discovery via existing search core: `site:<domain> pricing|billing|credit card`.
2. **Fetcher chain (fail-open, bounded)**
   - Configured gateway fetch providers with credentials (Firecrawl/Tavily/Exa) → tuned hosted reader → hardened local browser → raw static.
   - Consider parallel reader+browser with "richest billing signal wins" instead of first non-empty.
   - Harden browser: wait for pricing selector/network idle, dismiss consent, scroll, block media/fonts, cap time.
3. **Extractor**
   - Parse embedded structured offer/price blocks.
   - Detect pricing/billing sections + tables; preserve table/row/tier association (GFM or delimited rows).
   - Relevance-rank chunks against billing intent; fit budget by relevance; keep source labels.
   - Fallback: Defuddle + linkedom → current regex last resort.
4. **Classification**
   - Fix negation/question/nav handling; make deterministic override conservative and explainable.
   - Require `evidenceQuotes[]` + `sourceUrl`; optionally add a structured fact-extraction step (`cardRequiredForApi`, `cardRequiredForPlayground`, `trialRequiresCard`, `recurringFreeTier`, `limits`) before the verdict judge.
   - Keep `JUDGE_CHAIN` and gate policy unchanged.
5. **Cache / storage / batch**
   - KV evidence cache keyed by URL + content identity, TTL ~12–24h, explicit bypass.
   - Persist capped audit summary (sources + quotes) on the provider; raw payload short-TTL and pruned.
   - Bounded concurrency + per-host politeness; keep per-provider immediate writes.
6. **Observability**
   - Record `evidenceSources[{url, kind, via, chars, status, at}]`, cache hit/miss, judge attempts, conflicts; surface in detail modal + toast stage/fallback indicators.

### Suggested phasing

- **P0 correctness hotfix (no new deps)**: negation/context-aware keyword logic + tests; stop blind override.
- **P1 use what exists (highest ROI)**: persist curated profile + detail source; link discovery; relevance/table-aware truncation; reader header tuning + source reorder; evidence cache; quotes/source attribution.
- **P2 extraction + platform reuse**: add `defuddle` + `linkedom` + `turndown` + GFM (dynamic import; justify deps per Constitution IV); call `handleFetchCore`/search core; browser hardening; provenance UI.
- **P3 heavy weapons (only if needed)**: Firecrawl JSON extraction + map, or Crawl4AI sidecar; two-stage structured extraction; proxy/anti-bot.

---

## 4. Evaluation plan input

- Build frozen corpus of **40–60 real providers/pages**, stratified by catalog label (`truly_free`/`trial_credits` × `no`/`registration`/`phone`/`credit_card`) plus hard cases: negation, playground-vs-API, FAQ-only card mention, flattened table, JS-rendered, bot-blocked, non-English.
- Save HTML/reader markdown + expected label + rationale as fixtures; offline extraction tests must not hit network (mirror existing test mocks).
- Record **baseline before changes** with the current pipeline: agreement, false-free (most dangerous), false-card, unknown-on-sufficient, source coverage, median evidence time.
- Re-run after each phase; gate safety tests and the 17 existing provider-sniffer tests must stay green; lint changed files; live verify on the already-running port 20128 (Constitution V).

## 5. Phase 0 decisions (resolved 2026-12-30)

Each item follows Decision / Rationale / Alternatives. These resolve the Technical Context unknowns for `plan.md`; `tasks.md` turns them into ordered work.

### D1. Code layout — keep `providerSniffer.js` as the public barrel, add focused modules

- **Decision**: Keep all existing named exports and the file `src/lib/providerSniffer.js` (route + 5 test files import it). Add new logic under `src/lib/provider-sniffer/`: `evidenceCache.js`, `htmlEvidence.js`, `catalogProfile.js`, `pageDiscovery.js`, `sourceFetchers.js`, `collectEvidence.js`. `providerSniffer.js` imports and wires them; the route import list stays valid (new route imports only if needed).
- **Rationale**: Zero churn to the 17 passing tests and to the route's existing import contract; new code is isolated and unit-testable. Vitest aliases/mocks (`@/`, `open-sse/`, mocked `kvStore`/`lazyRuntime`/`browserExecutableCheck`) apply by resolved module path, so extracted browser code keeps working under the existing mocks.
- **Alternatives**: (a) one more 1000-line file — rejected for review/testability; (b) move everything to a new folder and re-export — rejected because it creates a large noisy diff and risks mock/import regressions for no behavior gain.

### D2. Dependencies — zero new mandatory packages in v1; no crawler sidecar

- **Decision**: Implement table-aware serialization, JSON-LD extraction, anchor discovery, section scoring, and quote selection with the runtime already present (Node + `playwright-core`). Do **not** add Defuddle/linkedom/Turndown/Readability in the required v1 path. Firecrawl/Jina/Tavily/Exa/SearXNG are reused **through the existing integration**, not via new SDKs. Crawl4AI/self-hosted crawler stays out of scope (spec Out of Scope).
- **Rationale**: Constitution IV requires dependency justification and keeps native/heavy deps optional; no install approval was given this turn; the highest-value fixes (catalog fields, negation bug, truncation, discovery, cache, provenance) need no package. Standard `<table>` pricing and JSON-LD are recoverable with a small deterministic serializer. The eval corpus decides whether div-card layouts need a real DOM/Markdown library later.
- **Alternatives**: (a) add `defuddle`+`linkedom`+`turndown`+`turndown-plugin-gfm` now — better boilerplate/table fidelity, but 4 new deps + lockfile/install and bundle risk before a baseline proves the gap; recorded as a conditional Phase B: if the eval shows table/boilerplate fidelity below SC-004, add them as pure-JS deps behind dynamic import with the built-in path retained as fallback; (b) Crawl4AI sidecar — best table/JS rendering but introduces a Python runtime/ops burden, rejected for v1.

### D3. Cache — process-memory TTL/LRU for raw evidence; capped structured summary in the provider record

- **Decision**: Raw source text is cached in a module-level bounded LRU (`evidenceCache.js`): default TTL 12h, max 256 entries, ≤20k chars/source, lazy expiry + capacity eviction. Persisted provider data gains only a **capped** structured summary inside `freeCheck` (`sources`, `quotes`, `facts`, `conflicts`, `completeness`, cache flag) plus `catalogProfile`; keep the existing `freeCheck.evidence` string ≤1500 chars for backward compatibility. Target total `freeCheck` record ≤ ~12 KB. No new SQL table and **no raw-evidence writes to SQLite**.
- **Rationale**: The live DB is already ~2.76 GB under storage-offload review (spec 049); persisting raw pages for 114 providers × repeated runs would worsen it. A running server (the deployed shape is a standalone long-lived process) gets the SC-007 repeat-run cache benefit; cold restart refetches, which is acceptable. KV (`makeKv`) has no TTL, so a persisted cache would need envelope expiry + pruning anyway.
- **Alternatives**: (a) KV evidence cache with `expiresAt` + prune — survives restart but grows the hot `kv` table; rejected for raw payloads, could be revisited for the small summary; (b) no cache — fails the repeat-run performance criterion and hammers provider sites.

### D4. Catalog profile — persist a capped `catalogProfile`, use it as labeled prior + extra source

- **Decision**: During `scanFreeLlmCatalog`, map the currently discarded fields into `provider.catalogProfile = { freeTier, signupRequirement, verified, needs, credits, creditsDuration, rateLimit, dailyLimit, detailUrl, catalogUpdatedAt }` (rate/daily already in `notice`; keep both for UI compatibility). Add `detailUrl` (`src.url`) to the evidence source list; parse its JSON-LD `description` and isolate provider-specific content. Render `catalogProfile` into the judge state as a third-party claim to verify. Never derive the verdict solely from it.
- **Rationale**: 101/101 catalog rows carry these fields and 9 explicitly say `credit_card`; this is the strongest free signal available at zero extra discovery cost, but 16 are unverified and `trial_credits` ≠ card-required, so it must remain a prior.
- **Alternatives**: (a) auto-set verdict from `signup_requirement` — rejected (would bypass evidence/judge and the safety gate); (b) ignore catalog fields as today — rejected (main accuracy miss).

### D5. Negation fix — sentence-level context signal; keep the safety override and its test contract

- **Decision**: Add `detectBillingSignal(text)` in the evidence/html module (or a small `billingSignal.js`) that evaluates each billing-pattern match inside a sentence/window with negation cues (`no/not/never/without/don't/doesn't/isn't/aren't`) and question/FAQ/nav context. `billingHeuristic(text)` keeps its exact export/signature and maps: affirmative API-billing requirement → `"no"`; explicit no-card/free → `"yes"`; otherwise `"unknown"`. The judge override in `checkFreeUsable` fires only on an **affirmative** requirement signal. The existing strings must keep their current results (including *"Add a credit card to start using the API."* → override `no`, and the mixed playground/API sentence → `no`).
- **Rationale**: Fixes the false-card defect without weakening the safety bias that prevents auto-install of card-required providers. Negated sentences with no explicit no-card phrase become `unknown` (judge decides), which is safe and correct.
- **Alternatives**: (a) remove the keyword override entirely — rejected (loses the explicit "add a credit card" guard when a small judge misreads); (b) keep regex and add a negation regex — too brittle across FAQ/nav; sentence/window scoring is more explainable and testable.

### D6. Quotes/facts — deterministic local extraction; no extra model call in v1

- **Decision**: Build `verdict.quotes` (≤3 excerpts, ≤280 chars each, each with its source label) and `verdict.facts` (card requirement phrases, no-card phrases, price/limit snippets, catalog-derived fields) locally from the selected evidence chunks. Do **not** add a second LLM structured-extraction call in v1; the existing single judge question/response shape is unchanged (tolerate absent extra answer fields).
- **Rationale**: Keeps latency/cost and the judge mock contract stable; quotes are traceable to labeled chunks and satisfy auditability. A model-based fact extractor can be added later behind the same bundle contract if the eval shows deterministic extraction is insufficient.
- **Alternatives**: (a) extend the judge question schema for quotes/facts — richer but changes the model contract and the mocked response; deferred.

### D7. Gateway fetch & search — reuse existing capabilities, activated only when configured/needed

- **Decision**: Add `sourceFetchers.fetchViaConfiguredGateway(url)` which dynamically imports `open-sse/handlers/fetch/index.js` (`handleFetchCore`), `@/sse/services/auth.js` (`getProviderCredentials`), and `@/shared/constants/providers.js` (`AI_PROVIDERS`, `resolveProviderId`), then tries configured web-fetch providers. Add `pageDiscovery.discoverViaSearch(query)` using `handleSearchCore` + credentials. Introduce sniffer settings `evidenceMode: "free" | "auto" | "enhanced"` (default `"auto"`):
  - `free`: browser → hosted reader → static + same-site link discovery only.
  - `auto` (default): free chain first; gateway extraction is used as a **rescue/enrichment** when the free bundle is empty/weak (no billing signal) or a gateway provider is explicitly preferred; search discovery runs only when same-site discovery finds no billing page and a search provider is configured.
  - `enhanced`: prefer configured gateway/search before free sources.
  All gateway/search calls are wrapped and failures degrade silently to the free path. The zero-configuration test path performs no credential/network calls before the existing first Jina GET.
- **Rationale**: Meets FR-010/FR-006 (reuse existing platform) without breaking the existing test that asserts the first external fetch is `https://r.jina.ai/<url>` and without adding credential scans to the green path. In-process call avoids an HTTP self-call and session/cookie complexity; the SSRF guard is applied in the collector (D8).
- **Alternatives**: (a) call `/api/v1/web/fetch` over HTTP with the dashboard cookie — couples server lib to request auth and a live port; rejected; (b) always call Firecrawl first — cost/quota and breaks the offline test contract; rejected.

### D8. Safety — literal SSRF validation in the collector; secrets redaction

- **Decision**: Every candidate/discovered/redirect URL passes a synchronous public-URL check using the existing `assertPublicUrl` from `@/shared/utils/ssrfGuard.js` (scheme http/https + localhost/private/metadata literals) before fetch; the DNS-resolving `assertPublicUrlResolved`/`fetchPublic` may be used by the static fetcher in production but tests must remain offline (the collector's URL gate itself does no DNS). Redact obvious key/token patterns from excerpts/quotes before persistence and before sending to third-party readers.
- **Rationale**: FR-011; the existing HTTP fetch route already enforces DNS SSRF, but the sniffer collector runs server-side from catalog/admin input and follows discovered links, so it needs its own guard. Literal checks keep unit tests offline (e.g. `x.dev` is not DNS-resolved by the guard).
- **Alternatives**: (a) rely solely on the route-layer guard — insufficient because collection happens inside the lib and follows links; (b) full DNS guard in unit tests — introduces real DNS, rejected.

### D9. API/UI contract — additive only; no new endpoint; coarse stage label

- **Decision**: No new route action is required for evidence. `checkFree` accepts optional `forceRefresh` (bypass cache) and keeps `evidence`/`evidenceSource` REA passthrough (explicit evidence skips collection/cache). `checkFreeAll` accepts `forceRefresh` and keeps its `{results}` shape. GET provider objects gain optional `catalogProfile`; `freeCheck` gains additive `sources/quotes/facts/conflicts/completeness/cache` fields. The detail modal gets an Evidence panel (sources + via/status/time, quotes, fact chips, conflict/cache/fallback badges) and a **Re-check fresh** button (`checkFree` with `forceRefresh:true`). During the single request the UI shows a coarse `Gathering evidence → judging` stage; after completion it shows the actual retrieval/judge methods. True per-source live streaming (SSE) is explicitly out of scope.
- **Rationale**: Smallest surface that meets FR-019/FR-027; preserves all current response fields and the combined scan loop.
- **Alternatives**: (a) new `collectEvidence` action + two-step UI — enables live stages but doubles requests and complicates the batch loop; deferred.

### D10. Verification — baseline corpus first; constitution commands; live on 20128

- **Decision**: First implementation task captures a pre-change baseline with a new offline corpus/harness (`tests/fixtures/provider-sniffer/` + `scripts/provider-sniffer-eval.mjs`) against the current code, saving `baseline.md`/`baseline.json` in this spec folder. New offline vitest files cover signal/extraction/catalog/cache/collection. Full gate: `cd tests && npx vitest run unit/provider-sniffer` (verified green 17/17 with vitest 4.1.12) plus root `node_modules/.bin/vitest run provider-sniffer` (5.1.2); `npx eslint` on changed files; live check on the already-running port 20128 after operator build/restart. No new port/process; no kill.
- **Rationale**: Constitution V (evidence-verified) and SC-002 require a measured baseline; the repo has a large pre-existing red suite, so scope runs to provider-sniffer + changed files.
- **Alternatives**: (a) only run the 17 existing tests — cannot prove accuracy improvement; rejected.

### Remaining details delegated to `tasks.md` (not architecture decisions)

Exact regex/window constants, LRU sizing constants, quote lengths, fixture file names, component sub-splitting, and the order of UI polish tasks. These are implementation parameters within the caps fixed by the spec and D3.
