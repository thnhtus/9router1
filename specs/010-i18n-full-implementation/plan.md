# Implementation Plan: Full i18n Implementation for Dashboard

**Branch**: `010-i18n-full-implementation` | **Date**: 2026-12-08 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/010-i18n-full-implementation/spec.md`

## Summary

The dashboard already has a runtime i18n engine (`src/i18n/runtime.js`) that walks DOM text nodes and replaces them using per-locale JSON dictionaries in `public/i18n/literals/{locale}.json`. It works for static text nodes only — 34 locales exist, but most (incl. vi, the primary user language) carry only 195 generic keys (~12.5% coverage on vi). HTML attributes (placeholder, title, aria-label, alt) are never translated. Interpolated template literals cannot be translated. RTL locales (ar/he/fa/ur) are declared but never applied to `<html dir>`. Number/date formatting uses `Intl.NumberFormat()` without a locale, so all locales see en-US output. There is no audit script and no i18n tests.

This plan extends the runtime (not replaces) to: (1) translate attributes, (2) support ICU MessageFormat interpolation, (3) apply `dir`/`lang` on `<html>`, (4) thread the active locale into Intl formatters, (5) ship an audit script, and (6) expand vi + priority locales' dictionaries to the agreed coverage thresholds. All changes are client-side, fail-open, and reuse the existing cookie + MutationObserver machinery.

## Technical Context

**Language/Version**: JavaScript (ESM), Node ≥ 22.5
**Primary Dependencies**: none added. Next.js App Router, Tailwind CSS, `intl-messageformat` (optional, ~10KB) for ICU.
**Storage**: N/A — dictionaries are static JSON in `public/i18n/literals/`.
**Testing**: `cd tests && npx vitest run <path>` (constitution V). New unit suites under `tests/unit/i18n/`. Live evidence against `:20128`.
**Target Platform**: same as the app.
**Project Type**: single Next.js app.
**Performance Goals**: translation apply within 100ms of locale change; dictionaries load lazily per locale (already fetches one JSON).
**Constraints**: fail-open (constitution III) — missing key falls back to source; never throw into render. No new deps unless necessary (prefer native `Intl`).
**Scale/Scope**: 35 locales × 1644 unique keys; 6 main screens; 530 HTML attributes; 3249 interpolated template literals.

## Constitution Check

| Principle | Gate | Verdict |
|---|---|---|
| **I. Provider-Agnostic Engine** | i18n is app-side (`src/i18n/`), engine untouched | **PASS** — no `open-sse/` change. |
| **II. Format Fidelity** | No translator touched | **PASS** — i18n is out-of-band DOM translation, not chat traffic. |
| **III. Fail-Open, Degrade Gracefully** | Missing keys fall back to source; never throw | **PASS** — `translate()` returns text on miss; `loadTranslations` swallows errors. |
| **IV. Config-Driven, Never Hardcoded** | Locale list + names from `src/i18n/config.js` | **PASS** — RTL detection derives from `LOCALES` metadata; no hardcoded lists. |
| **V. Evidence-Verified Change** | Targeted vitest + lint + live check on `:20128` | **PASS** — see quickstart. |

**Post-design re-check**: still **PASS**.

## Project Structure

### Documentation (this feature)

```text
specs/010-i18n-full-implementation/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   └── i18n-runtime.md
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
src/i18n/
├── config.js                  # + isRtlLocale(), getLocaleDirection()
├── runtime.js                 # + attribute walker, ICU-ish {var} interpolation, html dir/lang sync
├── RuntimeI18nProvider.js     # + apply dir/lang on mount + locale change
└── format.js                  # NEW: locale-aware number/date formatters

src/shared/components/
├── LanguageSwitcher.js        # (unchanged; already calls reloadTranslations)
└── HeaderLanguage.js          # (unchanged)

public/i18n/literals/
├── vi.json                    # expanded to ≥95% coverage (1644 keys)
├── zh-CN.json, th.json, ja.json, ko.json  # expanded to ≥80%
└── (other 30 locales)         # unchanged (sparse baseline)

scripts/
└── i18n-audit.js              # NEW: per-screen/per-locale coverage, exit codes

tests/unit/i18n/
├── runtime.test.js            # translate, interpolation, attribute walker
├── rtl.test.js                # isRtlLocale, dir application
└── format.test.js             # number/date formatting per locale
```

**Structure Decision**: keeps the existing single-project layout and the layer boundary. All i18n logic stays in `src/i18n/`; dictionaries stay in `public/i18n/literals/`. No `open-sse/` change.

## Complexity Tracking

No constitution violations. One deliberate choice recorded:

| Decision | Why | Simpler alternative rejected because |
|---|---|---|
| ICU-ish `{var}` interpolation via regex (not `intl-messageformat` dep) | Keeps bundle small and avoids a new dependency; covers 95% of cases (single variable, plural via simple `{count, plural, ...}`) | Adding `intl-messageformat` adds ~10KB and a new dep; the audit shows most interpolated strings are simple `{count}` patterns, and full ICU plural rules can be added later if needed |
| Attribute translation via `data-i18n-attr` markers + walker over attribute list | Reuses existing walker pattern; attributes are static in JSX so a one-time pass on mount + locale change suffices | A full attribute walker over every element on every mutation is O(n×attrs) and risks perf regressions; targeted attribute list (`placeholder`, `title`, `aria-label`, `alt`, `aria-placeholder`, `aria-description`) is bounded |
| RTL via `<html dir>` + Tailwind logical properties | One global switch; Tailwind's `ms-/me-/start/end` already logical | Per-component RTL classes would require touching hundreds of components |

## Phases

### Phase 0 — Research (done in this plan)
- Decision: extend `RuntimeI18nProvider`, not replace. Rationale: existing MutationObserver + cookie machinery is solid; only gaps are attrs/interpolation/dir/formatting.
- Decision: `{var}` regex interpolation over `intl-messageformat`. Rationale: see Complexity Tracking.
- Decision: vi dictionary must reach 1644 keys (currently 195). Rationale: SC-001 ≥95% on 6 screens.

### Phase 1 — Design
- `data-model.md`: Locale, TranslationKey, Dictionary, RuntimeState entities.
- `contracts/i18n-runtime.md`: translate() signature, attribute walker contract, interpolation grammar, dir/lang sync contract.
- `quickstart.md`: dev + test + live verification commands.

### Phase 2 — Implementation (tasks in tasks.md)
1. RTL + html lang (FR-005, FR-007) — smallest, highest user impact.
2. Locale-aware number/date formatting (FR-006).
3. Attribute walker (FR-003).
4. ICU-ish interpolation (FR-004).
5. Audit script (FR-008).
6. Unit tests (FR-009).
7. Dictionary expansion (FR-001, FR-002) — vi + priority locales.
8. Live verification (SC-001..SC-010).

### Phase 3 — Polish
- Lint clean, no regression, live smoke on `:20128`.