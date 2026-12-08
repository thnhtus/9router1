# Feature Specification: Quota Source Expansion

**Feature ID**: `009`
**Input**: User description: "lên plan cho phần nâng cấp này đi" — upgrade the quota tracker so the many providers currently showing "Quota is not available for this provider." resolve to real quota data (or an actionable, specific reason) instead of a generic dead-end message.
**Created**: 2026-12-08
**Status**: Draft
**Source**: /speckit.specify on branch 008 (working tree still dirty; spec authored for a new 009 track)

## Summary

The quota dashboard currently resolves real quota numbers for a minority of active providers (account-level endpoints reachable with the existing credential). For the large remainder it surfaces the generic message "Quota is not available for this provider." with no distinction between "no public endpoint exists" and "this provider can report quota but needs a different, privileged credential." This feature expands quota coverage to every provider that has a documented usage/billing endpoint, and for providers that require a separate admin/management credential it surfaces an actionable, specific reason plus the exact input the user must provide, so the user can unblock themselves. Providers with no public endpoint at all are labelled as such (unsupported by design) so they are not mistaken for bugs.

## Clarifications

### Session 2026-12-08
- Q: Are the 3 unverified candidate providers (novita, venice, chutes) in scope for this release? A: No — only providers whose quota endpoint is confirmed by public documentation ship in this release; the remaining three are stretch work and are deferred until their live endpoints are verified.
- Q: Which currency should normalized quota figures display in? A: Provider-native value plus an explicit currency label; no forced conversion in this release.

## User Scenarios & Testing

### User Story 1 — Providers with a documented usage endpoint start showing real quota (Priority: P1)

A user with a standard provider credential opens the quota dashboard. For every provider whose billing/usage endpoint is publicly documented and reachable with that credential, the row now displays the provider-reported quota fields (e.g., balance, used vs. limit, spend) with a "last checked" timestamp instead of the generic "not available" text.

Acceptance scenarios:

1. Given a provider whose usage endpoint is documented, when the user opens the dashboard and the provider's credential is valid, then the row shows a numeric quota figure and a "last checked" time.
2. Given a provider credential that has expired or lacks quota visibility, when the dashboard checks the endpoint, then the row shows the provider-reported error reason (e.g., "auth failed", "endpoint 4xx") rather than the generic message.
3. Given the endpoint is temporarily unreachable, when the check fails, then the last successful value is shown with a stale indicator plus the failure reason.

**This story is testable** once at least two of the documented providers from the expansion list report a numeric value end-to-end.

### User Story 2 — Providers that need a privileged credential show exactly what to add (Priority: P1)

A provider (e.g., an org-scoped billing API) can report quota only with an admin/management credential distinct from the model-calling credential. Today the row shows the generic unavailable message. After this feature, the row names the specific missing input ("requires an admin key", or "requires a team id and a management key") and offers an inline, self-service way to supply it; after supplying it, the row reports the actual quota.

Acceptance scenarios:

1. Given a provider in the admin-key set and no admin credential on file, when the row is viewed, then the blocking reason is rendered on the surface (not only in a tooltip) together with the inline action to add the credential.
2. Given the user adds the required credential, when the next check runs, then the row shows the quota figure.
3. Given a forced install path ("provide anyway" without the credential), when it is chosen, then the row keeps the explicit unavailable reason rather than pretending to be healthy.

**This story is testable** once at least one admin-key provider flows from "reason shown → credential added → numeric quota."

### User Story 3 — Providers with no public endpoint are labelled as unsupported, not broken (Priority: P2)

Aggregator/reseller providers with no public billing endpoint are correctly surfaced as "not applicable / no public endpoint" with that reason visible, so the user understands this is by design and not a bug to chase.

Acceptance scenarios:

1. Given a provider with no documented endpoint, when the dashboard renders its row, then the reason "no public endpoint" is visible as data, distinct from the auth-failed and admin-required cases.

**This story is testable** because the reason category is distinguishable in the UI for every provider in that class.

### User Story 4 — Operator can see quota coverage at a glance (Priority: P3)

An operator wants a coverage summary (how many active providers resolve a real quota, how many are admin-blocked, how many have no public endpoint) so the remaining unexpanded providers are tracked as a known backlog.

Acceptance scenarios:

1. Given the dashboard, when the user views the coverage summary, then the counts per category are shown and reconcile with the provider list.

**This story is testable** because the summary counts equal the categorized row counts.

### Edge Cases

- A provider endpoint returns a zero balance (valid data, not an error) — must render as 0, not as unavailable.
- Provider-native currency differs from the user's — value and currency label are both shown; no silent conversion.
- A newly added provider's endpoint 401s after credential rotation — stale value + reason shown, no crash.
- An admin-key provider where the admin credential itself lacks quota visibility (wrong scope) — reason names "credential scope", not a generic failure.
- Bulk/panel refresh across many providers at once — a failure in one provider must not block the rest (fail-open per provider).

## Requirements

### Functional Requirements

- **FR-001**: The system MUST resolve a numeric quota value for every active provider whose billing/usage endpoint is publicly documented and reachable with the user's existing credential.
- **FR-002**: The system MUST add, at minimum, the two documentation-verified providers confirmed in the audit (Deepinfra, Siliconflow) to the resolvable set in this release.
- **FR-003**: The system MUST surface, for providers that require a separate privileged credential, the exact missing input (e.g., admin key, management key + team id) as a visible, self-service reason with an inline action to provide it.
- **FR-004**: The system MUST include the four admin-key providers confirmed in the audit (OpenAI, Anthropic, xAI/Grok, Aihubmix) in the "privileged credential required" set.
- **FR-005**: The system MUST label providers with no public billing endpoint as "no public endpoint" so they are distinguishable from auth-failed and credential-required rows.
- **FR-006**: Every provider row MUST carry a machine-readable reason category (resolved / auth-failed / endpoint-unreachable / admin-required / no-public-endpoint) plus a human-readable explanation.
- **FR-007**: A failure to fetch one provider's quota MUST NOT prevent other providers from resolving (per-provider fail-open).
- **FR-008**: Quota figures MUST carry a "last checked" timestamp and a stale indicator when the current check failed but a prior value exists.
- **FR-009**: The system MUST provide a coverage summary count per reason category across all active providers.
- **FR-010**: A zero-valued quota returned by a provider MUST be treated as valid data, not as unavailable.
- **FR-011**: Currency MUST be shown in the provider's native unit with an explicit label; no forced conversion in this release.
- **FR-012**: Admin/management credentials, when supplied, MUST be stored per connection and MUST NOT be logged in plaintext to any trace/audit path that a casual viewer can read.

### Key Entities

- **Provider registry entry** — declares, per provider, which quota source class applies (existing credential / privileged credential / none) and the set of quota fields it can report.
- **Quota resolution result (envelope)** — per-provider output: a reason category, a numeric value (or none), field labels, currency, last-checked time, and a human-readable message.
- **Connection credential set** — the standard credential plus any optional privileged credential (admin/management key, team id) attached to a provider connection.
- **Coverage summary** — counts of active providers grouped by reason category.

## Success Criteria

### Measurable Outcomes

- **SC-1**: At least 4 additional active providers (the two documentation-verified plus, where live-verified, up to two from the unverified candidate list) move from "no public endpoint / unavailable" to a numeric quota value.
- **SC-2**: 100% of active providers render a reason category that is one of: resolved, auth-failed, endpoint-unreachable, admin-required, or no-public-endpoint — zero rows show the bare "Quota is not available for this provider." text with no category.
- **SC-3**: For every admin-required provider, the user can complete the "see reason → supply credential → numeric quota" flow without leaving the dashboard.
- **SC-4**: No increase in dashboard time-to-first-value beyond the existing baseline for the providers that already resolved (new checks are per-provider and fail-open).
- **SC-5**: The coverage summary counts reconcile exactly with the categorized provider rows on any refresh.

## Assumptions

- Only providers whose quota endpoint is confirmed by public documentation ship in this release; the three unverified candidates (novita, venice, chutes) are stretch and are deferred until live-verified.
- Currency is shown provider-native with a label; conversion is out of scope.
- Privileged credentials are supplied by the user through the dashboard and stored per connection.
- The provider registry metadata that drives source-class selection already lives per-provider; the expansion adds/updates that metadata rather than a new global config.
- Per-provider fail-open (one provider's failure never blocks others) is preserved, consistent with the project's fail-open principle.
- The feature is delivered on a new 009 track; the still-dirty 008 working tree is committed first so 009 starts clean.

## Out of Scope

- Currency conversion or multi-currency normalization.
- Rate-limit header caching (tracked separately as a later user story).
- Providers with no public endpoint beyond labelling them (no reverse-engineered quota).
- Auto-purchase / top-up of provider credits.
- Any change to how models are routed or billed; this feature only expands the read-only quota surface.

## Dependencies

- Provider documentation for the endpoint shapes of the expanded set.
- The existing quota source-class selection and envelope mechanism already present in the codebase.
- The per-provider registry metadata files that declare source class and reportable fields.
- The dashboard row and coverage-summary views that render the reason category.
