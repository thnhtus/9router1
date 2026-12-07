# Contract: Providers Client (additive v1)

**Endpoint**: `GET /api/providers/client` (existing)
**File**: `src/app/api/providers/client/route.js`

## Change

Today `isUsageEligible()` filters out any connection whose provider lacks `features.usage`, so unsupported providers never reach the quota page. That filter is the coverage blocker (SC-001).

New behaviour: **do not drop** usage-ineligible connections from the quota view; instead mark them.

### Added field per connection (only where it is already returned)

```json
{
  "id": "conn_abc",
  "provider": "anthropic",
  "authType": "apikey",
  "usageSource": "unavailable",
  "usageReason": "No public quota endpoint readable with a stored API key"
}
```

For supported connections: `"usageSource": "account-quota"` (or `"rate-limit-header"`). `usageReason` omitted.

## Rules

1. Additive only — every existing field (`id`, `provider`, `authType`, `name`, `email`, `isActive`, `priority`, `testStatus`, …) unchanged.
2. `usageSource` always present on entries where `provider` is a registry id (unknown ids → `unavailable`).
3. `usageReason` present ⇔ `usageSource === "unavailable"`.
4. Pagination/filter/sort semantics unchanged (`page`, `pageSize`, `accountStatus`, `sort`, `provider` params).
5. The `totals.eligibleConnections` figure keeps its meaning = connections whose `usageSource !== "unavailable"`; add `totals.allConnections` so the UI can show "N tracked / M connected".
6. No secrets, no token material in the payload (existing `sanitize()` stays authoritative).

## Consumer expectations

- Quota page renders unsupported rows with a muted "Not available" badge + `usageReason` tooltip; supported rows keep the existing quota card/table.
- Two-way coverage test asserts: set(`usageSource` per returned connection) ⊆ set(inventory ids) and every *connected* provider in the inventory has an entry.
