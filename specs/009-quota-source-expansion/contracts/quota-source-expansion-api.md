# Contracts: Quota Source Expansion (009)

**Scope**: additive changes to the existing quota contract (008), one new endpoint, one extended
PUT. Auth, error envelope, and the `200+supported:false` posture are unchanged from
`contracts/quota-fallback-api.md`.

---

## C1 — `GET /api/usage/:connectionId` (existing, additive)

Unchanged request shape. Response = 008 quota envelope **plus**:

| Added field | Type | Presence |
|---|---|---|
| `reasonCategory` | enum (see below) | always |
| `stale` | `true` | only when a cached good value is served |
| `staleSince` | number (ms) | only with `stale` |

Closed set (FR-006):

```
resolved | auth_failed | endpoint_unreachable | admin_required | no_public_endpoint | web_only
```

Category derivation (server-side, one function `reasonCategoryFor` in `open-sse/services/quotaSources.js`):

| Condition | Category |
|---|---|
| `supported === true` | `resolved` |
| `errorCode === "TOKEN_EXPIRED"` or 401/403/invalid/expired/revoked wording | `auth_failed` |
| `errorCode === "NETWORK_ERROR"` or 5xx / ECONN / timeout | `endpoint_unreachable` |
| no admin credential configured for an `usageAdminKey` provider (or upstream says admin required) | `admin_required` |
| registry capability reason `web_only` | `web_only` |
| otherwise, unsupported | `no_public_endpoint` |

`no_public_endpoint` is the **only** case that may render the literal string
`Quota is not available for this provider.`

### New provider handlers (FR-002)

Dispatch key = `connection.provider` → existing `switch` in
`src/app/api/usage/[connectionId]/route.js` (app-side plumbing; handler bodies live in
`open-sse/services/usage/<name>.js`):

| Provider | Endpoint | Auth | Success mapping |
|---|---|---|---|
| `deepinfra` | `GET https://api.deepinfra.com/v1/me` + `GET https://api.deepinfra.com/payment/usage` (`x-deepinfra-source: model-embed`) | Bearer key | cents→`used`/`total` where derivable; `reasonCategory: resolved` |
| `siliconflow` | `GET https://api.siliconflow.cn/v1/user/info` | Bearer key | `totalBalance`→`limit`, `balance`→`remaining`, `chargeBalance`→`used` |

Registry flags on the two source files: `features.usage: true`, `features.usageApikey: true`,
`transport.usage: <url>`, `transport.usageSource: "<name>"`.

Zero-safety: `0` balance / `0%` used is a real reading (normalize.js fix, R6) — envelope stays
`supported: true`.

### Admin lane (FR-004, FR-008)

For providers with `features.usageAdminKey: true` (`openai`, `anthropic`, `xai`, `aihubmix`):

- **No credential** → HTTP 200, no upstream call:
  `{ supported: false, source: "unavailable", reasonCategory: "admin_required",
     reason: "Admin API key required to read quota." }`
- **Credential present** → `adminKey.js` reads `transport.usageAdmin ?? transport.usage` with the
  admin key (headers per provider, org/team scope id appended where configured) and maps into the
  same envelope; success ⇒ `reasonCategory: "resolved"`.

Stale serving (FR-005): if the live read fails and `quotaSnapshotCache` has an entry younger than
15 min, the response carries the cached `quotas`/`planName`, `supported: true`,
`stale: true`, `staleSince`, and the failure's `reasonCategory`/`errorCode`/`reason`.

---

## C2 — `PUT /api/providers/:id` (existing, extended)

Body may now include the admin-credential block inside the provider-specific JSON:

```jsonc
{
  "providerSpecificData": {
    "quotaAdminKey":    "sk-...",        // write-only
    "quotaAdminOrgId":  "org-...",       // optional (openai)
    "quotaAdminTeamId": "team-..."       // required for xai when lane is enabled
  }
}
```

Validation (`src/shared/utils/quotaAdminCredential.js`):

- keys not in the per-provider allow-list → `400 { error: "Unknown quota admin credential field" }`;
- `xai` + `quotaAdminKey` without `quotaAdminTeamId` → `400 { error: "quotaAdminTeamId is required for xai" }`;
- values must be non-empty strings (≤ 512 chars) → otherwise `400`.

Read paths (all): value stripped. `sanitizeProviderConnection()` emits only
`hasQuotaAdminKey` / `quotaAdminConfigured` booleans. Value never appears in logs, `lastError`, or
any response body.

---

## C3 — `GET /api/usage/coverage` (new, FR-009)

Auth: same session gate as the other `/api/usage` routes (session cookie). Read-only; no upstream
calls; no writes.

```jsonc
// 200
{
  "updatedAt": 1796800000000,
  "totals": { "resolved": 0, "auth_failed": 0, "endpoint_unreachable": 0,
              "admin_required": 0, "no_public_endpoint": 0, "web_only": 0 },
  "byProvider": { "<providerId>": { "total": 1, "byCategory": { "resolved": 1 } } },
  "reasonCategories": [ "resolved", "auth_failed", "endpoint_unreachable",
                        "admin_required", "no_public_endpoint", "web_only" ]
}
```

Computation: for each active connection, run the same pure resolver used by the row
(`resolveUnsupportedReason` + `reasonCategoryFor` + admin-key presence). Because both the strip and
the rows use that resolver, SC-5 (counts reconcile with the rows) holds by construction and is
asserted by test.

---

## C4 — Dashboard contract (FR-006, SC-3)

- Row/banner text is chosen from `reasonCategory`, never re-parsed from English:
  - `admin_required` → `Admin API key required to read quota.` + inline action "Add admin key"
    (opens the provider edit form focused on the quota credential field) — the blocking reason is
    visible on the surface, not only in a tooltip.
  - `auth_failed` → `Quota credential expired or invalid.` + retry (probe).
  - `endpoint_unreachable` → `Quota request failed upstream. Showing last successful reading.`
    when `stale`, else `Quota request failed upstream.`
  - `no_public_endpoint` → `Quota is not available for this provider.` (legacy string, unchanged)
  - `web_only` → `This provider only exposes usage through its web dashboard.`
  - `resolved` → numeric render, unchanged.
- `CoverageSummary` strip above the provider cards consumes C3.

No UI text is retranslated mid-session; all new strings are added to `src/app/i18n/locales/*` in
one pass with the existing i18n keys (en/vi/ja/th at minimum).
