# Tasks: Full i18n Implementation

**Feature**: 010-i18n-full-implementation · **Date**: 2026-12-08
**Input**: [spec.md](./spec.md), [plan.md](./plan.md), [research.md](./research.md)

Legend: `[P]` = parallel-safe (different files), `[US#]` = user story from spec.

## Phase 1 — Setup

- [x] T001 Verify branch/tree state: `git status`, confirm i18n work is isolated from delegation WIP
- [x] T002 Read constitution `.specify/memory/constitution.md`; record Constitution Check in `plan.md`
- [x] T003 Write `research.md` with measured canonical count (1991) and per-locale coverage table
- [x] T004 Write `data-model.md` (Locale, Dictionary, runtime state, audit report)
- [x] T005 Write `contracts/i18n-runtime.md` (translate/interpolate/attribute/dir/format contracts)
- [x] T006 Write `quickstart.md` (audit, translate job, unit tests, live verification)

## Phase 2 — Foundation (runtime correctness)

- [x] T007 `src/i18n/config.js`: `RTL_LOCALES`, `isRtlLocale`, `getLocaleDirection`, `normalizeLocale` alias table (BCP-47 fallback)
- [x] T008 `src/i18n/format.js`: locale-threaded `formatNumber/formatDate/formatDateTime/formatTime/formatRelativeTime`
- [x] T009 `src/i18n/runtime.js`: `TRANSLATABLE_ATTRIBUTES` + `processElementAttributes`
- [x] T010 `src/i18n/runtime.js`: `interpolate()` ICU subset (`{var}`, `{n, number}`, `{n, date}`, plural, select)
- [x] T011 `src/i18n/runtime.js`: idempotent text re-processing (`_originalText` / `_translated`)
- [x] T012 `src/i18n/runtime.js`: `applyDocumentLocale` sets `<html lang>` + `<html dir>`
- [x] T013 `src/i18n/runtime.js`: MutationObserver covers `characterData` + `attributes`
- [x] T014 `src/i18n/RuntimeI18nProvider.js`: init once, reload on `pathname` change (double RAF)

### Remaining foundation fixes (found during audit)

- [ ] T015 **Whitespace preservation** — `translate()` trims for lookup and returns the translation with
      no surrounding whitespace, collapsing inline spacing (`<span>Sign</span> <span>in</span>`).
      Preserve leading/trailing whitespace around the dictionary hit ([US3], FR-001)
- [ ] T016 **Skip-ancestor for attributes** — `processElementAttributes` only checks the element itself,
      not ancestors, so inputs inside a `data-i18n-skip` subtree still get translated ([US3], FR-003)
- [ ] T017 **ICU `#` shorthand** — `{n, plural, one {# item} other {# items}}` must substitute `#`
      with the formatted count (contract promises it) ([US4], FR-004)
- [ ] T018 **Interpolation memo** — cache `matchInterpolated()` results per string and invalidate on
      `buildPatterns()` so per-node work stays O(1) after warm-up (NFR-001)

## Phase 3 — Audit + tooling (US7)

- [x] T019 `scripts/i18n/extract.mjs`: canonical key extraction from JSX text, attributes, and `t()`
- [x] T020 `scripts/i18n/audit.mjs`: per-locale coverage, `--json`, `--strict`, exit codes
- [ ] T021 **Audit counts only canonical keys** — a dictionary key outside the extracted set still counts
      toward coverage today; intersect with `canonical` before counting ([US7], FR-008)
- [ ] T022 **Per-screen thresholds** — spec requires ≥80 % *per screen* for zh-CN/th/ja/ko and ≥95 % for
      vi; today only the global percentage is checked ([US2], SC-002)
- [ ] T023 `package.json`: add `"i18n:audit": "node scripts/i18n/audit.mjs --strict"` and
      `"i18n:status": "node scripts/i18n/audit.mjs"` scripts ([US7])

## Phase 4 — Dictionary expansion (US1, US2)

- [ ] T024 `scripts/i18n/translate.mjs`: chunked dictionary filler
      (proxy `I18N_PROXY_URL`, model `I18N_MODEL`, resumable write-per-chunk, placeholder validation,
      never overwrites a non-identity value)
- [ ] T025 Fill `vi` to ≥95 % and verify by reading a sample of screen-specific strings (manual review —
      this is the user's language) ([US1], SC-001)
- [ ] T026 Fill `zh-CN`, `th`, `ja`, `ko` to ≥80 % ([US2], SC-002)
- [ ] T027 `node scripts/i18n/audit.mjs --strict` exits **0** and the report is pasted into this file ([US7], SC-008)

## Phase 5 — Tests (US3–US6, US7)

- [ ] T028 `tests/unit/i18n/runtime.test.js`: dictionary hit/miss, identity, `en` passthrough, whitespace,
      idempotent re-translate ([US1])
- [ ] T029 `tests/unit/i18n/interpolate.test.js`: `{var}`, `{n, number}`, plural, select, `#`, malformed
      template, missing param ([US4])
- [ ] T030 `tests/unit/i18n/attribute-walker.test.js`: jsdom div with placeholder/title/aria-label,
      `data-i18n-skip` on self and ancestor, A→B→A round-trip ([US3])
- [ ] T031 `tests/unit/i18n/rtl.test.js`: `isRtlLocale` for ar/he/fa/ur, `getLocaleDirection`, alias
      normalization ([US5])
- [ ] T032 `tests/unit/i18n/format.test.js`: de/vi/ja/ar number + date + relative output ([US6])
- [ ] T033 Run `cd tests && npx vitest run unit/i18n` → all green (SC-009)

## Phase 6 — Verification & polish

- [ ] T034 `npx eslint src/i18n scripts/i18n tests/unit/i18n --max-warnings=0`
- [ ] T035 Live smoke on the **running** server `:20128`: switch to `vi`, check text + placeholder +
      `html lang`; switch to `ar`, check `dir="rtl"`; no `[i18n]` console errors (SC-003, SC-005, SC-007)
- [ ] T036 Confirm numbers format per locale on a usage page (SC-006)
- [ ] T037 Run targeted regression (`tests/unit/i18n`, plus one existing suite) (SC-010)
- [ ] T038 Update `specs/010-i18n-full-implementation/spec.md` Status → Implemented with measurement table

## Dependencies

- T015–T018 before T028–T030 (tests assert the fixed behavior)
- T021–T023 before T024 (the punch list comes from the audit)
- T024 before T025/T026; T027 after
- T033 after T028–T032; T035/T036 after T024–T027 (needs real dictionaries)

## Out of scope (explicitly)

- Server-side / build-time i18n; SEO localized routes; per-screen namespaces.
- Translating the `open-sse/` engine (constitution I) and provider/API error strings coming from upstream.
- The 25 non-priority locales beyond their current baseline (T026 covers only the four in SC-002).
