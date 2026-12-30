# Feature Specification: Provider Sniffer Billing Evidence Accuracy

**Feature Branch**: `051-sniffer-evidence-accuracy`

**Created**: 2026-12-30

**Status**: Draft

**Input**: User description: *"lên spec cho phần này đi"* — in conversation context, "phần này" is the Provider Sniffer free-check evidence pipeline researched on 2026-12-30: upgrade the current page-evidence fallback chain and its classification support so the "can this provider's API be used free without billing?" verdict is materially more accurate, using better sources, extraction, page discovery, caching, and auditability.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Correct, Safe Free-Tier Verdicts (Priority: P1)

As an operator deciding which discovered providers to install, I want each free-check verdict to match the provider's real terms for **programmatic API use** — including tricky billing wording and mixed playground/API offers — so that I neither auto-install a service that secretly requires a card nor discard a genuinely free provider.

**Why this priority**: The verdict is the product output of the Provider Sniffer and feeds the install safety gate. A wrong "free" can install a billing-required provider; a wrong "card required" discards a real free option. This story can ship value even before the full extraction overhaul by using curated directory signals, fixing the deterministic keyword override, and requiring evidence-backed verdicts.

**Independent Test**: Run free-check classification over a frozen, labeled corpus of saved provider pages (including the hard cases below) plus a small live sample, and compare verdicts to human labels. It delivers value on its own because classification correctness and gate safety improve regardless of how evidence is collected.

**Acceptance Scenarios**:

1. **Given** a provider whose API is usable with no card or payment and whose evidence contains a clear no-card/free statement, **When** a free check runs, **Then** the result is "free" with a confidence value (when the judge provides one) and at least one supporting excerpt with its source, and the existing install gate behaves exactly as before for a qualifying model verdict.
2. **Given** evidence that a credit/debit card, billing method, top-up, or paid plan is required before API requests work, **When** the check runs, **Then** the verdict is "not free without billing" even if the same page offers a free playground, demo, or trial.
3. **Given** free trial or starter credits that require adding a payment method, **When** the check runs, **Then** the provider is classified as billing-required for API use.
4. **Given** wording such as "you do not need to add a credit card", a frequently-asked question, or a navigation label that merely mentions cards, **When** classification runs, **Then** that mention alone does not force a "billing required" result over an otherwise supported free verdict.
5. **Given** one source states free-without-card while another states billing is required for API access, **When** the conflict cannot be resolved from authoritative API-billing text, **Then** the result is "unknown" (or "billing required" when the authoritative API-billing statement is explicit), never an unsupported "free", and automatic installation remains blocked.
6. **Given** no usable billing evidence and every model judge is unavailable, **When** the check completes, **Then** the result is the conservative keyword/heuristic outcome or "unknown", is clearly labeled as low-trust, and cannot pass the automatic install gate.
7. **Given** the same provider and the same evidence, **When** checked individually or through the combined scan-and-check-all flow, **Then** the resulting verdict, source, and confidence are identical.

---

### User Story 2 - Complete, Faithful Billing Evidence Collection (Priority: P2)

As the classification process, I want evidence gathered from the pages that actually determine billing, with pricing structure and curated directory facts preserved, so verdicts are based on decisive content rather than truncated home-page navigation text.

**Why this priority**: Research on 2026-12-30 showed the current collector guesses one pricing path, truncates content from the top, flattens pricing tables, renders pages with a fixed wait, ignores structured curated attributes already downloaded, and never discovers billing/FAQ/docs pages. Better evidence is the largest durable accuracy lever and is the specific "upgrade this chain with better tools" request.

**Independent Test**: Using saved offline pages and recorded responses, run only the collection/extraction stage for a labeled provider set and assert that the evidence bundle contains the decisive billing statement or pricing table, preserves tier/column relationships, lists the expected sources, and degrades gracefully when individual sources fail. No model judge or network is required for the core extraction tests.

**Acceptance Scenarios**:

1. **Given** the curated free-tier directory provides a free-tier classification, signup requirement, verification status, credit/trial terms, and usage limits, **When** a catalog provider is scanned, **Then** those attributes are retained on the provider record and included as clearly-labeled third-party context for classification, while operator-maintained fields are not overwritten.
2. **Given** a curated provider detail/reference page exists, **When** evidence is collected for that provider, **Then** its provider-specific summary is used, and content belonging to other providers in shared comparison tables is not attributed to this provider.
3. **Given** a provider's billing information lives outside the guessed pricing path (for example docs, FAQ, plans, billing, or signup pages), **When** collection runs, **Then** it discovers and includes a bounded number of relevant same-site pages.
4. **Given** pricing content is assembled dynamically in a browser, **When** collection runs, **Then** the rendered pricing content is obtained within a bounded wait; if browser rendering is unavailable or times out, the next retrieval method is attempted without failing the provider.
5. **Given** pricing is presented as a table or tiered plan cards, **When** content is extracted, **Then** plan names, prices, limits, and card requirements retain their row/column/tier association instead of becoming an unordered stream of words.
6. **Given** a long page or multiple pages, **When** evidence is prepared for the classifier, **Then** billing/pricing/free-tier sections, tables, and explicit requirement statements are prioritized within the available context budget, and decisive content is not lost to blind prefix truncation.
7. **Given** one retrieval source fails, is rate-limited, blocked by a bot wall, or returns malformed content, **When** collection runs, **Then** the remaining sources are attempted, the provider check still terminates, and each source failure is recorded.
8. **Given** no external extraction or search credentials are configured, **When** collection runs, **Then** a free local/reader path still produces evidence; when supported extraction/search services are already configured, they may be used and their failure degrades back to the free path.
9. **Given** a page exposes machine-readable offer/price information, **When** extraction runs, **Then** that structured information is captured as supporting evidence alongside the page text.
10. **Given** evidence is assembled from multiple pages, **When** an excerpt is retained, **Then** it carries its origin location and the method used to retrieve/extract it, so the classifier and reviewer can trace every claim.
11. **Given** a discovered or redirected address points to a private/internal/metadata destination, or a page contains key-like material, **When** collection prepares a request or stores evidence, **Then** the internal destination is blocked, stored credentials are never sent to third-party readers, and obvious secret material is redacted before persistence or third-party transmission.

---

### User Story 3 - Auditable, Fast, Bounded Bulk Verification (Priority: P3)

As an operator running check-free across all discovered providers, I want to see where every verdict came from, benefit from faster repeat runs, and avoid lost results or unbounded database growth, so bulk verification stays trustworthy and maintainable.

**Why this priority**: The combined scan-and-check flow already exists, but bulk runs are slow, re-fetch unchanged pages every time, retain only a short evidence excerpt, and provide little provenance. This story makes the upgraded pipeline operable at the current scale (~114 stored providers, ~101 catalog providers) without worsening the known local-storage pressure.

**Independent Test**: Run a bulk check twice over a fixed provider set, interrupt one run midway, inspect persisted records and cache behavior, and verify the detail view shows sources/excerpts and a fresh re-check action.

**Acceptance Scenarios**:

1. **Given** a completed check, **When** an operator opens provider detail, **Then** they can see the evidence sources, retrieval/extraction method, judge path, supporting excerpts, timestamps, and any fallback or conflict.
2. **Given** a provider was checked recently, **When** the operator requests a fresh check for that provider, **Then** cached evidence is bypassed and the new evidence and verdict replace the previous ones.
3. **Given** unchanged source pages were fetched within the freshness window, **When** a repeat bulk check runs, **Then** unchanged sources are reused without external fetching; after expiry or explicit refresh they are fetched again.
4. **Given** a bulk run is interrupted after some providers complete, **When** stored results are inspected, **Then** every completed provider retains its verdict and evidence, and re-running continues with the remaining providers; one provider's error does not abort the batch.
5. **Given** many providers and repeated checks, **When** evidence is stored, **Then** per-provider audit excerpts are size-capped, raw cached payloads expire and are pruned, and the long-term provider record does not accumulate unbounded check history.
6. **Given** a combined scan/check job is running, **When** the operator observes progress, **Then** they can see the current stage, per-provider outcome, and when a fallback retrieval method, backup judge, heuristic, or cached result is used.
7. **Given** a bulk check covers many providers, **When** retrieval runs, **Then** concurrent requests are bounded and polite per host, and a slow provider does not consume unbounded memory, connections, or time.

---

### Edge Cases

- Provider has no website, or the website URL is invalid/unreachable.
- Every retrieval method fails (network down, DNS failure, TLS error, timeout).
- Site blocks automated access (bot challenge, geo-block, IP reputation) or requires login/console access to see pricing.
- Pricing is rendered only after interaction, infinite scroll, or a delayed request that never settles within the bound.
- Cookie/consent overlays or paywall/interstitial cover the pricing content.
- Pricing exists only in a PDF, image, or video (best-effort only; v1 may return insufficient evidence).
- Very large pages, enormous pricing tables, or hundreds of plan tiers exceed the context budget.
- Sources conflict: curated directory vs provider site; marketing vs API terms; playground vs production API; different regional pages.
- Card/payment phrases appear in negations, questions, navigation menus, footers, ads, or third-party widgets.
- Pages are in languages other than English.
- Curated directory data is stale, unverified, changes schema, or the directory becomes unreachable.
- Redirects, duplicate URLs, non-HTML responses, or pages that return empty/boilerplate content.
- All model judges are rate-limited or unavailable, leaving only the keyword heuristic.
- A bulk run is interrupted, the server restarts, or the browser/rendering component crashes.
- Cached evidence becomes stale after a provider changes its pricing; explicit refresh must recover.
- Existing provider records predate the new curated/evidence fields and must keep working without destructive migration.
- Third-party extraction/search services are unconfigured, over quota, or change their terms; the free path must keep working.
- A page attempts to point the fetcher at a private/internal/metadata network address, or contains embedded secrets/key-like material.
- Bulk retrieval triggers rate limits or consumes excessive memory/CPU if run with unbounded concurrency.

## Requirements *(mandatory)*

### Functional Requirements

**Curated directory context**

- **FR-001**: When scanning the curated free-tier directory, the system MUST retain per provider the directory's free-tier classification, signup/verification requirements, credit/trial terms, usage limits, and reference to its curated detail page, without overwriting operator-maintained state.
- **FR-002**: The system MUST present curated attributes to classification as a labeled third-party claim to verify, and MUST NOT treat those attributes alone as sufficient evidence for an installable "free" verdict.
- **FR-003**: When curated attributes and provider-operated billing evidence conflict, the system MUST give precedence to explicit provider-operated terms for programmatic API access, record the conflict, and avoid an unsupported free verdict.
- **FR-004**: The system MUST be able to use the curated provider detail reference as an evidence source and MUST attribute only provider-specific content to that provider, excluding unrelated providers in shared comparison sections.

**Source discovery and coverage**

- **FR-005**: The system MUST collect billing evidence from a bounded set of relevant provider-operated locations, including the provider website, its pricing location, and discovered same-site pages dedicated to pricing, plans, billing, payment, frequently-asked questions, documentation, or signup.
- **FR-006**: When direct location guessing is insufficient, the system MUST discover billing pages through links found on known pages and, when available, through the product's existing web search capability; discovery MUST be bounded in page count and link depth.

**Retrieval resilience and safety**

- **FR-007**: Evidence retrieval MUST use an ordered, fail-open sequence covering dynamically rendered pages, hosted reading/extraction services, and static page retrieval; failure, timeout, or empty output of one method MUST NOT abort the provider check, and the next method MUST be attempted.
- **FR-008**: For dynamically rendered pricing content, the system MUST allow content to settle and handle common consent overlays and lazy-loaded content within bounded time and resource limits; when rendering is unavailable it MUST degrade to non-rendered retrieval.
- **FR-009**: Every retrieval attempt MUST be bounded by explicit time and response-size limits so a single slow or oversized page cannot stall or exhaust a bulk run.
- **FR-010**: The system MUST reuse the product's existing web extraction and web search capabilities and configured credentials when present, while remaining fully functional through free/local methods with no external credentials; metered or paid extraction services MUST be optional and configuration-controlled.
- **FR-011**: Retrieval MUST target only public provider pages, reject private/internal/metadata network destinations, and MUST NOT transmit stored provider credentials or gateway keys to third-party extraction or reading services.

**Extraction fidelity**

- **FR-012**: Extraction MUST remove navigation, advertising, scripts, and other boilerplate while retaining pricing plans, billing conditions, usage limits, and billing-related answers.
- **FR-013**: Extraction MUST preserve the association between tiers/plans and their prices, limits, and card requirements when content is presented as tables or tiered cards, so classification does not receive an unordered word stream.
- **FR-014**: When content exceeds the classification context budget, the system MUST prioritize and retain billing/pricing/free-tier sections, tables, and explicit requirement statements by relevance, and MUST NOT silently discard decisive content through blind prefix truncation.
- **FR-015**: The system MUST capture embedded structured offer/price information when a page exposes it and use it as supporting evidence.
- **FR-016**: Every retained evidence excerpt MUST keep source attribution (origin location and retrieval/extraction method).

**Classification correctness and install safety**

- **FR-017**: Classification MUST distinguish requirements for programmatic API access from unrelated contexts such as a browser playground, marketing trial, or account signup, and MUST treat a card/payment/top-up/paid-plan requirement for API use as "not free without billing", including trials that require a card.
- **FR-018**: Deterministic keyword handling MUST be context-aware for negation, questions, navigation labels, and frequently-asked text; a card/payment mention MUST NOT by itself override a supported model verdict when surrounding context negates or questions the requirement.
- **FR-019**: The classification result MUST include the verdict, confidence when available, the producing path/model, one or more supporting excerpts with sources, and any detected conflicts; when no decisive evidence exists it MUST return "unknown" with a reason.
- **FR-020**: The install safety gate policy MUST remain unchanged: only a qualifying model verdict at the configured confidence threshold or a manual evidence-backed audit can pass; heuristic-only, conflicting, or insufficient-evidence results MUST NOT enable automatic installation.
- **FR-021**: The existing ordered judge fallback and keyword heuristic MUST continue to operate when the primary judge is unavailable, and evidence-quality improvements MUST apply to every judge in the chain and to the heuristic path.
- **FR-022**: Given identical provider data and evidence, individual and bulk checks MUST produce the same verdict, source, and confidence.

**Caching, batching, and storage bounds**

- **FR-023**: The system MUST cache retrieved/extracted evidence per source for a bounded freshness period, reuse unchanged sources on repeat checks, record cache hits and misses, and provide an explicit fresh re-check that bypasses cache.
- **FR-024**: Bulk checks MUST persist each provider's verdict and evidence as that provider completes, continue after individual provider failures, and preserve completed results if the run is interrupted.
- **FR-025**: Bulk evidence retrieval MUST use bounded concurrency and per-host politeness limits to avoid rate limiting and resource exhaustion.
- **FR-026**: Persisted audit evidence MUST be size-bounded per provider, raw cached evidence MUST expire and be pruned, and the feature MUST NOT add unbounded per-check history to the long-term provider record.
- **FR-027**: The operator interface MUST show the current check stage and per-provider outcome, including when a fallback retrieval method, backup judge, heuristic, or cache was used; provider detail MUST expose sources, excerpts, timestamps, and a fresh-recheck action.

**Verification and quality**

- **FR-028**: The project MUST maintain a labeled evaluation corpus of saved provider pages covering truly-free, card-required, trial-with-card, phone-only, negation, playground-versus-API, table/tiered, and dynamically rendered cases, plus automated offline extraction tests, and MUST produce a repeatable accuracy report (agreement, false-free, false-card, unknown rate, and source coverage) measured before and after the change; existing Provider Sniffer behavior and install-gate safety tests MUST NOT regress.

### Key Entities *(include if feature involves data)*

- **Sniffer Provider (candidate)**: The existing discovered-provider record. Gains an optional curated-directory profile and a reference to its latest billing verdict/evidence summary; operator state (status, install state, notes) remains authoritative and is never overwritten by a catalog refresh.
- **Curated Directory Profile**: The structured third-party attributes for a catalog provider — free-tier classification, signup/verification requirements, credit/trial terms, usage limits, detail-page reference, and directory freshness timestamp.
- **Billing Evidence Bundle**: The evidence collected for one provider during one check — source items, selected excerpts, extracted billing facts, detected conflicts, collection timestamps, and overall completeness.
- **Evidence Source Item**: One retrieved source — its origin location, source kind (provider page, curated detail, discovered page, search-discovered page), retrieval/extraction method, status/error, retrieved timestamp, and retained excerpt or structured facts.
- **Billing Verdict (Free-Check Result)**: The classification outcome — free/not-free/unknown, confidence, producing judge or heuristic path, supporting excerpts with source, conflict markers, judge attempts, and check timestamp.
- **Evidence Cache Entry**: A short-lived cached retrieval/extraction result keyed by source location and content identity, with payload, fetched timestamp, and expiry.
- **Labeled Evaluation Case**: A saved provider page set with the expected billing classification and tags (card-required, negation, table, dynamic rendering, etc.) used for offline extraction tests and accuracy reporting.
- **Check/scan job progress**: The existing combined scan-and-check job state, extended with retrieval stage and fallback/cache indicators (no new long-lived entity required).

### Out of Scope (v1)

- Changing the install-gate policy, confidence threshold, or which verdict sources qualify beyond fixing the deterministic keyword-override defect.
- Changing the public web-fetch or web-search product APIs or adding unrelated endpoints; this feature consumes those capabilities internally.
- Introducing a new always-on crawler service, browser farm, proxy network, or CAPTCHA-solving infrastructure; a self-hosted heavy crawler sidecar remains a future option requiring explicit approval.
- Parsing pricing from PDF/image/video, login/console-only or account-specific pricing.
- Multi-tenant or cloud-shared evidence, and cross-operator evidence sync.
- Reclassifying the entire historical provider set automatically; existing verdicts change only when a provider is checked again.
- Changes to usage accounting, billing, or quota systems.
- A redesign of the Provider Sniffer page beyond the evidence/provenance and fresh-recheck presentation needed by FR-027.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001 (Safety)**: On the labeled card-required and trial-with-card subset, the upgraded pipeline produces **zero incorrect "free without billing" verdicts**; across all evaluation and live checks, no provider is auto-installed from heuristic-only, conflicting, or insufficient evidence.
- **SC-002 (Accuracy)**: Against the frozen labeled corpus (target 40–60 providers/pages spanning the listed categories), verdict agreement with human labels is **at least 90%** and is not lower than the pre-change baseline measured on the same corpus; the false-card (true free marked billing-required) rate drops by **at least 30% relative** to baseline.
- **SC-003 (Unknown quality)**: The rate of "unknown" verdicts on providers whose saved evidence contains a decisive billing statement drops by **at least 25% relative** to baseline, while "unknown" remains the outcome for genuinely insufficient/conflicting evidence.
- **SC-004 (Evidence coverage)**: For **at least 90%** of corpus providers, the retained evidence bundle contains the decisive billing/free statement or the relevant pricing table; for **at least 95%** of providers whose sites are reachable by automated retrieval, at least one source is successfully collected.
- **SC-005 (Hard cases)**: **100%** of the designated hard-case set (negated card language, playground-versus-API, trial-with-card, flattened tables, dynamically rendered pricing) is classified correctly or explicitly as unknown — never as an unsupported free; no negation-only keyword override forces a billing verdict.
- **SC-006 (Resilience)**: In fault-injection checks (primary reader unavailable, primary judge unavailable, slow/blocked page, malformed content), **at least 95%** of provider checks still terminate with a verdict or explicit unknown, and a bulk run processes every provider without aborting.
- **SC-007 (Performance and cache)**: On a repeat bulk check within the freshness window, **at least 80%** of unchanged sources are served from cache with no external fetch, and median per-provider evidence-collection time is reduced by **at least 50%** versus the cold pre-change baseline; every completed provider result survives an interrupted run.
- **SC-008 (Auditability)**: **100%** of persisted verdicts include at least one source plus a supporting excerpt, or an explicit no-evidence/unknown reason; an operator can trace the retrieval method, judge path, and cache/fallback state for any checked provider.
- **SC-009 (Storage bounds)**: Per-provider persisted audit excerpts stay within the configured cap (default target ≤ 12 KB of summary/excerpt text), **100%** of expired raw cache entries are removed by pruning, and repeated checks do not create unbounded history in the long-term provider record.
- **SC-010 (No regression and live verification)**: Existing scan/merge, single check, check-all, install-gate, and combined scan-progress behaviors remain functional; the existing Provider Sniffer automated tests pass and changed files meet the project's lint gate; the change is verified against the already-running instance on its existing port rather than a newly started server.

## Assumptions

- The Provider Sniffer is a single-operator, local-first dashboard capability using the same authenticated access as neighboring dashboard APIs; there is no multi-tenant evidence isolation requirement in v1.
- The curated free-tier directory already consumed by the sniffer remains an external dependency; if it is unavailable or its schema changes, collection falls back to provider-operated pages and the check still completes (fail-open).
- A zero-credential path (local rendering plus free hosted reading) must remain sufficient for the feature to work; configured extraction/search providers and paid quotas are optional enhancements chosen by the operator.
- Use of third-party hosted extraction, reading, search, or model services is operator-configured; the operator is responsible for those services' terms, quotas, and any commercial-use conditions. Only public page content is sent, never gateway/provider credentials.
- v1 targets ordinary HTML/web pricing and documentation pages; PDF/image/video and login-walled pricing are best-effort and may remain "unknown".
- Provider pages are primarily English; other languages are handled best-effort by the classifier.
- Existing stored providers lack the new curated/evidence fields; these are optional and populate on the next scan or check, with no destructive data migration.
- The install-gate policy and confidence threshold are intentionally unchanged; this feature improves the evidence and classification inputs, not the trust policy.
- Accuracy targets are initial goals; the frozen corpus and baseline are measured as the first implementation step, and numeric targets may be recalibrated once the baseline is known without changing the safety requirements (SC-001, SC-005, FR-020).
- The local deployment has known database-size pressure; evidence retention is therefore capped and short-lived, consistent with the project's storage-offload direction.
- Live verification reuses the already-running instance (default port 20128); the implementation must not start a second server or kill the existing process, and any build/restart is coordinated with the operator.
- Detailed tool/library choices (for example specific extraction, rendering, search, or self-hosted crawling options), data schemas, and task breakdown are decided in the planning phase; the pre-spec research notes in `research.md` capture the 2026-12-30 options analysis and are non-normative input to that phase.

### Dependencies

- The curated free-tier directory and its detail pages remaining publicly reachable with their current broad attribute set.
- The product's existing web extraction and web search capabilities (and any operator-configured credentials) for the optional enhanced path.
- The existing ordered judge/model chain used for billing classification.
- The existing Provider Sniffer storage and dashboard surfaces for persisting and displaying evidence.
- A representative set of real provider pages (or saved fixtures) to build the labeled evaluation corpus.
