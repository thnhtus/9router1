# Feature Specification: Direct-Provider Stream Failover and Terminal-Error Normalization

**Feature Branch**: `044-stream-failover-normalization`

**Created**: 2026-12-28

**Status**: Draft

**Input**: User description: "(a) phát hiện finish bất thường / empty choice / 200-with-error / abort và retry sang worker/account khác hoặc combo fallback trước khi stream về pi; (b) lưu upstream status/body/finish_reason vào requestDetails cho turn lỗi; (c) chuẩn hóa finish reason + đẩy message lỗi thật về pi thay vì 'Provider finish_reason: other'. Có thể gộp 3 mục này lại với nhau không? → Chốt hướng lớn hơn, /speckit.specify lên spec cho phần này."

Interpreted as: merge asks (a), (b) and (c) into one unified streaming-resilience capability and choose the larger scope — on direct (non-combo) provider routes, detect an abnormal pre-commit stream terminal and retry/fail over to another healthy account or worker before any response content or tool call is committed to the client; after commit, end incomplete/aborted streams with a clear normalized terminal error; and persist accurate failure evidence (upstream status, terminal reason, stream state, failover attempts, sanitized message) so failed turns are observable instead of being logged as empty successes.

## Clarifications

### Session 2026-12-28

- **Q: Merge the three asks — detect-and-retry/failover, persist failure evidence, and normalize the client error — into one change?**
  A: Yes. They are one connected pipeline: detect an abnormal terminal → fail over before commit where safe → record what happened → return or emit the real normalized error. They are not three independent features.

- **Q: Which failover scope?**
  A: The larger direction ("hướng lớn hơn") was explicitly chosen: a model served by a single direct provider account/worker must itself gain pre-commit peek and rotation to another healthy account/worker/connection, rather than relying only on an existing multi-member combo. Existing combo failover is preserved and should reuse the same abnormal-terminal classification; it is not re-architected.

- **Q: What about failures after streaming has started (content or tool-call deltas already sent)?**
  A: Transparent mid-stream account/worker switching is not safe (it can duplicate output or partially execute a tool call). After the response is committed, the gateway ends the turn with a clear terminal error and records it; the coding-agent client or user retries. An incomplete tool call is never executed, so that retry cannot produce a partial side effect such as a half-written file.

- **Q: Is a specific upstream code (for example DeepSeek `insufficient_system_resource`) the confirmed root cause?**
  A: No. Investigation observed an abnormal/empty terminal surfaced to the client as the generic `Provider finish_reason: other`, with failure records logged as success and empty upstream response/usage. A specific vendor capacity code was not confirmed in the persisted logs. The spec therefore treats capacity wording, unknown abnormal finish reasons, empty success streams and transport aborts as a retryable/transient class unless they match an explicit non-retryable safety or request rule, without asserting a single vendor cause.

- **Q (clarify · failover pool scope): When a direct single-connection route fails before commit and no same-provider account remains, may pre-commit failover automatically use other already-configured providers/workers serving the same model?**
  A: **Option A (recommended) — yes.** The gateway reuses its existing model-group/fallback pool and health/breaker state to rotate to already-configured, currently healthy same-model providers/workers (including different provider prefixes), automatically skips workers in credential, quota, cooldown or route-down state, and adds no new provider credential or upstream. Quota, retry-after, cooldown and max-attempt policy remain authoritative. Same-provider-account-only rotation (B) and explicit-combo-list-only failover (C) were considered and not chosen: B leaves the observed single-connection route without a real backup, and C contradicts the chosen larger direct-route resilience direction.

- **Q (clarify · exhausted last-candidate terminal): On the final candidate, when the terminal is retryable abnormal/empty/unknown-finish or aborted and no fallback remains, should the gateway normalize it to a clear terminal error instead of preserving the raw empty 200 passthrough?**
  A: **Recommended, with a safety exception.** Retryable abnormal, capacity, unknown-`other`/incomplete or aborted terminals with no fallback left are normalized to a clear terminal error carrying the real upstream reason and retry-after where available, so the client no longer receives a generic empty/other finish. Legitimate safety no-retry outcomes (content-filter, refusal, recitation) are preserved as their existing block/refusal response and are not converted into a manufactured gateway error; an ambiguous empty 200 with no error or abnormal-finish signal is passed through under the existing fail-open caution but is still logged as an empty/abnormal terminal rather than a content success. Any integration with existing fallback orchestration is additive and does not overwrite in-flight work.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Automatic failover before the first reply byte (Priority: P1)

A person or coding-agent client calls a model that is served by one direct provider account or worker (a route without an existing multi-member combo). The upstream begins failing in a way that still looks like an accepted, streaming response: an empty success stream, an upstream quota/error or capacity terminal, an abnormal/unknown finish reason, or a transport abort before any usable content or tool call is produced. Instead of returning an empty or broken turn, the gateway detects the abnormal terminal and retries the same request on another healthy available account, worker or connection, so the client receives one normal reply.

**Why this priority**: This is the core of the chosen larger direction and the exact recurring pain: agentic `write`/tool turns dying with a generic finish-reason error. Without pre-commit rotation, a single flaky free or aggregated worker fails the whole turn even when healthy capacity exists.

**Independent Test**: Simulate a direct route with at least two healthy workers where the first upstream returns an empty/abnormal terminal and the second succeeds. Assert the client receives one complete valid response (including a completed tool call when requested), no error is shown, no bytes from the failed attempt are delivered, and only eligible healthy workers were tried.

**Acceptance Scenarios**:

1. **Given** a direct model route with two or more healthy accounts/workers, **When** the selected upstream ends before commit with an empty choice, an abnormal finish reason, a capacity/error terminal, or an abort and no assistant content or tool-call delta was delivered, **Then** the gateway retries on another eligible account/worker and streams the successful response as a single clean reply.
2. **Given** the first attempt has already delivered assistant content or tool-call argument deltas (the response is committed), **When** the stream later aborts, stalls, or ends without completing the tool call, **Then** the gateway does not transparently switch accounts or retry the stream, and instead ends the turn with the clear terminal error described in User Story 2.
3. **Given** a pre-commit failure classified as a client/request problem (such as an oversized context or malformed request) or as a legitimate safety refusal/content block, **When** it is detected, **Then** the gateway does not rotate healthy credentials and does not bypass the block; it returns the real error or refusal.
4. **Given** every eligible account/worker is unavailable, in cooldown, or fails the bounded retry budget, **When** a pre-commit failure occurs, **Then** the gateway returns a standard unavailable/error response carrying the last real upstream reason and retry-after guidance where available, rather than an empty success or a generic unknown-finish message.

---

### User Story 2 - Clear terminal error and safe retry after commit (Priority: P1)

When a turn cannot be completed and failover cannot be transparent — because output or a tool call already started streaming, or because all pre-commit retries were exhausted — the coding-agent client receives a specific, normalized terminal error and message that says what happened and whether retrying may help. The failed tool call is not partially executed, so the agent or user can safely continue or retry the turn without duplicate side effects such as a partially written file.

**Why this priority**: The reported symptom is an opaque `Provider finish_reason: other` with no actionable cause and no safe recovery signal. Even when transparent failover is impossible, a real terminal error plus non-execution of incomplete tool calls turns a silent failure into a recoverable one.

**Independent Test**: Force an upstream to begin a tool-call stream and then abort or close with an unknown/abnormal finish. Assert the client receives a normalized error terminal event or message naming the failure and retryability, the tool is not executed, and a subsequent retry completes the write exactly once.

**Acceptance Scenarios**:

1. **Given** a stream that began a tool call but ended aborted, stalled, or without a completed call (unknown/`other`/capacity terminal), **When** the gateway closes the client stream, **Then** the client receives an explicit error terminal with a human-readable reason and retry guidance, instead of a normal stop or an empty generic finish.
2. **Given** such an incomplete tool-call stream, **When** the agent or user retries the turn, **Then** no partial tool action or file write from the failed attempt was executed, and the retry performs the intended action once after a successful turn.
3. **Given** pre-commit failover is exhausted, **When** the terminal error is returned, **Then** it preserves the true upstream status, message and retry-after hint where available, normalized to the gateway's standard client error shape.
4. **Given** a healthy completion (normal stop, completed tool calls, length truncation, or a legitimate content block), **When** the stream ends, **Then** no error frame is injected and client behavior is unchanged.

---

### User Story 3 - Accurate failure evidence and observability (Priority: P2)

A gateway operator needs failed, aborted and retried turns to be distinguishable from successes and to carry the real upstream reason, so recurring free-route capacity, credential and quota failures can be diagnosed without reproducing them from the client side. Failed turns must no longer be recorded as successful empty streams.

**Why this priority**: The investigation was slowed because error turns were logged with a success status and empty upstream response, usage and finish reason. Persisting evidence is what makes the failover and error behavior verifiable and lets operators fix unhealthy workers.

**Independent Test**: Run simulated failing, retried-and-recovered, and healthy turns; inspect the persisted turn records and any request-detail/dashboard view. Assert terminal failures are marked as errors with the real reason and stream state, recovered failovers record attempts with final success, healthy turns retain normal usage/content, and secrets remain redacted.

**Acceptance Scenarios**:

1. **Given** a turn that fails terminally after commit or exhausts failover, **When** its request-detail/usage record is written, **Then** it is marked as an error and includes the upstream status, terminal finish/stop reason, empty/aborted/incomplete-tool-call state, failover attempt count/outcome, and a sanitized human-readable error message.
2. **Given** a turn that failed over before commit and then succeeded, **When** it is logged, **Then** the rotation attempts are recorded while the delivered turn is marked successful (the final reply is not falsely recorded as a failure).
3. **Given** a healthy streamed turn, **When** logging completes, **Then** content, thinking and usage are recorded as before, with no oversized raw bodies beyond existing observability limits.
4. **Given** credentials, tokens or keys appear in logged headers or error context, **When** a record is persisted, **Then** they are redacted using the gateway's existing secret-sanitization behavior.

---

### User Story 4 - Consistent classification and no routing regressions (Priority: P3)

Operators and existing multi-worker routes should see predictable behavior: abnormal terminals are classified into the same retryable, credential/quota, safety and request-scoped categories the gateway already uses, and this classification is shared by direct-route failover and existing combo failover. Healthy streams, existing combos and non-chat modalities must not regress.

**Why this priority**: Reusing one classification and health path prevents divergent retry rules, protects safety blocks from being retried away, and honors the gateway's fail-open principle that routing enhancements must never become a new cause of request failure.

**Independent Test**: Run classification/contract tests over representative finish reasons, upstream statuses and error wording; run the existing streaming, failover and combo test set; and verify non-chat handlers are untouched.

**Acceptance Scenarios**:

1. **Given** capacity/overloaded/transient-network wording, an empty abnormal finish, or an unknown terminal reason with no completed output, **When** classified, **Then** it is treated as retryable/transient and eligible for rotation with the existing short health cooldown, while safety refusals/content-filter/recitation blocks and request-scoped 4xx client errors are not account-rotation retried.
2. **Given** an existing multi-member combo route, **When** the same abnormal terminal occurs, **Then** current combo failover continues to work and benefits from the shared classification without behavior regression.
3. **Given** image, text-to-speech, video, embedding, search/fetch or other non-chat requests, **When** processed, **Then** they remain outside this streaming-failover change and behave as before.
4. **Given** retry/rotation activity, **When** accounts or routes are unhealthy, **Then** it respects existing cooldown, model-lock, quota, circuit-breaker and route-down state, uses a bounded number of attempts, and never retries a down route indefinitely.

---

### Edge Cases

- All eligible accounts/workers are in cooldown, locked, or out of quota: the client receives a clear unavailable response with retry-after and the last real upstream error, not an empty success or generic unknown finish.
- On the final candidate, a retryable abnormal/empty/unknown-finish or aborted terminal with no fallback left is normalized to a clear terminal error carrying the real reason and retry-after; a safety refusal/content-filter/recitation block is preserved as its existing block/refusal response rather than turned into a gateway 5xx; and an ambiguous empty 200 with no error or abnormal-finish signal is passed through under fail-open but logged as an empty/abnormal terminal, not as a content success.
- Failure occurs after content or tool-call deltas were committed: no transparent account switch; an explicit terminal error is emitted; the incomplete tool call is not executed; client/agent retry is safe.
- The model emits only reasoning/thinking deltas and then aborts or closes with an abnormal/empty finish: this is treated as an unusable pre-commit terminal and is eligible for failover, not as a valid empty answer.
- A provider returns HTTP 200 with an empty choice and a capacity/resource-exhausted finish: it is classified as a retryable capacity/abnormal terminal, not logged as success.
- An unknown finish reason such as `"other"` arrives without a completed tool call or usable answer: it is treated as an abnormal/incomplete terminal rather than a normal stop.
- A legitimate safety refusal, content-filter or recitation block is returned: it is not retried, does not cool down healthy credentials, and the block/refusal is surfaced to the client.
- A request-scoped 4xx (context too large, malformed request, unsupported parameter) is returned: healthy credentials are not rotated or cooled; the real client error is returned. Existing combo rules may still choose a different member/model, but a same-credential rotation is not triggered.
- The client disconnects or cancels (for example a 499/interrupted turn): the request is not retried upstream and is recorded as interrupted rather than as a gateway failure.
- The upstream returns non-streaming HTML/text or a 5xx error page: the gateway produces a clean sanitized error and may rotate pre-commit where the response has not been committed.
- The stream produces no bytes within the existing stall timeout: the abort terminal is handled; pre-commit it may fail over, post-commit it emits the normalized error frame.
- The retry budget, max attempts or route-level breaker is reached: rotation stops and the last real error is returned; there is no infinite retry loop or hammering of a known-down route.
- Failover succeeds after one or more attempts: the client receives one clean stream with no concatenated or duplicated content from failed attempts; attempts are recorded.
- Transparent retry idempotency boundary: retry is automatic only before the first assistant content or tool-call argument delta; after that boundary, side effects are at-most-once and recovery is client-driven.
- The gateway supports multiple client streaming formats; detection and terminal errors work across the formats already supported, and an unrecognized format fails open to current behavior rather than breaking the stream.
- Observability storage is unavailable or logging fails: streaming and failover continue unaffected (logging is best-effort and fail-open).

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The gateway MUST detect an abnormal pre-commit stream terminal on direct provider routes, including: an HTTP-accepted stream that ends with no usable content or completed tool call; an explicit upstream error, quota or capacity terminal; an abnormal or unknown finish reason; or a transport abort before the response is committed.
- **FR-002**: A response MUST be considered committed only after assistant content or tool-call argument deltas have been delivered to the client; before that boundary failover may be transparent, and after that boundary transparent account/worker retry MUST NOT occur.
- **FR-003**: The gateway MUST classify terminal outcomes into retryable transient/capacity/network failures, credential/quota cooldown failures, non-retryable safety blocks, and request-scoped client errors, using one shared classification consistent with existing provider health and fallback rules.
- **FR-004**: Capacity/resource-exhaustion wording, transient network/abort failures, and empty or unknown abnormal finish terminals without completed output MUST be classified as retryable/transient; legitimate safety refusals, content-filter and recitation blocks MUST be non-retryable and MUST NOT trigger credential rotation.
- **FR-005**: For a pre-commit retryable failure on a direct route, the gateway MUST retry the same request on another eligible healthy account, worker or connection before returning a response to the client, bounded by available healthy workers and the existing attempt/cooldown policy. Eligible targets MAY include already-configured providers or workers serving the same model under different provider prefixes, using the existing model-group/fallback pool and health/breaker state; workers in credential, quota, cooldown or route-down state are skipped, no new provider credential or upstream is added automatically, and quota, retry-after and maximum-attempt policy remain authoritative. Failover is not restricted to multiple connections of a single upstream provider, but it never expands beyond provider connections and keys the operator has already configured.
- **FR-006**: Failover and rotation MUST respect existing account cooldown, model lock, quota, circuit-breaker and route-down state, and MUST NOT rotate or cool healthy credentials for request-scoped client errors. Classification and policy MUST reuse the gateway's existing shared configuration, finish-reason/error vocabulary and provider health controls rather than introducing new per-provider hardcoded behavior or a new credential store.
- **FR-007**: When no eligible account/worker remains, the route is known down, or the bounded retry budget is exhausted, the gateway MUST return a standard unavailable/error response containing the last real upstream reason and retry-after guidance where available, instead of an empty success or a generic unknown-finish message. This normalization applies to retryable abnormal/empty/unknown-finish, capacity or aborted terminals once no fallback remains; legitimate safety no-retry outcomes (content-filter, refusal, recitation) are preserved as their existing block/refusal response rather than converted into a manufactured gateway error, and an ambiguous empty success with no error or abnormal-finish signal is passed through under the existing fail-open behavior while still being recorded as an empty/abnormal terminal.
- **FR-008**: Existing multi-member combo failover MUST continue to work and SHOULD reuse the shared abnormal-terminal classification; this feature MUST NOT regress combo routing, fairness, fallback pools or health tracking.
- **FR-009**: When a stream aborts, stalls, or ends with an incomplete tool call or abnormal finish after commit, the gateway MUST terminate the client stream with a clear, normalized error event or message stating the failure and whether retry may help, instead of a normal stop or a generic provider-finish-reason message.
- **FR-010**: The gateway MUST NOT execute or deliver an incomplete or partial tool call from an aborted stream, and the failed turn MUST remain safely retryable by the client or agent without duplicate tool or file-write side effects.
- **FR-011**: For every terminally failed, aborted, or failover-exhausted turn, the gateway MUST persist a request-detail/usage record marked as an error that includes: upstream status, terminal finish/stop reason, empty/aborted/incomplete-tool-call state, failover attempt count and outcomes, and a sanitized human-readable error message.
- **FR-012**: For a turn that failed over before commit and then succeeded, the gateway MUST record the rotation attempts while marking the delivered turn as successful; the final reply MUST NOT be falsely recorded as a failure.
- **FR-013**: Failure and retry logging MUST preserve existing secret/credential redaction and observability size limits, and MUST NOT record full raw streaming bodies or credentials beyond what existing observability permits.
- **FR-014**: Healthy streaming turns — normal stop, completed tool calls, length truncation, or a legitimate content block — MUST NOT receive injected error frames, extra failover latency, or altered success behavior.
- **FR-015**: The capability MUST apply to text and tool-call chat streaming across the client streaming formats the gateway already supports; image, text-to-speech, video, embedding, search/fetch and other non-chat handlers are out of scope.
- **FR-016**: The feature MUST fail open: if classification, failover, terminal-error generation or logging encounters an internal fault, the gateway preserves existing streaming/response behavior and never drops an otherwise valid response because of the resilience layer itself.
- **FR-017**: Retry and health behavior MUST be bounded and recorded through the gateway's existing health/failover path; a failed or timed-out upstream MUST NOT be retried indefinitely or silently without an attempt record and a terminal client outcome.

### Key Entities

- **Provider Account / Worker**: An upstream connection, credential or serving worker for a model, with health state such as availability, cooldown, quota/rate-limit, model locks and route-level breaker state. A direct route may have one or more of these; a combo route groups several members.
- **Model Route**: The mapping from a requested model to its serving path — either a single direct provider account/worker or an existing multi-member combo/fallback group.
- **Stream Attempt**: One upstream try for a turn, characterized by its commit boundary (pre-commit vs committed), observed terminal outcome (content, completed tool call, empty, abnormal finish, error/quota frame, abort/stall), finish/stop reason, and any upstream status or message.
- **Failover Decision and Attempt History**: The shared classification of an outcome (retryable transient/capacity/network, credential/quota cooldown, non-retryable safety, or request-scoped), the selected next worker/account, cooldown/retry-after guidance, and the ordered list of attempts made for a turn.
- **Turn Request Detail (Observability Record)**: The persisted log/usage view of a turn — final status, upstream status, terminal finish reason, empty/aborted/incomplete-tool-call flags, failover attempts, sanitized error message, latency and usage.
- **Terminal Client Error**: The normalized error event or response delivered when a turn cannot complete, carrying a human-readable reason, retryability, and upstream status/retry-after where known.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: For direct-route turns that fail before commit with a retryable abnormal terminal and have another healthy worker available, at least 95% automatically complete on failover without the client seeing an error or a generic finish-reason message, as measured by simulated upstream fault injection and attempt logs.
- **SC-002**: 100% of post-commit aborts/incomplete-tool-call turns and failover-exhausted turns produce a specific normalized terminal error and an error log containing the real upstream reason; zero silently truncated `finish_reason: other` turns are recorded as empty successes.
- **SC-003**: Zero duplicate or partial tool-call/file-write side effects result from failover: transparent retries occur only before commit, incomplete post-commit tool calls are never executed, and a retried action completes exactly once after a successful turn.
- **SC-004**: Normal replies begin streaming without waiting for the full upstream answer; healthy and already-resilient multi-worker routes show no added error frames, retries or noticeable first-output delay from the safety/failover layer.
- **SC-005**: Non-retryable outcomes are respected: 0% of legitimate safety refusals/content-filter/recitation blocks and request-scoped 4xx client errors trigger account/credential rotation, while credential/quota failures still apply existing cooldown and breaker behavior.
- **SC-006**: Failed turns are distinguishable from successes in logs and the operator dashboard (error status, real reason, stream state and failover attempts), and the volume of reported generic `Provider finish_reason: other` failures for the affected free/aggregated routes drops toward zero after rollout.

## Assumptions

- The gateway already maintains provider account/worker configuration, credentials, health, cooldown, quota, model-lock, circuit-breaker and combo-failover mechanisms; this feature reuses those product capabilities and does not introduce a new credential store or routing subsystem.
- Transparent retry is safe only before the first assistant content or tool-call argument delta is delivered. After that boundary the response is committed; the only safe recovery is a clear terminal error plus client/agent-driven retry, and incomplete tool calls are not executed.
- Capacity/resource-exhaustion wording, transport aborts, empty success streams and unknown abnormal finish terminals on free or aggregated routes are treated as transient/abnormal unless they match an explicit non-retryable safety or request-scoped rule. A single vendor root cause is not assumed.
- A "direct route" denotes the requested model entry (initially a single provider prefix/connection); the term describes how the request enters and does not prohibit pre-commit failover to other already-configured providers/workers serving the same model through the existing model-group/fallback pool, skipping cooldown/quota/unhealthy workers and adding no new credential automatically. Explicitly configured combos remain supported, and combo routes retain their existing failover architecture and gain the shared classification without required re-architecture.
- Retry budget is bounded by eligible healthy workers and existing cooldown/quota policy; request-scoped 4xx errors do not cool or rotate healthy credentials.
- Validation is done through automated tests with simulated upstreams/fault injection and the existing streaming/failover test baseline, plus a live check against the operator-controlled already-running gateway instance (default local port 20128); no second server or new port is started, and restart/deploy timing is operator-controlled.
- Scope is text and tool-call chat streaming across the client streaming formats the gateway already supports. Image, text-to-speech, video, embedding, search/fetch and other non-chat handlers, and the separate published CLI artifact, are out of scope.
- Observability persists sanitized metadata and bounded error messages, never secrets, credentials or full raw streams; existing redaction and storage-size behavior is preserved.
- No blocking clarifications remain; the merged (a)+(b)+(c) scope and the larger direct-route failover direction were confirmed in conversation (see Clarifications). File-level design, the engine/app glue boundary, the Constitution Check and concrete verification commands are deferred to `/speckit.plan` and `/speckit.tasks`.
