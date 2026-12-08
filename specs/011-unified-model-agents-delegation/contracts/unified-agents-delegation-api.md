# API Contracts: Unified Model Agents & Delegation

**Feature**: `011-unified-model-agents-delegation` | **Date**: 2026-12-08

All `/api/model-agents/*` and `/api/delegation/*` routes sit behind `src/dashboardGuard.js` (`dynamic = "force-dynamic"`).

---

## 1. `GET /api/model-agents/runs` & `GET /api/model-agents/stream`

Each `run` object returned in `runs[]` (and streamed via SSE `{ type: "run", run }`) includes:

```json
{
  "id": "mrun-1765...",
  "model": "worker",
  "source": "chat",
  "status": "succeeded",
  "tokensTotal": 1240,
  "delegationStatus": "flagged",
  "delegationSummary": {
    "scanId": "dscan-...",
    "status": "flagged",
    "toolCallCount": 6,
    "errorResultCount": 3,
    "maxErrorStreak": 3,
    "alerts": [{ "alertType": "error-loop", "severity": "warning", "summary": "..." }]
  },
  "riskMeta": {
    "risk": "high",
    "level": 4,
    "reasons": ["auth-security"],
    "comboName": "worker",
    "choice": "cmc/deepseek/deepseek-v4.1-flash",
    "jevChoice": "kado/kado"
  }
}
```
Legacy runs without delegation/risk data return `delegationStatus: null`, `delegationSummary: null`, `riskMeta: null`.

---

## 2. `GET /api/model-agents/runs/[id]`

Extends `{ run }` with `delegationAlerts` linked via `modelAgentRunId`:

```json
{
  "run": { "...": "..." },
  "delegationAlerts": [
    {
      "id": "dal-...",
      "alertType": "error-loop",
      "severity": "warning",
      "summary": "3 consecutive matching errors on bash",
      "acknowledged": false,
      "modelAgentRunId": "mrun-1765...",
      "createdAt": "2026-12-08T04:00:00.000Z"
    }
  ]
}
```

---

## 3. `GET /api/delegation/alerts` & `GET /api/delegation/overview`

- Each item in `alerts[]` / `overview.alerts.items[]` includes `modelAgentRunId: string | null`.
- Each item in `overview.scans.items[]` includes `modelAgentRunId: string | null`.

---

## 4. `GET /dashboard/delegation`

Server-side `redirect("/dashboard/model-agents?tab=delegation")` preserving backward compatibility for bookmarks and links.
