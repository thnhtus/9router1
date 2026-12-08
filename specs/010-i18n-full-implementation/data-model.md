# Data Model: Full i18n Implementation

**Feature**: 010-i18n-full-implementation · **Date**: 2026-12-08

## Entities

### Locale

| Field | Type | Source | Notes |
|---|---|---|---|
| `code` | string (BCP-47) | `LOCALES` in `src/i18n/config.js` | 35 entries |
| `name` | string | `LOCALE_NAMES` | Endonym (native name) |
| `flag` | string (emoji) | `LOCALE_FLAGS` in `src/shared/constants/locales.js` | Selector UI only |
| `rtl` | boolean | derived from `RTL_LOCALES` | `ar`, `he`, `fa`, `ur` |
| `default` | boolean | `code === DEFAULT_LOCALE` | `en` |

Invariants: `normalizeLocale()` is total — every input maps to a member of `LOCALES`.
`getLocaleDirection()` returns `"rtl" | "ltr"` and never throws.

### Dictionary

One flat JSON object per locale: `public/i18n/literals/<locale>.json`.

| Field | Type | Notes |
|---|---|---|
| key | string | The **English source string verbatim** (post-trim). Not dot-notation in practice. |
| value | string | Localized text; may contain `{var}`, `{n, number}`, `{n, plural, ...}`, `{v, select, ...}` |

Invariants:

- Key set is derived from source JSX (`scripts/i18n/extract.mjs`), never authored by hand.
- `value === key` counts as **untranslated** (audit rule) — a placeholder value is worse than a miss
  only if it hides the gap, so identity values are excluded from coverage.
- No `en.json`: English is the identity mapping.
- Placeholders in `value` MUST be a subset of those in `key` (validated by the translation job).

### Translation runtime state

Module-scoped in `src/i18n/runtime.js`:

| Name | Type | Lifecycle |
|---|---|---|
| `translationMap` | `Record<string, string>` | Loaded per locale on init / reload |
| `currentLocale` | string | From `locale` cookie, normalized |
| `PLACEHOLDER_PATTERNS` | `{key, names, regex}[]` | Rebuilt whenever the map changes |
| `observer` | `MutationObserver` | Re-created on init |

Per-node bookkeeping (not persisted):

| Store | Purpose |
|---|---|
| `textNode._originalText` / `_translated` | Idempotent re-translation when React rewrites a text node |
| `element._i18nAttrs[attr] = {original, translated}` | Same for attributes |

### Audit report

Produced by `scripts/i18n/audit.mjs` (`--json` shape):

```json
{
  "canonical": 1991,
  "rows": [
    {
      "locale": "vi",
      "strings": 1892,
      "canonical": 1991,
      "pct": 95,
      "threshold": 95,
      "pass": true,
      "missing": ["..."]
    }
  ]
}
```

## Relationships

```text
source JSX ──extract.mjs──▶ canonical key set (1991)
                                   │
                                   ├──audit.mjs──▶ coverage report ──strict──▶ exit code
                                   │
                                   └──translate job──▶ public/i18n/literals/<locale>.json
                                                                  │
                                                       runtime.fetch(no-cache)
                                                                  ▼
                                                        DOM text + attributes
```

## State transitions

**Locale change**: `LanguageSwitcher` → `POST /api/locale` (sets cookie) → `reloadTranslations()` →
`currentLocale` updates → `translationMap` refetches → `applyDocumentLocale()` sets `lang`/`dir` →
callbacks fire → full DOM re-walk from recorded originals.

**Failure**: fetch error → `translationMap = {}` → `translate()` returns the source string. No throw,
no empty UI (constitution III).
