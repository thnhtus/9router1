# Feature Specification: Quota Fallback Accuracy

**Feature Branch**: `033-quota-fallback-accuracy`

**Created**: 2026-12-16

**Status**: Draft

**Input**: User description: "Quota tracker fallback cho các provider không cung cấp quota check đang tính chưa đúng: (1) request count tính cả request FAILED, (2) UI hiển thị trùng mỗi bucket forwarded 2 lần, (3) window daily/weekly/monthly tính theo UTC nhưng không nói rõ, (4) quota-wall suy từ lastError phân loại sai (404 'model not activated' bị hiện 'provider is throttling'), (5) cost = $0 với provider không có pricing, (6) chỉ tính traffic forward qua instance này — cần làm rõ và tính đúng."

## Clarifications

### Session 2026-12-16

- Q: Should the forwarded request count include failed attempts? → A: Count successful requests only (status `ok`/`success`; `FAILED*`/`PENDING` excluded).
- Q: Which timezone defines the daily/weekly/monthly forwarded-usage windows? → A: Keep UTC boundaries and state the UTC boundary explicitly in the tracker.
- Q: How should cost be presented for providers with no pricing data? → A: Omit cost / show it as unknown instead of $0.
- Q: Which block messages may produce a wall-derived quota status? → A: Only quota/allowance/rate-limit/credit messages; non-quota model/config/auth errors are never walls, while a quota-exhaustion message behind 402/403 is still a quota wall.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Accurate forwarded usage for providers without quota checks (Priority: P1)

An operator opens the quota tracker page and looks at a connection for a provider that exposes no account-quota API (e.g. cloudflare-ai, agnes, runcrate). The tracker shows the connection's forwarded usage for daily / weekly / monthly windows: tokens, requests and cost. Today the token/cost totals come only from successful calls, but the request count also includes failed attempts, so the number overstates real usage (e.g. 46 shown while only 38 requests succeeded, 9 failed with 400).

**Why this priority**: Floors the usefulness of the whole fallback lane — an operator tuning a budget or watching burn rate is misled by the inflated request count.

**Independent Test**: Seed usage records for one no-quota connection with a known mix of successful and failed calls, open the quota tracker, and compare the displayed request count / tokens / cost against the successful records.

**Acceptance Scenarios**:

1. **Given** a no-quota connection with 38 successful and 9 failed usage records in the current daily window, **When** the operator opens the quota tracker, **Then** the Daily forwarded requests figure equals the successful count (not 47) and tokens/cost equal the sums over successful records.
2. **Given** a connection with only successful records, **When** the quota tracker loads, **Then** displayed tokens/requests/cost equal the aggregate of those records.
3. **Given** a connection with no usage records in a window, **When** the tracker loads, **Then** no zero-value bucket or invented denominator is shown for that window.

---

### User Story 2 - Each forwarded-usage bucket appears once (Priority: P2)

The operator sees the same forwarded-usage buckets twice in the quota tracker for a no-quota provider (6 buckets become 12 rows, badge shows "12 quotas"): the response body already carries them and the fallback block re-appends them because the de-duplication check never matches.

**Why this priority**: Duplicate rows make the page look broken and confuse which number is authoritative.

**Independent Test**: Load the quota tracker for a no-quota connection with 6 forwarded buckets and count the rendered rows and labels.

**Acceptance Scenarios**:

1. **Given** a local-usage envelope carrying 6 buckets (daily/weekly/monthly × tokens/requests), **When** the tracker renders that connection, **Then** each bucket is displayed exactly once and the quota count equals the number of distinct buckets (6).
2. **Given** an envelope which carries a non-usage lane (wall / header / budget) plus a forwarded-usage fallback reading, **When** it renders, **Then** the forwarded buckets are appended exactly once and do not duplicate rows already shown by another lane.

---

### User Story 3 - Wall-derived quota status only for genuine quota-related blocks (Priority: P3)

For a no-quota provider the tracker also derives a "quota wall" from the connection's last error message. Today a `404 model not activated` message renders as "Provider is throttling this account — reset time unknown", and a 403 message that names exhausted quota is dropped as an auth failure.

**Why this priority**: A false quota wall misreports a configuration/model problem as a provider-imposed rate limit and can hide the real status.

**Independent Test**: Seed connections with representative last-error texts (model not found, model not activated, unsupported model, quota exhausted with 403, rate-limit 429, auth failure) and check what the tracker renders for each.

**Acceptance Scenarios**:

1. **Given** a connection whose latest error is "account has not activated the model" (404), **When** the quota tracker loads, **Then** no throttling/quota wall status is shown for that connection; the next applicable fallback (forwarded usage or unavailable reason) is shown.
2. **Given** a connection whose latest error mentions exhausted quota/credits or an explicit limit (even behind a 403 or 402 status code), **When** the tracker loads, **Then** the wall/quota status is shown with the parsed allowance/reset where present.
3. **Given** a connection whose latest error is an authentication rejection, **When** the tracker loads, **Then** it is not shown as a quota wall.

---

### Edge Cases

- Usage records with success-like statuses (`ok`, legacy `success`) count as successful; `FAILED*` and `PENDING` rows do not.
- A failed row that somehow carries non-zero token or cost values: must not contribute to successful totals.
- Multiple fallback lanes present (wall → header → declared budget → forwarded usage): existing precedence stays, every lane's buckets are still shown at most once.
- Window boundaries at UTC midnight mean "daily" rolls over at 07:00 in UTC+7 — the tracker must make the reset boundary unambiguous to the operator.
- Provider without pricing data shows cost = $0 — must not be presented as a $0 real cost / must not silently break a declared cost budget.
- Connection with no usage history yet — no invented numbers, existing "no usage" state preserved.
- Connections for providers with a live account-quota API (antigravity, codex, commandcode, github, openrouter) are out of scope and must remain unchanged.

### Key Entities

- **Connection**: a stored provider account; has provider id, auth type, last error message and cooldown fields.
- **Usage record**: one forwarded call — connection, status, prompt/completion tokens, cost, timestamp.
- **Forwarded-usage bucket**: one counter in one window (daily/weekly/monthly × tokens/requests/cost).
- **Wall observation**: quota-related block message derived from the connection's last error (kind, allowance, reset).
- **Quota reading / envelope**: what the quota tracker page renders per connection — source (account-quota, local-usage, wall, header, budget, unavailable), buckets and fallback readings.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: For a connection whose provider has no readable account quota, the tracker MUST present forwarded usage (daily/weekly/monthly tokens, requests, cost when priced) derived from requests routed through this gateway instance, labelled as forwarded usage with no provider allowance/denominator invented.
- **FR-002**: The forwarded request count MUST count only successful requests (statuses equivalent to `ok`/`success`); failed attempts (`FAILED*`) and `PENDING` rows MUST NOT be counted.
- **FR-003**: Forwarded token and cost totals MUST equal the sums over successful usage records only; failed attempts MUST NOT add tokens or cost.
- **FR-004**: The tracker MUST render every forwarded-usage bucket at most once; the per-connection quota count MUST equal the number of distinct rendered buckets.
- **FR-005**: A wall-derived quota status MUST be shown only when the connection's latest error is quota/allowance/rate-limit/credit related; non-quota block messages (model not found, model not activated, unsupported model, invalid request, authentication/credential rejection) MUST NOT be presented as throttling or as a quota wall.
- **FR-006**: Quota-exhaustion messages MUST be recognised from the message content even when carried behind 402/403 statuses, while authentication/credential rejections MUST stay non-quota.
- **FR-007**: Forwarded-usage daily/weekly/monthly windows MUST use UTC boundaries, and the tracker MUST make that boundary explicit to the operator (e.g. daily resets at 00:00 UTC).
- **FR-008**: For providers without pricing data, cost MUST be omitted or shown as "unknown" in forwarded usage — it MUST NOT be displayed as a $0 cost.
- **FR-009**: Connections for providers with a live account-quota source MUST keep their current responses and rendered rows unchanged (no regression).
- **FR-010**: Loading the quota tracker MUST NOT issue any extra upstream request for forwarded-usage providers.
- **FR-011**: Existing fallback lane precedence (wall → rate-limit header → declared budget → forwarded usage) and the "no invented total/percentage" behaviour for used-only rows MUST be preserved.

### Key Entities *(include if feature involves data)*

- **Connection**, **Usage record**, **Forwarded-usage bucket**, **Wall observation**, **Quota reading / envelope** (see above).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: For a connection with mixed successful and failed usage records, the displayed token and cost totals match the successful-record sums exactly (100%), and the request count equals the count of successful records (failed attempts and pending rows excluded).
- **SC-002**: For a local-usage provider with 6 forwarded buckets, the quota tracker shows exactly 6 rows (0 duplicate labels) and a quota count badge of 6.
- **SC-003**: In a test set of non-quota block messages (model not activated, model not found, unsupported model, invalid request), 0 are rendered as throttling/quota walls.
- **SC-004**: All connections whose providers expose account quota return the same response fields and rendered row counts as before (0 regressions).
- **SC-005**: Opening the quota tracker for forwarded-usage providers issues 0 additional upstream requests.
- **SC-006**: The rendered tracker makes the daily/weekly/monthly window boundary unambiguous to the operator (UTC boundary or chosen local boundary visibly stated).

## Assumptions

- Scope is limited to the fallback behaviour for providers without a readable quota source plus wall classification for the same connections; account-quota providers and their contract stay as defined in spec 008.
- Forwarded usage covers only traffic routed through this 9router instance; usage from other clients/instances sharing the same key is out of scope and stays labelled "forwarded".
- Failed requests record zero tokens/cost in current data; the fix removes them from the request count without attempting to estimate usage they never reported.
- Used-only rows keep no percentage/meter; no invented totals are introduced.
- The response-level fallback block shape (`fallback.primary`, `fallback.readings`) from spec 008 stays the contract; changes are additive/label only unless a clarification says otherwise.
