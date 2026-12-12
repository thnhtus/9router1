import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

describe("Bounded Delegation DB Migration & Secret Redaction E2E (T038)", () => {
  let tmpData;
  let prevDataDir;

  beforeEach(() => {
    prevDataDir = process.env.DATA_DIR;
    tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "9r-e2e-db-"));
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

  it("migrates schema to v12, persists delegation entities, and redacts secrets", async () => {
    const { getAdapter } = await import("../../src/lib/db/driver.js");
    const { createAgentRun, getAgentRun, deleteAgentRun } = await import("../../src/lib/db/repos/agentRunsRepo.js");
    const { createIntervention, listInterventions, deleteInterventionsForRun } = await import("../../src/lib/db/repos/agentInterventionsRepo.js");
    const { createDelegationAlert, listDelegationAlerts, acknowledgeDelegationAlert } = await import("../../src/lib/db/repos/delegationAlertsRepo.js");
    const { createMcpProfile, getMcpProfileById } = await import("../../src/lib/db/repos/mcpProfilesRepo.js");
    const { getSettings } = await import("../../src/lib/db/repos/settingsRepo.js");
    const { validateDelegationContract } = await import("../../src/lib/agentRunner/contract.js");

    const db = await getAdapter();
    const { SCHEMA_VERSION } = await import("../../src/lib/db/schema.js");
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(13);
    const tables = db.all("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name);
    expect(tables).toContain("agentRunInterventions");
    expect(tables).toContain("delegationAlerts");

    const secret = "sk-audit1234567890abcdef1234";
    const { contract } = validateDelegationContract(
      { goal: `Fix bug with ${secret}`, inScope: ["src/a.js"], outOfScope: ["src/auth/**"] },
      "partial",
    );

    await createAgentRun({
      id: "run-e2e-1",
      provider: "claude",
      prompt: "compiled",
      cwd: os.tmpdir(),
      delegationContract: contract,
      delegationLevel: "partial",
      sessionRef: "sess-e2e",
    });
    const run = await getAgentRun("run-e2e-1");
    expect(run?.delegationLevel).toBe("partial");
    expect(run?.delegationContract?.goal).not.toContain(secret);

    await createIntervention({
      runId: "run-e2e-1",
      triggerType: "operator-soft-interrupt",
      stateReport: `Token ${secret} touched`,
      affectedPaths: ["src/a.js"],
      sessionRef: "sess-e2e",
    });
    const ints = await listInterventions("run-e2e-1");
    expect(ints).toHaveLength(1);
    expect(ints[0].stateReport).not.toContain(secret);

    const alert = await createDelegationAlert({
      sessionKey: "rig:r1",
      alertType: "error-loop",
      signature: "bash:err",
      summary: `Failed with ${secret}`,
      affectedTargets: [`path/${secret}`],
    });
    const alerts = await listDelegationAlerts({});
    expect(alerts.some((a) => a.id === alert.id)).toBe(true);
    expect(alerts.find((a) => a.id === alert.id).summary).not.toContain(secret);
    const acked = await acknowledgeDelegationAlert(alert.id, true);
    expect(acked?.acknowledged).toBe(true);

    const prof = await createMcpProfile({
      slug: `bounded-e2e-${Date.now()}`,
      name: "Bounded E2E",
      scopePolicy: { enabled: true, mode: "bounded", deniedPathPatterns: ["src/auth/**"] },
    });
    const fetchedProf = await getMcpProfileById(prof.id);
    expect(fetchedProf?.scopePolicy?.enabled).toBe(true);
    expect(fetchedProf?.scopePolicy?.mode).toBe("bounded");

    const settings = await getSettings();
    expect(settings.delegationMonitor?.loopThreshold).toBe(3);

    const { GET: getOverview } = await import("../../src/app/api/delegation/overview/route.js");
    const ovRes = await getOverview();
    expect(ovRes.status).toBe(200);
    const ov = await ovRes.json();
    expect(ov.runs?.totalRuns).toBeGreaterThanOrEqual(1);
    expect(ov.alerts?.byType).toBeTruthy();
    expect(ov.guardrails?.mcpPolicies?.protectedCount).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(ov.highRiskTriage)).toBe(true);
    expect(typeof ov.scans?.stats?.totalScans).toBe("number");
    expect(Array.isArray(ov.scans?.items)).toBe(true);

    await deleteInterventionsForRun("run-e2e-1");
    await deleteAgentRun("run-e2e-1");
  });
});
