# Clarifications: Quota Tracker Expansion

Session 2026-12-07.

### [Answered 2026-12-07T10:56:00.000Z]

**Question:** Scope of "all active providers" for live handlers?

**Context:** 130 active providers (29 supported / 101 missing). Most need admin/org keys or web-dashboard scraping.

**Decision:** Implement live handlers only where quota/balance is readable with credentials the user already stores (API key / OAuth token). Providers requiring admin/org keys or web-dashboard scraping return `supported:false` with explicit reason. Phased rollout: quick wins -> API-key quota endpoints -> conservative web-cookie.

**User asked:** Làm theo recommended (Option A).

---

### [Answered 2026-12-07T10:56:00.000Z]

**Question:** How to treat providers that only expose rate-limit headers?

**Decision:** Treat as supported with explicit label `source:"rate-limit-header"`, read from most recent request headers cached per connection, no extra ping request. Operators must not mistake it for account quota.

**User asked:** recommended (Option B).

---

### [Answered 2026-12-07T10:56:00.000Z]

**Question:** Storage/schema for expanded quota data?

**Context:** Verified in repo: there is NO server-side quota table. Quota is fetched live per connection and only cached in the browser (`localStorage` key `quotaCacheData` in `src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js`). So nothing to migrate.

**Decision:** Do not add a server-side quota table. Keep live-fetch + client cache as the storage model; the only new server-side state is a bounded in-memory rate-limit-header cache per connection (process-local, TTL, not persisted). Legacy client cache entries are treated as `source:'account-quota'` on read.

**User asked:** recommended (Option A) — the storage option chosen was "extend existing store, no new table"; with no server table existing, that resolves to client cache + additive fields + in-memory header cache.

---

### [Answered 2026-12-07T10:56:00.000Z]

**Question:** How to expose expanded data on API/UI?

**Context:** Real endpoints: per-connection quota is `GET /api/usage/[connectionId]` (`src/app/api/usage/[connectionId]/route.js`); the quota page's connection list is `GET /api/providers/client` (`src/app/api/providers/client/route.js`, gate `isUsageEligible()`).

**Decision:** Keep both endpoints, additive fields only: quota payload gains `supported`, `source`, `reason`, `errorCode`, `updatedAt`; connection payload gains `usageSource`. Unsupported-but-active providers still appear (not filtered out by `isUsageEligible`) so the UI can render them with an explicit "not available" state.

**User asked:** recommended (Option B).

---

### [Answered 2026-12-07T10:56:00.000Z]

**Question:** How to verify full coverage?

**Decision:** Automated two-way test: every inventory provider id must appear in response, no extra ids outside inventory. Run against already-running dev instance (no new port).

**User asked:** recommended (Option B).
