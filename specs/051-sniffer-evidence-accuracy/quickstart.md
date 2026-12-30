# Quickstart & Validation Guide: Sniffer Billing Evidence Accuracy

**Feature**: `051-sniffer-evidence-accuracy`
**Audience**: implementer / reviewer / operator
**Related**: [spec.md](./spec.md) · [plan.md](./plan.md) · [data-model.md](./data-model.md) · [contracts/](./contracts/)

This guide proves the feature end-to-end. It does **not** contain implementation code. Commands are run from the repository root unless noted.

---

## 0. Ground rules

- The dev/standalone server is already expected on **http://127.0.0.1:20128** (dashboard `/dashboard/provider-sniffer`). **Do not start a second server or a new port**, and do not kill the running process. Build/restart of the live process is performed by the operator using their normal mechanism.
- Do not read `.env*` or bypass dashboard auth. For API checks use a session cookie copied from an authenticated browser.
- The change is additive with **no database migration**. Old provider records remain valid.

---

## 1. Phase 0 — capture the accuracy baseline (before changing behavior)

The eval harness and corpus are the first implementation task (`scripts/provider-sniffer-eval.mjs` + `tests/fixtures/provider-sniffer/`). Once the harness exists, run it against the **current** pipeline before editing classification/extraction logic:

```bash
# Offline corpus: extraction + deterministic billing signal metrics (no network/judge)
node scripts/provider-sniffer-eval.mjs --offline \
  --out specs/051-sniffer-evidence-accuracy/baseline.json

# Render a readable baseline report
node scripts/provider-sniffer-eval.mjs --report \
  --in specs/051-sniffer-evidence-accuracy/baseline.json \
  --out specs/051-sniffer-evidence-accuracy/baseline.md
```

Record at minimum: corpus size, signal accuracy, false-card / false-free counts on labeled cases, table retention, decisive-evidence coverage, and unknown-on-decisive rate. The post-change report uses the same corpus and thresholds from [spec.md](./spec.md) SC-001…SC-005.

> A small seed corpus of hard cases (negation, playground-vs-API, trial-card, table, dynamic page) is committed with the feature; expanding to the 40–60 provider target is a data task tracked in `tasks.md`.

---

## 2. Automated tests

### 2.1 Existing suite must stay green

Constitution-blessed command (uses `tests/vitest.config.js`, vitest 4):

```bash
cd tests && npx vitest run unit/provider-sniffer
```

Equivalent root runner (vitest 5):

```bash
node_modules/.bin/vitest run provider-sniffer
```

Before this feature: **5 files / 17 tests pass**. After the feature, the original 17 assertions MUST still pass unchanged — in particular:

- first external fetch for a plain website candidate is `GET https://r.jina.ai/<url>`;
- explicit `opts.evidence` yields `evidenceSource: "rea"`;
- `billingHeuristic` keeps the existing four string results;
- the billing-phrase judge override still forces `no` for *"Add a credit card to start using the API."*;
- heuristic-only verdicts never pass `passesFreeGate`.

### 2.2 New focused suites

```bash
cd tests && npx vitest run unit/provider-sniffer-billing-signal
cd tests && npx vitest run unit/provider-sniffer-html-evidence
cd tests && npx vitest run unit/provider-sniffer-catalog-profile
cd tests && npx vitest run unit/provider-sniffer-evidence-cache
cd tests && npx vitest run unit/provider-sniffer-collect-evidence
cd tests && npx vitest run unit/provider-sniffer-eval-corpus
# or all at once:
cd tests && npx vitest run unit/provider-sniffer
```

What each proves:

| Suite | Key assertions |
|---|---|
| `billing-signal` | Negated/question/nav card mentions are not affirmative; mixed playground-free/API-card → card; explicit no-card → free signal |
| `html-evidence` | `<table>` rows/columns survive; JSON-LD parsed; same-site links extracted; relevance selection keeps pricing; secrets redacted |
| `catalog-profile` | Field mapping/caps; scan merge preserves operator state/`addedAt`; curated detail isolates the target provider row |
| `evidence-cache` | TTL expiry, LRU cap, per-entry char cap, `forceRefresh` bypass, cache failure is a safe miss |
| `collect-evidence` | Source order, fail-open per source, bounded URL count, discovery cap, SSRF literal block, cache hit/miss report |
| `eval-corpus` | Offline corpus thresholds and hard-case expectations |

### 2.3 Lint

```bash
npx eslint \
  src/lib/providerSniffer.js \
  src/lib/provider-sniffer \
  "src/app/api/provider-sniffer/route.js" \
  "src/app/(dashboard)/dashboard/provider-sniffer/ProviderSnifferClient.js" \
  scripts/provider-sniffer-eval.mjs
```

Changed files must be lint-clean (the repo may have pre-existing warnings elsewhere; do not run a whole-repo fix).

---

## 3. Post-change accuracy report

```bash
node scripts/provider-sniffer-eval.mjs --offline \
  --out specs/051-sniffer-evidence-accuracy/eval-report.json
node scripts/provider-sniffer-eval.mjs --report \
  --in specs/051-sniffer-evidence-accuracy/eval-report.json \
  --out specs/051-sniffer-evidence-accuracy/eval-report.md
```

Optional live-judge calibration (uses the configured judge chain; consumes model quota — run sparingly):

```bash
node scripts/provider-sniffer-eval.mjs --live-judge --limit 20 \
  --out specs/051-sniffer-evidence-accuracy/eval-live.json
```

Acceptance gates from the spec:

- **0 false-free** on the card-required / trial-with-card subset;
- ≥ 90 % agreement on the labeled corpus and false-card rate ↓ ≥ 30 % vs baseline;
- ≥ 90 % decisive-evidence coverage; hard cases correct or explicitly `unknown`;
- no auto-install from heuristic/conflict/insufficient evidence.

---

## 4. Build and live verification on the existing instance

### 4.1 Build (operator-coordinated restart)

The implementer does **not** kill/restart the live process. Hand the build/restart step to the operator using the project's normal production flow, e.g.:

```bash
npm run build
# then the operator restarts the ALREADY-managed process on PORT 20128
# (do not run a second `next start` / dev server on another port)
```

After restart, confirm the same port serves the new build:

```bash
curl -s -o /dev/null -w 'provider page HTTP %{http_code}\n' \
  http://127.0.0.1:20128/dashboard/provider-sniffer
```

Expect `200` (or `307` to login when unauthenticated — the route exists).

### 4.2 UI checklist (authenticated browser)

Open `http://127.0.0.1:20128/dashboard/provider-sniffer`.

1. **Catalog enrichment**: run **Scan Free-LLM**; after refresh, catalog providers show the Added column as before and the detail modal shows the curated profile (free tier / signup / verified / credits) when present.
2. **Truly-free provider**: open a known no-card provider (e.g. a major free-tier host), use **Re-check fresh**; expect `freeUsable=yes` from a `jev:`/`judge:` source, an Evidence panel with ≥1 source + quote, and a green gate.
3. **Card-required / trial-card provider**: pick a catalog row with `signupRequirement=credit_card` or a known card-gated trial; expect `no` (or a conservative `unknown`), conflict/fact chips explaining API vs playground, and install blocked unless forced.
4. **Negation case**: a page whose only card mention is *"you don't need to add a credit card"* must **not** be forced to `no` by the keyword override.
5. **Provenance**: detail shows source URLs, retrieval method (`browser`/`reader`/`static`/`gateway`/`cache`), timestamps, quotes, and judge attempts.
6. **Cache behavior**: run the ordinary **Check free** action twice on one provider; the second run reports cache hits / faster collection. **Re-check fresh** bypasses cache and shows `cache.bypassed=true`.
7. **Bulk resilience**: run the combined **Scan Free-LLM** flow; the toast still advances per provider; force one provider's site to be unreachable (or use an invalid-URL manual provider) and confirm the batch continues and that provider ends `unknown`/failed-evidence rather than aborting.
8. **Old records**: open a provider checked before the upgrade; the modal renders with missing new sections treated as empty (no crash).

### 4.3 Authenticated API spot-check (optional)

Copy the session `Cookie` header from the browser, then:

```bash
curl -s -X POST http://127.0.0.1:20128/api/provider-sniffer \
  -H 'content-type: application/json' \
  -H 'cookie: <PASTE_SESSION_COOKIE>' \
  -d '{"action":"checkFree","id":"<provider-id>","forceRefresh":true}' \
| node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log(JSON.stringify({verdict:j.verdict&&{freeUsable:j.verdict.freeUsable,source:j.verdict.source,confidence:j.verdict.confidence,completeness:j.verdict.completeness,cache:j.verdict.cache,sources:j.verdict.sources,quotes:j.verdict.quotes,facts:j.verdict.facts,conflicts:j.verdict.conflicts}},null,2))})'
```

Expect the additive fields; `freeCheck.evidence` remains a ≤1500-char string.

---

## 5. Fault-injection checks

- **Judges down**: set `SNIFFER_JUDGE_MODEL=nope/missing-model` for a test server/run and check a provider. The chain records attempts, falls back to heuristic, and `passesFreeGate` stays `false` for a heuristic `yes`. Unset the variable afterward.
- **Reader blocked**: point the reader at an unreachable host (or stub `fetch` in vitest) → static/browser path still attempted; source statuses recorded; no thrown error.
- **Browser unavailable**: the existing mocks (`lazyRuntime`/`browserExecutableCheck` throwing) already simulate this; reader/static must still produce evidence.
- **Private URL**: add/discover `http://127.0.0.1/...`, `http://169.254.169.254/...`, or `http://localhost/...`; the collector rejects it before fetching.
- **Cache corruption/TTL**: inject a cache with an expired entry or a throwing cache; collection still succeeds.

---

## 6. Rollback

- No database migration or data backfill is required. New JSON fields are ignored by older code.
- Code rollback: revert the three modified files (`src/lib/providerSniffer.js`, `src/app/api/provider-sniffer/route.js`, `ProviderSnifferClient.js`) and delete `src/lib/provider-sniffer/`, the new test/fixture files, and `scripts/provider-sniffer-eval.mjs`.
- Spec/plan documents under `specs/051-sniffer-evidence-accuracy/` can remain as history.
- After rollback, rebuild/restart via the operator on the same port; do not delete `~/.9router-dev` data.

---

## 7. Definition of done for this feature

- Baseline and post-change eval reports exist and SC-001…SC-005 are met or any miss is documented with owner decision.
- All new suites + the original 17 provider-sniffer tests pass; changed files lint-clean.
- Live UI checklist §4.2 passes on :20128 after operator restart, with evidence (screenshots or quoted verdict JSON) recorded in the completion report.
- Completion report separates **verified** (commands + results + live checks) from **not verified** (e.g. paid gateway/search providers without credentials, real anti-bot sites).
