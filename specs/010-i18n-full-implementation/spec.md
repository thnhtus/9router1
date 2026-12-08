# Feature Specification: Full i18n Implementation for Dashboard

**Feature Branch**: `010-i18n-full-implementation`

**Created**: 2026-12-08

**Status**: Draft

**Input**: User description: "implement đa ngôn ngữ cho toàn bộ màn hình dashboard - expand dictionary coverage, add attributes/interpolation support, RTL, locale-aware formatting, tests"

## User Scenarios & Testing

### User Story 1 - Vietnamese User Navigates Fully Localized Dashboard (Priority: P1)

A Vietnamese-speaking user opens the dashboard at `http://localhost:20128` and sees all UI text, placeholders, tooltips, and dynamic values rendered in Vietnamese across all 6 main screens (Providers, Usage, Combos, MCP Hub, Skills Hub, Profile).

**Why this priority**: Vietnamese is the primary language of the user. Current coverage is only 12.5% for vi locale — essentially unusable.

**Independent Test**: Switch locale to Vietnamese via the language selector, navigate through all 6 main dashboard screens, verify every visible text element (labels, buttons, table headers, placeholders, aria-labels, tooltips) displays Vietnamese. Can be tested manually or via automated audit script.

**Acceptance Scenarios**:

1. **Given** user is on dashboard with locale set to `vi`, **When** they visit `/dashboard/providers`, **Then** all 323 UI strings on Providers screen show Vietnamese translations
2. **Given** user is on dashboard with locale set to `vi`, **When** they visit `/dashboard/usage`, **Then** all 236 UI strings on Usage screen show Vietnamese translations
3. **Given** user is on dashboard with locale set to `vi`, **When** they visit `/dashboard/combos`, `/dashboard/mcp-hub`, `/dashboard/skills`, `/dashboard/profile`, **Then** all UI strings on each screen show Vietnamese translations
4. **Given** user switches locale from `en` to `vi` via language selector, **When** the page re-renders, **Then** all text updates to Vietnamese without page reload (client-side translation applies)

---

### User Story 2 - Priority Locales Have High Dictionary Coverage (Priority: P1)

Users switching to Chinese (zh-CN), Thai (th), Japanese (ja), or Korean (ko) see ≥80% dictionary coverage on all main screens.

**Why this priority**: These are the next most likely user languages. Current coverage: zh-CN 38%, th 38%, others <3%.

**Independent Test**: Run the audit script (`scripts/i18n-audit.js`) for each priority locale, verify coverage ≥80% on each of 6 main screens.

**Acceptance Scenarios**:

1. **Given** audit script runs for `zh-CN`, **When** it checks all 6 screens, **Then** each screen shows ≥80% coverage
2. **Given** audit script runs for `th`, **When** it checks all 6 screens, **Then** each screen shows ≥80% coverage
3. **Given** audit script runs for `ja`, **When** it checks all 6 screens, **Then** each screen shows ≥80% coverage
4. **Given** audit script runs for `ko`, **When** it checks all 6 screens, **Then** each screen shows ≥80% coverage

---

### User Story 3 - HTML Attributes Are Translated (Priority: P2)

Placeholders, titles, aria-labels, and alt text are translated when locale changes.

**Why this priority**: 530 HTML attributes currently never translate (walker only processes text nodes). This breaks accessibility and UX for non-English users.

**Independent Test**: Switch to `vi`, inspect any input's `placeholder`, any icon's `title`, any element's `aria-label` — verify they display Vietnamese.

**Acceptance Scenarios**:

1. **Given** locale is `vi`, **When** user hovers over an icon with `title="Search"`, **Then** tooltip shows Vietnamese translation
2. **Given** locale is `vi`, **When** user focuses an input with `placeholder="Search name, text, scope..."`, **Then** placeholder shows Vietnamese
3. **Given** locale is `vi`, **When** screen reader announces an element with `aria-label="Close dialog"`, **Then** it announces Vietnamese translation

---

### User Story 4 - Dynamic/Interpolated Strings Are Translated (Priority: P2)

Strings with runtime values like `"{count} requests (7d)"`, `"${hits} items"`, `"{provider} connected"` are properly translated with values inserted.

**Why this priority**: 3249 template literals with interpolation currently cannot be translated because exact-match only works on static keys.

**Independent Test**: Switch to `vi`, verify dynamic counters (request counts, error rates, token usage) display with Vietnamese grammar and formatting.

**Acceptance Scenarios**:

1. **Given** locale is `vi`, **When** a card shows `"{count} requests (7d)"` with count=42, **Then** it displays `"42 yêu cầu (7 ngày)"` (Vietnamese grammar + translated unit)
2. **Given** locale is `zh-CN`, **When** a tooltip shows `"{provider} connected"` with provider="Codex", **Then** it displays `"Codex 已连接"`

---

### User Story 5 - RTL Languages Render Correctly (Priority: P2)

Arabic (ar), Hebrew (he), Persian (fa), Urdu (ur) users see proper right-to-left layout: mirrored navigation, correct text alignment, flipped icons where appropriate.

**Why this priority**: These 4 locales are defined in `LOCALES` with `rtl: true` but layout ignores this entirely. RTL users cannot use the dashboard.

**Independent Test**: Switch locale to `ar`, verify `<html dir="rtl">`, navigation sidebar on right, text aligned right, flex/grid layouts mirrored.

**Acceptance Scenarios**:

1. **Given** locale is `ar`, **When** page loads, **Then** `<html>` has `dir="rtl"` and `lang="ar"`
2. **Given** locale is `ar`, **When** user views sidebar, **Then** it appears on the right side
3. **Given** locale is `ar`, **When** user views any card/table, **Then** text aligns right, column order is mirrored

---

### User Story 6 - Numbers and Dates Format Per Locale (Priority: P3)

Numbers (1,234.56 → 1.234,56 for de, ۱۲۳۴.۵۶ for ar) and dates (MM/DD/YYYY → DD/MM/YYYY for vi, YYYY年MM月DD日 for ja) use `Intl.NumberFormat` and `Intl.DateTimeFormat` with the active locale.

**Why this priority**: 5-6 locations use `Intl.NumberFormat()` without passing locale, so all locales see en-US formatting.

**Independent Test**: Switch to `de`, `vi`, `ja`, `ar`, verify number separators and date formats match locale conventions.

**Acceptance Scenarios**:

1. **Given** locale is `de`, **When** a metric shows `1,234.56`, **Then** it displays `1.234,56`
2. **Given** locale is `vi`, **When** a timestamp shows `12/31/2024`, **Then** it displays `31/12/2024`
3. **Given** locale is `ja`, **When** a date shows `2024-12-31`, **Then** it displays `2024年12月31日`
4. **Given** locale is `ar`, **When** a number shows `1234`, **Then** it displays `١٢٣٤` (Arabic-Indic digits)

---

### User Story 7 - Automated Coverage Testing in CI (Priority: P3)

Dictionary coverage is validated on every PR via automated script; PRs that drop coverage below thresholds fail.

**Why this priority**: Prevents regression. Currently no tests exist for i18n.

**Independent Test**: Run `npm run i18n:audit` — exits 0 if all priority locales ≥80% on all screens, exits 1 with report if not.

**Acceptance Scenarios**:

1. **Given** a PR adds new UI strings without translations, **When** CI runs `npm run i18n:audit`, **Then** it fails with specific missing keys listed
2. **Given** a PR adds translations for vi to reach 80%, **When** CI runs `npm run i18n:audit`, **Then** it passes

---

## Requirements

### Functional Requirements

- **FR-001**: System MUST translate all visible text nodes on 6 main dashboard screens (Providers, Usage, Combos, MCP Hub, Skills Hub, Profile) for Vietnamese (vi) locale
- **FR-002**: System MUST translate all visible text nodes for priority locales: zh-CN, th, ja, ko at ≥80% coverage per screen
- **FR-003**: System MUST translate HTML attributes: `placeholder`, `title`, `aria-label`, `alt`, `aria-placeholder`, `aria-description` when locale changes
- **FR-004**: System MUST support ICU MessageFormat-style interpolation: `{variable}`, `{variable, plural, ...}`, `{variable, select, ...}` in translation strings
- **FR-005**: System MUST apply `dir="rtl"` / `dir="ltr"` to `<html>` based on locale's RTL setting, and CSS MUST respect logical properties for layout mirroring
- **FR-006**: System MUST format numbers via `Intl.NumberFormat(locale)` and dates via `Intl.DateTimeFormat(locale)` wherever numeric/date values are displayed
- **FR-007**: System MUST update `<html lang>` attribute when locale changes
- **FR-008**: System MUST provide an audit script (`scripts/i18n-audit.js`) that outputs per-screen, per-locale coverage percentages and exits non-zero if priority locales <80%
- **FR-009**: System MUST include unit tests for translation runtime (translate function, interpolation, attribute walker, RTL detection, number/date formatting)
- **FR-010**: System MUST persist locale preference in cookie + localStorage (already implemented, verify works)

### Non-Functional Requirements

- **NFR-001**: Client-side translation MUST apply within 100ms of locale change (no full page reload)
- **NFR-002**: Dictionary files MUST load lazily per locale (not all 34 at once)
- **NFR-003**: Translation MUST NOT break existing functionality — all current tests pass
- **NFR-004**: Dictionary files MUST be valid JSON, structured by screen/section for maintainability

---

## Key Entities

- **Locale**: A language/region code (e.g., `vi`, `zh-CN`, `ar`) with metadata: `name`, `nativeName`, `flag`, `rtl` boolean
- **Translation Key**: Dot-notation path identifying a translatable string (e.g., `providers.table.headers.name`, `usage.placeholders.search`)
- **Dictionary**: JSON file per locale containing all translation keys and their localized values, organized by screen
- **Translation Runtime**: Client-side code (`RuntimeI18nProvider`) that walks DOM, matches keys, applies translations, observes mutations
- **Audit Report**: JSON/console output showing coverage per screen per locale, missing keys list, pass/fail status

---

## Success Criteria

### Measurable Outcomes

- **SC-001**: Vietnamese (vi) dictionary coverage ≥95% on all 6 main screens (currently 12.5%)
- **SC-002**: Priority locales (zh-CN, th, ja, ko) coverage ≥80% on all 6 main screens (currently 38%, 38%, <3%, <3%)
- **SC-003**: All 530 HTML attributes (placeholder, title, aria-label, alt) translatable and translated for vi
- **SC-004**: All 3249 interpolated strings translatable via ICU MessageFormat for vi
- **SC-005**: RTL locales (ar, he, fa, ur) render with `dir="rtl"` and mirrored layout (CSS logical properties)
- **SC-006**: Numbers/dates format per locale via Intl APIs (verified for de, vi, ja, ar)
- **SC-007**: `<html lang>` updates to active locale code on change
- **SC-008**: Audit script runs in <5s, exits 0 when all priority locales ≥80%, exits 1 with details otherwise
- **SC-009**: Unit test coverage for i18n runtime ≥80% (new tests in `tests/unit/i18n/`)
- **SC-010**: All existing tests continue to pass (no regression)

---

## Assumptions

- The existing `RuntimeI18nProvider` in `src/i18n/runtime.js` is the translation engine to extend (not replace)
- Dictionary files live in `public/i18n/literals/{locale}.json` (34 files exist, mostly sparse)
- Locale config in `src/i18n/config.js` (`LOCALES`, `LOCALE_NAMES`, `LOCALE_FLAGS`) is the source of truth for supported locales
- The language selector UI already exists and sets cookie + localStorage
- CSS uses Tailwind; logical properties (`ms-`, `me-`, `start`, `end`) can be adopted for RTL
- ICU MessageFormat can be implemented via `intl-messageformat` npm package (lightweight, standard)
- The audit script can reuse the key-extraction logic from the runtime

---

## Edge Cases

- What happens when a translation key exists but value is empty string? → Fall back to key or English
- What happens when interpolation variable is missing at runtime? → Show placeholder like `{count}` or skip
- What happens for locales not in `LOCALES` but user has cookie set? → Fall back to `en`
- How to handle pluralization differences (vi has no plural, ar has 6 forms)? → ICU MessageFormat handles this
- What about dynamically loaded content (lazy-loaded screens)? → MutationObserver already handles this
- How to translate strings in JS logic (toasts, alerts) not in DOM? → Provide `t()` function for imperative use
- What about SVG icon `title`/`desc` elements? → Walker should descend into SVG