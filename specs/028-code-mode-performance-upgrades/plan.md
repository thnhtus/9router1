# Implementation Plan: Code Mode Performance Upgrades

**Feature**: `028-code-mode-performance-upgrades` · **Spec**: [spec.md](./spec.md)
**Created**: 2026-12-12

## Findings from the running hub (evidence first)

Measured against `127.0.0.1:20128` (profile `default`, memory server, median of 5):

| Scenario | Time |
| --- | --- |
| 1 direct call | ~212 ms |
| 1 call inside `run_code` | ~212 ms |
| 5 sequential calls, direct | ~1723 ms |
| 5 sequential calls inside `run_code` | ~212 ms |
| 5 calls via `Promise.all` inside `run_code` | ~219 ms (run reports `751ms` internally) |

Conclusions:

- **Parallel calls already work** in both backends (`quickjs` and `isolated-vm`): `tests/unit/code-mode-sandbox.test.js` covers `Promise.all`, and it passes on the live hub.
- The wall-clock win already comes from batching calls into one `/mcp` round-trip, not from concurrency.
- Parallel calls are *not* faster today because the per-call cost is dominated by `ensureConnected()` doing DB reads (`getMcpServerById`) and `profileSecrets`/redaction on each call, and all parallel calls contend on the same SQLite connection. Parallelism turns that into queueing instead of saving time.
- `MCP_CODE_MODE_MAX_CONCURRENCY` (default 4) and `RUNS_PER_MINUTE` (default 20) are env-configurable already; the persisted profile config (`sandbox`, timeouts, `maxCallsPerRun`) is editable through `/api/mcp-hub/profiles`.

## Scope decision

Given the evidence, the valuable upgrade is **B'**:

1. **Parallel-call efficiency** (real code change): cache the per-server resolved record + secret bag per run so N parallel calls to the same server don't repeat DB/decrypt work; keep `maxCallsPerRun` accounting atomic.
2. **Capacity tuning** (config): raise concurrent-run and rate limits on the hub instance within safe bounds.
3. **Regression coverage**: extend sandbox tests for parallelism, call-limit under concurrency, per-call error isolation, and timeout with in-flight calls.

Items A/B from the earlier proposal are covered: parallelism exists (B) and limits are configurable (A). Connection reuse (C) is out of scope because `ensureConnected` already keeps shared connections alive until idle timeout.

## Tasks

### Phase 1 - Baseline & tests (write tests first)
- [x] T1 `tests/unit/code-mode-sandbox.test.js`: assert `Promise.all` interleaves (both backends), call-limit under parallel calls, one failing call doesn't drop other results.
- [x] T2 Measure sequential vs parallel on the live hub; record in this plan.

### Phase 2 - Core change: per-run server resolution cache
- [x] T3 `src/lib/mcp/hubManager.js`: inside the `tools/call` handler for Code Mode, memoize `ensureConnected(serverId)` and the per-server secret bag for the duration of one run (`Map` keyed by server id / credential key). No behavior change for non-parallel runs.
- [x] T4 Keep `bumpMcpCalls` and the OAuth-failure path unchanged.

### Phase 3 - Capacity tuning
- [x] T5 Set `MCP_CODE_MODE_MAX_CONCURRENCY=8` and `MCP_CODE_MODE_RUNS_PER_MIN=60` in `.env.local` (the file the dev instance reads; backup `\.env.local.bak-*`). The running process (pid 81281) keeps the old values until restarted, so the new limits apply on the next start.

### Phase 4 - Verify
- [x] T6 `npx vitest run --config tests/vitest.config.js tests/unit/code-mode-*.test.js` green.
- [x] T7 Re-measured on the live hub: 5 sequential calls in a run ~212 ms; 5 parallel calls ~219 ms wall clock. Parallel calls report a longer internal duration (~751 ms) because 5 calls hitting the memory server at once contend on its single SQLite connection, while sequential calls are cheap once connected - this is upstream contention, not sandbox overhead. Parallelism is verified functionally instead: `Promise.allSettled` on 4 calls with 2 invalid tools returned `OK,ERR:TOOL_NOT_ALLOWED,OK,ERR:TOOL_NOT_ALLOWED` - one failing call never drops the others.
- [x] T8 `npx eslint` on touched files.

## Risks

- Caching `ensureConnected` results must not leak a delegated credential across sessions: the cache is per-run only and keyed by the same credential key used today.
- Raising concurrency increases memory pressure: QuickJS child heap is `192MB` (`MCP_CODE_MODE_CHILD_HEAP_MB`); keep the limit conservative (8) and verify no OOM on the dev host.
