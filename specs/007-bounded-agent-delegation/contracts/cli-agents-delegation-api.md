# Contract: CLI Agents Bounded Delegation API

**Feature**: `007-bounded-agent-delegation` | **Date**: 2026-12-07

All routes sit behind existing dashboard cookie authentication (`src/dashboardGuard.js`) and export `dynamic = "force-dynamic"`.

---

## 1. `GET /api/cli-agents`

Extends the existing agent discovery response with per-agent delegation capabilities so the UI and callers know which enforcement features are supported natively vs. degraded.

### Response `200 OK`
```json
{
  "agents": [
    {
      "id": "claude",
      "name": "Claude Code",
      "installed": true,
      "spawnable": true,
      "capabilities": {
        "softInterrupt": true,
        "sessionResume": true,
        "postureEnforcement": "native"
      }
    },
    {
      "id": "goose",
      "name": "Goose",
      "installed": false,
      "spawnable": true,
      "capabilities": {
        "softInterrupt": false,
        "sessionResume": false,
        "postureEnforcement": "prompt-only"
      }
    }
  ]
}
```

---

## 2. `POST /api/cli-agents/runs`

Backward-compatible run launcher accepting either a raw `{ provider, prompt, cwd }` payload OR a structured delegation contract.

### Request Body
```json
{
  "provider": "claude",
  "cwd": "/Users/dev/project",
  "delegationLevel": "partial",
  "delegationContract": {
    "goal": "Add response caching to GET /api/products",
    "inScope": ["src/routes/products.js", "src/services/productService.js"],
    "outOfScope": ["src/auth/**", "package.json"],
    "constraints": ["Use existing cache helper", "Preserve error shapes"],
    "ambiguityProtocol": "stop-and-ask",
    "autoInterruptOnViolation": false
  },
  "parentRunId": "run-1765000000-abc123",
  "allowConcurrent": false
}
```

### Rules & Responses
- If `delegationContract` is provided, `delegationContract.goal` is required (`prompt` is compiled deterministically with `Out of Scope` placed before `In Scope`).
- If `delegationContract.inScope` is empty, the run is still allowed, and `warnings: ["unbounded_scope"]` is returned in the `202` payload.
- If `cwd` is not a git repository (`vcs: "none"`), `warnings` includes `"non_vcs_workspace"`.
- **Responses**:
  - `202 Accepted`: `{ "run": { ... }, "warnings": [] }`
  - `400 Bad Request`: invalid provider, invalid `cwd` outside `homedir`/`tmpdir`, invalid glob/traversal (`..`), or compiled prompt exceeding `MAX_PROMPT_CHARS`.
  - `409 Conflict`: another active mutating (`full`/`partial`) run is already executing in the same canonical `cwd` and `allowConcurrent !== true`.

---

## 3. `GET /api/cli-agents/runs/[id]`

Extends the run detail payload with `delegationLevel`, `delegationContract`, `capabilities`, `diffSummary`, `sessionRef`, `parentRunId`, and `interventionsCount`.

---

## 4. `GET /api/cli-agents/runs/[id]/diff`

Computes or returns the real workspace diff relative to the run's pre-run `workspaceBaseline` (never derived from agent text output).

### Response `200 OK`
```json
{
  "runId": "run-...",
  "vcs": "git",
  "available": true,
  "capturedAt": "2026-12-07T03:46:12.000Z",
  "counts": { "inScope": 1, "outOfScope": 0, "forbidden": 1 },
  "files": [
    {
      "path": "src/routes/products.js",
      "changeType": "modified",
      "scopeClass": "in-scope",
      "preExistingDirty": false,
      "rolledBack": false,
      "patch": "--- a/src/routes/products.js\n+++ b/src/routes/products.js\n..."
    },
    {
      "path": "src/auth/session.js",
      "changeType": "modified",
      "scopeClass": "forbidden",
      "preExistingDirty": false,
      "rolledBack": false,
      "patch": "..."
    }
  ]
}
```
- When `vcs === "none"`, returns `200 OK` with `{ available: false, reason: "Workspace is not a git repository", files: [] }`.
- Patch previews are redacted via `redactDelegationText` and capped at `32 KiB` per file.

---

## 5. `POST /api/cli-agents/runs/[id]/rollback`

Selectively reverts individual changed files back to their exact pre-run `workspaceBaseline` state.

### Request Body
```json
{
  "paths": ["src/auth/session.js"]
}
```

### Responses
- `200 OK`:
  ```json
  {
    "restored": ["src/auth/session.js"],
    "skipped": [],
    "diffSummary": { "...": "..." }
  }
  ```
- `400 Bad Request`: empty `paths`, `vcs === "none"`, path outside `safeCwd`, or path not present in run's `diffSummary`.
- `409 Conflict`: run is still actively `running` (must stop or soft-interrupt first).

---

## 6. `POST /api/cli-agents/runs/[id]/soft-interrupt`

Halts further file mutations on an active run, computes the live workspace diff, and requests a structured state report when the agent supports session continuation.

### Request Body
```json
{
  "reason": "Touched forbidden path src/auth/session.js"
}
```

### Response `200 OK`
```json
{
  "run": { "id": "run-...", "status": "interrupted", "sessionRef": "sess-..." },
  "degraded": false,
  "intervention": {
    "id": "int-...",
    "triggerType": "operator-soft-interrupt",
    "degraded": false,
    "reason": "Touched forbidden path src/auth/session.js",
    "stateReport": "1. Files touched: ...\n2. Reason: ...\n3. Blockers: ...",
    "affectedPaths": ["src/auth/session.js"],
    "sessionRef": "sess-...",
    "createdAt": "2026-12-07T03:47:00.000Z"
  },
  "diffSummary": { "...": "..." }
}
```
- When the agent does not support soft-interrupt/resume (or no `sessionRef` was captured), returns `200 OK` with `degraded: true`, `intervention.reason` explaining the capability limitation, and `diffSummary` populated from the real workspace.

---

## 7. `GET /api/cli-agents/runs/[id]/interventions`

Returns `{ interventions: [...] }` ordered newest-first for the given `runId`.
