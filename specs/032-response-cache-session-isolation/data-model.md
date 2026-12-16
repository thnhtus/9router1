# Data Model: Response Cache Session & Model Isolation

**Feature**: 032-response-cache-session-isolation
**Date**: 2026-12-16

## Cache Key Envelope

The value hashed (SHA-256) into an entry key. No storage schema change: it is an in-memory structure.

| Field | Type | Source | Rules |
|-------|------|--------|-------|
| `v` | string | constant + active scope | Format `2:<scope>` (e.g. `2:global`). Different scope ⇒ different key (FR-004). |
| `provider` | string | request | Kept for `per-identity`/`per-model`; `""` for `cross-provider`/`global`. |
| `model` | string | request | Kept except in `global`; `""` there. |
| `sourceFormat` | string | request | Always kept (format fidelity). |
| `identity` | string | resolved credentials | Account identity for `per-identity`; `"shared"` for broader scopes. |
| `session` | string | `resolveCacheSessionId(...)` in `chatCore` | Included in every scope when present; `""` when no cache-safe session can be resolved (FR-001). |
| `body` | object | normalized client body | Existing normalization: drop `stream`, `stream_options`, ignored fields; `global` also drops `model`; optional mask patterns. |

**Validation rules**

- Two requests with different non-empty `session` values MUST produce different keys.
- Requests without a session id keep today's key (no field or empty field, same hash as before the session field is introduced only if the serialization treats missing as absent — implementation must keep backward behavior for `""` by omitting the field).
- `sourceFormat` is never removed.

## Cache Entry (existing, extended in meaning)

Stored in L1 (`Map`) and L2 (`responseCache` table). Existing columns are reused; no migration.

| Attribute | Storage | Rule |
|-----------|---------|------|
| `provider`, `model` | columns | Origin of the answer. MUST be copied into hit headers (FR-005). |
| `tenantId` | column | Identity of the caller that produced the entry (field name `tenantId`; the spec calls it "identity"). Compared by semantic matching (FR-002). |
| `sourceFormat` | column | Compared by semantic matching and L2 candidate lookup. |
| `systemHash` | column | Fingerprint of the system/developer prompt. Empty ⇒ never a semantic hit. |
| `embedding` | column | Prompt embedding used for similarity. |
| `promptText` | column | Last 8000 chars of the non-system prompt. |
| `expiresAt`, `lastAccessedAt`, `hitCount`, `bytes` | columns | TTL/LRU bookkeeping, unchanged. |
| `scopeVersion` | implied by key | Not stored separately: the key itself carries the scope version. |

## Semantic Match Predicate

A semantically similar entry may be served only when all are true:

1. `sourceFormat` equal
2. `systemHash` non-empty and equal
3. `model` equal
4. `tenantId` (identity) equal
5. `provider` equal unless the active scope is `cross-provider` or `global`
6. cosine similarity ≥ configured threshold

## State Transitions

- **Scope change (runtime)**: key version changes ⇒ all old entries become unreachable (expire naturally); no explicit transition.
- **Request with bypass header**: no read, no write; response labeled `bypass`.
- **Semantic candidate rejected**: normal miss, upstream call proceeds; nothing is deleted (entry may still be reused by a matching request).
