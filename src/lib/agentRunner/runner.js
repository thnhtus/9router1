import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createAgentRun, getAgentRun, listAgentRuns, updateAgentRun, appendAgentLog, markInterruptedRuns,
} from "../db/repos/agentRunsRepo.js";
import { AGENT_RUNNERS, isSupportedAgent, MAX_PROMPT_CHARS } from "./agents.js";

const DEFAULT_MAX_CONCURRENCY = 2;
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const KILL_GRACE_MS = 5000;
const FLUSH_INTERVAL_MS = 1000;

if (!global._agentRunnerState) {
  global._agentRunnerState = {
    running: new Map(), // runId -> { child, timer, flushTimer, flush, timedOut, stopped }
    queue: [], // Array<{ runId, provider, prompt, cwd }>
    bootRecovered: false,
  };
}
const state = global._agentRunnerState;

function maxConcurrency() {
  const n = Number(process.env.CLI_AGENT_MAX_CONCURRENCY);
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), 8) : DEFAULT_MAX_CONCURRENCY;
}

function timeoutMs() {
  const n = Number(process.env.CLI_AGENT_TIMEOUT_MS);
  return Number.isFinite(n) && n >= 5000 ? n : DEFAULT_TIMEOUT_MS;
}

async function ensureBootRecovery() {
  if (state.bootRecovered) return;
  state.bootRecovered = true;
  await markInterruptedRuns();
}

// Resolve cwd inside allowed roots (homedir or tmpdir) — no arbitrary path traversal.
export function resolveSafeCwd(cwd) {
  if (!cwd) return process.cwd();
  const target = path.resolve(String(cwd));
  let real;
  try {
    real = fs.realpathSync(target);
  } catch {
    return null;
  }
  const stat = fs.statSync(real, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) return null;

  const roots = [os.homedir(), os.tmpdir()].map((r) => {
    try { return fs.realpathSync(r); } catch { return path.resolve(r); }
  });
  const ok = roots.some((root) => real === root || real.startsWith(root + path.sep));
  return ok ? real : null;
}

// Scrub env so child agents only get PATH/HOME/LANG/... plus their own stored CLI auth.
function buildChildEnv() {
  const keep = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TMPDIR", "TERM", "XDG_CONFIG_HOME", "XDG_DATA_HOME"];
  const env = {};
  for (const k of keep) if (process.env[k]) env[k] = process.env[k];
  return env;
}

function drainQueue() {
  while (state.running.size < maxConcurrency() && state.queue.length > 0) {
    const job = state.queue.shift();
    if (job) spawnJob(job);
  }
}

function spawnJob({ runId, provider, prompt, cwd }) {
  const config = AGENT_RUNNERS[provider];
  if (!config) {
    updateAgentRun(runId, { status: "failed", error: `Unsupported agent: ${provider}`, endedAt: new Date().toISOString() }).catch(() => {});
    return;
  }

  const args = config.buildArgs(prompt);
  let pendingLog = "";
  let flushing = false;
  let timer = null;
  let flushTimer = null;

  const flush = async () => {
    if (flushing || !pendingLog) return;
    flushing = true;
    const chunk = pendingLog;
    pendingLog = "";
    try {
      await appendAgentLog(runId, chunk);
    } catch {
      // DB transient error on log append must not kill the run
    } finally {
      flushing = false;
    }
  };

  let child;
  try {
    child = spawn(config.bin, args, {
      shell: false,
      cwd,
      env: buildChildEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    updateAgentRun(runId, {
      status: "failed",
      error: `spawn failed: ${err.message}`,
      endedAt: new Date().toISOString(),
    }).catch(() => {});
    setImmediate(drainQueue);
    return;
  }

  const entry = { child, timer: null, flushTimer: null, flush, timedOut: false, stopped: false };
  state.running.set(runId, entry);

  flushTimer = setInterval(() => { flush(); }, FLUSH_INTERVAL_MS);
  entry.flushTimer = flushTimer;

  timer = setTimeout(() => {
    entry.timedOut = true;
    pendingLog += `\n[runner] Timeout after ${Math.round(timeoutMs() / 1000)}s — sending SIGTERM\n`;
    try { child.kill("SIGTERM"); } catch {}
    setTimeout(() => {
      if (!child.killed) {
        try { child.kill("SIGKILL"); } catch {}
      }
    }, KILL_GRACE_MS);
  }, timeoutMs());
  entry.timer = timer;

  updateAgentRun(runId, {
    status: "running",
    pid: child.pid || null,
    startedAt: new Date().toISOString(),
  }).catch(() => {});

  child.stdout?.on("data", (buf) => { pendingLog += buf.toString("utf8"); });
  child.stderr?.on("data", (buf) => { pendingLog += buf.toString("utf8"); });

  const finalize = async (patch) => {
    clearTimeout(timer);
    clearInterval(flushTimer);
    state.running.delete(runId);
    // Drain buffered output before marking terminal so the log tail is complete.
    while (flushing) await new Promise((r) => setTimeout(r, 20));
    if (pendingLog) {
      const rest = pendingLog;
      pendingLog = "";
      try { await appendAgentLog(runId, rest); } catch {}
    }
    try { await updateAgentRun(runId, patch); } catch {}
    setImmediate(drainQueue);
  };

  child.on("error", (err) => {
    const msg = err.code === "ENOENT"
      ? `Binary "${config.bin}" not found in PATH`
      : `spawn error: ${err.message}`;
    finalize({ status: "failed", error: msg, endedAt: new Date().toISOString() });
  });

  child.on("close", (code, signal) => {
    let status = code === 0 ? "succeeded" : "failed";
    let error = null;
    if (entry.timedOut) {
      status = "timeout";
      error = `Timed out after ${Math.round(timeoutMs() / 1000)}s`;
    } else if (entry.stopped) {
      status = "stopped";
    } else if (signal) {
      status = "stopped";
      error = `Killed by signal ${signal}`;
    } else if (code !== 0) {
      error = `Exited with code ${code}`;
    }
    finalize({
      status,
      exitCode: typeof code === "number" ? code : null,
      error,
      endedAt: new Date().toISOString(),
    });
  });
}

export async function listRuns({ limit } = {}) {
  await ensureBootRecovery();
  return listAgentRuns({ limit });
}

export async function getRun(id) {
  await ensureBootRecovery();
  return getAgentRun(id);
}

export async function startAgentRun({ provider, prompt, cwd }) {
  await ensureBootRecovery();

  if (!isSupportedAgent(provider)) {
    throw new Error(`Provider "${provider}" is not in the spawn allowlist`);
  }
  const cleanPrompt = String(prompt || "").trim();
  if (!cleanPrompt) throw new Error("Prompt is required");
  if (cleanPrompt.length > MAX_PROMPT_CHARS) {
    throw new Error(`Prompt too long (${cleanPrompt.length}/${MAX_PROMPT_CHARS} chars)`);
  }
  const safeCwd = resolveSafeCwd(cwd);
  if (!safeCwd) throw new Error("Invalid working directory (must exist inside home or tmpdir)");

  const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const run = await createAgentRun({ id: runId, provider, prompt: cleanPrompt, cwd: safeCwd });

  if (state.running.size < maxConcurrency()) {
    spawnJob({ runId, provider, prompt: cleanPrompt, cwd: safeCwd });
  } else {
    state.queue.push({ runId, provider, prompt: cleanPrompt, cwd: safeCwd });
  }

  return (await getAgentRun(runId)) || run;
}

export async function stopAgentRun(runId) {
  await ensureBootRecovery();
  const qIdx = state.queue.findIndex((j) => j.runId === runId);
  if (qIdx !== -1) {
    state.queue.splice(qIdx, 1);
    return updateAgentRun(runId, { status: "stopped", endedAt: new Date().toISOString() });
  }

  const entry = state.running.get(runId);
  if (!entry) {
    const existing = await getAgentRun(runId);
    if (!existing) return null;
    if (existing.status === "queued" || existing.status === "running") {
      return updateAgentRun(runId, { status: "stopped", endedAt: new Date().toISOString() });
    }
    return existing;
  }

  entry.stopped = true;
  clearTimeout(entry.timer);
  try { entry.child.kill("SIGTERM"); } catch {}
  setTimeout(() => {
    if (entry.child && !entry.child.killed) {
      try { entry.child.kill("SIGKILL"); } catch {}
    }
  }, KILL_GRACE_MS);

  return getAgentRun(runId);
}

export function runnerStats() {
  return {
    running: state.running.size,
    queued: state.queue.length,
    maxConcurrency: maxConcurrency(),
    timeoutMs: timeoutMs(),
  };
}