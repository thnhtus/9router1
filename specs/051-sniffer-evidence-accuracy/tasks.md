---

description: "Task list for feature implementation"

---

# Tasks: Provider Sniffer Billing Evidence Accuracy

**Input**: Design documents from `/specs/051-sniffer-evidence-accuracy/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/

**Tests**: Included — offline vitest suites per quickstart (FR-028 / SC-002 explicitly request automated offline extraction tests plus a frozen labeled corpus).

**Organization**: Tasks grouped by user story (US1 P1, US2 P2, US3 P3).

## Phase 1: Setup

**Purpose**: Build the labeled corpus, the offline eval harness, and the pre-change baseline before any behavior change.

- [x] T001 [P] Create labeled evaluation corpus under tests/fixtures/provider-sniffer/cases/<case-id>/ (page.html or page.md plus expected.json) for strata truly_free, trial_credits, credit_card, phone, negation, playground-vs-api, table, dynamic, and create corpus index tests/fixtures/provider-sniffer/corpus.json listing case ids + strata
- [x] T002 [P] Create scripts/provider-sniffer-eval.mjs offline eval runner: reads tests/fixtures/provider-sniffer/corpus.json, runs offline extraction + deterministic billing-signal metrics (signal accuracy, false-free, false-card, unknown-on-decisive, table retention, decisive-evidence coverage), outputs JSON via --out; renders Markdown via --report (with --in)
- [x] T003 Capture pre-change baseline by running `node scripts/provider-sniffer-eval.mjs --offline --out specs/051-sniffer-evidence-accuracy/baseline.json` from the repo root and rendering `specs/051-sniffer-evidence-accuracy/baseline.md`; record corpus size, agreement, false-free, false-card, unknown rate, and source coverage

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Shared infrastructure required by all user stories: evidence cache, table-aware HTML extraction + redaction, catalog profile mapping, same-site page discovery, and the fail-open source fetch chain.

- [x] T004 [P] Create src/lib/provider-sniffer/evidenceCache.js implementing createEvidenceCache({ ttlHours = 12, maxEntries = 256, maxChars = 20000 }): .get(url), .set(url, { text, via }), .has(url), .clear(); URL key normalization (strip tracking params utm_*/ref/gclid/fbclid, lowercase host, strip trailing slash for path-empty URLs); expired entries deleted on read; on write evict expired then oldest fetchedAt until within capacity; time source injectable via now option; all methods fail-safe (cache error → miss/no-op)
- [x] T005 [P] Create src/lib/provider-sniffer/htmlEvidence.js with htmlToStructuredText(html, baseUrl) returning { text, tables, jsonLd, links }: table serialization one line per row with " | " cell separators and a header separator where <th> exists; nested tables flattened depth-first without dropping cells; application/ld+json blocks parsed (invalid blocks skipped); links extracted; redactSecrets(text) masks sk-..., AIza..., "Bearer ...", long hex/base64 credentials; keep the existing htmlToText export unchanged
- [x] T006 [P] Create src/lib/provider-sniffer/catalogProfile.js with buildCatalogProfile(src) mapping free_tier, signup_requirement, verified (coerced boolean, default false), needs (array, cap 10), credits (scalar preserved), creditsDuration (≤200 chars), rateLimit (≤300 chars, mirrored into notice), dailyLimit (≤600 chars, mirrored into notice), detailUrl (http(s) only), catalogUpdatedAt; serialized profile ≤ 2 KB; plus catalogDetailEvidence(profile) returning { url, kind: "curated-detail" } | null
- [x] T007 [P] Create src/lib/provider-sniffer/pageDiscovery.js with discoverSameSiteBillingUrls({ baseUrls, pages, maxExtra = 2 }): link scoring terms pricing, price, plan, billing, payment, credit, free, faq, docs, documentation, signup, sign-up, account; same-site only (same registrable host or subdomain); drop anchors, mailto/tel, assets, already-selected URLs; dedupe; results absolute + public-URL validated; at most maxExtra extra pages
- [x] T008 [P] Create src/lib/provider-sniffer/sourceFetchers.js with assertFetchableUrl(rawUrl) (throws on non-http(s) or private/metadata literal, using assertPublicUrl from @/shared/utils/ssrfGuard.js), fetchSource(url, ctx) with fail-open ordered chain browser → hosted reader GET https://r.jina.ai/<url> → static (bounds: browser 30s goto + settle, reader 30s, static 12s), statuses ok|empty|failed|blocked, first error recorded; fetchViaBrowser, fetchViaReader, fetchViaStatic wrappers
- [x] T009 Add unit test tests/unit/provider-sniffer-evidence-cache.test.js covering TTL expiry, LRU cap, per-entry char cap (maxChars), URL key normalization, forceRefresh bypass of cache reads, and cache-error safe miss (injected throwing cache behaves as miss)

---

## Phase 3: User Story 1 - Correct, Safe Free-Tier Verdicts (Priority: P1) 🎯 MVP

**Goal**: Each free-check verdict matches the provider's real terms for programmatic API use, including tricky billing wording and mixed playground/API offers, without weakening the install safety gate.

**Independent Test**: Run free-check classification over the frozen labeled corpus (hard cases: negation, playground-vs-api, trial-with-card) plus unit tests for detectBillingSignal; assert verdicts match human labels and gate safety is unchanged (heuristic/conflict/insufficient never pass passesFreeGate).

- [x] T010 [US1] Add tests/unit/provider-sniffer-billing-signal.test.js for detectBillingSignal: negated card mentions ("you don't need to add a credit card", "no credit card required", "without a payment method"), question/FAQ/nav mentions ("Do I need to add a credit card?"), mixed playground/API sentence, explicit no-card statement, affirmative "Add a credit card to start using the API."; assert negated/question matches are not affirmative and do not trigger the safety override
- [x] T011 [US1] Implement detectBillingSignal in src/lib/provider-sniffer/htmlEvidence.js: evaluate each billing pattern match within its sentence/window; negation cues within ~60 chars before the phrase (no, not, never, without, don't, doesn't, isn't, aren't, won't, unlikely) or question/FAQ/nav context mark the mention negated: true; an affirmative API-billing clause (including the second clause of a playground/API contrast) yields signal "affirmative-card"; explicit no-card yields "no-card"; no match yields "unknown"; keep the billingHeuristic export/signature and its four string results unchanged
- [x] T012 [US1] Implement extractQuotes and extractFacts in src/lib/provider-sniffer/htmlEvidence.js from selected chunks: quotes ≤ 3, text 40–280 chars trimmed + secret-redacted, each with sourceUrl/sourceKind and signal label (card-required|no-card|trial-card|pricing|other); facts with cardRequiredForApi, cardRequiredForPlayground, trialRequiresCard, noCardStatement, billingStatement, pricingSignals (≤5, ≤160 chars each), catalogSignals (optional compact { freeTier, signupRequirement, verified })
- [x] T013 [US1] Update checkFreeUsable in src/lib/providerSniffer.js so the billing override fires only when detectBillingSignal(evidence).signal === "affirmative-card" AND judge choice !== "no"; negated/question-only matches MUST NOT trigger the override; keep the existing override for "Add a credit card to start using the API."; keep the judge chain order/fallback and passesFreeGate policy unchanged
- [x] T014 [US1] Implement catalog profile mapping in scanFreeLlmCatalog (src/lib/providerSniffer.js): retain free_tier, signup_requirement, verified, needs, credits, creditsDuration, rateLimit, dailyLimit, url→detailUrl, catalogUpdatedAt on provider.catalogProfile; never overwrite status, installedAt, addedAt, freeCheck, or operator notes
- [x] T015 [US1] Implement catalog context in the judge state (buildJudgeState in src/lib/providerSniffer.js): add a delimited "Catalog reference (third-party claim, verify against evidence)" block from candidate.catalogProfile when present; the catalog profile is a prior and must not by itself produce a free verdict (FR-002)
- [x] T016 [US1] Implement conflict detection (src/lib/provider-sniffer/htmlEvidence.js, wired in src/lib/providerSniffer.js): compare curated signals vs provider-site evidence and source conflicts; record conflict codes (cap 5): "catalog-free-vs-site-card", "playground-free-vs-api-card", "trial-credits-vs-no-card", "sources-disagree"; when a conflict cannot be resolved from authoritative API-billing text, do not produce an unsupported "free" verdict
- [x] T017 [US1] Attach verdict additive fields per data-model §4 / contracts api (src/lib/providerSniffer.js): sources (≤6 refs {url,kind,via,status,chars,fetchedAt}), quotes (≤3), facts, conflicts (≤5), completeness, cache, evidenceVersion=1; freeCheck total ≤12 KB with drop order (pricingSignals → older quotes beyond 1 → sources beyond 3 → truncate evidence to 1500); never drop freeUsable/source/confidence/checkedAt; update the existing provider-sniffer tests to assert the additive fields and that heuristic/conflict/insufficient results never pass passesFreeGate

---

## Phase 4: User Story 2 - Complete, Faithful Billing Evidence Collection (Priority: P2)

**Goal**: Evidence is gathered from the pages that actually determine billing, with pricing structure and curated directory facts preserved, so verdicts are based on decisive content rather than truncated home-page navigation text.

**Independent Test**: Using the offline pages, run only the collection/extraction stage for a labeled provider set and assert the evidence bundle contains the decisive billing statement or pricing table, preserves tier/column relationships, lists the expected sources, and degrades gracefully when individual sources fail (no model judge or network required).

- [x] T018 [US2] Add tests/unit/provider-sniffer-html-evidence.test.js: table row/column preservation in htmlToStructuredText tables; JSON-LD parsing; same-site link extraction; relevance selection via selectChunks keeps pricing/billing chunks within budget (default 12000 chars) without blind prefix truncation; secrets redacted via redactSecrets
- [x] T019 [US2] Implement selectChunks in src/lib/provider-sniffer/htmlEvidence.js: score chunks by billing intent terms (card/payment/billing/pricing/plan/tier/free-trial) and table/plan structure; keep highest-scoring chunks until budget (evidenceMaxChars default 12000); always keep chunks containing affirmative/negated card/payment statements and pricing tables; each chunk prefixed with its source label; no blind prefix truncation
- [x] T020 [US2] Add tests/unit/provider-sniffer-collect-evidence.test.js: source plan order (base URLs [pricingUrl, website, /pricing] then curated detail then ≤2 discovered), fail-open per source (one source fails/rate-limited/blocked/malformed → remaining sources attempted, provider check still terminates, failure recorded), bounded URL count, discovery cap (maxExtra), SSRF literal block (http://127.0.0.1, http://169.254.169.254, http://localhost rejected before fetch), cache hit/miss report
- [x] T021 [US2] Implement collectEvidence in src/lib/provider-sniffer/collectEvidence.js: buildSourcePlan (base URLs from candidate: pricingUrl, website, /pricing; dedupe; curated detailUrl after base URLs; discovered pages bounded by evidenceMaxSources - base count, max 2); per-URL: cache.get → sourceFetchers.fetchSource → cache.set; extract text via htmlToStructuredText (HTML) or raw reader text; per-source status ok|empty|failed|blocked with error recorded (≤300 chars, no secrets); per-provider source concurrency ≤2; bundle { providerId, collectedAt, mode, sources, chunks, combinedText (labeled chunks joined, ≤ evidenceMaxChars ), facts, conflicts, completeness, cache }; all sources fail → empty bundle with completeness.reason "all-sources-failed"; hard invariant: collectEvidence never throws to checkFreeUsable (wrap each step fail-open)
- [x] T022 [US2] Implement fetchViaConfiguredGateway in src/lib/provider-sniffer/sourceFetchers.js: dynamically import open-sse/handlers/fetch/index.js (handleFetchCore), @/sse/services/auth.js (getProviderCredentials), @/shared/constants/providers.js (AI_PROVIDERS, resolveProviderId); try configured web-fetch providers for a URL; return { text, via } | null; only invoked in auto mode as rescue when the free bundle is weak/empty or in enhanced mode; any failure → null (degrade to free path)
- [x] T023 [US2] Implement settings defaults merge in src/lib/providerSniffer.js (SnifferSettings extensions: evidenceMode "free"|"auto"|"enhanced" default "auto", unknown → "auto"; evidenceTtlHours 12 clamp 1–72; evidenceMaxSources 6 clamp 2–10; evidenceMaxChars 12000 clamp 4000–24000; evidenceDiscovery true; evidenceSearchDiscovery true; stored in KV settings object; missing keys fall back to defaults)
- [x] T024 [US2] Implement structured offer/price capture (FR-015) in src/lib/provider-sniffer/htmlEvidence.js: capture embedded structured offer/price information when a page exposes it (JSON-LD offers, data attributes, table data) as supporting evidence (facts/pricingSignals) alongside page text
- [x] T025 [US2] Implement SSRF gate in collectEvidence (src/lib/provider-sniffer/collectEvidence.js): assertFetchableUrl on every candidate/discovered/redirect URL before fetch; redirects re-validated through assertFetchableUrl (literal guard only, no DNS)
- [x] T026 [US2] Implement excerpt provenance (FR-016) in src/lib/provider-sniffer/htmlEvidence.js: selectChunks chunks carry sourceUrl, sourceKind, heading; extractQuotes carry sourceUrl/sourceKind; every retained excerpt traceable to a source and its retrieval/extraction method via
- [x] T027 [US2] Wire redaction into extraction paths (src/lib/provider-sniffer/htmlEvidence.js, src/lib/provider-sniffer/collectEvidence.js): redactSecrets applied to excerpts/quotes/facts strings before persistence and before third-party reader/gateway transmission
- [x] T028 [US2] Wire checkFreeUsable (src/lib/providerSniffer.js) to use the collectEvidence bundle combinedText as the evidence for the judge; preserve the REA path (explicit opts.evidence skips collection/cache) and the existing base URL order/first-fetch contract for plain candidates (first external fetch remains GET https://r.jina.ai/<url>)

---

## Phase 5: User Story 3 - Auditable, Fast, Bounded Bulk Verification (Priority: P3)

**Goal**: The upgraded pipeline is operable at the current scale (~114 stored providers, ~101 catalog providers) with visible provenance, repeat-run cache reuse, preserved results after interruption, and bounded resource use.

**Independent Test**: Run a bulk check twice over a fixed provider set, interrupt one run midway, inspect persisted records and cache behavior, and verify the detail view shows sources/excerpts and a fresh re-check action.

- [x] T029 [US3] Add tests/unit/provider-sniffer-eval-corpus.test.js: offline corpus thresholds — zero incorrect "free without billing" on the card-required and trial-with-card subset; ≥90% agreement with human labels; false-card rate ↓ ≥30% vs baseline; hard cases (negation, playground-vs-api, trial-card, flattened table, dynamic) classified correctly or explicitly unknown; ≥90% decisive-evidence coverage
- [x] T030 [US3] Extend checkFree request handling in src/app/api/provider-sniffer/route.js: accept forceRefresh (default false), pass to collectEvidence (bypass cache reads and overwrite after fetch); ignored when explicit evidence is supplied; persist the whole verdict (incl. additive fields) via the existing KV write; when freeUsable === "no" set provider.status = "ignored" exactly as today; keep the route auth posture and `export const dynamic = "force-dynamic"`
- [x] T031 [US3] Extend checkFreeAll in src/app/api/provider-sniffer/route.js to accept forceRefresh and pass it to each per-provider check; response shape unchanged ({ ok, results: { checked, skipped, yes, no, unknown } }); already-yes providers remain skipped
- [x] T032 [US3] Persist verdict additive fields with caps (src/lib/providerSniffer.js, written via the route KV write): sources ≤ 6 refs {url, kind, via, status, chars, fetchedAt}; quotes ≤ 3; facts one object; conflicts ≤ 5; completeness one object; cache one object; evidenceVersion 1; total freeCheck ≤ 12 KB; drop order: pricingSignals → older quotes beyond 1 → sources beyond 3 → truncate evidence to 1500; never drop freeUsable/source/confidence/checkedAt
- [x] T033 [US3] Add CacheReport to the verdict (enabled, hits, misses, bypassed, ttlHours); forceRefresh sets bypassed=true; record cache hits/misses from the evidence cache usage
- [x] T034 [US3] Update `src/app/(dashboard)/dashboard/provider-sniffer/ProviderSnifferClient.js` detail modal: render Evidence panel (sources with url/kind/via/status/chars/fetchedAt, quotes, fact chips, conflict badges, cache/fallback badges) and a Re-check fresh button (sends checkFree with forceRefresh: true); during a check show coarse stage label "Gathering evidence → judging" and after completion show actual retrieval/judge methods; render gracefully when new fields are absent (old records)
- [x] T035 [US3] Add optional updateSettings action in src/app/api/provider-sniffer/route.js (whitelisted patch: evidenceMode, evidenceTtlHours, evidenceMaxSources, evidenceMaxChars, evidenceDiscovery, evidenceSearchDiscovery; unknown keys dropped; values clamped/coerced per data-model §6; server-managed keys preserved)
- [x] T036 [US3] Ensure the bulk flow persists each provider as it completes (per-provider immediate KV write in src/lib/providerSniffer.js and src/app/api/provider-sniffer/route.js), continues after individual provider failure, and one provider error does not abort the batch; completed results survive an interrupted run
- [x] T037 [US3] Bound bulk retrieval concurrency: per-provider source fetch concurrency ≤ 2 (politeness), batch bounded (max concurrent providers/workers), per-host politeness limits for discovery/search; a slow provider does not consume unbounded memory/connections/time

---

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**: Verification and ship readiness per constitution V.

- [x] T038 Run the full provider-sniffer suite: `cd tests && npx vitest run unit/provider-sniffer` (existing 17 tests plus all new suites under tests/unit/ green; no new entries in tests/__baseline__/known-fails.txt)
- [x] T039 Run eslint on changed files: `npx eslint src/lib/providerSniffer.js src/lib/provider-sniffer "src/app/api/provider-sniffer/route.js" "src/app/(dashboard)/dashboard/provider-sniffer/ProviderSnifferClient.js" scripts/provider-sniffer-eval.mjs`
- [x] T040 Generate the post-change eval report: `node scripts/provider-sniffer-eval.mjs --offline --out specs/051-sniffer-evidence-accuracy/eval-report.json` and render `specs/051-sniffer-evidence-accuracy/eval-report.md` via `--report --in`; compare against baseline thresholds (SC-001…SC-005)
- [x] T041 Live verification on the already-running instance (url http://127.0.0.1:20128/dashboard/provider-sniffer, port 20128, operator-coordinated build/restart): run the quickstart §4.2 UI checklist (catalog enrichment, truly-free provider, card-required provider, negation case, provenance, cache behavior, bulk resilience, old records) and record evidence (commands + quoted verdict JSON)

---

## Dependencies & Execution Order

- Phase 1 (T001–T003): no dependencies — corpus, eval harness, baseline.
- Phase 2 (T004–T009): no dependencies; T009 depends on T004 (evidenceCache). Blocks all user story phases.
- Phase 3 User Story 1 (T010–T017): depends on Phase 2 (htmlEvidence, catalogProfile); T013 (override) depends on T011 (detectBillingSignal); T014/T015 depend on catalogProfile (T006); T017 depends on T012 (extractQuotes/extractFacts) and T016 (conflicts).
- Phase 4 User Story 2 (T018–T028): depends on Phase 2 (evidenceCache T004, htmlEvidence T005/T019, sourceFetchers T008, pageDiscovery T007, catalogProfile T006) and Phase 3 (billing signal/quotes/facts for conflicts and verdict fields); T021 (collectEvidence) depends on T004, T008, T005; T022 depends on sourceFetchers gateway imports; T028 depends on T021 (bundle wiring into checkFreeUsable).
- Phase 5 User Story 3 (T029–T037): depends on all previous phases (verdict additive fields from T017/T032, CacheReport from T033, route changes from T030/T031); T034 (UI) depends on route additive fields; T036 depends on T030/T031; T037 depends on T021 concurrency behavior.
- Phase 6 (T038–T041): depends on all story phases.

### Parallel Opportunities

- T001 (corpus fixtures), T002 (eval script), T004, T005, T006, T007, T008 (marked [P]) can run in parallel (disjoint files).
- Within Phase 3: T010 (billing-signal tests) and T012 (extractQuotes/extractFacts tests/impl) target disjoint modules once htmlEvidence primitives exist.
- Within Phase 4: T018 (html-evidence tests) and T020 (collect-evidence tests) target disjoint test files once selectChunks/collectEvidence exist.

### Parallel Example: User Story 1

```bash
# US1 test tasks (independent of US2/US3 files):
cd tests && npx vitest run unit/provider-sniffer-billing-signal
# with the preserved existing provider-sniffer suite (must stay green):
cd tests && npx vitest run unit/provider-sniffer
```

### Parallel Example: User Story 2

```bash
# US2 extraction tests and collection tests (disjoint files, once their modules exist):
cd tests && npx vitest run unit/provider-sniffer-html-evidence unit/provider-sniffer-collect-evidence
```

### Parallel Example: User Story 3

```bash
# US3 eval-corpus thresholds test with the preserved suite:
cd tests && npx vitest run unit/provider-sniffer-eval-corpus
cd tests && npx vitest run unit/provider-sniffer
```

## Implementation Strategy

MVP = US1 (T001–T017): corrected free-tier verdicts using curated directory signals and the negation fix, with evidence-backed verdict fields (sources/quotes/facts/conflicts/completeness/cache) and unchanged install-gate policy. Then US2 (T018–T028): complete faithful billing evidence collection (table-aware extraction, relevance selection, discovery, cache, provenance). Then US3 (T029–T037): auditable, fast, bounded bulk verification (forceRefresh, cache report, Evidence panel, bulk resilience, bounded concurrency). Polish (T038–T041) last: full suite, lint on changed files, post-change eval report vs baseline, live check on the existing :20128 instance (operator-coordinated build/restart).
