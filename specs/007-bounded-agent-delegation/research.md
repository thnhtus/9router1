# Phase 0 Research: Bounded Agent Delegation

**Feature**: `007-bounded-agent-delegation` | **Date**: 2026-12-07 | **Spec**: [spec.md](./spec.md)

## R1 — Structured Delegation Contract Compilation, Prompt Capacity & Per-Agent Execution Posture

- **Decision**:
  Persist a structured 5-part `delegationContract` JSON object alongside `delegationLevel` (`full` | `partial` | `advise-only`) on `agentRuns`. Compile the contract deterministically into the agent's prompt by placing `Out of Scope — Do Not Touch` **before** `In Scope` (forcing risk boundaries first), followed by `Goal`, `Constraints`, `Ambiguity Protocol` (`stop-and-ask` or `assume-and-flag`), and a mandatory `Checkpoint Summary` block for `partial` and `full` levels. Raise `MAX_PROMPT_CHARS` in `src/lib/agentRunner/agents.js` from `6000` to `24000` (overridable via `CLI_AGENT_MAX_PROMPT_CHARS`), and reject oversized contracts upfront with HTTP `400` rather than silently truncating trailing rules.
  Map execution posture per allowlisted agent in `src/lib/agentRunner/agents.js`:
  - `claude`: `advise-only` → `--permission-mode plan`; `partial` → `--permission-mode default`; `full` → `--permission-mode acceptEdits` (never `--dangerously-skip-permissions`).
  - `devin`: `advise-only` & `partial` → `--permission-mode manual`; `full` → `--permission-mode auto`.
  - `goose`: no native permission CLI flag → keep `goose run -t <prompt>` and expose `capabilities.postureEnforcement = "prompt-only"` in runner metadata so the dashboard discloses the limitation transparently.
- **Rationale**:
  Reuses the existing allowlisted headless runner (`src/lib/agentRunner/agents.js`, `src/lib/agentRunner/runner.js`) without introducing arbitrary shell execution, while ensuring safety boundaries are never clipped and non-supporting agents degrade honestly.
- **Alternatives considered**:
  - *Rejecting non-Claude agents from delegation contracts*: Rejected because `devin` and `goose` are already allowlisted in `AGENT_RUNNERS` and benefit from structured contracts + workspace diff/rollback even without native permission flags.
  - *Silently truncating contracts over 6,000 chars*: Rejected because truncation strips `Constraints` and `Ambiguity Protocol` at the end of the prompt.

---

## R2 — Workspace Baseline, Real Diff Verification, Pre-Existing Dirty-File Protection & Selective Rollback

- **Decision**:
  Introduce `src/lib/agentRunner/workspaceGuard.js` and `src/lib/agentRunner/scopeMatcher.js` using only Node built-ins (`node:child_process` `execFile("git", ..., { shell: false })`, `node:fs`, `node:path`, `node:crypto`), strictly scoped inside `resolveSafeCwd(cwd)`:
  1. **VCS detection**: Run `git rev-parse --is-inside-work-tree`. If false, record `vcs: "none"` in `workspaceBaseline` and gracefully disable diff/rollback controls with a pre-launch warning.
  2. **Pre-run baseline capture**: Record `headSha` (or `null` for an unborn branch) and inspect `git status --porcelain=v1 -uall -z`. For every file already dirty or untracked before the run (up to `512 KiB` per file), record its SHA-256 and copy exact pre-run bytes to `<DATA_DIR>/delegation-baselines/<runId>/` (`0o600`, automatically purged on run deletion or 7-day retention sweep). Clean tracked files require zero disk copies (`HEAD` is their exact baseline).
  3. **Real diff attribution**: Mid-run and post-run scans compare current `git status` + file SHA-256 against the baseline; pre-existing dirty files whose SHA-256 did not change during the run are excluded from agent attribution.
  4. **Scope classification (`scopeMatcher.js`)**: Pure-JS POSIX-normalized glob matcher (`*`, `**`, `?`, directory prefixes) that rejects `..` traversal and **always evaluates `outOfScope` before `inScope`** (FR-006), classifying every changed path as `forbidden` | `in-scope` | `out-of-scope`.
  5. **Selective per-file rollback (`POST /api/cli-agents/runs/[id]/rollback`)**:
     - Newly created file absent from baseline → `fs.unlink` (after verifying canonical `realpath` stays inside `safeCwd`).
     - Previously clean tracked file → `git checkout HEAD -- <path>`.
     - Previously dirty/untracked file present in baseline → restore exact snapshotted baseline bytes so pre-existing operator edits are never lost.
  6. **Workspace concurrency guard**: Maintain an in-memory `activeMutatingWorkspaces` map (`realCwd -> runId`) in `src/lib/agentRunner/runner.js`. Reject overlapping mutating runs (`full` / `partial`) in the same canonical workspace with HTTP `409` unless `allowConcurrent: true` is explicitly passed (`advise-only` runs do not acquire the lock).
- **Rationale**:
  Requires zero new npm dependencies, avoids polluting the user's git reflog/stash stack, and protects pre-existing uncommitted work deterministically.
- **Alternatives considered**:
  - *Using `git stash` before/after runs*: Rejected because stashing modifies the user's working tree and stash list, and risks merge conflicts on pop.
  - *Trusting the agent's self-reported text summary*: Rejected because agents routinely omit side-effect edits or misreport logic changes.

---

## R3 — Mid-Run Monitoring & Soft-Interrupt with Session Continuation

- **Decision**:
  - Run a non-overlapping 3-second workspace polling interval per active mutating run in `src/lib/agentRunner/runner.js` calling `workspaceGuard.js`. When a `forbidden` or `out-of-scope` path is touched, persist an `agentRunInterventions` row (`triggerType: "auto-violation"`) and optionally auto-trigger soft-interrupt when `delegationContract.autoInterruptOnViolation` is `true`.
  - For `claude` (`capabilities.softInterrupt = true`, `capabilities.sessionResume = true`): spawn with `--output-format stream-json --verbose` and parse `session_id` from incoming JSONL frames (while extracting readable text into `logTail` so existing log streaming keeps working). On `POST /api/cli-agents/runs/[id]/soft-interrupt`:
    1. Send `SIGTERM` to halt active file mutations immediately and wait up to `KILL_GRACE_MS` for exit (escalating to `SIGKILL` only if hung).
    2. Compute the live workspace diff against `workspaceBaseline`.
    3. If `sessionRef` was captured, run a read-only continuation turn (`claude --resume <sessionId> -p "<state report prompt>" --output-format text --permission-mode plan`) to collect a structured state report (files touched, reason for out-of-scope edits, current failing check/blocker) without modifying files.
    4. Persist an `agentRunInterventions` record and keep `sessionRef` available so the operator can launch a narrowed follow-up run (`parentRunId`).
  - For unsupported agents (`devin`, `goose`, or when `sessionRef` is absent): `capabilities.softInterrupt = false` — degrade transparently to `stopAgentRun`, record `agentRunInterventions` with `degraded: 1` and an explicit reason, and still compute the real workspace diff.
- **Rationale**:
  Avoids brittle native PTY dependencies while delivering true mid-run soft-interrupt and state-report continuation on Claude Code and clean, honest degradation on other runners.
- **Alternatives considered**:
  - *Native `node-pty` interactive terminal emulation*: Rejected because native C++ addons violate cross-platform optional-native constraints and are fragile to parse across CLI versions.
  - *Hard-kill only*: Rejected because it discards session context and fails US3/SC-004.

---

## R4 — Passive Error-Loop & Scope-Drift Detection on Proxied Traffic

- **Decision**:
  Create a pure, zero-`src/`-import module `open-sse/services/delegationDetector.js` using constants from `open-sse/translator/schema/` (`ROLE`, `CLAUDE_BLOCK`, `OPENAI_BLOCK`, `RESPONSES_ITEM`). Wire it fail-open into `src/sse/handlers/chat.js` via an injected async sink (`installDelegationAlertSink()`, mirroring `installResponseCacheStore()` in `005-cache-v2-upgrade`):
  - **Error Looping**: Inspect trailing tool-use/tool-result turns in `body.messages` / `body.input` / `body.contents`; normalize each error signature (`toolName + target + first-line error hash`); emit an `error-loop` alert when consecutive matching errors reach `loopThreshold` (default `3`).
  - **Scope Drift**: Extract unique file paths from mutating tool calls (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `apply_patch`, `str_replace_editor`) across the turn history; emit a `scope-drift` alert when distinct file count reaches `maxDistinctFiles` (default `12`) or any path matches `sensitivePathPatterns` (default: `["**/auth/**", "**/payment*/**", "**/migrations/**", "**/.env*"]`).
  - **Deduplication & Retention**: Deduplicate in-memory by `(sessionKey, alertType, signature)` with a 5-minute TTL so subsequent turns do not flood the database. Persist alerts in `delegationAlerts` SQLite table (auto-pruned after `retentionDays`, default `14`), display them on `/dashboard/agents`, and optionally trigger `fireAgentAutomation("delegation-alert", payload)` by adding `"delegation-alert"` to `AUTOMATION_TRIGGERS` in `src/lib/agentRunner/automations.js`.
- **Rationale**:
  Preserves Constitution Principle I (`open-sse/` engine independence) and Principle III (strict fail-open, < 2ms synchronous overhead, never blocks or mutates `/v1/*` requests).
- **Alternatives considered**:
  - *Blocking or rewriting `tool_use` inside `chatCore.js`*: Rejected because it violates Principle III and `PRODUCT.md` ("Never block the user's coding tool") and corrupts client harness state.

---

## R5 — Risk-Aware Routing Triage, Delegation Prompt Presets & Opt-In MCP Tool Scope Policies

- **Decision**:
  - **Risk-Aware Triage**: Add pure `open-sse/services/delegationRisk.js` (`assessDelegationRisk(text)`) scoring reversibility, blast radius, and high-risk domains (authentication/authorization, payments/billing, irreversible DB migrations, user-data security/compliance). Integrate into `src/sse/services/systemoneRouter.js`: update `JEV_PROMPTS.level` and `JEV_PROMPTS.route` and enforce a deterministic post-triage floor (`minLevel = 3` or `4` when `risk === "high"`) so `pickByLevel` never downgrades high-risk tasks to `free`/`cheap` tiers when higher-capability models are available.
  - **Delegation Prompt Presets**: Define built-in presets in `src/lib/delegationPresets.js` (`delegation-checkpoint-summary`, `delegation-ambiguity-strict`, `delegation-scope-guard`) stored inside existing `settings.promptInstructions[]` with `presetId` metadata, exposed as one-click toggles on `/dashboard/prompt-instructions`. Deduplication reuses existing `selectPromptInstructions` (`src/lib/promptInstructions.js`) and `hasPrompt` (`open-sse/rtk/systemInject.js`).
  - **Opt-In MCP Tool Scope Policies**: Add `scopePolicy` JSON column to `mcpProfiles` (`src/lib/db/schema.js`, `src/lib/db/repos/mcpProfilesRepo.js`) and evaluator `src/lib/mcp/scopePolicy.js` reusing `scopeMatcher.js`. Enforce in **both** `src/lib/mcp/hubManager.js` execution paths: (a) direct `tools/call` and (b) Code Mode `callToolExposed`. When `scopePolicy.enabled !== true`, evaluation short-circuits immediately with zero behavior change. Blocked calls return standard MCP `isError: true` content (`[POLICY_DENIED] ...`) and log an `mcp-policy-denied` record into `delegationAlerts`.
- **Rationale**:
  Reuses existing routing, prompt-instruction, and MCP Hub infrastructure cleanly with 100% backward compatibility for unconfigured profiles.
- **Alternatives considered**:
  - *Building a separate prompt-injection subsystem for delegation presets*: Rejected because `promptInstructions` already supports global/provider/model scoping and UI management.
  - *Enforcing MCP policies only in direct `tools/call`*: Rejected because Code Mode `run_code` calls tools via `callToolExposed` and would bypass the policy.

---

## R6 — Secret Redaction & Security Posture

- **Decision**:
  Reuse `redactSecretsInText` from `src/lib/mcp/secretStore.js` plus a shared redaction helper (`src/lib/agentRunner/redact.js`) scrubbing common credential patterns (`sk-*`, `ghp_*`, `Bearer *`, PEM private keys, `.env` key-value secrets) before persisting or returning `logTail`, `stateReport`, `diffSummary` patches, or `delegationAlerts`. All new API routes remain behind existing cookie auth (`src/dashboardGuard.js`), export `dynamic = "force-dynamic"`, use `shell: false` on every subprocess call, and validate every workspace/file path against `resolveSafeCwd`.
- **Rationale**:
  Satisfies Constitution Platform & Data Constraints and prevents credential leaks into SQLite or dashboard responses.
- **Alternatives considered**:
  - *Best-effort UI-only masking*: Rejected because secrets would still be persisted in SQLite tables.
