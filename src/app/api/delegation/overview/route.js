import { NextResponse } from "next/server";
import { getAdapter } from "@/lib/db/driver.js";
import { parseJson } from "@/lib/db/helpers/jsonCol.js";
import { listRuns } from "@/lib/agentRunner/runner.js";
import { listDelegationAlerts, countUnacknowledgedAlerts } from "@/lib/db/repos/delegationAlertsRepo.js";
import { listMcpProfiles } from "@/lib/db/repos/mcpProfilesRepo.js";
import { getSettings } from "@/lib/localDb";
import { mergePresetsWithInstructions } from "@/lib/delegationPresets.js";
import { getDelegationScanHistory } from "open-sse/services/delegationDetector.js";
import { redactDelegationText, redactStringArray } from "@/lib/agentRunner/redact.js";

export const dynamic = "force-dynamic";

const ACTIVE_STATUSES = new Set(["queued", "running", "soft_interrupting"]);

async function countTotalInterventions() {
  try {
    const db = await getAdapter();
    const row = db.get("SELECT COUNT(*) AS cnt FROM agentRunInterventions");
    return Number(row?.cnt || 0);
  } catch {
    return 0;
  }
}

async function listHighRiskTriageEvents(limit = 15) {
  try {
    const db = await getAdapter();
    const rows = db.all(
      "SELECT id, createdAt, comboName, routerModel, choice, confidence, latencyMs, status, request, response FROM jevLogs ORDER BY id DESC LIMIT 60",
    ) || [];
    const events = [];
    for (const r of rows) {
      const parsed = parseJson(r.response, null);
      const formula = parsed?._formula;
      if (formula?.risk !== "high") continue;
      const reqParsed = parseJson(r.request, null);
      const rawPrompt = typeof reqParsed?.state === "string"
        ? reqParsed.state
        : (typeof reqParsed?.prompt === "string" ? reqParsed.prompt : "");
      const promptPreview = rawPrompt ? redactDelegationText(rawPrompt).slice(0, 800) : "";
      events.push({
        id: r.id,
        createdAt: r.createdAt,
        comboName: r.comboName || "—",
        routerModel: r.routerModel || null,
        choice: r.choice || formula.pick || "—",
        jevChoice: formula.jevChoice || null,
        level: formula.level ?? null,
        confidence: r.confidence ?? null,
        status: r.status ?? null,
        riskReasons: Array.isArray(formula.riskReasons) ? formula.riskReasons : [],
        peers: Array.isArray(formula.peers) ? formula.peers : [],
        latencyMs: r.latencyMs ?? null,
        promptPreview,
      });
      if (events.length >= limit) break;
    }
    return events;
  } catch {
    return [];
  }
}

function sanitizeScanItem(item) {
  return {
    ...item,
    mutatingFiles: redactStringArray(item.mutatingFiles || []),
    sensitiveHits: redactStringArray(item.sensitiveHits || []),
    alerts: Array.isArray(item.alerts)
      ? item.alerts.map((a) => ({
          ...a,
          summary: redactDelegationText(a.summary || ""),
          affectedTargets: redactStringArray(a.affectedTargets || []),
        }))
      : [],
    recentTrace: Array.isArray(item.recentTrace)
      ? item.recentTrace.map((t) => ({
          ...t,
          target: t.target ? redactDelegationText(t.target) : null,
          action: t.action ? redactDelegationText(t.action) : null,
          snippet: t.snippet ? redactDelegationText(t.snippet) : null,
        }))
      : [],
    interventions: item.interventions && typeof item.interventions === "object"
      ? {
          nudged: Boolean(item.interventions.nudged),
          escalated: Boolean(item.interventions.escalated),
          escalationTarget: item.interventions.escalationTarget
            ? redactDelegationText(String(item.interventions.escalationTarget))
            : null,
          reason: item.interventions.reason ? String(item.interventions.reason) : null,
        }
      : null,
  };
}

export async function GET() {
  try {
    const [runs, alerts, unacknowledgedCount, totalInterventions, profiles, settings, highRiskTriage] = await Promise.all([
      listRuns({ limit: 100 }).catch(() => []),
      listDelegationAlerts({ limit: 50 }).catch(() => []),
      countUnacknowledgedAlerts().catch(() => 0),
      countTotalInterventions(),
      listMcpProfiles().catch(() => []),
      getSettings().catch(() => ({})),
      listHighRiskTriageEvents(15),
    ]);

    const byLevel = { "advise-only": 0, partial: 0, full: 0 };
    const byStatus = {};
    const scopeTotals = { inScope: 0, outOfScope: 0, forbidden: 0, rolledBack: 0 };
    let activeRuns = 0;

    for (const r of runs) {
      const lvl = r.delegationLevel || "full";
      byLevel[lvl] = (byLevel[lvl] || 0) + 1;
      byStatus[r.status] = (byStatus[r.status] || 0) + 1;
      if (ACTIVE_STATUSES.has(r.status)) activeRuns += 1;

      const files = r.diffSummary?.files;
      if (Array.isArray(files)) {
        for (const f of files) {
          if (f.rolledBack) {
            scopeTotals.rolledBack += 1;
          } else if (f.scopeClass === "forbidden") {
            scopeTotals.forbidden += 1;
          } else if (f.scopeClass === "out-of-scope") {
            scopeTotals.outOfScope += 1;
          } else if (f.scopeClass === "in-scope") {
            scopeTotals.inScope += 1;
          }
        }
      }
    }

    const recentRuns = runs.slice(0, 15).map((r) => {
      const files = Array.isArray(r.diffSummary?.files) ? r.diffSummary.files : [];
      return {
        id: r.id,
        provider: r.provider,
        status: r.status,
        delegationLevel: r.delegationLevel || "full",
        cwd: r.cwd || null,
        counts: r.diffSummary?.counts || { inScope: 0, outOfScope: 0, forbidden: 0 },
        rolledBackCount: files.filter((f) => f.rolledBack).length,
        parentRunId: r.parentRunId || null,
        goal: r.delegationContract?.goal || r.prompt || "",
        startedAt: r.startedAt || null,
        endedAt: r.endedAt || null,
        createdAt: r.createdAt,
      };
    });

    const alertsByType = { "error-loop": 0, "scope-drift": 0, "shell-danger": 0, "mcp-policy-denied": 0 };
    for (const a of alerts) {
      alertsByType[a.alertType] = (alertsByType[a.alertType] || 0) + 1;
    }

    const presets = mergePresetsWithInstructions(settings?.promptInstructions || []);
    const mcpPolicies = profiles.map((p) => ({
      id: p.id,
      slug: p.slug,
      name: p.name,
      enabled: Boolean(p.scopePolicy?.enabled),
      mode: p.scopePolicy?.mode || "unrestricted",
      deniedCount: Array.isArray(p.scopePolicy?.deniedPathPatterns) ? p.scopePolicy.deniedPathPatterns.length : 0,
    }));

    const rawScans = getDelegationScanHistory(50);
    const scans = {
      stats: rawScans.stats,
      items: (rawScans.items || []).map(sanitizeScanItem),
    };

    return NextResponse.json({
      runs: {
        totalRuns: runs.length,
        activeRuns,
        byLevel,
        byStatus,
        scopeTotals,
        totalInterventions,
        recentRuns,
      },
      alerts: {
        unacknowledgedCount,
        byType: alertsByType,
        items: alerts,
      },
      scans,
      guardrails: {
        monitor: settings?.delegationMonitor || null,
        presets: {
          enabledCount: presets.filter((p) => p.enabled).length,
          totalCount: presets.length,
          items: presets,
        },
        mcpPolicies: {
          protectedCount: mcpPolicies.filter((p) => p.enabled && p.mode !== "unrestricted").length,
          items: mcpPolicies,
        },
      },
      highRiskTriage,
    });
  } catch (error) {
    console.log("Error building delegation overview:", error);
    return NextResponse.json({ error: "Failed to load delegation overview" }, { status: 500 });
  }
}
