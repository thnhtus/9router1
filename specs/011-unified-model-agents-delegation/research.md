# Research & Design Decisions: Unified Model Agents & Delegation

**Feature**: `011-unified-model-agents-delegation` | **Date**: 2026-12-08

## Decision 1: Additive SQLite Migration `006` (`SCHEMA_VERSION = 13`)
- **Choice**: Add nullable columns `delegationStatus`, `delegationSummary`, `riskMeta` to `modelAgentRuns`, and nullable `modelAgentRunId` (plus index `idx_da_run`) to `delegationAlerts`.
- **Rationale**: Zero downtime, 100% compatible with all 4 SQLite drivers (`bun:sqlite`, `better-sqlite3`, `node:sqlite`, `sql.js`), and existing `modelAgentRuns` rows remain valid with `NULL` values.
- **Alternatives rejected**: Storing delegation correlations in a separate join table only (would require extra joins on every SSE tick in `model-agents/stream`).

## Decision 2: ALS Correlation via `requestTrace.js` Instead of Threading `runId` into `open-sse/`
- **Choice**: Read `getModelAgentTrace()?.runId` in `src/sse/handlers/chat.js` and `src/sse/services/systemoneRouter.js`, and pass `modelAgentRunId` in the `context` object to `delegationDetector.js`.
- **Rationale**: Preserves Constitution Principle I (`open-sse/` stays completely independent of `src/` and `AsyncLocalStorage`) while correlating both `source: "agent"` (`x-9r-model-agent-run` header) and `source: "chat"` (`beginChatAutoTrackIfEnabled`) runs uniformly.

## Decision 3: `recordAndEmitDelegationRedFlags` Alongside `emitDelegationRedFlags`
- **Choice**: Add `recordAndEmitDelegationRedFlags(context, body, config)` returning `{ emitted, scanEntry }`, and keep `emitDelegationRedFlags(...)` returning `emitted`.
- **Rationale**: Preserves 100% backward compatibility with existing unit tests (`delegation-detector.test.js`) while giving `chat.js` direct access to `scanEntry` (`status`, `toolsUsed`, `maxErrorStreak`, `mutatingFiles`, `alerts`) for persisting `delegationStatus` + `delegationSummary` on `modelAgentRuns`.

## Decision 4: SSE Delta Stamp Extension in `/api/model-agents/stream`
- **Choice**: Extend the SSE change-detection stamp (`seen.get(run.id)`) from `${run.status}|${run.updatedAt}|${(run.output || "").length}|${run.tokensTotal}` to also include `${run.delegationStatus || ""}|${run.riskMeta?.risk || ""}|${run.riskMeta?.level || ""}`.
- **Rationale**: Because `attachRunDelegationMeta` and `attachRunRiskMeta` execute asynchronously (`Promise.catch(() => {})`), `updatedAt` changes — and including the delegation/risk fields explicitly guarantees the UI receives live updates even if a write lands within the same millisecond.

## Decision 5: Server-Side Redirect for `/dashboard/delegation`
- **Choice**: Replace `src/app/(dashboard)/dashboard/delegation/page.js` body with `redirect("/dashboard/model-agents?tab=delegation")` from `next/navigation` while keeping `DelegationDashboardClient.js` as a reusable client component mounted inside `UnifiedAgentsClient.js`.
- **Rationale**: Zero broken bookmarks, zero duplicated dashboard code, and clean single-entry Sidebar navigation (`Model Agents` with alert badge).
