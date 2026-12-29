# Implementation Plan: Direct-Provider Stream Failover and Terminal-Error Normalization

**Branch**: `044-stream-failover-normalization` (Spec Kit created no git branch; see Complexity Tracking) | **Date**: 2026-12-28 | **Spec**: [spec.md](specs/044-stream-failover-normalization/spec.md)

**Input**: Feature specification from `/specs/044-stream-failover-normalization/spec.md`

## Summary

Merge asks (a) abnormal-terminal detection + pre-commit retry/failover, (b) persisted failure evidence, and (c) normalized terminal errors into one streaming-resilience change. Research (`research.md` R1) corrected the initial premise: the universal pre-commit peek + account/worker/group failover already exists and is centralized in `handleComboChat` (`open-sse/services/combo.js`), and direct/single-model chat already flows through it with `handleSingleModel` + `fallbackPool`. The gap is not a new parallel retry engine; it is (1) explicit classification of `insufficient_system_resource` / unknown abnormal `other` / reasoning-only-empty / incomplete-tool-call terminals via shared schema + `emptyFailover` + `errorConfig`, (2) post-commit normalized terminal error bytes + health mark + safe client retry (no transparent mid-stream rotation, no partial tool execution), and (3) accurate `requestDetails` evidence (`finishReason`, aborted/empty/tool state, upstream status, sanitized error, attempts, `status:"error"`) via an additive `onStreamComplete` payload and the existing streaming request-detail upsert. Constitution Principles I/III/IV/V govern: engine/provider-agnostic, fail-open, config-driven, evidence-verified on the already-running port 20128.

Phase 0 research: `research.md`. Phase 1 design: `data-model.md`, `contracts/internal-behavior.md`, `quickstart.md`.

## Technical Context

**Language/Version**: JavaScript ESM, Node ≥22.5 (`node:sqlite`); engine also runs under Bun and the Next.js 16 standalone server. No TypeScript.

**Primary Dependencies**: Existing `open-sse/` routing/translation engine + Next.js App Router standalone (`custom-server.js`); no new dependency. Optional native `better-sqlite3`, `ws` and AWS credential providers stay optional; DB driver fallback is `bun:sqlite` → `better-sqlite3` → `node:sqlite` → `sql.js`.

**Storage**: SQLite via `src/lib/db/` (`requestDetails` table, schemaless `data` JSON column; repos in `src/lib/db/repos/`, migrations in `src/lib/db/migrations/`). **No schema migration for 044** — terminal fields extend the existing JSON contract. Running standalone uses `DATA_DIR=$HOME/.9router-dev` (`~/.9router-dev/db/data.sqlite`). Usage logs (`src/lib/usageDb.js`, `usage.json`, `log.txt`) are a separate store.

**Testing**: `cd tests && npx vitest run <paths>` (the committed `npm test` Unix workaround MUST NOT be relied on). Regression gate `node tests/__baseline__/verify-no-regression.mjs` against `tests/__baseline__/known-fails.txt` (~938 pass / ~64 pre-existing fail) plus expected `unit/embeddings.cloud.test.js` and `unit/xai-oauth-service.test.js` failures. Lint `npx eslint <changed files>`. Live non-destructive smoke on the already-running `127.0.0.1:20128`; no new server/port.

**Target Platform**: Self-hosted Node gateway (Next standalone) on local macOS/Linux and remote/VPS; the published `9router` CLI (`cli/`) is a separate artifact and out of scope.

**Project Type**: Web-service / monorepo — provider-agnostic `open-sse/` engine + thin Next.js app glue (`src/app`, `src/sse`) + `tests/` + optional `cli/`.

**Performance Goals**: No added time-to-first-byte on healthy streams — classification is synchronous/O(1) and the head peek already exists with a fail-open deadline (`EMPTY_PEEK_DEADLINE_MS`). Failover/rotation happens only before stream commit and is bounded by existing attempt/peek/stall timeouts and candidate/worker count. No new full-response buffering on committed streams.

**Constraints**: Fail-open/degrade gracefully (III); engine stays independent of Next/dashboard and follows `src/app/api/v1/* → src/sse/handlers/chat.js → open-sse/handlers/chatCore.js → executors → translators` (I); constants from `open-sse/translator/schema/` + `open-sse/config/`, no new per-provider hardcoding, generated provider registry untouched, no new deps (IV); evidence-verified + live on 20128, no new port, no killed process (V); secrets redacted, never read `.env`; no transparent retry after content/tool-call commit; no `git reset --hard`/`stash`/`clean` and no branch switch in the dirty main worktree; respect uncommitted user WIP.

**Scale/Scope**: 40+ providers behind one OpenAI-compatible endpoint, single local instance plus remote deployments. Change is limited to chat/tool-call streaming classification, pre-commit failover consumption, post-commit terminal error, and turn logging. Non-chat modalities (image, TTS, video, embeddings, search/fetch, STT) and the CLI artifact are out of scope.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

**Pre-Phase 0 gate (2026-12-28)**: PASS with research conditions. Read `open-sse/AGENTS.md` (binding for `open-sse/` edits) and `docs/ARCHITECTURE.md` (request lifecycle/fallback; persistence sections stale, SQLite layer authoritative). No extension hooks (`.specify/extensions.yml` absent).

**Post-Phase 1 re-check (2026-12-28)**: PASS. Design artifacts `research.md`, `data-model.md`, `contracts/internal-behavior.md`, `quickstart.md` do not contradict Principles I–V.

- **I. Provider-Agnostic Engine — PASS.** All engine changes stay in `open-sse/` (`services/emptyFailover.js`, `services/accountFallback.js`, `services/combo.js` consumption, `config/errorConfig.js`, `translator/schema/finishReasons.js`, `utils/stream.js`, `utils/streamHelpers.js`, `utils/error.js`, `handlers/chatCore/*`); app glue remains thin in `src/sse/handlers/chat.js` / `src/app/api/v1/chat/completions/route.js`; no `src/app`/dashboard import into the engine; no new executor/translator is strictly required (reuse `buildStreamErrorBytes`, `createErrorResult`, `unavailableResponse`, `peekStreamForContent`, `checkFallbackError`, `markComboMember`). If a finish-reason mapping is added, it uses `translator/schema` + `concerns/toOpenAIFinish` and gets a fixture test under `tests/translator/` (Principle II).
- **II. Format Fidelity — PASS.** Terminal errors reuse existing per-format builders (`buildStreamErrorBytes` for OpenAI/Claude, `buildAbortedResponsesTerminalBytes` for Responses passthrough) rather than ad-hoc rewrites; role/block/finish strings come from schema constants. No lossy double-hop introduced; fragile tool/thinking paths keep their existing direct routes.
- **III. Fail-Open, Degrade Gracefully — PASS.** Explicit FR-016: classification, logging and terminal-error generation are best-effort and never drop a valid response; combo/fusion/smart strategies continue to degrade to a single answering model; failed/timed-out upstreams flow through the existing health path (`markComboMember`, cooldown, `wrapMidStreamRecovery` `"mid-stream drop"`, route breaker) rather than unbounded silent retry; `is_error`/error tool results are preserved.
- **IV. Config-Driven, Never Hardcoded — PASS.** New finish vocabulary lives in `translator/schema/finishReasons.js`; capacity rule in `config/errorConfig.js` (`ERROR_RULES`/`ERROR_KIND`/cooldowns); timeouts reuse `config/runtimeConfig.js`. No new model/provider literals, no hand-edit of generated `providers/registry/`, no new dependency; optional native drivers unchanged.
- **V. Evidence-Verified Change — GATE DEFINED, execution at tasks/implementation.** `quickstart.md` names exact vitest paths, `tests/__baseline__/verify-no-regression.mjs`, `npx eslint <changed files>`, and non-destructive live smoke on 20128; completion report must separate verified vs not and note whether the standalone build was rebuilt/restarted (operator-controlled). Known pre-existing red (`known-fails.txt`, `embeddings.cloud`, `xai-oauth` timeout) is not a new regression.

**Complexity Tracking**

> Filled because one process deviation and one rejected alternative must be recorded; no unjustified engine/architecture violation.

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| Feature branch not auto-created; implementation may require a tiny additive call site in WIP file `open-sse/services/combo.js` and may land on the dirty `master` worktree (Constitution: work on a feature/fix branch; engine edits avoid uncommitted WIP). | User has active multi-session uncommitted WIP on `master` (`combo.js`, `comboTrace.js`, `executors/opencode.js`, `providers/capabilities.js`, `providers/registry/opencode.js`, `specs/013–021/tasks.md`, `tests/unit/opencode-*.test.js`, `.specify/feature.json`) plus an existing Orca worktree on `037-model-grouping-resilience`; `create-new-feature.sh` intentionally created no branch. Switching branches, `reset --hard`, `stash` or `clean` would endanger WIP or change the branch under another live pi session. | A parallel direct-route peek/retry loop in `chatCore.js`/`streamingHandler.js` was considered to avoid touching `combo.js`, but research R1 shows `handleComboChat` already provides universal pre-commit peek, account/worker + group rotation, health/cooldown, `fallbackPool`, length continuation and mid-stream recovery, and direct/single-model chat already flows through it. A second loop duplicates orchestration, risks double failover and violates Principles I/III. Chosen: extend shared classifiers, terminal-error and logging in clean files and let the existing combo loop consume them; any unavoidable `combo.js` touch is minimal, additive, flagged in `tasks.md` and the completion report, and never a revert/overwrite. Branch/worktree choice and standalone restart remain operator-controlled; no destructive git and no new port/server. |

## Project Structure

### Documentation (this feature)

```text
specs/044-stream-failover-normalization/
├── spec.md              # Feature specification (/speckit.specify)
├── checklists/
│   └── requirements.md # Spec quality checklist (all pass)
├── plan.md              # This file (/speckit.plan)
├── research.md          # Phase 0: code-evidenced decisions R1–R5
├── data-model.md        # Phase 1: outcome/classification/payload/log/error contracts
├── quickstart.md        # Phase 1: vitest + eslint + baseline + live-20128 validation
├── contracts/
│   └── internal-behavior.md  # Phase 1: C1–C5 internal failover/terminal/log contracts
└── tasks.md             # Phase 2 output (/speckit.tasks — NOT created by /speckit.plan)
```

### Source Code (repository root)

```text
9router1/
├── open-sse/                                  # provider-agnostic SSE engine (Principle I)
│   ├── config/
│   │   ├── errorConfig.js                     # ERROR_RULES/ERROR_KIND/cooldowns — add capacity/resource rule
│   │   └── runtimeConfig.js                   # existing peek/stall/attempt timeouts (reuse)
│   ├── translator/schema/
│   │   └── finishReasons.js                    # finish enums + RETRYABLE_ABNORMAL set/helper (additive)
│   ├── services/
│   │   ├── emptyFailover.js                    # structural peek/outcome + isNoRetryFinish (extend classification)
│   │   ├── accountFallback.js                  # checkFallbackError/cooldown/network/route breaker (reuse; optional helper)
│   │   └── combo.js                            # handleComboChat universal failover orchestrator — USER WIP, avoid/additive-only
│   ├── handlers/
│   │   ├── chatCore.js                         # chat orchestration, error/fallback + requestDetail (reuse; minimal)
│   │   └── chatCore/
│   │       ├── streamingHandler.js             # post-commit abort terminal + buildOnStreamComplete logging (extend)
│   │       ├── requestDetail.js                # buildRequestDetail/extractUsage (reuse via overrides)
│   │       └── nonStreamingHandler.js          # JSON path (reference; likely unchanged)
│   └── utils/
│       ├── stream.js                           # onStreamComplete payload: add finishReason (additive)
│       ├── streamHelpers.js                    # buildStreamErrorBytes (reuse terminal error frame)
│       └── error.js                            # createErrorResult/unavailableResponse/errorResponse (reuse)
├── src/
│   ├── app/api/v1/chat/completions/route.js    # thin entry -> handleChat
│   ├── sse/handlers/chat.js                    # app glue -> open-sse chatCore
│   └── lib/db/repos/requestDetailsRepo.js      # requestDetails upsert + JSON data (no migration)
├── tests/
│   ├── unit/                                   # vitest combo/failover/account/streaming tests + new 044 tests
│   └── __baseline__/                           # known-fails.txt + verify-no-regression.mjs
└── specs/044-stream-failover-normalization/     # this feature's artifacts
```

**Structure Decision**: Single existing monorepo/web-service. Engine behavior and classification live in `open-sse/`, thin HTTP/app glue stays in `src/sse` + `src/app`, persistence reuses the existing `requestDetails` JSON repository, and verification lives in the existing `tests/` vitest + baseline harness. No new project, service, database, migration, dependency or port. The chosen design reuses the existing combo/failover orchestration rather than adding a parallel direct-route retry engine; the only WIP-adjacent risk (`combo.js`) and the dirty-master/branch constraint are isolated and justified in Complexity Tracking.
