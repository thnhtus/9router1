# Quickstart: Full i18n Implementation

**Feature**: 010-i18n-full-implementation

## 1. Audit coverage (the gate)

```bash
node scripts/i18n/audit.mjs                # all locales
node scripts/i18n/audit.mjs vi zh-CN th    # selected locales
node scripts/i18n/audit.mjs --strict       # exit 1 when a priority locale misses its threshold
node scripts/i18n/audit.mjs --json         # machine-readable
```

Thresholds: `vi ≥ 95 %`, `zh-CN / th / ja / ko ≥ 80 %`. Below → exit 1 with the missing keys.
Canonical string count (1991 at time of writing) is derived from source, so it moves when UI text
changes; treat the percentage, not the raw number, as the invariant.

## 2. Fill the dictionaries

```bash
# Dry run: print what would be sent for the first chunk
node scripts/i18n/translate.mjs vi --dry-run

# Translate missing keys for one locale (resumable, never overwrites existing values)
node scripts/i18n/translate.mjs vi

# All priority locales
node scripts/i18n/translate.mjs vi zh-CN th ja ko
```

Env:

| Var | Default | Purpose |
|---|---|---|
| `I18N_PROXY_URL` | `http://127.0.0.1:20128` | Running 9Router proxy |
| `I18N_MODEL` | `gemini/gemini-3.5-flash-lite` | Cheap, fast, reliable in this env |
| `I18N_CHUNK` | `40` | Keys per request |
| `I18N_CONCURRENCY` | `3` | Parallel requests |

The job writes after **every** chunk, so `Ctrl-C` loses at most one chunk.

## 3. Unit tests

```bash
cd tests && npx vitest run unit/i18n
```

Covers: `translate()` dictionaries/identity/miss, ICU interpolation (`{var}`, plural, select,
`{n, number}`), attribute walker against a jsdom div, RTL/`dir` resolution, and `format.js`
per-locale number/date/relative output.

## 4. Live verification

```bash
# Server must already be running (:20128 — do not start a second one)
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:20128/

# Dictionary actually served
curl -s http://127.0.0.1:20128/i18n/literals/vi.json | head -c 200

# Switch locale (sets cookie) then confirm the file the client will fetch
curl -s -X POST http://127.0.0.1:20128/api/locale -H 'Content-Type: application/json' -d '{"locale":"vi"}'
```

In the browser: open `http://127.0.0.1:20128/dashboard/providers`, pick Tiếng Việt in the language
dialog, then confirm:

- text nodes and `placeholder`/`title`/`aria-label` are Vietnamese
- `<html lang="vi" dir="ltr">`; switching to `ar` gives `dir="rtl"`
- no console error from `[i18n]`
- numbers in use the locale separators

## 5. Regression

```bash
cd tests && npx vitest run unit/i18n unit/delegation*  # targeted
npx eslint src/i18n scripts/i18n --max-warnings=0
```

`public/i18n/literals/*.json` must stay valid JSON and keep sorted keys so dictionaries diff cleanly.
