# Feature Specification: Response Cache Session & Model Isolation

**Feature Branch**: `032-response-cache-session-isolation`

**Created**: 2026-12-16

**Status**: Draft

**Input**: User description: "Response cache đang để responseCacheScope = global — khi test bình thường, gateway có thể trả response cached của model/prompt khác (đã gặp: gọi gemini/... trả về ngay 3ms với nội dung cũ). Nếu muốn số liệu đúng khi tự kiểm tra, thêm header x-9router-cache-bypass: 1. Làm sao để fix và giảm thiểu việc trả response cached của model/prompt khác khi đang làm việc trên nhiều session cùng lúc?"

## Clarifications

### Session 2026-12-16

- Q: Session dimension trong cache key — ở scope nào? → A: Luôn gồm session id ở mọi scope khi request có session id (client không có session header vẫn giữ sharing như hiện tại).
- Q: Có giữ tính năng semantic matching không? → A: Giữ, nhưng bắt buộc same model + same system prompt + same identity; muốn matching lỏng hơn thì operator tắt response cache.
- Q: Thêm setting mới cho session isolation hay hành vi cố định? → A: Hành vi cố định, không thêm setting; session isolation luôn bật khi có session id.
- Q: Entry tạo dưới scope cũ xử lý thế nào khi đổi scope? → A: Version scope vào cache key để entry cũ không bao giờ hit (không phụ thuộc việc clear cache thủ công).
- Q: Scope mặc định và cảnh báo dashboard? → A: Giữ `per-identity` làm default; dashboard cảnh báo khi chọn scope chia sẻ chéo model/identity.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A session never receives another session's answer (Priority: P1)

An operator runs several conversations in parallel (multiple chat windows, coding agents, or test scripts) against the same gateway. Today one session can be answered from a response another session produced earlier, so the operator sees stale or unrelated content and cannot tell it apart from a real answer. After this feature, every cached answer is only ever replayed to the session and caller identity that produced it (unless the operator explicitly opts into broader sharing), and the answer's origin is visible on every hit.

**Why this priority**: Silently wrong content is worse than a cache miss. This is the core defect: cached responses from a different model or prompt being returned to an unrelated request.

**Independent Test**: Two requests with identical prompts but different session identifiers are sent; both reach the upstream provider, and neither receives the other's cached answer. A repeated request inside one session still hits the cache.

**Acceptance Scenarios**:

1. **Given** the response cache is enabled with a broad scope, **When** session A sends a prompt and session B later sends the exact same prompt, **Then** session B does not receive session A's cached answer.
2. **Given** session A already received an answer for a prompt, **When** session A repeats the same prompt, **Then** the cached answer is replayed (single upstream call).
3. **Given** a cached answer was produced by model X, **When** a hit is served, **Then** the response metadata states which model and provider produced the answer.

---

### User Story 2 - Semantic reuse never crosses models, prompts or tenants (Priority: P1)

With semantic matching enabled, a request that is merely similar (not identical) to a cached prompt can be answered from cache. When the cache is in a broad scope, similarity currently ignores which model, system prompt or account the cached answer belongs to, so a request to one model can be answered with another model's output. After this feature, a similar-prompt hit is only possible when the model, the system prompt and the caller identity all match.

**Why this priority**: This is the other path that produces "cached response of another model/prompt", and it is the hardest to notice because the prompt is not identical.

**Independent Test**: A cached answer exists for model X with system prompt A; a request to model Y (or with system prompt B) that is textually similar is sent; the request misses the cache and reaches the upstream provider.

**Acceptance Scenarios**:

1. **Given** a cached answer for model X, **When** a similar prompt is sent to model Y in a broad scope, **Then** the cached answer is not served.
2. **Given** a cached answer created under system prompt A, **When** a similar prompt with system prompt B arrives, **Then** the cached answer is not served.
3. **Given** a cached answer for caller identity A, **When** an identical prompt arrives from caller identity B in a scope that does not intentionally share identities, **Then** the cached answer is not served.

---

### User Story 3 - Changing scope never serves entries from the old scope (Priority: P2)

An operator switches the cache scope (for example from global to per-identity) while the gateway is running. Entries created under the previous scope must not be replayed under the new scope.

**Why this priority**: Prevents a "fixed the setting but still got the old answer" experience and makes scope changes trustworthy.

**Independent Test**: An entry is cached under one scope, the scope is changed, an identical request is sent, and the request misses.

**Acceptance Scenarios**:

1. **Given** an entry cached under scope S1, **When** the operator changes the scope to S2 and sends the same request, **Then** the request misses the cache.

---

### User Story 4 - Deliberate sharing stays possible (Priority: P2)

An operator who wants maximum reuse (for example, repeating one deterministic prompt across accounts) can still opt into broader sharing, but the dangerous combinations are clearly labeled in the dashboard and can be bypassed per request.

**Why this priority**: The previous capability is legitimate; the fix must not remove it, only make it explicit and safe by default.

**Independent Test**: The scope selector still offers every previously available option, the broad options show a warning, and a request sent with the bypass header never reads or writes the cache.

**Acceptance Scenarios**:

1. **Given** the dashboard cache settings, **When** the operator selects a scope that shares entries across models or identities, **Then** a warning explaining the risk is shown next to the option.
2. **Given** any scope, **When** a request carries the cache-bypass header, **Then** the response is produced by the upstream provider and marked as bypassed.

---

### Edge Cases

- Requests without any session identifier: must still be isolated by caller identity and model; they must never share entries with a different identity.
- Two different processes/instances pointed at the same on-disk cache: isolation rules must hold for entries written by another process.
- Streaming and non-streaming requests with the same prompt: replay must preserve the client's requested format (existing format separation is kept).
- Prompts containing tools or tool results: remain uncached unless the operator explicitly enabled caching for tool-bearing requests (existing behavior).
- A cached entry that has expired or was evicted: normal miss, no stale answer.
- Repeated identical requests from the same session within the TTL: must still hit (no over-isolation that kills the cache's value).

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The cache key MUST include the session identifier in every scope only when it is derived from the client request (an explicit session/conversation header or body field) or from a stable conversation fingerprint. A per-connection or one-shot fallback identifier MUST NOT be used in the cache key. Two requests from different sessions MUST NOT share a cache entry. Requests without such an identifier keep the current behavior (isolated by caller identity and the other scope dimensions).
- **FR-002**: Semantic (similarity-based) matching MUST require the same model, the same system prompt and the same identity as the cached entry, in any scope; broad scopes may relax provider only, never these three. Loose matching is not a supported mode: an operator who wants it must disable the response cache.
- **FR-003**: Semantic candidate lookup from the persistent layer MUST filter by the same dimensions as FR-002 before scoring similarity.
- **FR-004**: The active cache scope MUST be encoded into the cache key itself, so entries written under one scope are never served under another after a runtime scope change (independent of manual cache clearing).
- **FR-005**: Every cache hit response MUST expose which model and provider produced the cached answer (in addition to the existing hit/layer/age indicators).
- **FR-006**: A request carrying the cache-bypass header (`x-9router-cache-bypass: 1`) or `Cache-Control: no-cache`/`no-store` MUST neither read from nor write to the cache, and MUST be labeled as bypassed in the response.
- **FR-007**: The default scope for a fresh installation MUST remain the most isolated option (per-identity), and the dashboard MUST warn when an operator selects a scope that shares entries across models or identities.
- **FR-008**: The isolation rules of the cache key (FR-001) MUST also hold for entries stored in the persistent layer and shared between processes, not only in memory.
- **FR-009**: Existing behavior for tool-bearing requests (uncached unless explicitly enabled) and client response format fidelity MUST be preserved.

### Key Entities

- **Cache Entry**: A stored answer plus the dimensions it belongs to (caller identity, provider, model, source format, session, system-prompt fingerprint, scope, creation/expiry time, and the origin model/provider used for reporting).
- **Cache Scope**: The operator-chosen sharing policy that decides which of those dimensions are compared before a hit is allowed.
- **Session Identifier**: An identifier derived from the client request (session/conversation header or body field) or from a stable conversation fingerprint, used to separate cache entries between conversations. The request-tagging / provider-affinity session is a different, broader value and is not used in the cache key.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In an automated parameterized suite covering at least 100 combinations of session, model, provider and system prompt, 0 return an answer produced for a different session or model; repeated same-session requests still hit.
- **SC-002**: An operator can tell, from the response alone, whether an answer was cached and which model produced it, on 100% of hits.
- **SC-003**: After changing scope at runtime, the first identical request misses the cache (0 stale entries served).
- **SC-004**: No existing cache test regresses: the current unit test suites for the response cache pass unchanged in behavior for single-session scenarios.

## Assumptions

- "Session" in the cache key means an identifier derived from the client request (explicit session/conversation header or body field) or from a stable conversation fingerprint (accumulated assistant text). Per-connection or one-shot fallback identifiers used for logging and provider affinity are deliberately excluded; clients that send no session identifier are isolated by caller identity and model only.
- Broad scopes (cross-provider, global) remain available as opt-in sharing across providers/models; this feature removes accidental sharing across sessions, identities and system prompts, not the intentional model/provider sharing that scopes were designed for.
- Semantic matching stays available but is restricted to same-model, same-system-prompt, same-identity comparisons; an operator who wants looser matching must disable the response cache instead.
- Session isolation is fixed behavior, not a configurable setting: it applies whenever a request carries a session identifier.
- Existing entries created before this change may be stale; a cache clear after upgrading is acceptable and expected.
