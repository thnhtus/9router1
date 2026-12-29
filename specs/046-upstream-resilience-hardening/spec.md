# Feature Specification: Upstream Resilience & Interop Hardening

**Feature Branch**: `046-upstream-resilience-hardening`

**Created**: 2026-12-29

**Status**: Draft

**Input**: User description: "làm B, rồi A" — where option B was: "Tách một spec hardening mới `046` cho phần còn thiếu thực sự (credential-isolation / abort-timeout / include_usage gating)... ở mức behavior, không trùng `041`/`044`/`045`." Derived from the residual lessons of the FreeLLM gateway review (multi-key credential isolation, bounded/abortable upstream waits, capability-gated streamed-usage negotiation), brought back to 9Router. After code investigation on 2026-12-29, auth/credit failure blast-radius isolation and per-attempt cancellation/deadlines were found to be largely **existing, already-tested guarantees** (status-based auth/credit classification, per-account/worker health and cooldown, and existing abort controllers; in-stream abnormal-terminal failover is owned by spec 044). This spec therefore focuses **new work on capability-aware streamed-usage negotiation**, and records isolation and resource-bound behavior as protected non-regression contracts rather than rebuilding them.

Interpreted as: harden the gateway's upstream failure and capability handling at the wire/health boundary — (1) never let streamed-usage negotiation cause an avoidable upstream rejection or a false credential/health penalty, (2) keep credential/credit failures isolated to the single account/worker that caused them and away from shared route health, and (3) keep upstream waits bounded and cancellable — reusing existing classification, health, cooldown, abort and translator/executor mechanisms, and explicitly not redefining the failover, accounting or request-shape features already covered by specs 041, 044 and 045.

## Clarifications

### Session 2026-12-29

- **Q: Are credential/breaker isolation and end-to-end abort/deadline new subsystems to build?**
  A: No new subsystem. Investigation found the gateway already (a) classifies authentication/forbidden/credit rejections by HTTP status into long, isolated per-credential cooldowns, (b) tracks health and bench time per account/worker rather than one shared provider breaker, only removing a member for model-dead outcomes, and (c) already uses abort/timeouts for failover attempts and probes, with stream stall/abort terminal handling specified in 044. This spec **locks those behaviors as non-regression contracts** (US2, US3) and closes only genuine consistency gaps; it does not introduce a new breaker, credential store, scheduler or timeout framework.

- **Q: What is the genuinely new user/operator value in this spec?**
  A: **Capability-aware streamed-usage negotiation (US1).** Today the streaming-usage option is injected by some upstream adapters for every stream and deleted by others, while at least one strict upstream rejects the option on non-streaming or unsupported requests. The new behavior is: only request streamed usage where the upstream accepts it, never send a streaming-only option on a non-stream request, self-correct a gateway-caused negotiation rejection without blaming the credential, and tolerate streams that omit a final usage chunk. This reduces avoidable 400s, failover burn and false cooldowns.

- **Q: How does this relate to specs 041, 044 and 045?**
  A: Boundaries are explicit. **041** owns request-shape constraints, member-health primitives and request-scoped vs provider-scoped error classification. **044** owns abnormal/empty/aborted stream-terminal detection, pre-commit failover, post-commit terminal errors and failure evidence. **045** owns prompt-cache and token **cost/usage accounting**, storage and dashboards. **046** owns only the wire negotiation of streamed usage and the cross-cutting isolation/resource-bound **guarantees**; it does not change 044's failover state machine, 045's accounting formulas/storage, or 041's shape registry. Where 046 and 044 touch the same abort/commit boundary, 044's post-commit rule is authoritative: no transparent account/byte switch after output or tool-call deltas are committed.

- **Q: Are the broader FreeLLM patterns (virtual/browser tokens, meta-models, privacy routing, response cache, key rotation, SSE bug-compat normalizers) in scope?**
  A: No. Those are either product features FreeLLM bundles that 9Router does not need (public browser/tenant tokens, hosted meta-model strategies, training-policy routing), or implementation tactics that map to existing 9Router subsystems (cache, quota, combo/fallback, account rotation, translators). They are recorded as reference lessons only, not requirements. This keeps the spec small, behavior-level and non-duplicative.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Streamed usage is negotiated per upstream capability (Priority: P1)

A client or internal agent streams a chat completion through the gateway. The gateway would like token usage in the final chunk for accounting, but not every upstream accepts the streaming-usage option, and a strict upstream can reject the whole request if the option is present on the wrong kind of call or on an unsupported route. The gateway negotiates usage correctly per upstream: it asks only where supported, omits the option where it is not, never sends a streaming-only option on a non-streaming request, and if a rejection is specifically caused by the gateway-added option it corrects the request and retries without penalizing the upstream credential. Streams that simply omit a usage chunk still complete normally.

**Why this priority**: This is the one genuinely new, evidence-backed interop gap. An injected option that triggers a 400 burns a failover attempt, can cool a healthy credential, and surfaces as an opaque client failure — the same class of "gateway itself caused the error" pain seen with strict free-tier providers. It is independently shippable and testable with mocked upstreams.

**Independent Test**: Contract/fault-injection tests across representative upstream adapters: a supporting upstream receives the usage option and returns usage; a rejecting/unsupported upstream is called without it and still streams; a non-streaming call never carries the option; an upstream 400 naming the gateway-added option triggers one same-credential correction with no cooldown/breaker event; a stream without a final usage chunk still delivers its content.

**Acceptance Scenarios**:

1. **Given** a streaming request to an upstream known to support streamed usage, **When** the gateway forwards it, **Then** it may include the standard streaming-usage option and the returned usage is available to the existing accounting path.
2. **Given** an upstream or route that does not support or explicitly rejects the streaming-usage option, **When** a stream is sent, **Then** the gateway omits/removes that option and the request succeeds without an upstream rejection caused by usage negotiation.
3. **Given** a non-streaming request, **When** it is forwarded to any upstream, **Then** the streaming-only usage option is never present, so strict upstreams that reject it outside streaming do not return 400.
4. **Given** an upstream returns a 4xx whose cause is specifically the gateway-added streamed-usage option, **When** the response is not yet committed, **Then** the gateway removes the option and retries the same request once on the same credential, and MUST NOT record a credential, quota, model-dead or shared-health penalty for that rejection; if it cannot self-correct, it returns a clear non-credential interop/request error.
5. **Given** an otherwise successful stream that emits content but no final usage chunk, **When** the stream completes, **Then** the answer is delivered and the turn is not failed, truncated or retried solely because usage is absent; any usage-dependent soft protection degrades safely to request-count protection rather than blocking delivery.
6. **Given** usage accounting or cache-cost reporting is disabled or later changes (spec 045), **When** streamed usage negotiation runs, **Then** wire behavior is unchanged, and disabling negotiation does not alter cost storage; the two concerns remain independent.

---

### User Story 2 - Credential and credit failures stay isolated to one account (Priority: P2)

An operator runs several accounts/workers behind one model route. One credential is revoked, forbidden, out of credit or rejected with an empty/unrecognized error body. The gateway isolates that credential with its existing cooldown and keeps serving traffic through the other healthy accounts/workers; it does not open a route- or provider-wide breaker that removes healthy capacity, and it does not treat a malformed/empty auth error as a transient short blip that is immediately retried on the same bad key. Request-shaped client errors and safety blocks continue to cool no credential.

This story **characterizes and locks existing correct behavior** observed in configuration and health handling; it is a non-regression contract derived from the FreeLLM lesson where one bad key tripped a shared provider breaker and caused open/half-open flapping.

**Why this priority**: Blast-radius isolation is core to multi-account reliability and is already the gateway's design; formalizing it as testable guarantees prevents regression and confirms the FreeLLM failure mode cannot silently reappear. It is P2 because no new subsystem is required.

**Independent Test**: Fault-injection/contract tests with multiple accounts for one model: return 401/403/402 (with and without a recognizable body) on one account and assert only that account enters the existing isolated cooldown, peers remain eligible, no shared breaker opens, and request-scoped 4xx/safety outcomes cool zero credentials.

**Acceptance Scenarios**:

1. **Given** one of several accounts returns 401, 403 or 402, **When** the error is classified, **Then** that specific credential/account receives the existing long isolated cooldown/bench and the other healthy accounts/workers serving the same model remain eligible for selection.
2. **Given** the same rejection arrives with an empty body, non-JSON HTML, or a message matching no text rule, **When** classified, **Then** the HTTP status alone still attributes it to the credential/credit class rather than to a short generic transient retry.
3. **Given** a credential/credit rejection, **When** health is recorded, **Then** it does not open or advance a shared route/provider-wide failure threshold and does not mark the model/route dead; only model-dead/deprecated outcomes use the existing drop/dead path.
4. **Given** a request-shaped client error (oversized context, malformed request, unsupported parameter not added by the gateway) or a legitimate safety refusal/content block, **When** handled, **Then** no healthy credential is cooled or rotated and the real error/refusal is returned, consistent with specs 041 and 044.
5. **Given** the isolated cooldown elapses, **When** the account is selected again, **Then** it is retried through the existing recovery/half-open behavior, and a still-bad credential is re-isolated without affecting peers.
6. **Given** logs and trace records, **When** a credential/credit fault is recorded, **Then** it is distinguishable from transient/network/model-dead outcomes and secrets remain redacted.

---

### User Story 3 - Upstream waits are bounded and cancellable (Priority: P3)

A request reaches an upstream that accepts the connection but never returns headers or a body, or the client disconnects mid-generation. The gateway does not wait indefinitely and does not keep burning upstream quota after the caller is gone. Before output is committed, a bounded timeout/abort can use the existing safe failover; after commit, the turn follows the normalized terminal behavior of spec 044 rather than attempting an unsafe transparent switch. Total retry effort is bounded by cancellation and attempt budget, not only by a clock checked between attempts.

This story largely **confirms existing abort/timeout usage and the 044 boundary**; it closes only consistency gaps across direct/non-streaming paths and client-disconnect cancellation.

**Why this priority**: Indefinite or orphaned upstream waits tie up connections and quota, but the engine already has abort/timeouts and 044 handles stream stalls, so this is a consistency/resource-bound guarantee rather than a new timeout framework.

**Independent Test**: Fault-inject an upstream that never sends headers/body, and separately disconnect the client mid-stream; assert the attempt is aborted within the configured bound, pre-commit timeout may fail over, post-commit ends via the 044 terminal path, and no orphaned upstream generation continues.

**Acceptance Scenarios**:

1. **Given** an upstream that accepts but never responds within the connect/header/idle bound, **When** the wait limit is reached, **Then** the attempt is aborted and recorded through the existing transient/timeout health path, and is never retried indefinitely on the same hung connection.
2. **Given** a pre-commit timeout/abort with another healthy account/worker available, **When** it occurs, **Then** the existing safe failover may rotate before any content or tool-call delta is committed, bounded by the current attempt/cooldown policy.
3. **Given** output or tool-call deltas have already been committed, **When** a stall/abort happens, **Then** no transparent account or byte switch occurs; the turn ends with the normalized terminal error and safe-retry behavior specified in 044.
4. **Given** the client disconnects or cancels, **When** detected, **Then** the associated upstream work is cancelled where possible, no further upstream quota is burned, and the turn is recorded as interrupted rather than as a gateway success or a retried request.
5. **Given** the total failover deadline or attempt budget is exhausted, **When** a later attempt would start, **Then** the effort stops and the existing clear unavailable/terminal outcome with retry-after guidance where known is returned; the deadline is enforced by abort/cancellation, not only checked between attempts.

---

### Edge Cases

- Upstream rejects the streamed-usage option with a 4xx that also matches a quota/rate-limit message: the gateway distinguishes the negotiation cause; a purely gateway-added-option rejection self-corrects without a credential/quota cooldown, while a genuine quota/429 body still follows the existing quota path.
- A provider supports usage only in non-streaming mode or only in a specific response shape: the gateway does not force the streaming option; absence of streamed usage is tolerated and accounting degrades to request-count/unknown as in 045.
- A non-streaming internal/panel/fusion request shares code with streaming paths: the streaming-only option is stripped before forwarding, matching strict-upstream requirements.
- 401/403/402 with empty body, HTML error page, or non-JSON payload: status-based credential/credit classification and isolated cooldown still apply; the response body is never required for auth attribution.
- Repeated credential rejection on the same account: only that account/worker benches and recovers; healthy peers and shared route health are unaffected; no provider-wide breaker opens for credential faults.
- Request-scoped 4xx (context length, validation, unsupported client parameter) and safety/content-filter/recitation blocks: zero credential cooldown/rotation; real error or refusal surfaced (041/044 parity).
- Hung upstream before headers/body: aborted at the bound; pre-commit may fail over, post-commit uses 044 terminal handling; no infinite wait or silent retry.
- Client disconnect: upstream cancelled, no orphaned generation/quota burn, recorded as interrupted; a 499-style cancellation is not retried as an upstream failure.
- Failover budget/deadline exhausted mid-route: bounded attempts, terminal unavailable with last real reason and retry-after where available; no hammering a known-down route.
- Logging/observability or negotiation state fails: the request fails open to current forwarding behavior and never drops an otherwise valid response because of the hardening layer (Constitution Principle III).
- Non-chat modalities (image, TTS, video, embedding, search/fetch) and the published CLI artifact: out of scope unless they already share the negotiation/abort path; no new behavior is forced onto them.

## Requirements *(mandatory)*

### Functional Requirements

**Streamed-usage negotiation (new capability)**

- **FR-001**: The gateway MUST NOT send a streaming-only token-usage option on non-streaming requests, nor to an upstream connection known not to accept streamed usage; capability metadata and existing translator/executor extension points are reused, with no new dependency or credential store.
- **FR-002**: For upstreams that support streamed usage, the gateway MAY request usage and MUST continue to deliver the answer when the final usage chunk is present, absent, or partial; missing usage MUST NOT fail, truncate or trigger content failover of an otherwise successful stream.
- **FR-003**: If an upstream rejects a request specifically because of a gateway-added streamed-usage option before the response is committed, the gateway SHOULD remove that option and retry the same request once on the same credential; it MUST NOT apply a credential, quota, model-dead or shared-health penalty for that negotiation rejection, and MUST surface a clear non-credential interop/request error if self-correction is not possible.
- **FR-004**: Streamed-usage negotiation MUST be independent of usage/cache cost accounting and storage (spec 045) and of abnormal-stream failover and terminal errors (spec 044); neither disabling accounting nor changing failover state changes wire negotiation, and vice versa.
- **FR-005**: When streamed usage is unavailable for an enforced usage-dependent limit, the gateway MUST preserve existing request-count protection and MUST NOT block or fail content delivery solely because token usage was not reported; the soft/in-memory nature of usage caps remains as documented.

**Credential/credit isolation (protected non-regression contract)**

- **FR-006**: Authentication, authorization and credit/quota rejections for one account/worker MUST apply the existing isolated per-credential cooldown/bench to that credential only; other configured accounts/workers serving the same model MUST remain eligible, and credential/credit faults MUST NOT open or advance a shared route/provider-wide failure threshold or mark the model/route dead.
- **FR-007**: Classification of 401/402/403 (and existing 429/quota and model-deprecation statuses) MUST follow HTTP status even when the upstream body is empty, non-JSON or has no matching text rule; body text MAY refine classification but MUST NOT be required for auth/credit attribution.
- **FR-008**: Request-shaped client errors and legitimate safety refusals/content-filter/recitation blocks MUST NOT cool, bench or rotate a healthy credential; the real error or refusal is returned, consistent with specs 041 and 044.
- **FR-009**: A credential/credit fault MUST be recorded through the existing trace/log path with its semantic kind, distinguishable from transient/network/model-dead outcomes, with secrets and credentials redacted; recovery after the isolated cooldown uses the existing automatic retry/half-open behavior.

**Bounded, cancellable waits (resource-bound non-regression + consistency)**

- **FR-010**: Each upstream attempt MUST be bounded for connection/response-header and idle/body wait and be cancellable; an exceeded bound aborts the attempt and records a transient/timeout outcome through the existing health path, with no indefinite retry of the same hung connection.
- **FR-011**: Before the first assistant content or tool-call argument delta is committed, a timeout/abort MAY use the existing safe failover to another healthy account/worker within the current attempt, cooldown and quota policy; after commit, transparent account/byte switching MUST NOT occur and the normalized terminal behavior of spec 044 applies.
- **FR-012**: Client disconnect or cancellation MUST cancel associated upstream work where possible, avoid continued upstream quota burn, and record the turn as interrupted rather than as a gateway success or an automatically retried upstream failure.
- **FR-013**: Total failover effort MUST be bounded by a maximum number of attempts and/or an overall deadline enforced through cancellation; when exhausted, the gateway returns the existing clear unavailable/terminal outcome carrying the last real upstream reason and retry-after guidance where available.
- **FR-014**: All hardening behavior MUST fail open: an internal fault in negotiation, classification, cancellation or logging preserves existing forwarding/streaming behavior and never drops an otherwise valid response (Constitution Principle III).

### Key Entities

- **Upstream Connection / Worker**: A configured account, credential, worker or provider route serving a model, with capability metadata (including whether streamed usage is supported), health, cooldown/bench state, quota and route/transport membership.
- **Streamed-Usage Negotiation**: The wire contract for requesting token usage during streaming — the streaming-only request option, per-upstream support, presence or absence of a final usage chunk, and the self-correct/omit behavior on rejection.
- **Upstream Outcome & Blast Radius**: The semantic classification of a result (credential/auth, credit/quota, model-dead/deprecated, transient/network/timeout, request-scoped, safety/block) and whether its health effect is isolated to one account/worker or applies to a shared transport/route path.
- **Commit Boundary & Attempt Budget**: The pre-commit (transparent retry safe) versus post-commit (no transparent switch) point, plus per-attempt and total wait/deadline, abort signal and client-disconnect cancellation; post-commit terminal semantics are owned by spec 044.
- **Turn Trace / Health Record**: The existing redacted log, combo-trace and request-detail evidence describing attempts, outcome kind, cooldown/bench and timing; distinct from usage cost storage (spec 045).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In contract/fault-injection tests across the supported upstream matrix, 100% of requests to upstreams that reject or lack streamed usage complete without a usage-negotiation 400 after omit/self-correct, and zero credential/quota cooldowns or shared-breaker events are caused solely by the streamed-usage option.
- **SC-002**: For an auth/forbidden/credit rejection on one account, 100% of other healthy accounts serving the same model remain eligible, the rejected credential is isolated with the existing cooldown, and no shared/provider-wide breaker opens; request-scoped 4xx and safety blocks cool zero credentials. Empty/non-JSON auth error bodies still classify correctly by status.
- **SC-003**: Fault-injected upstream hangs (no headers/body) are aborted within the configured bound; pre-commit hangs fail over or return a clear timeout terminal, post-commit stalls follow the 044 normalized error path, and client disconnect leaves no orphaned upstream generation or continued quota burn.
- **SC-004**: Streams missing a final usage chunk still deliver content and complete; usage-dependent soft limits retain request-count protection and never block a valid answer; supported upstreams continue to report usage to the 045 accounting path.
- **SC-005**: No regression to spec 044 failover/terminal behavior, spec 045 accounting, or spec 041 classification/member health; the targeted vitest suites and the existing no-regression baseline stay at or below the catalogued known-fail set, changed files lint clean, and any live check uses only the already-running instance on port 20128 (no new port or operator-independent restart).

## Assumptions

- The gateway already provides provider capability metadata, status/text error classification, per-account/worker health and cooldown, quota/wall-time parsing, abort/timeout primitives, translator/executor extension points, redacted tracing and request-detail storage; this feature reuses them and adds no new dependency, credential store, port, service or database migration.
- Credential/credit isolation (FR-006–FR-009) and bounded-wait/cancellation (FR-010–FR-013) largely characterize behavior already present and test-covered; the work is to lock it with explicit contract/regression tests and close only genuine consistency gaps, not to replace the health, breaker or failover architecture. The network/transport-route breaker remains appropriate for shared-path failures (dead proxy/relay/DNS/reset) and is distinct from credential isolation.
- "Streamed usage" means obtaining token usage from an in-progress stream; cache/token cost, savings, marker budget and persistence are spec 045, and abnormal stream terminal/retry/error-frame behavior is spec 044. Where abort and the commit boundary overlap, spec 044 is authoritative after output/tool-call deltas are committed.
- FreeLLM-derived product patterns (public browser/virtual tokens, hosted meta-model strategies, training-policy/privacy routing, response cache, multi-key round-robin, SSE bug-compat normalizers, Retry-After clamping) are reference lessons; most map to existing 9Router subsystems or are intentionally out of scope for this hardening spec.
- Verification uses `cd tests && npx vitest run <targets>`, `tests/__baseline__/verify-no-regression.mjs`, changed-file `npx eslint`, and a non-destructive live check only against the already-running gateway (`127.0.0.1:20128`); starting a new server, rebuilding/restarting the standalone process, reading `.env`, or git reset/stash/clean/commit/push is not part of this spec and remains operator-controlled.
- No blocking clarifications remain; the scope grouping, the "mostly existing / narrow new work" finding and the 041/044/045 boundaries were resolved from code investigation on 2026-12-29 and are recorded in Clarifications. File-level design, exact touch-points, the Constitution Check and concrete verification commands are deferred to `/speckit.plan` and `/speckit.tasks`.
