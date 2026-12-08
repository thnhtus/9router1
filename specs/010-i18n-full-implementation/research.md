# Research: Full i18n Implementation

**Feature**: 010-i18n-full-implementation · **Date**: 2026-12-08

## Findings (measured on this repo, 2026-12-08)

### 1. Current engine

`src/i18n/runtime.js` translates **rendered DOM text at runtime**, not JSX at build time. There is no
`t()`-first codebase and no build-time extraction: `scripts/i18n/extract.mjs` reconstructs the
canonical string set by parsing JSX.

Consequences measured:

| Signal | Count |
|---|---|
| Canonical strings across 5 extraction roots | **1991** |
| Screens discovered (dashboard subdirs + landing/login/shared) | 34 |
| `t("...")` call sites in source | ~40 (only 13 files import `@/i18n`) |
| HTML attributes in the translatable list | 530 (now handled by the attribute walker) |

### 2. Dictionary coverage (before this feature)

| Locale | Keys | Coverage of 1991 | Target |
|---|---|---|---|
| vi | 195 | 10 % | 95 % (SC-001) |
| zh-CN | 1417 | 69 % | 80 % (SC-002) |
| th | 1391 | 57 % | 80 % |
| ja | 195 | 10 % | 80 % |
| ko | 195 | 10 % | 80 % |
| id | 1315 | 66 % | — |
| km | 1283 | 64 % | — |
| fa | 1363 | 68 % | — |
| pt-BR | 1068 | 54 % | — |
| 25 other locales | 162–194 | 8–10 % | — |

The `vi`/`ja`/`ko` files are the **same 195 generic keys** (buttons/labels only). The remaining
~1800 strings — everything screen-specific — are absent. That is the core gap: not the engine, the
dictionary.

### 3. Engine gaps (already closed in this branch)

| Gap | Status |
|---|---|
| Attributes never translated | **Fixed** — `processElementAttributes` walks `TRANSLATABLE_ATTRIBUTES` |
| Interpolated strings not translatable | **Fixed** — `interpolate()` + `{var}` template matching |
| RTL ignored | **Fixed** — `applyDocumentLocale` sets `<html dir>` |
| `<html lang>` not updated | **Fixed** — same function |
| Intl formatters used en-US | **Fixed** — `src/i18n/format.js` threads the locale |
| No audit | **Fixed** — `scripts/i18n/audit.mjs` (currently exits 1) |
| No tests | **Open** — `tests/unit/i18n/` does not exist |

### 4. Translation tooling decision

Options considered for closing the ~1800-key gap per locale:

| Option | Verdict |
|---|---|
| Hand-write 1800 × 5 locales | Rejected: ~9000 entries, untestable by review |
| Add `intl-messageformat` + a build step | Rejected: still needs the translated strings |
| Call the running 9Router proxy (`:20128`) with a cheap model, chunked, cached by key | **Chosen** |

Chosen because the proxy is already running and authenticated in this environment, the source strings
are stable JSON, and results are deterministic enough to review per chunk. Translation job writes only
keys that are missing or identical to the English key, so re-runs are idempotent and existing
human-reviewed entries are never overwritten.

Constraints recorded for the job:

- **Never overwrite** an existing non-identity value (human review wins).
- Skip strings with no letters, URLs, code fragments (reuse `isTranslatableText`).
- Preserve `{var}`, `{count, plural, ...}` placeholders exactly — validated after every response.
- Persist per-chunk results to `public/i18n/literals/<locale>.json` so an interrupted run resumes.
- Deterministic key order (sorted) to keep diffs reviewable.

## Decisions

1. **Extend, don't replace** the runtime (already done). Rationale: the DOM walker + cookie +
   MutationObserver machinery works; the failure mode was dictionary coverage, not architecture.
2. **Audit is the gate**, not a vibe check: `node scripts/i18n/audit.mjs --strict` must exit 0 for the
   five priority locales.
3. **Machine-translate with the local proxy**, human-review `vi` only. Rationale: `vi` is the user's
   language and the SC-001 target is 95 %; the other priority locales only need 80 % and are
   reviewed by native speakers later.
4. **No new npm dependency.** Native `Intl` covers numbers/dates/plurals; regex ICU subset covers
   interpolation.
