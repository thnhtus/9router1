import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  detectDelegationRedFlags,
  emitDelegationRedFlags,
  installDelegationAlertSink,
  getDelegationAlertSink,
  clearDelegationDedupCache,
  getDelegationScanHistory,
  clearDelegationScanHistory,
  recordAndEmitDelegationRedFlags,
} from "../../open-sse/services/delegationDetector.js";

describe("Passive Delegation Red-Flag Detector (US4)", () => {
  beforeEach(() => {
    clearDelegationDedupCache();
    clearDelegationScanHistory();
    installDelegationAlertSink(null);
  });

  it("has zero imports from src/ (Constitution Principle I)", () => {
    const src = fs.readFileSync(path.resolve("..", "open-sse/services/delegationDetector.js"), "utf8");
    expect(src).not.toMatch(/from\s+["'](@\/|\.\.\/src\/)/);
  });

  it("detects 3 consecutive matching tool errors in Claude format", () => {
    const body = {
      messages: [
        { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "bash", input: { target: "tests/a.test.js" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", is_error: true, content: "FAIL tests/a.test.js" }] },
        { role: "assistant", content: [{ type: "tool_use", id: "t2", name: "bash", input: { target: "tests/a.test.js" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t2", is_error: true, content: "FAIL tests/a.test.js" }] },
        { role: "assistant", content: [{ type: "tool_use", id: "t3", name: "bash", input: { target: "tests/a.test.js" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t3", is_error: true, content: "FAIL tests/a.test.js" }] },
      ],
    };
    const alerts = detectDelegationRedFlags(body, { loopThreshold: 3 });
    expect(alerts).toHaveLength(1);
    expect(alerts[0].alertType).toBe("error-loop");
    expect(alerts[0].consecutiveCount).toBe(3);
    expect(alerts[0].toolName).toBe("bash");
  });

  it("detects 3 consecutive matching tool errors in OpenAI and Responses formats", () => {
    const openaiBody = {
      messages: [
        { role: "assistant", tool_calls: [{ id: "c1", type: "function", function: { name: "edit_file", arguments: "{\"path\":\"a.js\"}" } }] },
        { role: "tool", tool_call_id: "c1", content: "Error: file locked" },
        { role: "assistant", tool_calls: [{ id: "c2", type: "function", function: { name: "edit_file", arguments: "{\"path\":\"a.js\"}" } }] },
        { role: "tool", tool_call_id: "c2", content: "Error: file locked" },
        { role: "assistant", tool_calls: [{ id: "c3", type: "function", function: { name: "edit_file", arguments: "{\"path\":\"a.js\"}" } }] },
        { role: "tool", tool_call_id: "c3", content: "Error: file locked" },
      ],
    };
    expect(detectDelegationRedFlags(openaiBody)[0]?.alertType).toBe("error-loop");

    const responsesBody = {
      input: [
        { type: "function_call", call_id: "r1", name: "run_cmd", arguments: "{\"target\":\"db\"}" },
        { type: "function_call_output", call_id: "r1", output: "Error: connection refused" },
        { type: "function_call", call_id: "r2", name: "run_cmd", arguments: "{\"target\":\"db\"}" },
        { type: "function_call_output", call_id: "r2", output: "Error: connection refused" },
        { type: "function_call", call_id: "r3", name: "run_cmd", arguments: "{\"target\":\"db\"}" },
        { type: "function_call_output", call_id: "r3", output: "Error: connection refused" },
      ],
    };
    expect(detectDelegationRedFlags(responsesBody)[0]?.alertType).toBe("error-loop");
  });

  it("detects scope-drift on sensitive paths and distinct file count thresholds", () => {
    const sensitiveBody = {
      messages: [
        { role: "assistant", content: [{ type: "tool_use", id: "1", name: "edit_file", input: { file_path: "src/auth/jwt.js" } }] },
      ],
    };
    const alerts = detectDelegationRedFlags(sensitiveBody);
    expect(alerts[0]?.alertType).toBe("scope-drift");
    expect(alerts[0]?.severity).toBe("high");
    expect(alerts[0]?.affectedTargets).toContain("src/auth/jwt.js");
  });

  it("deduplicates repeated alerts within TTL and fails open on malformed payloads", () => {
    const received = [];
    installDelegationAlertSink((rec) => received.push(rec));

    const body = {
      messages: [
        { role: "assistant", content: [{ type: "tool_use", id: "1", name: "edit_file", input: { file_path: "src/auth/a.js" } }] },
      ],
    };
    emitDelegationRedFlags({ rig: "r1", seat: "s1" }, body);
    emitDelegationRedFlags({ rig: "r1", seat: "s1" }, body);
    expect(received).toHaveLength(1);

    expect(detectDelegationRedFlags(null)).toEqual([]);
    expect(detectDelegationRedFlags({ messages: "corrupted" })).toEqual([]);
    expect(emitDelegationRedFlags({}, { input: [null, 123, { type: "function_call", arguments: "{bad json" }] })).toEqual([]);
  });

  it("shares alert sink and dedup cache across bundles via globalThis", () => {
    const received = [];
    const sink = (rec) => received.push(rec);

    installDelegationAlertSink(sink);
    expect(globalThis.__9routerDelegationAlertSink).toBe(sink);
    expect(getDelegationAlertSink()).toBe(sink);

    // Simulate separate bundle registering directly on globalThis
    const externalSink = (rec) => received.push({ ...rec, via: "external" });
    globalThis.__9routerDelegationAlertSink = externalSink;
    expect(getDelegationAlertSink()).toBe(externalSink);

    const body = {
      messages: [
        { role: "assistant", content: [{ type: "tool_use", id: "1", name: "edit_file", input: { file_path: "src/auth/login.js" } }] },
      ],
    };
    const emitted1 = emitDelegationRedFlags({ rig: "r-global", seat: "s-global" }, body);
    const emitted2 = emitDelegationRedFlags({ rig: "r-global", seat: "s-global" }, body);

    expect(emitted1).toHaveLength(1);
    expect(emitted2).toHaveLength(0);
    expect(received).toHaveLength(1);
    expect(received[0].via).toBe("external");
    expect(globalThis.__9routerDelegationDedupCache).toBeInstanceOf(Map);
    expect(globalThis.__9routerDelegationDedupCache.size).toBe(1);

    installDelegationAlertSink(null);
    expect(globalThis.__9routerDelegationAlertSink).toBeNull();
    expect(getDelegationAlertSink()).toBeNull();
  });

  it("records clean and flagged proxy scan history in globalThis with a 100-item ring cap", () => {
    const cleanBody = {
      messages: [
        { role: "user", content: "Inspect README" },
        { role: "assistant", content: [{ type: "tool_use", id: "r1", name: "read", input: { file_path: "README.md" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "r1", is_error: false, content: "# 9Router\nOK" }] },
      ],
    };
    const flaggedBody = {
      messages: [
        { role: "assistant", tool_calls: [{ id: "e1", type: "function", function: { name: "bash", arguments: "{\"target\":\"app.test.js\"}" } }] },
        { role: "tool", tool_call_id: "e1", content: "Error: boom" },
        { role: "assistant", tool_calls: [{ id: "e2", type: "function", function: { name: "bash", arguments: "{\"target\":\"app.test.js\"}" } }] },
        { role: "tool", tool_call_id: "e2", content: "Error: boom" },
        { role: "assistant", tool_calls: [{ id: "e3", type: "function", function: { name: "bash", arguments: "{\"target\":\"app.test.js\"}" } }] },
        { role: "tool", tool_call_id: "e3", content: "Error: boom" },
      ],
    };

    emitDelegationRedFlags({ model: "anthropic/claude-sonnet" }, cleanBody);
    emitDelegationRedFlags({ rig: "r2", seat: "s2", model: "worker" }, flaggedBody, { loopThreshold: 3 });

    const hist = getDelegationScanHistory(10);
    expect(globalThis.__9routerDelegationScanState).toBeTruthy();
    expect(hist.stats.totalScans).toBe(2);
    expect(hist.stats.cleanScans).toBe(1);
    expect(hist.stats.flaggedScans).toBe(1);
    expect(hist.stats.toolScans).toBe(2);
    expect(hist.items).toHaveLength(2);

    // Most recent first
    expect(hist.items[0].status).toBe("flagged");
    expect(hist.items[0].maxErrorStreak).toBe(3);
    expect(hist.items[0].toolsUsed[0]).toEqual({ name: "bash", count: 3 });
    expect(hist.items[0].recentTrace).toHaveLength(3);
    expect(hist.items[1].status).toBe("clean");
    expect(hist.items[1].recentTrace[0].snippet).toBe("# 9Router");

    for (let i = 0; i < 105; i += 1) {
      emitDelegationRedFlags({ model: `m-${i}` }, { messages: [{ role: "user", content: `hi ${i}` }] });
    }
    const capped = getDelegationScanHistory(200);
    expect(capped.items).toHaveLength(100);
    expect(capped.stats.totalScans).toBe(107);
  });

  it("returns emitted and scanEntry with modelAgentRunId from recordAndEmitDelegationRedFlags", () => {
    const received = [];
    installDelegationAlertSink((rec) => received.push(rec));
    const body = {
      messages: [
        { role: "assistant", content: [{ type: "tool_use", id: "1", name: "edit_file", input: { file_path: "src/auth/jwt.js" } }] },
      ],
    };
    const { emitted, scanEntry } = recordAndEmitDelegationRedFlags(
      { model: "worker", modelAgentRunId: "mrun-123" },
      body,
    );
    expect(emitted).toHaveLength(1);
    expect(emitted[0].modelAgentRunId).toBe("mrun-123");
    expect(scanEntry?.modelAgentRunId).toBe("mrun-123");
    expect(received[0].modelAgentRunId).toBe("mrun-123");
  });
});
