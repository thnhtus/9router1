import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

describe("Unified Model Agents & Delegation Correlation (011)", () => {
  let tmpData;
  let prevDataDir;

  beforeEach(() => {
    prevDataDir = process.env.DATA_DIR;
    tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "9r-unified-agents-"));
    process.env.DATA_DIR = tmpData;
  });

  afterEach(async () => {
    try {
      const { closeDb } = await import("../../src/lib/db/driver.js");
      if (typeof closeDb === "function") await closeDb();
    } catch {}
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    fs.rmSync(tmpData, { recursive: true, force: true });
  });

  it("migrates schema to v13 and correlates ALS run metadata, riskMeta, and delegationAlerts", async () => {
    const { getAdapter } = await import("../../src/lib/db/driver.js");
    const { SCHEMA_VERSION } = await import("../../src/lib/db/schema.js");
    const { createChatModelAgentRun, getModelAgentRun } = await import("../../src/lib/db/repos/modelAgentRunsRepo.js");
    const { createDelegationAlert, listDelegationAlerts } = await import("../../src/lib/db/repos/delegationAlertsRepo.js");
    const {
      runInChatTrace,
      attachRunDelegationMeta,
      attachRunRiskMeta,
    } = await import("../../src/lib/modelAgent/requestTrace.js");
    const {
      recordAndEmitDelegationRedFlags,
      installDelegationAlertSink,
      clearDelegationDedupCache,
      clearDelegationScanHistory,
    } = await import("../../open-sse/services/delegationDetector.js");

    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(13);
    const db = await getAdapter();
    const marCols = db.all("PRAGMA table_info(modelAgentRuns)").map((r) => r.name);
    expect(marCols).toContain("delegationStatus");
    expect(marCols).toContain("delegationSummary");
    expect(marCols).toContain("riskMeta");

    const daCols = db.all("PRAGMA table_info(delegationAlerts)").map((r) => r.name);
    expect(daCols).toContain("modelAgentRunId");

    // Fail-open outside active ALS trace
    expect(() => attachRunDelegationMeta({ status: "clean" })).not.toThrow();
    expect(() => attachRunRiskMeta({ risk: "high", level: 4 })).not.toThrow();

    const runId = "mrun-corr-test-1";
    await createChatModelAgentRun({
      id: runId,
      model: "worker",
      prompt: "Modify auth middleware",
      endpoint: "/v1/chat/completions",
    });

    clearDelegationDedupCache();
    clearDelegationScanHistory();
    const pendingSinkWrites = [];
    installDelegationAlertSink((record, ctx) => {
      const p = createDelegationAlert({
        ...record,
        modelAgentRunId: record.modelAgentRunId || ctx?.modelAgentRunId || null,
      });
      pendingSinkWrites.push(p);
      return p;
    });

    const secret = "sk-redact1234567890abcdef1234";
    const body = {
      messages: [
        { role: "assistant", tool_calls: [{ id: "1", type: "function", function: { name: "bash", arguments: "{\"target\":\"auth.test.js\"}" } }] },
        { role: "tool", tool_call_id: "1", content: `Error: failed with ${secret}` },
        { role: "assistant", tool_calls: [{ id: "2", type: "function", function: { name: "bash", arguments: "{\"target\":\"auth.test.js\"}" } }] },
        { role: "tool", tool_call_id: "2", content: `Error: failed with ${secret}` },
        { role: "assistant", tool_calls: [{ id: "3", type: "function", function: { name: "bash", arguments: "{\"target\":\"auth.test.js\"}" } }] },
        { role: "tool", tool_call_id: "3", content: `Error: failed with ${secret}` },
      ],
    };

    await runInChatTrace({ runId }, async () => {
      const { emitted, scanEntry } = recordAndEmitDelegationRedFlags(
        { rig: "r-corr", seat: "s-corr", model: "worker", modelAgentRunId: runId },
        body,
        { enabled: true, loopThreshold: 3 },
      );
      expect(emitted).toHaveLength(1);
      expect(scanEntry?.modelAgentRunId).toBe(runId);

      attachRunDelegationMeta({
        ...scanEntry,
        alerts: [{ alertType: "error-loop", severity: "warning", summary: `Failed with ${secret}`, affectedTargets: [`path/${secret}`] }],
      });
      attachRunRiskMeta({
        risk: "high",
        level: 4,
        reasons: ["auth-security"],
        comboName: "worker",
        choice: "cmc/deepseek/deepseek-v4.1-flash",
        jevChoice: "kado/kado",
      });
      await new Promise((r) => setTimeout(r, 50));
    });

    await Promise.all(pendingSinkWrites);

    const savedRun = await getModelAgentRun(runId);
    expect(savedRun?.delegationStatus).toBe("flagged");
    expect(savedRun?.delegationSummary?.toolCallCount).toBe(3);
    expect(JSON.stringify(savedRun?.delegationSummary)).not.toContain(secret);
    expect(savedRun?.riskMeta?.risk).toBe("high");
    expect(savedRun?.riskMeta?.level).toBe(4);

    const linkedAlerts = await listDelegationAlerts({ modelAgentRunId: runId });
    expect(linkedAlerts).toHaveLength(1);
    expect(linkedAlerts[0].modelAgentRunId).toBe(runId);

    const { GET: getRunRoute } = await import("../../src/app/api/model-agents/runs/[id]/route.js");
    const routeRes = await getRunRoute(new Request("http://localhost/api/model-agents/runs/" + runId), {
      params: Promise.resolve({ id: runId }),
    });
    expect(routeRes.status).toBe(200);
    const routeJson = await routeRes.json();
    expect(routeJson.run?.id).toBe(runId);
    expect(routeJson.delegationAlerts).toHaveLength(1);

    installDelegationAlertSink(null);
  });
});
