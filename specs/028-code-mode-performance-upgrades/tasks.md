# Tasks: Code Mode Performance Upgrades

**Feature**: `028-code-mode-performance-upgrades` · **Spec**: [spec.md](./spec.md) · **Plan**: [plan.md](./plan.md)

## Phase 1 - Baseline & tests
- [x] T1 Extend `tests/unit/code-mode-sandbox.test.js`: parallel error isolation, call-limit under parallel calls, isolated-vm concurrency (`parallel-milestone-fanout` not used; single agent).
- [x] T2 Measure sequential vs parallel on the live hub (numbers in plan.md).

## Phase 2 - Core change
- [x] T3 `src/lib/mcp/hubManager.js` - per-run `recordCache` for `ensureConnected` server records in Code Mode.
- [x] T4 Leave `bumpMcpCalls` and the OAuth-failure path unchanged.

## Phase 3 - Capacity
- [x] T5 `.env.local`: `MCP_CODE_MODE_MAX_CONCURRENCY=8`, `MCP_CODE_MODE_RUNS_PER_MIN=60` (applies after restart).

## Phase 4 - Verify
- [x] T6 `npx vitest run --config tests/vitest.config.js tests/unit/code-mode-*.test.js` - 71 passed (6 files).
- [x] T7 Live-hub re-measure + functional parallel checks.
- [x] T8 `npx eslint src/lib/mcp/hubManager.js tests/unit/code-mode-sandbox.test.js` - clean.
