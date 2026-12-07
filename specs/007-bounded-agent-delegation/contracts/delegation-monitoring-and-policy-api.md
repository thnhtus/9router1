# Contract: Passive Monitoring, Routing Risk, Presets & MCP Scope Policy

**Feature**: `007-bounded-agent-delegation` | **Date**: 2026-12-07

---

## 1. Delegation Alerts API (`/api/delegation/alerts`)

Protected by existing dashboard cookie auth (`dynamic = "force-dynamic"`).

### `GET /api/delegation/alerts`
Query params: `acknowledged` (`0` | `1` | omit for all), `type` (`error-loop` | `scope-drift` | `mcp-policy-denied`), `limit` (default `50`, max `200`).
```json
{
  "alerts": [
    {
      "id": "dal-...",
      "sessionKey": "rig:main|seat:worker-1",
      "rig": "main",
      "seat": "worker-1",
      "alertType": "error-loop",
      "severity": "warning",
      "signature": "bash:npm test:exit-1",
      "consecutiveCount": 3,
      "affectedTargets": ["tests/auth.test.js"],
      "profileSlug": null,
      "toolName": "bash",
      "summary": "3 consecutive matching errors on bash (tests/auth.test.js)",
      "acknowledged": false,
      "createdAt": "2026-12-07T03:50:00.000Z"
    }
  ],
  "unacknowledgedCount": 1
}
```

### `PATCH /api/delegation/alerts/[id]`
Body: `{ "acknowledged": true }` → `200 OK` `{ "alert": { ... } }` or `404`.

### `DELETE /api/delegation/alerts`
Query: `?acknowledgedOnly=1` (default) or `?all=1` → `200 OK` `{ "deleted": 4 }`.

---

## 2. Prompt Instruction Presets (`/api/prompt-instructions/presets` & `/api/settings`)

### `GET /api/prompt-instructions/presets`
Returns the built-in delegation presets (`delegation-checkpoint-summary`, `delegation-ambiguity-strict`, `delegation-scope-guard`) with their default text, recommended scope, and whether each `presetId` is currently enabled in `settings.promptInstructions`.

### `PATCH /api/settings`
Accepts `delegationMonitor` updates (`enabled`, `loopThreshold`, `maxDistinctFiles`, `sensitivePathPatterns`, `fireAutomation`, `retentionDays`) alongside existing `promptInstructions` entries.

---

## 3. MCP Profile Tool Scope Policy (`/api/mcp-hub/profiles` & JSON-RPC `tools/call`)

### Profile Payload Extension (`POST /api/mcp-hub/profiles`, `PATCH /api/mcp-hub/profiles/[id]`)
```json
{
  "scopePolicy": {
    "enabled": true,
    "mode": "bounded",
    "deniedPathPatterns": ["**/.env*", "src/auth/**"],
    "allowedToolNames": []
  }
}
```
- Invalid `mode` or malformed `deniedPathPatterns` (e.g. `..` traversal, empty string, >256 chars) returns `400 Bad Request`.
- Omitting `scopePolicy` or setting `enabled: false` preserves 100% existing profile behavior.

### MCP JSON-RPC `tools/call` Denial Response (Direct & Code Mode)
When a tool call violates an active `scopePolicy`, `hubManager.js` blocks execution **before** calling `client.callTool(...)`, logs an `mcp-policy-denied` entry in `delegationAlerts`, and returns:
```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "content": [
      {
        "type": "text",
        "text": "[POLICY_DENIED] Profile \"sandbox\" denied tool \"write_file\": path \"src/auth/jwt.js\" matches deniedPathPatterns (\"src/auth/**\")."
      }
    ],
    "isError": true
  }
}
```
In Code Mode (`run_code`), `callToolExposed` throws an `Error` with `code: "POLICY_DENIED"` and the same message, preventing upstream execution.

---

## 4. `open-sse/` Engine Module Contracts (Zero `src/` Imports)

### `open-sse/services/delegationDetector.js`
- `detectDelegationRedFlags(body, config)`: Pure, synchronous, **fail-open** (never throws; returns `[]` on invalid/unrecognized input).
  - Returns array of `{ alertType, severity, signature, consecutiveCount, affectedTargets, toolName, summary }`.
- `installDelegationAlertSink(fn)` / `emitDelegationRedFlags(context, body, config)`: Mirrors `installResponseCacheStore`; swallows any async sink errors so `/v1/*` requests are never affected.

### `open-sse/services/delegationRisk.js`
- `assessDelegationRisk(text)`: Pure, synchronous, **fail-open** heuristic returning `{ risk: "low"|"medium"|"high", minLevel: 1|2|3|4, reasons: string[] }`.
- `systemoneRouter.js` applies `Math.max(parsedLevel, assessment.minLevel)` when `assessment.risk === "high"`, preventing economy-tier downgrades when higher-capability models exist.
