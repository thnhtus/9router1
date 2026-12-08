# Contract: i18n runtime surface

**Feature**: 010-i18n-full-implementation

Everything here is client-side (`"use client"`). Public API is what other modules may import; all of
it must be fail-open.

## `src/i18n/config.js`

```js
LOCALES: string[]                       // 35 BCP-47 codes, "en" first
DEFAULT_LOCALE: "en"
LOCALE_COOKIE: "locale"
RTL_LOCALES: string[]                   // ["ar","he","fa","ur"]
LOCALE_NAMES: Record<string, string>
normalizeLocale(input: unknown): string // total; unknown → DEFAULT_LOCALE
isSupportedLocale(locale): boolean
isRtlLocale(locale): boolean
getLocaleDirection(locale): "rtl" | "ltr"
```

## `src/i18n/runtime.js`

```js
translate(text: string, params?: object): string
t(text: string, params?: object): string      // alias of translate for imperative use
interpolate(template: string, params?, locale?): string
getCurrentLocale(): string
onLocaleChange(cb: (locale: string) => void): () => void
applyDocumentLocale(locale?): void            // sets <html lang> and <html dir>
initRuntimeI18n(): Promise<void>
reloadTranslations(): Promise<void>
TRANSLATABLE_ATTRIBUTES: string[]
__setTranslationMapForTests(map, locale?): void
```

Guarantees:

1. `translate` never throws and never returns `undefined` — a miss returns the input untouched.
2. When the locale is `en`, input is returned verbatim (interpolation still applied if `params` given).
3. A dictionary value equal to the key is treated as **present** by `translate` but **untranslated**
   by the audit script. (Different layers, different purpose.)
4. Re-processing is idempotent: a node already showing a translation is not re-translated from its own
   output; the original is remembered on the node.

### Interpolation grammar (supported subset)

| Form | Example | Rendered |
|---|---|---|
| `{name}` | `"{provider} connected"` + `{provider:"Codex"}` | `Codex connected` |
| `{n, number}` | `"{n, number} req"` + `{n: 1234.5}` | locale-formatted number |
| `{n, date}` | `"{n, date}"` + `{n: iso}` | locale-formatted date |
| `{n, plural, one {..} other {..}}` | `"{n, plural, one {# item} other {# items}}"` | plural branch by `Intl.PluralRules` |
| `{g, select, male {..} other {..}}` | chosen by exact match, fallback `other` |

Unparsable template → returned as-is. Missing param → the literal `{name}` is kept.

### Attribute walker

- Attributes: `placeholder`, `title`, `aria-label`, `alt`, `aria-placeholder`, `aria-description`.
- An element **and all its ancestors** may opt out with `data-i18n-skip`.
- Original value stored on the element; switching locales re-translates from the stored original, so
  A→B→A round-trips exactly.
- Skipped tags: `script`, `style`, `code`, `pre`, `table`/`thead`/`tbody`/`tfoot`/`tr`, `select`,
  `datalist`, `optgroup`, `textarea`, `colgroup`.

### Locale document sync

`applyDocumentLocale` always sets both:

```html
<html lang="vi" dir="ltr">   <!-- vi -->
<html lang="ar" dir="rtl">   <!-- ar / he / fa / ur -->
```

## `src/i18n/format.js`

```js
setFormatLocale(locale): void
getFormatLocale(): string
formatNumber(v, options?): string
formatCompactNumber(v): string
formatPercent(v, options?): string
formatDate(v, options?): string        // default: yyyy-mm-dd numeric
formatDateTime(v, options?): string
formatTime(v, options?): string
formatRelativeTime(v, now?): string
```

Guarantees: non-finite input returns the input as a string; an `Intl` failure falls back to
`DEFAULT_LOCALE` formatting and never throws.

## `scripts/i18n/audit.mjs`

Exit codes: `0` all thresholded locales pass · `1` at least one fails (only with `--strict`).
`--json` prints `{canonical, rows[]}` and nothing else on stdout.

## `scripts/i18n/translate.mjs`

- Input: one or more locale codes.
- Only writes keys that are absent **or** whose value equals the key.
- Preserves placeholders: the set of `{...}` names in the output must equal the input's; a violating
  response is discarded and the key stays English (fail-open, never corrupt a dictionary).
- Writes the dictionary after each chunk with keys sorted alphabetically.
