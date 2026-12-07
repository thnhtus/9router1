# Feature Specification: Quota Tracker Expansion

**Feature Branch**: `006-quota-tracker-expansion`

**Created**: 2026-12-07

**Status**: Draft

**Input**: User description: "mở rộng feature quota tracker cho toàn bộ active providers đang có trong hệ thống"

## Clarifications

### Session 2026-12-07

- Q: Phạm vi "live handler" cho 101 provider còn thiếu — có triển khai live cho provider cần admin/org key hoặc phải scrape web dashboard không? → A: Option A — chỉ live khi endpoint quota/balance đọc được bằng credential người dùng đã lưu sẵn (API key/OAuth token thường); provider cần admin/org key hoặc scrape web dashboard trả `supported:false` + lý do rõ ràng.
- Q: Provider chỉ có `x-ratelimit-*` header (không có endpoint quota) xử lý thế nào? → A: Option B — coi là supported có nhãn nguồn `rate-limit-header`, đọc từ header của request gần nhất đã cache theo connection, không gọi thêm; phải gắn nhãn để không nhầm với quota tài khoản thật.
- Q: Storage/schema cho dữ liệu quota mở rộng? → A: Option A — mở rộng schema quota hiện có, thêm `source`, `window`, `updated_at`; row legacy mặc định `source='account-quota'`; không tạo table mới (tương thích ngược).
- Q: API/UI expose contract? → A: Option B — giữ endpoint v1, chỉ thêm field additive (`source`, `window`, `supported`, `reason`, `updated_at`); provider không có số vẫn có entry với `supported:false`/`source:"unavailable"` thay vì bị ẩn; không phá client cũ.
- Q: Đo lường & bằng chứng "đã phủ 100%"? → A: Option B — test tự động đối chiếu 2 chiều inventory ↔ response (mọi id inventory có entry; không entry ngoài inventory), chạy trên dev instance đang chạy sẵn, không mở port mới.

## User Scenarios & Testing *(mandatory)*

The system already runs a quota tracker that reports usage/quota for a subset of providers
(29 of 130 active), using a fixed contract (v1) and a bounded provider group defined in
`docs/quota-tracker-active-inventory.json`. This feature extends that capability to the full
set of active providers, so every provider reports a quota status — real usage where a quota
endpoint exists, or an explicit, honest "unsupported" answer where none does.

### User Story 1 - Every active provider reports a quota status (Priority: P1)

As an operator viewing the quota tracker, I want every active provider (the fixed 130-provider
group) to appear in quota reporting, each with a clear single status: either a "supported" quota
payload or an explicitly-flagged unsupported reason — never a silent blank or a guessed number.

**Why this priority**: Complete coverage is the core ask. Without it, the tracker is still
partial and operators cannot trust it as the single source of provider quota truth.

**Independent Test**: Can be fully tested by verifying the quota tracker output covers all
130 active inventory entries and that none is missing, empty, or inconsistent with the
inventory's provider list.

**Acceptance Scenarios**:

1. **Given** the active provider inventory (130 providers), **When** the quota tracker is
   refreshed, **Then** a quota status exists for every inventory entry.
2. **Given** a provider with a real quota endpoint, **When** its quota is fetched, **Then**
   the report contains live used/limit/remaining values with a unit and reset window.
3. **Given** a provider without a documented quota endpoint, **When** its quota is queried,
   **Then** the report returns a supported=false result with a specific unsupported reason
   rather than omitting the provider or fabricating figures.

---

### User Story 2 - Tiered rollout by provider type (Priority: P2)

As an operator, I want quota coverage to be rolled out in phases by feasibility — quick-winnable
providers first, API-key quota providers next, and unreliable web-cookie/selfhosted providers
conservatively — so I see value early without holding up the whole rollout on the hardest cases.

**Why this priority**: A single "everything at once" rollout is risky and slow; phasing delivers
near-term usable coverage and isolates hard cases.

**Independent Test**: Can be fully tested by confirming the tracker gains coverage in the
planned order and that each phase is independently usable and shippable.

**Acceptance Scenarios**:

1. **Given** a rollout phase focusing on a provider subset, **When** that phase completes,
   **Then** the tracker's coverage for that subset is complete and independently verifiable.
2. **Given** a provider whose quota endpoint is unreliable or undocumented, **When** the rollout
   reaches it, **Then** it is handled conservatively and never breaks the tracking of other
   providers.

---

### User Story 3 - Consistent, machine-readable quota contract (Priority: P3)

As a consumer of quota data (dashboard, CLI, automation), I want every quota result to follow
one consistent structure so I can rely on every field without per-provider special-casing.

**Why this priority**: Consistency is a quality bar on top of coverage; it is valuable but
secondary to getting coverage in place.

**Independent Test**: Can be fully tested by validating that every supported provider's result
conforms to the single documented contract shape and error-code vocabulary.

**Acceptance Scenarios**:

1. **Given** any supported provider, **When** its quota is fetched, **Then** the result matches
   the single contract shape (supported flag, provider id, quotas array with name/used/limit/
   remaining/unit, fetchedAt).
2. **Given** a failure of any kind (auth, rate limit, network), **When** the quota is fetched,
   **Then** the result reports a standard error code from the agreed vocabulary.

---

### Edge Cases

- What happens when a provider in the active inventory is later removed or renamed? (The
  report must follow the regenerated inventory, not a stale snapshot.)
- How does the system handle a provider whose quota endpoint requires credentials the operator
  has not configured? (It should report a missing-credentials error, not crash or guess.)
- What happens when a provider's quota endpoint is temporarily unreachable? (It should report a
  network error and not block the rest of the providers from being fetched.)
- What happens when a provider only exposes rate-limit headers and no recent request exists?
  (Report supported with `rate-limit-header` source but an empty/unknown window until a real
  request supplies headers; never fabricate values.)
- How does the system avoid presenting a guessed or stale number as live data? (Unsupported or
  failed fetches must be labelled as such.)
- What happens when the inventory regenerates and a provider changes category? (Coverage
  status must be recomputed against the current inventory.)

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The system MUST report a quota status for every provider in the active inventory
  (the fixed group where transport is enabled and hidden is false).
- **FR-001a**: A provider is "live-supported" only when its quota/balance can be read using a
  credential the operator already configured for that connection (API key / OAuth token /
  existing web-cookie). Providers whose only readable source requires an admin/org key the system
  does not store, or requires scraping a web dashboard, MUST return `supported:false` with an
  explicit reason (and the reason MUST name the missing credential/source).
- **FR-002**: For each provider that has a real quota endpoint, the system MUST return live
  quota data (used, limit, remaining, unit, and reset window where applicable).
- **FR-002a**: For each provider whose only quota signal is per-request rate-limit headers,
  the system MUST report it as supported with an explicit source label (`rate-limit-header`),
  using the most recent cached headers for that connection. It MUST NOT issue extra requests
  solely to harvest headers, and it MUST label the data so operators cannot mistake it for a
  true account quota.
- **FR-003**: For each provider without a documented quota endpoint, or whose quota endpoint
  requires credentials beyond the stored connection credential (admin/org key, web-dashboard
  cookie), the system MUST return an explicit unsupported result with a reason, and MUST NOT
  fabricate, omit, or silently substitute the provider.
- **FR-004**: The system MUST support phased rollout, with each phase independently shippable
  and verifiable, ordered by provider feasibility.
- **FR-005**: All quota results MUST conform to a single documented contract shape and a single
  vocabulary of error codes (auth, rate-limit, missing credentials, network, unsupported).
- **FR-006**: A failure fetching any one provider MUST NOT prevent the remaining providers from
  being reported.
- **FR-007**: The system MUST recompute coverage against the current inventory rather than a
  stale snapshot.
- **FR-008**: The system MUST distinguish live data from unsupported/failed states so operators
  never mistake a guess or error for a real quota figure.
- **FR-009**: Every active provider MUST appear in the response, including unsupported ones
  (`supported:false`, `source:"unavailable"` with a reason) — they MUST NOT be silently dropped.
- **FR-010**: The consumer contract MUST stay backward compatible: extend the existing v1
  response with additive fields only (`source`, `window`, `supported`, `reason`, `updatedAt`);
  existing consumers MUST keep working unchanged.
- **FR-011**: Each quota record MUST record its source (`account-quota`, `rate-limit-header`,
  or `unavailable`) and its last-updated timestamp, so stale or header-derived data can never
  be presented as a fresh account quota.

### Key Entities *(include if feature involves data)*

- **Provider**: The upstream service whose quota is tracked; identified by its inventory entry,
  type (API-key, OAuth, free-tier, web-cookie), and whether a handler/flag exists.
- **QuotaRecord**: The normalized report for one provider — its supported flag, its data source
  (`account-quota`, `rate-limit-header`, or `unavailable`), the list of quota items (name, used,
  limit, remaining, unit, reset window), an error code or unsupported reason when applicable,
  and a last-updated timestamp. The record extends the existing quota storage with these
  source/window/timestamp attributes; previously stored records are treated as `account-quota`.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: The quota tracker reports a status for 100% of providers in the active inventory
  (130 of 130) — none missing, empty, or unlabelled.
- **SC-002**: At least 90% of providers that have a documented quota endpoint return live,
  correctly-structured quota data on the first stable pass.
- **SC-003**: 100% of "unsupported" results are explicit and labelled with a reason; operators
  can tell real data from unsupported/failed states at a glance.
- **SC-004**: A single provider failing (auth, rate limit, or network) never blocks the other
  providers from being reported.
- **SC-005**: Coverage is deployed in shippable phases, and each phase is independently
  verifiable before the next begins.
- **SC-006**: Coverage is proven by an automated two-way check against the active inventory
  (every inventory provider has exactly one status entry; no status entry exists outside the
  inventory), run against the already-running instance — not a manual visual check.

## Assumptions

- The fixed active-provider group and the v1 quota contract defined in
  `docs/quota-tracker-active-inventory.json` and `docs/QUOTA-TRACKER-README.md` remain the
  source of truth.
- Providers without a reliable documented quota endpoint are accepted as explicitly unsupported
  rather than being forced into a fake report; real data is never invented.
- The rollout proceeds in feasibility order (quick-winnable providers, API-key quota providers,
  then conservative handling of web-cookie/selfhosted providers).
- Credentials for quota endpoints are configured through the existing credential store; the
  feature reports missing credentials rather than guessing.
- Live coverage is limited to endpoints readable with the credential already stored for a
  connection (ordinary API key or OAuth token). Providers that need an admin/org-level key or a
  web-dashboard session are reported as unsupported instead of requiring new credential types or
  scraping.

## Checklist

See `checklists/requirements.md` for the specification quality checklist and its current
pass/fail state (populated by the validation pass below).

## Validation Notes

- Per the spec quality checklist, this spec contains no implementation details (no languages,
  frameworks, code constructs, or file paths beyond the existing source-of-truth docs), is
  written for non-technical stakeholders, has no open clarification markers (all resolved in the 2026-12-07 session), and every
  requirement is testable with a clear acceptance scenario.
- Remaining assumptions are recorded above and are reasonable defaults drawn from the existing
  tracker contract, so no clarification round is required before planning.
