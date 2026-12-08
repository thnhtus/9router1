# Feature Specification: Delegation v2 — Active Guardrails, Shell Inspection & Intent-Aware Triage

**Feature Branch**: `012-delegation-v2-active-guardrails`  
**Created**: 2026-12-08  
**Status**: Implemented & Verified  
**Input**: User description: "Upgrade Bounded Agent Delegation to v2 with opt-in Active Loop-Breaker Nudge and Auto-Escalation on /v1/*, Bash/shell command danger & sensitive-path inspection with normalized error hashing, and intent-aware risk triage plus once-per-request passive scanning outside account-retry loops"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Active Loop-Breaker Nudge & Auto-Escalation on `/v1/*` (Priority: P1)

When an external coding agent (`pi`, `claude`, `codex`, `agy`) gets stuck repeating the same failing tool call ≥ `loopThreshold` times across `/v1/*` turns, passive alerts alone do not help the agent recover mid-flight. Operators need opt-in active interventions that can:
1. Inject a concise, strategy-switching **Loop-Breaker Nudge** into the outgoing system instructions so the model stops retrying the identical failing command and pivots or reports the blocker.
2. Optionally **Auto-Escalate** that turn to a higher-capability tier (`L4` floor on smart combos, or a single-turn `escalationModel` override) without permanently altering the session's configured model.

**Why this priority**: Directly rescues stuck agent sessions and prevents wasted tokens/quota on repeating tool failures.

**Independent Test**: Run `cd tests && npx vitest run unit/delegation-v2-active.test.js`, enable `delegationMonitor.loopBreakerNudge` and `autoEscalateOnLoop` via `PATCH /api/settings`, send a `/v1/chat/completions` payload containing 3 consecutive matching tool errors, and verify the scan entry records `interventions: { nudged: true, escalated: true }`, the nudge text is appended to `promptInstructionsText`, and smart-combo routing floors at `L4`.

**Acceptance Scenarios**:

1. **Given** `delegationMonitor.loopBreakerNudge === true` and an incoming `/v1/*` request triggers an `error-loop` alert, **When** `chat.js` builds `promptInstructionsText`, **Then** a concise `[Delegation Loop-Breaker]` instruction is appended for that turn and `scanEntry.interventions.nudged` is recorded as `true`.
2. **Given** `delegationMonitor.autoEscalateOnLoop === true` and an incoming `/v1/*` request triggers an `error-loop`, **When** routing a smart combo, **Then** Jev routing floors the turn at `L4` (`escalatedBy: "error-loop"`), or when routing a non-smart model/combo with a configured `delegationMonitor.escalationModel` (that passes `enforceKeyAccess` and differs from the current model), routes that single turn to `escalationModel` and records `interventions.escalated = true`.
3. **Given** `loopBreakerNudge` and `autoEscalateOnLoop` are disabled (default `false`), **When** an `error-loop` is detected, **Then** behavior remains strictly passive (alert only, zero prompt mutation or model escalation).

---

### User Story 2 - Bash/Shell Command Inspection & Normalized Error Hashing (Priority: P1)

Live proxy traces show agents frequently execute `bash` / shell commands rather than dedicated file-edit tools, and tool error outputs often contain volatile timestamps, PIDs, hex hashes, or line numbers that defeat exact first-line hashing. The detector must inspect shell tool invocations for destructive commands and sensitive-path writes, and normalize volatile tokens before hashing errors.

**Why this priority**: Closes the biggest blind spots in passive proxy monitoring so real-world agent sessions are accurately guarded.

**Independent Test**: Run `cd tests && npx vitest run unit/delegation-detector.test.js` with payloads containing `bash` calls (`rm -rf /app`, `git push --force`, `sed -i ... .env`) and repeating errors with varying timestamps/PIDs/line numbers; verify `shell-danger` (`severity: "high"`), `scope-drift`, and `error-loop` alerts fire accurately.

**Acceptance Scenarios**:

1. **Given** a multi-turn payload with a shell tool (`bash`, `sh`, `shell`, `run_command`, `execute_command`, `terminal`, `exec`), **When** the command matches a destructive rule (`rm -rf`, `git push --force`, `git reset --hard`, `DROP TABLE` / `TRUNCATE`, `curl|wget ... | sh`, `chmod 777`), **Then** `detectDelegationRedFlags` emits a `high`-severity `"shell-danger"` alert with the redacted command preview as target.
2. **Given** a shell command that writes/modifies a file matching `sensitivePathPatterns` (e.g., `sed -i ... .env`, `cat > db/migrations/001.sql`, `echo ... >> src/auth/keys.ts`), **When** scanned, **Then** the target path is extracted into `mutatingFiles` and triggers `"scope-drift"`.
3. **Given** 3 consecutive tool error results whose first lines differ only by ISO timestamps, PIDs, UUIDs, hex strings, `/tmp/...` tokens, or `:line:col` numbers, **When** hashed via `normalizeErrorLine`, **Then** all 3 produce the same `errorHash` and trigger `"error-loop"`.

---

### User Story 3 - Intent-Aware Risk Triage & Once-Per-Request Scan Execution (Priority: P1)

Live `jevLogs` showed read-only questions mentioning `"migration"` (e.g., *"phần migration plan còn gì chưa làm không"*) being forced to `L4`, and `chat.js` currently runs `recordAndEmitDelegationRedFlags` inside `handleSingleModelChat`'s `while (true)` account-fallback loop (recording duplicate scan entries on `429` retries). Risk triage must distinguish read-only/planning intent from mutating/destructive intent, and passive scanning must run **once per incoming `/v1/*` request** in `dispatchChat` before routing.

**Why this priority**: Eliminates `L4` over-escalation on cheap Q&A turns and eliminates duplicate scan entries during provider retries.

**Independent Test**: Run `cd tests && npx vitest run unit/delegation-risk.test.js unit/delegation-v2-active.test.js` verifying read-only queries downgrade to `medium` (`L2`), destructive/mutating prompts stay `high` (`L3`/`L4`), and a single `/v1/*` request that retries across multiple accounts produces exactly 1 `scanEntry`.

**Acceptance Scenarios**:

1. **Given** a prompt matching `auth-security`, `payment-billing`, or `irreversible-migration` keywords, **When** it clearly expresses read-only / inspection / planning intent (English or Vietnamese, e.g., *"explain auth flow"*, *"phần migration plan còn gì chưa làm không"*) AND contains no explicit destructive execution terms (`drop table`, `alter table`, `truncate`, `production db`, `rm -rf`) or mutating verbs (`modify`, `edit`, `implement`, `refactor`, `run`, `execute`, `sửa`, `chạy`, `xóa`), **Then** `assessDelegationRisk` returns `{ risk: "medium", minLevel: 2, intent: "read-only", reasons: ["<rule>:read-only"] }`.
2. **Given** an explicit destructive term or mutating/implementation prompt touching `auth`, `payment`, or `migration`, **When** `assessDelegationRisk` runs, **Then** it enforces `{ risk: "high", minLevel: 3 | 4, intent: "write" }`.
3. **Given** a `/v1/*` request in `chat.js` that retries across 3 accounts or combo members, **When** `dispatchChat` executes, **Then** `recordAndEmitDelegationRedFlags` runs **once** for the request (cached in a request-scoped `WeakMap`), and `attachRunDelegationMeta` links the single scan result to `modelAgentRuns`.

---

### Edge Cases

- **Key Access Control (`enforceKeyAccess`)**: If `delegationMonitor.escalationModel` is configured, `chat.js` MUST verify the caller's API key is allowed to access `escalationModel` via `enforceKeyAccess`; if denied (or if the request is already targeting `escalationModel`), escalation is skipped fail-open without throwing.
- **Self-Escalation Prevention**: When a request is already using `escalationModel` (or `comboName === escalationModel`), `autoEscalateOnLoop` MUST NOT loop or re-override.
- **Ambiguous / Mixed Prompts**: If a prompt contains *both* a read-only marker (`check`, `review`) and a mutating/destructive marker (`modify`, `drop table`, `sửa`), `assessDelegationRisk` MUST err on the side of safety (`intent: "write"`, `risk: "high"`).
- **Malformed Shell Arguments**: Unparseable JSON arguments or non-string `command`/`cmd` fields in `bash` tool calls MUST fail open and never throw.
- **Secret Redaction**: Shell command previews recorded in `shell-danger` alerts or `recentTrace` MUST pass through `redactDelegationText` before persistence or UI display.
- **Zero DB Migration**: `SCHEMA_VERSION` stays `13`; all new config fields live in `settings.delegationMonitor`, and `shell-danger` uses the existing `delegationAlerts.alertType` column.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST extend `delegationMonitor` settings with opt-in fields `loopBreakerNudge` (boolean, default `false`), `autoEscalateOnLoop` (boolean, default `false`), and `escalationModel` (string, default `""`), validated in `PATCH /api/settings`.
- **FR-002**: System MUST inject a concise `[Delegation Loop-Breaker]` instruction into `promptInstructionsText` when `loopBreakerNudge === true` and the current request's passive scan detects `error-loop`, recording `interventions.nudged = true` on the scan entry.
- **FR-003**: System MUST escalate the current turn when `autoEscalateOnLoop === true` and `error-loop` is detected — flooring smart-combo routing at `L4` (`forceMinLevel: 4`) or routing a non-smart request to `escalationModel` if allowed by `enforceKeyAccess` and not already on that model — recording `interventions.escalated = true` and `interventions.escalationTarget`.
- **FR-004**: System MUST inspect shell tool calls (`bash`, `sh`, `shell`, `run_command`, `execute_command`, `terminal`, `exec`) in `open-sse/services/delegationDetector.js` for destructive commands (`alertType: "shell-danger"`, `severity: "high"`) and sensitive-path writes (`scope-drift`).
- **FR-005**: System MUST normalize volatile tokens (ISO timestamps, UUIDs, PIDs, hex hashes, `/tmp/...` paths, `:line:col`) in `normalizeErrorLine` before computing `errorHash` in `delegationDetector.js`.
- **FR-006**: System MUST make `assessDelegationRisk(text)` in `open-sse/services/delegationRisk.js` intent-aware (`intent: "read-only" | "write"`), downgrading pure read-only/Q&A queries to `medium` (`minLevel: 2`) while preserving `high` (`L3`/`L4`) for mutating or destructive tasks.
- **FR-007**: System MUST execute passive delegation scanning once per incoming `/v1/*` request in `dispatchChat` (using a request-scoped `WeakMap`) outside `handleSingleModelChat`'s account-retry loop.
- **FR-008**: System MUST surface `"shell-danger"` filter & counters, active guardrail toggles (`loopBreakerNudge`, `autoEscalateOnLoop`, `escalationModel`), and `nudged` / `escalated` intervention badges in the Delegation & Model Agents dashboards.

### Key Entities

- **DelegationMonitorConfig (`settings.delegationMonitor`)**: Extended with `loopBreakerNudge`, `autoEscalateOnLoop`, and `escalationModel`.
- **ScanEntry (`__9routerDelegationScanState`)**: Extended with `interventions: { nudged, escalated, escalationTarget, reason }`.
- **RiskAssessment (`assessDelegationRisk`)**: Extended with `intent: "read-only" | "write"`.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Read-only queries mentioning `migration` or `auth` (including Vietnamese Q&A) no longer trigger `L4` over-escalation (`risk: "medium"`, `minLevel: 2`), while mutating/destructive prompts still trigger `L3`/`L4`.
- **SC-002**: Destructive `bash` commands and sensitive-path shell writes trigger `shell-danger` / `scope-drift` alerts with secret-redacted targets, and repeating errors with varying timestamps/PIDs trigger `error-loop`.
- **SC-003**: A single `/v1/*` request that retries across multiple provider accounts produces exactly `1` scan entry in `Monitored Proxy Activity`.
- **SC-004**: When `loopBreakerNudge` / `autoEscalateOnLoop` are enabled, `error-loop` requests record `nudged` / `escalated` interventions and never bypass `enforceKeyAccess` or fail upstream requests.
- **SC-005**: All targeted Vitest suites, ESLint checks, and `npm run build` pass with 0 errors.

## Assumptions

- `promptInstructionsText` is already threaded into `handleChatCore` in `src/sse/handlers/chat.js`, so appending the loop-breaker nudge there works uniformly across OpenAI, Claude, and Responses translators without mutating user messages.
- `SCHEMA_VERSION = 13` requires no SQLite schema changes because `delegationMonitor` is stored as JSON inside `settings.data` and `delegationAlerts.alertType` is an unconstrained `TEXT` column.
