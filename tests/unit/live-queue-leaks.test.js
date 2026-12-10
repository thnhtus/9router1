import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

describe("Live Queue leak fixes", () => {
  let tmpData;
  let prevDataDir;

  beforeEach(() => {
    prevDataDir = process.env.DATA_DIR;
    tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "9r-live-queue-"));
    process.env.DATA_DIR = tmpData;
  });

  afterEach(async () => {
    vi.useRealTimers();
    try {
      const { closeDb } = await import("../../src/lib/db/driver.js");
      if (typeof closeDb === "function") await closeDb();
    } catch {}
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    fs.rmSync(tmpData, { recursive: true, force: true });
  });

  it("listActiveModelAgentRuns keeps fresh active chat runs and excludes stale ones (>15m)", async () => {
    const { getAdapter } = await import("../../src/lib/db/driver.js");
    const {
      createModelAgentRun,
      createChatModelAgentRun,
      listActiveModelAgentRuns,
    } = await import("../../src/lib/db/repos/modelAgentRunsRepo.js");

    await createChatModelAgentRun({
      id: "mrun-chat-fresh",
      model: "auto",
      prompt: "hello",
      endpoint: "/v1/chat/completions",
    });
    await createChatModelAgentRun({
      id: "mrun-chat-stale",
      model: "free-tier-rouding",
      prompt: "old",
      endpoint: "/v1/chat/completions",
    });
    const db = await getAdapter();
    const staleIso = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    db.run(`UPDATE modelAgentRuns SET createdAt = ? WHERE id = ?`, [staleIso, "mrun-chat-stale"]);

    await createModelAgentRun({
      id: "mrun-agent-1",
      model: "worker",
      prompt: "do task",
    });

    const active = await listActiveModelAgentRuns();
    expect(active.map((r) => r.id).sort()).toEqual(["mrun-agent-1", "mrun-chat-fresh"]);
  });

  it("runInChatTrace finalizes early 4xx/5xx and thrown errors immediately", async () => {
    const { getModelAgentRun } = await import("../../src/lib/db/repos/modelAgentRunsRepo.js");
    const { beginChatAutoTrack, runInChatTrace } = await import("../../src/lib/modelAgent/requestTrace.js");

    const traceErr = await beginChatAutoTrack({
      model: "free-tier-rouding",
      prompt: "test 400",
      endpoint: "/v1/chat/completions",
    });
    const res = await runInChatTrace(traceErr, async () => new Response("bad", { status: 429 }));
    expect(res.status).toBe(429);

    // Allow fire-and-forget DB updateMicrotask to flush
    await new Promise((r) => setTimeout(r, 20));
    const run1 = await getModelAgentRun(traceErr.runId);
    expect(run1?.status).toBe("failed");
    expect(run1?.error).toContain("HTTP 429");

    const traceThrow = await beginChatAutoTrack({
      model: "free-tier-rouding",
      prompt: "test throw",
      endpoint: "/v1/chat/completions",
    });
    await expect(
      runInChatTrace(traceThrow, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    await new Promise((r) => setTimeout(r, 20));
    const run2 = await getModelAgentRun(traceThrow.runId);
    expect(run2?.status).toBe("failed");
    expect(run2?.error).toContain("boom");
  });

  it("trackPendingRequest keeps sweep timer armed when leaked count remains > 0", async () => {
    vi.useFakeTimers();
    const { trackPendingRequest, getActiveRequests } = await import("../../src/lib/db/repos/usageRepo.js");

    // Simulate 2 started requests where 1 leaks and 1 finishes normally
    trackPendingRequest("gpt-4", "openai", "conn-1", true);
    trackPendingRequest("gpt-4", "openai", "conn-1", true);
    trackPendingRequest("gpt-4", "openai", "conn-1", false);

    let active = await getActiveRequests();
    expect(active.activeRequests).toHaveLength(1);
    expect(active.activeRequests[0].count).toBe(1);

    // After 60s PENDING_TIMEOUT_MS, the leaked count must be swept to 0
    await vi.advanceTimersByTimeAsync(60 * 1000 + 100);
    active = await getActiveRequests();
    expect(active.activeRequests).toEqual([]);
  });

  it("triggerChatMessageWorkflows skips x-9r-workflow-select requests to prevent recursion", async () => {
    const { triggerChatMessageWorkflows } = await import("../../src/sse/services/chatWorkflow.js");
    const fire = vi.fn().mockResolvedValue([]);
    const res = triggerChatMessageWorkflows(
      {
        request: new Request("http://localhost/api/v1/chat/completions", {
          headers: { "x-9r-workflow-select": "1" },
        }),
        body: { messages: [{ role: "user", content: "Catalog: ..." }] },
        modelStr: "free-tier-rouding",
        sessionId: "s1",
        isSkillPickRequest: false,
      },
      fire,
    );
    expect(res).toBeNull();
    expect(fire).not.toHaveBeenCalled();
  });
});
