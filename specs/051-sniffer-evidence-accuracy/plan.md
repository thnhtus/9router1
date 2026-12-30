# Implementation Plan: Provider Sniffer Billing Evidence Accuracy

**Branch**: `051-sniffer-evidence-accuracy` (spec/feature id; the live git branch at planning time is `master` — see Constitution Check §Git) | **Date**: 2026-12-30 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/051-sniffer-evidence-accuracy/spec.md`
**Research**: [research.md](./research.md) (current-code anchors, tool landscape, and resolved Phase 0 decisions D1–D10)

## Summary

Upgrade the Provider Sniffer free-check **evidence → classification** pipeline so billing verdicts are accurate and auditable without weakening the install safety gate. The work is additive and fail-open:

1. **Use the curated directory data already downloaded** (`free_tier`, `signup_requirement`, `verified`, `credits`, detail-page URL) as a labeled prior + curated detail source.
2. **Fix the negation-blind keyword override** that can force a false "billing required" on sentences like *"you don't need to add a credit card"*.
3. **Replace blind top-prefix truncation with relevance/table-aware extraction**: preserve pricing-table/tier relationships, capture embedded structured price data, select billing-relevant sections within budget, and keep source attribution + quotes.
4. **Discover the right pages** (same-site pricing/billing/FAQ/docs links; optional existing search capability) instead of guessing only `/pricing`.
5. **Reuse the platform's existing web-fetch/search providers** (Firecrawl/Jina/Tavily/Exa/SearXNG/…) as configured rescue/enrichment sources, while keeping the zero-credential free chain and its exact test-visible request order.
6. **Add a bounded in-memory evidence cache**, capped structured audit data on the provider record, and an Evidence/provenance panel with a fresh re-check action.
7. **Prove accuracy** with a frozen labeled corpus + offline extraction tests + a repeatable eval report and a pre-change baseline.

The install-gate policy and confidence threshold do **not** change; heuristic/conflicting/insufficient evidence still cannot auto-install.

## Technical Context

**Language/Version**: JavaScript (ESM) for server lib/route and React client JSX; Node ≥ 22.5 per constitution. No TypeScript files in this feature.

**Primary Dependencies**: Existing only — `next` App Router route handlers, React 19, `playwright-core` (loaded lazily via `open-sse/services/lazyRuntime.js`), and the existing `open-sse` fetch/search/judge modules. **No new mandatory npm package** in the required v1 path (Decision D2). Vitest is the dev/test runner.

**Storage**: SQLite through `src/lib/db` via `makeKv("providerSniffer")` (JSON `kv` rows for `providers`/`settings`). Evidence raw cache is **process-memory only** (TTL/LRU); persisted additions are capped JSON fields on the provider record. **No SQL schema/migration.**

**Testing**: Vitest. Constitution command `cd tests && npx vitest run unit/provider-sniffer` (verified 17/17 with vitest 4.1.12); root alternative `node_modules/.bin/vitest run provider-sniffer` (vitest 5.1.2). New fixtures under `tests/fixtures/provider-sniffer/`; new offline `tests/unit/provider-sniffer-*.test.js`; optional live-judge eval via `scripts/provider-sniffer-eval.mjs`.

**Target Platform**: Local-first 9Router server (Next standalone / `next dev`) with the dashboard at the already-running port **20128**; macOS dev host; server-side collection runs in the Node process. No new port or service.

**Project Type**: Web service (Next.js full-stack) plus app-side server lib. The `open-sse/` engine is consumed, not modified.

**Performance Goals**: Per-source bounds unchanged/tightened — browser 30 s goto + bounded settle, hosted reader 30 s, static fetch 12 s, judge 20 s/model; at most 3 base URLs + 1 curated detail + 2 discovered pages per provider; evidence context budget raised from 6 000 to a named constant (default 12 000 chars) selected by relevance. Repeat bulk run within TTL: ≥ 80 % of unchanged sources from cache; median per-provider evidence time − ≥ 50 % vs cold baseline; ~114 providers processed with per-provider persistence and no batch abort.

**Constraints**: Fail-open at every new boundary (Constitution III); no new native toolchain dependency (IV); do not worsen the multi-GB live SQLite store (spec 049 context); preserve the 17 existing provider-sniffer tests and current API fields; preserve the test-visible first fetch `https://r.jina.ai/<url>` for the zero-config path; no secrets/keys to third-party readers; SSRF protection for discovered/redirect URLs; dashboard auth posture unchanged; live verification reuses :20128 and operator performs build/restart.

**Scale/Scope**: ~114 stored providers / ~101 catalog providers; 3 user stories, 28 FRs. Touches 3 existing files, adds ~6 small modules, ~6 test files + fixtures + 1 eval script, and 3 spec design artifacts. No change to the public `/v1/web/*` contracts.

## Constitution Check

*GATE: pre-Phase-0 check below; post-Phase-1 re-check at the end of this file.*

- **I. Provider-Agnostic Engine — PASS.** All new code lives in `src/lib/provider-sniffer/`, `src/lib/providerSniffer.js`, and the dashboard route/client. The feature **does not edit `open-sse/`**; it only imports the already-public `handleFetchCore` / `handleSearchCore` from the app side (the allowed dependency direction `src → open-sse`). If implementation unexpectedly needs an engine change, work stops and `open-sse/AGENTS.md` is read first.
- **II. Format Fidelity Through Translators — N/A.** No chat/request/response translation or wire-format conversion is added. Evidence JSON is internal to the sniffer feature.
- **III. Fail-Open, Degrade Gracefully — PASS (with mandatory handling).** Every new external boundary must catch and degrade: cache read/write failure → bypass cache; gateway/search dynamic import or credential failure → free chain; discovery failure → base URLs only; extraction of a section/table failure → fall back to current text path; quote/fact extraction failure → verdict still returns; redaction/URL validation failure → skip that source. No new evidence step may throw out of `checkFreeUsable` or the route.
- **IV. Config-Driven, Never Hardcoded — PASS.** No new mandatory dependency (D2). Retrieval provider order, mode (`free|auto|enhanced`), TTL, caps, and budgets are named constants with optional sniffer-settings overrides; provider identities reuse the existing registry/`AI_PROVIDERS` rather than a new hand-maintained list. The curated catalog URL is pre-existing. If the conditional Phase B extractor libraries are adopted, they are pure-JS, dynamically imported, and the built-in extractor remains the fallback; the dependency addition is justified in `research.md` D2.
- **V. Evidence-Verified Change — PASS (planned).** Tasks name concrete commands: targeted vitest files, the provider-sniffer suite, `npx eslint` on changed files, the eval/baseline script, and a live dashboard check on the existing :20128 instance. Completion reports separate test/lint/live evidence from unverified items. No new server/port; no killing the running process.

**Git/branch note (process, not a design violation):** the constitution says to work on a feature/fix branch and never push to protected branches. At planning time the working tree is on `master` with a large amount of unrelated uncommitted WIP, and the owner has twice given explicit per-turn direction to commit/push directly to `master`. This plan creates no commits. Before implementation/ship, the executor must confirm the branch strategy with the owner: preferred `feat/051-sniffer-evidence-accuracy` (uncommitted WIP can remain in the working tree), or explicit owner authorization to continue on `master` as before.

**Pre-design gate result**: no unjustified constitution violation → planning may proceed.

## Project Structure

### Documentation (this feature)

```text
specs/051-sniffer-evidence-accuracy/
├── spec.md                 # Feature contract (WHAT/WHY) — done
├── research.md             # Code anchors, tool landscape, decisions D1–D10 — done
├── plan.md                 # This file
├── data-model.md           # Phase 1: entities, shapes, validation, transitions
├── quickstart.md           # Phase 1: runnable validation guide
├── contracts/
│   ├── provider-sniffer-api.md      # Existing route contract deltas (additive)
│   └── evidence-pipeline.md         # Internal module/type contracts
├── checklists/requirements.md       # Spec quality checklist — done
├── baseline.md / baseline.json      # Phase 0 output (pre-change metrics; generated)
└── eval-report.md / eval-report.json # Phase 5 output (post-change metrics; generated)
```

### Source Code (repository root)

```text
src/
├── lib/
│   ├── providerSniffer.js                 # MODIFY: barrel + judge + scan; wire new modules,
│   │                                      #   catalogProfile mapping, negation-aware override,
│   │                                      #   catalog context in judge state, re-export helpers
│   ├── provider-sniffer/                  # NEW directory (feature-local modules)
│   │   ├── evidenceCache.js               # TTL/LRU in-memory source cache (D3)
│   │   ├── htmlEvidence.js                # table-aware serialization, JSON-LD, anchors,
│   │   │                                  #   section scoring/selection, quote/fact extraction,
│   │   │                                  #   negation-aware billing signal (D5/D6)
│   │   ├── catalogProfile.js              # curated field mapping + detail JSON-LD parse (D4)
│   │   ├── pageDiscovery.js               # same-site link discovery + optional search (D7)
│   │   ├── sourceFetchers.js              # browser/reader/static + gateway adapter + safe URL (D7/D8)
│   │   └── collectEvidence.js             # orchestrator: sources→fetch→extract→select→bundle (D1)
│   └── ... (existing db/ssrfGuard untouched; ssrfGuard is imported)
└── app/
    └── api/provider-sniffer/route.js      # MODIFY: forceRefresh flag, settings defaults merge,
                                           #   pass cache/refresh through; additive response only

src/app/(dashboard)/dashboard/provider-sniffer/
└── ProviderSnifferClient.js               # MODIFY: Evidence panel (sources/quotes/facts/conflicts/
                                           #   cache/fallback), Re-check-fresh button, via badges,
                                           #   coarse stage label; keep scan-all toast flow

tests/
├── fixtures/provider-sniffer/             # NEW: saved HTML/MD pages + *.expected.json + corpus index
│   └── cases/<case-id>/{page.html,page.md?,expected.json}
└── unit/
    ├── provider-sniffer-billing-signal.test.js   # NEW: negation/question/nav/mixed clauses
    ├── provider-sniffer-html-evidence.test.js    # NEW: tables, JSON-LD, sections, quotes, redaction
    ├── provider-sniffer-catalog-profile.test.js  # NEW: mapping/merge/detail isolation
    ├── provider-sniffer-evidence-cache.test.js   # NEW: TTL/LRU/cap/bypass
    ├── provider-sniffer-collect-evidence.test.js # NEW: order, fail-open, discovery, SSRF, cache
    └── provider-sniffer-eval-corpus.test.js      # NEW: offline corpus extraction/signal metrics

scripts/
└── provider-sniffer-eval.mjs              # NEW: baseline/eval runner (offline default; --live-judge opt-in)
```

**Structure Decision**: Single Next.js application at the repo root. The feature is server-side lib + one existing API route + one existing client page; there is no second deployable, no CLI surface, and no `open-sse/` change. New logic is colocated under `src/lib/provider-sniffer/` to keep `providerSniffer.js` as the stable public barrel imported by the route and tests. Test/fixture layout follows the existing `tests/unit` + `tests/fixtures` convention and the `tests/vitest.config.js` aliases.

## Delivery Phases (outline for `tasks.md`)

- **Phase 0 — Baseline & harness (US1/US2 measurement, FR-028).** Create corpus schema + seed hard cases; add `scripts/provider-sniffer-eval.mjs`; run against current code; commit `baseline.md/json` before editing behavior.
- **Phase 1 — Correctness + curated signals (US1, FR-001–004, FR-017–018).** `billingSignal` negation/context fix; catalog profile mapping/merge + curated detail source + judge context; preserve all current heuristic assertions.
- **Phase 2 — Evidence core (US2, FR-005, FR-009, FR-012–016, FR-023/026).** `htmlEvidence` (table-aware, JSON-LD, section scoring, quotes/facts, redaction), `evidenceCache`, `collectEvidence` orchestrator, same-site `pageDiscovery`; rewire `gatherBillingEvidence`/`checkFreeUsable` additively.
- **Phase 3 — Platform reuse & safety (US2, FR-006–008, FR-010–011, FR-025).** `sourceFetchers` gateway adapter, search discovery adapter, `evidenceMode` settings, SSRF gate, bounded concurrency/timeouts.
- **Phase 4 — API & UI (US3, FR-019, FR-027).** `forceRefresh`, additive verdict fields, Evidence panel, fresh re-check, method/cache/fallback badges, coarse stage label.
- **Phase 5 — Verification & ship readiness (SC-001–010).** Full new + existing vitest, eval report vs baseline, eslint changed files, build, operator-assisted live check on :20128, then commit/push only on explicit owner instruction.

Each phase must keep the provider-sniffer suite green; Phases 1–2 are independently shippable value (better verdict + better evidence) even if later phases are deferred.

## Complexity Tracking

No design decision violates a constitution principle, so no justified-violation rows are required.

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| _None_ | — | — |

The only governance note is the **branch strategy** (work on a feature branch vs. the owner's recent direct-to-`master` direction), recorded under Constitution Check §Git and left for owner confirmation before implementation/ship; it is an execution concern, not an architectural complexity.

## Post-Phase-1 Constitution Re-Check

Re-evaluated after [data-model.md](./data-model.md), [contracts/](./contracts/), and [quickstart.md](./quickstart.md):

- **I** still PASS — contracts expose only app-side modules and the existing route; no `open-sse` edits.
- **III** still PASS — every new module boundary has an explicit fallback and the data model makes cache/evidence fields optional so older records and failed enrichment remain valid.
- **IV** still PASS — all caps/modes are named constants/settings; no new mandatory dependency or hardcoded provider credential.
- **V** still PASS — quickstart lists concrete offline tests, eval commands, lint, and the :20128 live path without starting a new server.

**Post-design gate result**: no violations; ready for `/speckit.tasks`.
