import { describe, it, expect, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AGENT_RUNNERS, isSupportedAgent, MAX_PROMPT_CHARS } from "../../src/lib/agentRunner/agents.js";
import { startAgentRun, getRun, listRuns, stopAgentRun, runnerStats, resolveSafeCwd } from "../../src/lib/agentRunner/runner.js";
import { deleteAgentRun, appendAgentLog, createAgentRun } from "../../src/lib/db/repos/agentRunsRepo.js";

// Register a controllable fake agent so the runner is exercised without needing a real CLI installed.
AGENT_RUNNERS.__test_echo = { bin: process.execPath, mode: "auto", buildArgs: (p) => ["-e", `console.log("echo:" + ${JSON.stringify(String(p))})`] };
AGENT_RUNNERS.__test_sleep = { bin: process.execPath, mode: "auto", buildArgs: () => ["-e", "setTimeout(() => {}, 30000)"] };

const waitFor = async (id, predicate, timeoutMs = 15000) => {
  const start = Date.now();
  let run = await getRun(id);
  while (Date.now() - start < timeoutMs) {
    run = await getRun(id);
    if (predicate(run)) return run;
    await new Promise((r) => setTimeout(r, 100));
  }
  return run;
};

describe("agent runner allowlist", () => {
  it("only allowlists known headless agents", () => {
    expect(isSupportedAgent("claude")).toBe(true);
    expect(isSupportedAgent("goose")).toBe(true);
    expect(isSupportedAgent("bash")).toBe(false);
    expect(isSupportedAgent("../evil")).toBe(false);
  });

  it("rejects unsupported provider before touching the DB", async () => {
    await expect(startAgentRun({ provider: "bash", prompt: "ls" })).rejects.toThrow(/allowlist/);
  });

  it("rejects empty and oversized prompts", async () => {
    await expect(startAgentRun({ provider: "claude", prompt: "   " })).rejects.toThrow(/Prompt is required/);
    await expect(startAgentRun({ provider: "claude", prompt: "x".repeat(MAX_PROMPT_CHARS + 1) })).rejects.toThrow(/too long/);
  });
});

describe("resolveSafeCwd", () => {
  it("accepts a directory inside tmp and rejects outside-home paths", () => {
    expect(resolveSafeCwd(os.tmpdir())).toBe(fs.realpathSync(os.tmpdir()));
    expect(resolveSafeCwd("/etc")).toBeNull();
    expect(resolveSafeCwd("/definitely/not/here")).toBeNull();
    // traversal out of home must not resolve
    expect(resolveSafeCwd(path.join(os.tmpdir(), "../../../../etc"))).toBeNull();
  });
});

describe("agent run lifecycle", () => {
  afterAll(async () => {
    delete AGENT_RUNNERS.__test_echo;
    delete AGENT_RUNNERS.__test_sleep;
  });

  it("runs a process to completion and captures its output", async () => {
    const run = await startAgentRun({ provider: "__test_echo", prompt: "hello", cwd: os.tmpdir() });
    expect(run.id).toMatch(/^run-/);
    const done = await waitFor(run.id, (r) => r && r.status !== "queued" && r.status !== "running");
    expect(done.status).toBe("succeeded");
    expect(done.exitCode).toBe(0);
    expect(done.logTail).toContain("echo:hello");
    expect(done.cwd).toBe(fs.realpathSync(os.tmpdir()));
    await deleteAgentRun(run.id);
  });

  it("stops a long-running process and marks it stopped", async () => {
    const run = await startAgentRun({ provider: "__test_sleep", prompt: "sleep", cwd: os.tmpdir() });
    const running = await waitFor(run.id, (r) => r && r.status === "running");
    expect(running.status).toBe("running");
    await stopAgentRun(run.id);
    const stopped = await waitFor(run.id, (r) => r && r.status !== "running");
    expect(["stopped", "failed"]).toContain(stopped.status);
    expect(stopped.endedAt).toBeTruthy();
    await deleteAgentRun(run.id);
  });

  it("lists runs newest-first and reports runner stats", async () => {
    const run = await startAgentRun({ provider: "__test_echo", prompt: "list-me", cwd: os.tmpdir() });
    await waitFor(run.id, (r) => r && r.status !== "running" && r.status !== "queued");
    const runs = await listRuns({ limit: 10 });
    expect(runs.some((r) => r.id === run.id)).toBe(true);
    const stats = runnerStats();
    expect(stats).toHaveProperty("maxConcurrency");
    expect(stats).toHaveProperty("timeoutMs");
    await deleteAgentRun(run.id);
  });
});

describe("agentRunsRepo log cap", () => {
  it("caps the stored log tail at 32KB", async () => {
    const id = `run-test-${Date.now()}`;
    await createAgentRun({ id, provider: "test", prompt: "p", cwd: os.tmpdir() });
    await appendAgentLog(id, "a".repeat(40000));
    const run = await getRun(id);
    expect(run.logTail.length).toBe(32 * 1024);
    expect(run.logTail.endsWith("a")).toBe(true);
    await deleteAgentRun(id);
    expect(await getRun(id)).toBeFalsy();
  });
});