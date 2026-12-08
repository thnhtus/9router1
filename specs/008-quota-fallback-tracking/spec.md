# Feature Specification: Quota Fallback Tracking

**Feature Branch**: `008-quota-fallback-tracking`

**Created**: 2026-12-07

**Status**: Draft

**Input**: User description: "phần quota tracker, các providers hiển thị 'Quota is not available for this provider' là sao / có cách nào khác để tracking được quota không → tiến hành theo đề xuất: (2) quota wall từ lastError, (3) local budget theo connection, (1) sửa + bật rate-limit-header"

## Context

Of the 130 active providers, only 29 expose an account-quota endpoint readable with a stored
credential. The remaining 101 report `supported:false` + `"Quota is not available for this
provider."`, which is honest but not useful: the operator sees no signal at all for a provider they
are actively using, and cannot tell "nothing to show" from "you are blocked until Thursday".

Three observation channels already exist in the system and are currently thrown away:

- Every upstream response can carry `x-ratelimit-*` headers (limit / remaining / reset). They are
  forwarded to the client and then dropped; nothing is stored per connection.
- Every blocked or throttled provider persists a wall message (`lastError`) that frequently names
  the real allowance and its reset instant — e.g. "daily free allocation of 10,000 neurons",
  "daily limit of 60 free-model requests, it resets at 00:00 UTC", "next rolling 7-day period starts
  on 11 Dec 2026 at 07:02 UTC".
- Every successful request is already recorded with provider, model, connection and token counts,
  so the router knows exactly how much it forwarded.

This feature turns those three into a real quota status, with an explicit label of where each
number came from, so an operator always sees either a measurement, a declared budget, or a
wall with a reset time — never a blank.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A blocked provider explains its wall and when it lifts (Priority: P1)

An operator opens the quota tracker and sees a provider row that currently says "Quota is not
available for this provider." The account is in fact rate-limited. The row instead shows a "Quota
wall" status with the reason taken from the provider's own message, the reset instant if the
message names one, and the time remaining.

**Why this priority**: This is the highest-value fix because it converts an actively misleading
state ("not available") into an actionable one, using data already in the system. It requires no
provider cooperation and covers the majority of currently-red rows.

**Independent Test**: Take any connection with a recorded wall (e.g. one whose stored error says
"daily limit of 60 free-model requests ... resets at 00:00 UTC"), open the quota page, and confirm
the row shows the wall reason plus a reset countdown rather than the unavailable message.

**Acceptance Scenarios**:

1. **Given** a connection whose last upstream error names an allowance and a reset instant,
   **When** the operator opens the quota tracker, **Then** that row shows a quota-wall status with
   the named limit, the reset instant and the remaining time.
2. **Given** the same connection after its reset instant has passed and a successful request has
   since been recorded, **When** the quota tracker refreshes, **Then** the row no longer shows the
   expired wall and shows the next available status instead.
3. **Given** a wall message that names a limit but no reset instant, **When** the row renders,
   **Then** the limit is shown and the reset field explicitly reads as unknown rather than being
   invented.
4. **Given** a wall caused by a bad credential rather than exhausted quota (e.g. an expired
   session), **When** the row renders, **Then** the status is labelled as an authentication problem,
   not as a quota wall.

---

### User Story 2 - Every connection shows consumption against a declared budget (Priority: P2)

An operator wants at least one number for every connection, including gateway providers that publish
no quota endpoint. They set a monthly or daily budget per connection (for example "this key gets
1,000,000 tokens per month"), and the tracker shows forwarded usage against it — clearly labelled as
a locally declared budget, not as provider quota.

**Why this priority**: It guarantees coverage for 100% of connections and makes the page useful for
cost control even where the provider is silent. It is independent of any upstream API and needs no
per-provider research.

**Independent Test**: Set a budget on one connection, send a few requests through it, and confirm
the row shows a used/total/percentage that grows with the forwarded tokens and resets on the declared
period boundary.

**Acceptance Scenarios**:

1. **Given** a connection with a declared monthly budget of N tokens and forwarded usage M < N,
   **When** the operator views the tracker, **Then** the row shows used M, total N, a percentage, and
   the next period reset, labelled as a locally declared budget.
2. **Given** the same connection after usage reaches or exceeds N, **When** the tracker refreshes,
   **Then** the row is flagged as exhausted and routed requests are refused with a clear message
   naming the budget and reset, until the period rolls over.
3. **Given** a connection with no declared budget, **When** the tracker renders, **Then** it shows the
   observed forwarded usage as information only and does not fabricate a total or percentage.
4. **Given** a connection that also has a provider quota source, **When** both are present,
   **Then** the provider quota and the local budget are displayed distinctly and never merged into
   one number.

---

### User Story 3 - Rate-limit headers become a live, labelled reading (Priority: P3)

For providers that ship `x-ratelimit-*` headers on normal traffic, the tracker shows the latest
observed remaining/total and the reset window, labelled as a header-derived reading with the age of
the observation. When no request has been made yet, the row says so explicitly.

**Why this priority**: It yields genuine upstream numbers for a whole class of gateways at zero extra
cost, but it depends on traffic and is stale between requests, so it ranks below the wall and budget
lanes.

**Independent Test**: Send one request to a header-bearing provider, then open the tracker; the row
shows the remaining/total from that response with its observation time, and never issues a new
upstream request just to refresh.

**Acceptance Scenarios**:

1. **Given** a header-bearing connection that has served a request, **When** the tracker renders,
   **Then** the row shows remaining/total and the reset window taken from the latest response,
   with the observation timestamp and a staleness indication.
2. **Given** a header-bearing connection that has served no request, **When** the tracker renders,
   **Then** the row states that no request has been observed yet rather than claiming unavailable.
3. **Given** a header snapshot older than the freshness window, **When** the tracker renders,
   **Then** the reading is visibly marked stale or discarded, and no number is presented as current.

---

### Edge Cases

- A wall message exists but the connection has since been deleted → the wall is not rendered.
- A wall instant is in the past but no successful request has been recorded since → the row shows
  "reset expected" and the time since it lapsed, rather than reverting to a silent state.
- A response carries only some of the header family (e.g. remaining but no limit) → no total is
  invented; the row degrades to the fields actually observed.
- A connection has a declared budget of zero or a negative value → treated as "no budget".
- Two sources disagree (provider quota says plenty remaining, wall says blocked) → both are shown;
  the more restrictive status governs the row's badge, and the discrepancy is visible.
- A provider is a web-session provider whose quota lives only inside a browser dashboard → it stays
  explicitly unavailable with that reason; no scraping is introduced.
- Clock skew or a reset instant far in the future → the countdown degrades to "unknown" rather than
  showing a negative or absurd duration.

## Requirements *(mandatory)*

### Functional Requirements

**Wall-derived status (P1)**

- **FR-001**: System MUST derive a quota status from the most recent recorded upstream block for a
  connection when that message names an allowance, a reset instant, or an exhaustion condition.
- **FR-002**: System MUST extract, when present: the named allowance, the reset instant (absolute
  or relative), and the reason classification (exhaustion vs. throttle vs. authentication).
- **FR-003**: System MUST label such a status by its origin (wall-derived) and MUST NOT present it as
  a provider account-quota reading.
- **FR-004**: System MUST suppress a wall status once its reset instant has passed AND a successful
  request for that connection has been recorded afterwards.
- **FR-005**: System MUST classify an authentication-caused block separately from a quota
  exhaustion block and never show it as a quota wall.
- **FR-006**: System MUST NOT invent a reset instant when the message names none; the field MUST
  report unknown.

**Declared local budget (P2)**

- **FR-010**: Users MUST be able to declare, per connection, a token budget and/or a cost budget
  with a period of daily or monthly.
- **FR-011**: System MUST compute forwarded usage for that connection over the current period and
  present used / total / percentage / next reset.
- **FR-012**: System MUST label declared-budget readings by their origin (local declaration) and
  MUST keep them distinct from provider quota values when both exist.
- **FR-013**: System MUST refuse routed requests for a connection whose declared budget is
  exhausted, returning a message that names the budget, the period and the reset instant, and MUST
  resume automatically when the period rolls over.
- **FR-014**: A connection with no declared budget MUST still show its observed forwarded usage as
  information, without a fabricated total or percentage.
- **FR-015**: Budget enforcement MUST be fail-open: an unreadable or corrupt budget record MUST NOT
  block requests.

**Rate-limit header reading (P3)**

- **FR-020**: System MUST record, per connection, the most recent rate-limit header observation
  (limit, remaining, reset) that arrived on a normal upstream response.
- **FR-021**: System MUST present that observation with its age and MUST mark it stale beyond a
  bounded freshness window.
- **FR-022**: System MUST NOT make any additional upstream request solely to refresh this reading.
- **FR-023**: A header-bearing connection with no observation yet MUST report "no request observed",
  not "unavailable".
- **FR-024**: Recording header observations MUST be fail-open and MUST NOT alter or delay the
  upstream response.

**Cross-cutting**

- **FR-030**: Every active connection MUST show exactly one primary status on the quota tracker with
  its origin label. The **rendered row** MUST show the fallback reading whenever a channel has data
  (the status envelope may still carry `supported: false` so the existing contract rule
  "`reason` present ⇔ `supported === false`" holds).
- **FR-031**: When several channels have data for one connection, the tracker MUST show the most
  restrictive status as the badge and make the other readings inspectable.
- **FR-032**: Every existing response field for the 29 already-supported providers (`plan`, `quotas`,
  `message`, `supported`, `source`, `errorCode`, `updatedAt`) MUST keep its exact value and shape.
  Only a new optional `fallback` block may be added, and it MUST be omitted whenever empty.
- **FR-033**: No credential, token or key value may appear in any status, payload, log or prompt
  produced by this feature.
- **FR-034**: Web-session providers MUST continue to report the web-only reason; scraping a browser
  dashboard is explicitly out of scope.
- **FR-035**: Status refresh MUST NOT increase upstream request volume for any provider.

### Key Entities

- **Quota Status**: the per-connection answer shown in the tracker. Attributes: origin label
  (account quota / wall-derived / declared budget / header reading / unavailable), supported flag,
  reason, freshness or observation time, and the set of readings that contributed.
- **Quota Reading**: one numeric window — used, total, remaining, percentage, reset instant, unit —
  with the origin it came from.
- **Declared Budget**: an operator-authored allowance for one connection: token and/or cost amount,
  period (daily / monthly), period start, next reset.
- **Wall Observation**: the parsed result of a recorded upstream block: allowance text, reset
  instant, classification, and when it was recorded.
- **Header Observation**: the last observed rate-limit header set for one connection and when it
  was seen.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: On the operator's current set of connections, the share of rows showing a bare
  "not available" drops from 100% of the 101 unsupported providers to under 10%, measured by
  reading the running tracker page.
- **SC-002**: For every connection whose stored block message names a reset instant, the tracker
  shows a wall status with that instant and a countdown, verified on at least 5 real connections.
- **SC-003**: A declared budget becomes visible on the tracker within one refresh cycle of being set,
  and its used value changes after the next forwarded request, verified end to end on one connection.
- **SC-004**: A connection over its declared budget refuses the next request with a message naming
  the budget and reset, and accepts requests again after the period rolls over (verified by
  simulating the boundary).
- **SC-005**: No additional upstream request is issued by rendering or refreshing the tracker,
  verified by observing that upstream call counts are unchanged across refreshes.
- **SC-006**: Tracker load time does not regress by more than 20% versus the current build on the same
  connection set.
- **SC-007**: For the 29 already-supported providers, every pre-existing response field
  (`plan`, `quotas`, `message`, `supported`, `source`, `errorCode`, `updatedAt`) is unchanged
  field-for-field before and after the change, verified by diffing captured responses.

## Assumptions

- The operator is the single user of this instance; per-connection budgets are authored for
  self-imposed cost control, not multi-tenant billing.
- Wall messages are free text from heterogeneous providers; extraction is best-effort and an
  unparsed message still yields a wall status without a limit or reset (never a guess).
- Forwarded usage already recorded by the router is the authoritative measure of local consumption;
  no separate metering is introduced.
- Reset instants named in messages use UTC or an explicit offset; ambiguous local times are treated as
  unknown.
- The freshness window for header readings is on the order of minutes; a stale reading is marked, not
  deleted.
- Existing account-quota providers keep their current contract; this feature only adds origins and
  never redefines existing fields.
- No new external service or dependency is required; all three channels use data the system already
  produces.
