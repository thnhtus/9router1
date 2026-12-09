import { spawn, execFileSync, execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  createAgentRun, getAgentRun, listAgentRuns, updateAgentRun, appendAgentLog, markInterruptedRuns,
} from "../db/repos/agentRunsRepo.js";
import { createIntervention } from "../db/repos/agentInterventionsRepo.js";
import { AGENT_RUNNERS, isSupportedAgent, getMaxPromptChars, getAgentCapabilities } from "./agents.js";
import { validateDelegationLevel, validateDelegationContract, compileDelegationPrompt } from "./contract.js";
import { redactDelegationText } from "./redact.js";
import { captureWorkspaceBaseline, computeWorkspaceDiff } from "./workspaceGuard.js";

const execFileAsync = promisify(execFile);

const DEFAULT_MAX_CONCURRENCY = 2;
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const KILL_GRACE_MS = 5000;
const FLUSH_INTERVAL_MS = 1000;
const MONITOR_INTERVAL_MS = 3000;
const RESUME_TIMEOUT_MS = 45000;
const LOOP_WARNING_THRESHOLD = 3;

const STATE_REPORT_PROMPT = [
  "Stop making further file changes right now. Do not run any file-modifying commands.",
  "Provide a concise structured state report:",
  "1. Every file you created, modified, or deleted so far.",
  "2. If you touched any file outside the original In-Scope list, explain why.",
  "3. The current state of any failing test or blocker without attempting another fix.",
].join("\n");

if (!global._agentRunnerState) {
  global._agentRunnerState = {
    running: new Map(),
    queue: [],
    activeMutatingWorkspaces: new Map(),
    bootRecovered: false,
  };
}
const state = global._agentRunnerState;
if (!state.activeMutatingWorkspaces) state.activeMutatingWorkspaces = new Map();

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

export function isGitWorkTree(cwd) {
  try {
    const out = execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd,
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.trim() === "true";
  } catch {
    return false;
  }
}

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

function buildChildEnv(extraEnv = null) {
  const keep = [
    "PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TMPDIR", "TERM",
    "XDG_CONFIG_HOME", "XDG_DATA_HOME",
    "NINEROUTER_URL", "NINEROUTER_KEY", "PI_CODING_AGENT_DIR", "PI_PROVIDER",
    "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY",
  ];
  const env = {};
  for (const k of keep) if (process.env[k]) env[k] = process.env[k];
  if (extraEnv && typeof extraEnv === "object") {
    for (const [k, v] of Object.entries(extraEnv)) {
      if (v != null && v !== "") env[k] = String(v);
    }
  }
  return env;
}

async function resolvePiEnvFallback() {
  const extra = {};
  if (!process.env.NINEROUTER_URL) {
    extra.NINEROUTER_URL = `http://127.0.0.1:${process.env.PORT || process.env.UPDATER_APP_PORT || 20127}/v1`;
  }
  if (!process.env.NINEROUTER_KEY) {
    try {
      const { getApiKeys } = await import("@/lib/localDb.js");
      const active = ((await getApiKeys()) || []).filter((k) => k?.isActive !== false);
      const key = (active.find((k) => !k?.access?.restricted) || active[0])?.key || null;
      if (key) extra.NINEROUTER_KEY = key;
    } catch {
      // ignore if localDb unavailable
    }
  }
  return extra;
}

/**
 * Parse a single line from Claude's `--output-format stream-json --verbose` stdout.
 * Extracts session_id, human-readable text, and tool error signals.
 */
export function parseClaudeStreamLine(line) {
  const trimmed = String(line || "").trim();
  if (!trimmed) return { sessionId: null, text: "", isToolError: false, errorSignature: null };
  let obj;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    const isErr = /\b(error|failed|exception)\b/i.test(trimmed);
    return { sessionId: null, text: `${trimmed}\n`, isToolError: isErr, errorSignature: isErr ? trimmed.slice(0, 120) : null };
  }

  const sessionId = typeof obj.session_id === "string" && obj.session_id.trim() ? obj.session_id.trim() : null;
  const parts = [];
  let isToolError = false;
  let errorSignature = null;

  if (typeof obj.result === "string" && obj.result.trim()) {
    parts.push(obj.result.trim());
  }
  const content = obj.message?.content ?? obj.content;
  if (Array.isArray(content)) {
    for (const block of content) {
      if (!block || typeof block !== "object") continue;
      if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
        parts.push(block.text.trim());
      } else if (block.type === "tool_use" && block.name) {
        parts.push(`[tool] ${block.name}`);
      } else if (block.type === "tool_result") {
        if (block.is_error) {
          isToolError = true;
          const errText = typeof block.content === "string"
            ? block.content.split("\n")[0]
            : JSON.stringify(block.content || "").slice(0, 120);
          errorSignature = `tool_result:${errText.slice(0, 120)}`;
          parts.push(`[tool_error] ${errText.slice(0, 200)}`);
        }
      }
    }
  } else if (typeof content === "string" && content.trim()) {
    parts.push(content.trim());
  }

  if (obj.is_error === true && !isToolError) {
    isToolError = true;
    errorSignature = `event_error:${String(obj.error || obj.result || "error").slice(0, 120)}`;
  }

  const text = parts.length ? `${parts.join("\n")}\n` : "";
  return { sessionId, text, isToolError, errorSignature };
}

function releaseWorkspaceLock(runId, cwd) {
  if (cwd && state.activeMutatingWorkspaces.get(cwd) === runId) {
    state.activeMutatingWorkspaces.delete(cwd);
  }
}

function drainQueue() {
  while (state.running.size < maxConcurrency() && state.queue.length > 0) {
    const job = state.queue.shift();
    if (job) spawnJob(job);
  }
}

function spawnJob({ runId, provider, prompt, cwd, delegationLevel = "full", workspaceBaseline = null, delegationContract = null, extraEnv = null }) {
  const config = AGENT_RUNNERS[provider];
  if (!config) {
    releaseWorkspaceLock(runId, cwd);
    updateAgentRun(runId, { status: "failed", error: `Unsupported agent: ${provider}`, endedAt: new Date().toISOString() }).catch(() => {});
    return;
  }

  const useStreamJson = provider === "claude";
  const args = config.buildArgs(prompt, { level: delegationLevel, streamJson: useStreamJson });
  let pendingLog = "";
  let stdoutLineBuf = "";
  let flushing = false;
  let timer = null;
  let flushTimer = null;
  let monitorTimer = null;
  let monitorStopped = false;
  let consecutiveErrors = 0;
  let lastErrorSig = null;
  let loopWarnedForSig = null;
  const reportedViolations = new Set();

  let resolveExit;
  const exitPromise = new Promise((r) => { resolveExit = r; });

  const flush = async () => {
    if (flushing || !pendingLog) return;
    flushing = true;
    const chunk = redactDelegationText(pendingLog);
    pendingLog = "";
    try {
      await appendAgentLog(runId, chunk);
    } catch {
      // ignore transient DB log error
    } finally {
      flushing = false;
    }
  };

  let child;
  try {
    child = spawn(config.bin, args, {
      shell: false,
      cwd,
      env: buildChildEnv(extraEnv),
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    releaseWorkspaceLock(runId, cwd);
    updateAgentRun(runId, {
      status: "failed",
      error: `spawn failed: ${err.message}`,
      endedAt: new Date().toISOString(),
    }).catch(() => {});
    setImmediate(drainQueue);
    return;
  }

  const entry = {
    child,
    provider,
    cwd,
    delegationLevel,
    workspaceBaseline,
    delegationContract,
    sessionRef: null,
    timer: null,
    flushTimer: null,
    flush,
    exitPromise,
    timedOut: false,
    stopped: false,
    softInterrupting: false,
  };
  state.running.set(runId, entry);

  flushTimer = setInterval(() => { flush(); }, FLUSH_INTERVAL_MS);
  entry.flushTimer = flushTimer;

  const scheduleMonitor = () => {
    if (monitorStopped || !workspaceBaseline || workspaceBaseline.vcs !== "git" || delegationLevel === "advise-only") return;
    monitorTimer = setTimeout(async () => {
      if (monitorStopped || entry.softInterrupting || entry.stopped) return;
      try {
        const diff = await computeWorkspaceDiff(cwd, workspaceBaseline, delegationContract, { includePatch: false });
        if (diff.available) {
          const compact = {
            capturedAt: diff.capturedAt,
            vcs: diff.vcs,
            counts: diff.counts,
            files: diff.files,
          };
          await updateAgentRun(runId, { diffSummary: compact }).catch(() => {});
          const violating = diff.files.filter((f) => !f.rolledBack && (f.scopeClass === "forbidden" || f.scopeClass === "out-of-scope"));
          const freshPaths = violating.map((f) => f.path).filter((p) => !reportedViolations.has(p));
          if (freshPaths.length > 0) {
            freshPaths.forEach((p) => reportedViolations.add(p));
            await createIntervention({
              runId,
              triggerType: "auto-violation",
              degraded: false,
              reason: `Touched out-of-scope/forbidden path(s): ${freshPaths.join(", ")}`,
              affectedPaths: freshPaths,
              sessionRef: entry.sessionRef,
            }).catch(() => {});
            if (delegationContract?.autoInterruptOnViolation && !entry.softInterrupting) {
              softInterruptAgentRun(runId, `Auto-interrupt: touched ${freshPaths.join(", ")}`).catch(() => {});
              return;
            }
          }
        }
      } catch {
        // non-blocking monitor
      }
      scheduleMonitor();
    }, MONITOR_INTERVAL_MS);
  };
  scheduleMonitor();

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

  const recordToolError = (sig) => {
    if (!sig) {
      consecutiveErrors = 0;
      lastErrorSig = null;
      return;
    }
    if (sig === lastErrorSig) {
      consecutiveErrors += 1;
    } else {
      lastErrorSig = sig;
      consecutiveErrors = 1;
    }
    if (consecutiveErrors >= LOOP_WARNING_THRESHOLD && loopWarnedForSig !== sig) {
      loopWarnedForSig = sig;
      createIntervention({
        runId,
        triggerType: "loop-warning",
        degraded: false,
        reason: `Repeated error (${consecutiveErrors}x): ${sig}`,
        affectedPaths: [],
        sessionRef: entry.sessionRef,
      }).catch(() => {});
    }
  };

  child.stdout?.on("data", (buf) => {
    const chunk = buf.toString("utf8");
    if (!useStreamJson) {
      pendingLog += chunk;
      return;
    }
    stdoutLineBuf += chunk;
    const lines = stdoutLineBuf.split("\n");
    stdoutLineBuf = lines.pop() || "";
    for (const line of lines) {
      const parsed = parseClaudeStreamLine(line);
      if (parsed.sessionId && parsed.sessionId !== entry.sessionRef) {
        entry.sessionRef = parsed.sessionId;
        updateAgentRun(runId, { sessionRef: parsed.sessionId }).catch(() => {});
      }
      if (parsed.text) pendingLog += parsed.text;
      recordToolError(parsed.isToolError ? parsed.errorSignature : null);
    }
  });

  child.stderr?.on("data", (buf) => { pendingLog += buf.toString("utf8"); });

  const finalize = async (patch) => {
    monitorStopped = true;
    clearTimeout(timer);
    clearTimeout(monitorTimer);
    clearInterval(flushTimer);
    state.running.delete(runId);
    releaseWorkspaceLock(runId, cwd);

    if (stdoutLineBuf.trim() && useStreamJson) {
      const parsed = parseClaudeStreamLine(stdoutLineBuf);
      if (parsed.sessionId && !entry.sessionRef) {
        entry.sessionRef = parsed.sessionId;
        patch.sessionRef = parsed.sessionId;
      }
      if (parsed.text) pendingLog += parsed.text;
    }

    while (flushing) await new Promise((r) => setTimeout(r, 20));
    if (pendingLog) {
      const rest = redactDelegationText(pendingLog);
      pendingLog = "";
      try { await appendAgentLog(runId, rest); } catch {}
    }
    if (workspaceBaseline && delegationLevel !== "advise-only") {
      try {
        const diffSummary = await computeWorkspaceDiff(cwd, workspaceBaseline, delegationContract, { includePatch: false });
        patch.diffSummary = diffSummary;
      } catch {}
    }
    if (!entry.softInterrupting) {
      try { await updateAgentRun(runId, patch); } catch {}
    }
    resolveExit();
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
    } else if (entry.softInterrupting) {
      status = "interrupted";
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
  const run = await getAgentRun(id);
  if (!run) return null;
  return { ...run, capabilities: getAgentCapabilities(run.provider) };
}

export async function startAgentRun({
  provider,
  prompt,
  cwd,
  delegationContract = null,
  delegationLevel = "full",
  parentRunId = null,
  allowConcurrent = false,
}) {
  await ensureBootRecovery();

  if (!isSupportedAgent(provider)) {
    throw new Error(`Provider "${provider}" is not in the spawn allowlist`);
  }

  const level = validateDelegationLevel(delegationLevel);
  const warnings = [];
  let validatedContract = null;
  let cleanPrompt = String(prompt || "").trim();

  if (delegationContract) {
    const res = validateDelegationContract(delegationContract, level);
    validatedContract = res.contract;
    warnings.push(...res.warnings);
    cleanPrompt = compileDelegationPrompt(validatedContract, level);
  }

  if (!cleanPrompt) throw new Error("Prompt is required");
  const maxChars = getMaxPromptChars();
  if (cleanPrompt.length > maxChars) {
    throw new Error(`Prompt too long (${cleanPrompt.length}/${maxChars} chars)`);
  }

  const safeCwd = resolveSafeCwd(cwd);
  if (!safeCwd) throw new Error("Invalid working directory (must exist inside home or tmpdir)");

  if (!isGitWorkTree(safeCwd)) {
    warnings.push("non_vcs_workspace");
  }

  if (validatedContract && level !== "advise-only" && state.activeMutatingWorkspaces.has(safeCwd) && !allowConcurrent) {
    const existingRunId = state.activeMutatingWorkspaces.get(safeCwd);
    const err = new Error(`Workspace already has an active mutating run (${existingRunId})`);
    err.status = 409;
    throw err;
  }

  const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  if (validatedContract && level !== "advise-only") {
    state.activeMutatingWorkspaces.set(safeCwd, runId);
  }

  let workspaceBaseline = null;
  try {
    workspaceBaseline = await captureWorkspaceBaseline(runId, safeCwd);
    if (workspaceBaseline?.vcs === "none" && !warnings.includes("non_vcs_workspace")) {
      warnings.push("non_vcs_workspace");
    }
  } catch {
    workspaceBaseline = { vcs: "none", headSha: null, capturedAt: new Date().toISOString(), baselineDir: null, preExistingDirty: {} };
  }

  const run = await createAgentRun({
    id: runId,
    provider,
    prompt: cleanPrompt,
    cwd: safeCwd,
    delegationContract: validatedContract,
    delegationLevel: level,
    workspaceBaseline,
    parentRunId: parentRunId || null,
  });

  const extraEnv = provider === "pi" ? await resolvePiEnvFallback() : null;
  const jobPayload = {
    runId,
    provider,
    prompt: cleanPrompt,
    cwd: safeCwd,
    delegationLevel: level,
    workspaceBaseline,
    delegationContract: validatedContract,
    extraEnv,
  };
  if (state.running.size < maxConcurrency()) {
    spawnJob(jobPayload);
  } else {
    state.queue.push(jobPayload);
  }

  const fullRun = (await getRun(runId)) || run;
  if (warnings.length) {
    Object.defineProperty(fullRun, "warnings", { value: warnings, enumerable: false, configurable: true });
  }
  return fullRun;
}

export async function softInterruptAgentRun(runId, reason = "Operator requested soft-interrupt") {
  await ensureBootRecovery();
  const existing = await getRun(runId);
  if (!existing) return null;

  const entry = state.running.get(runId);
  const qIdx = state.queue.findIndex((j) => j.runId === runId);
  if (qIdx !== -1) {
    const [job] = state.queue.splice(qIdx, 1);
    releaseWorkspaceLock(runId, job?.cwd);
    const updated = await updateAgentRun(runId, { status: "interrupted", endedAt: new Date().toISOString() });
    const intervention = await createIntervention({
      runId,
      triggerType: "operator-soft-interrupt",
      degraded: true,
      reason: `${reason} (run was still queued before execution)`,
      stateReport: "Run had not started executing; no workspace changes occurred.",
      affectedPaths: [],
    });
    return { run: { ...updated, capabilities: getAgentCapabilities(updated.provider) }, intervention, degraded: true, diffSummary: updated.diffSummary };
  }

  const caps = getAgentCapabilities(existing.provider);
  let sessionRef = entry?.sessionRef || existing.sessionRef || null;

  if (entry) {
    entry.softInterrupting = true;
    clearTimeout(entry.timer);
    await updateAgentRun(runId, { status: "soft_interrupting" }).catch(() => {});
    try { entry.child.kill("SIGTERM"); } catch {}
    const killTimer = setTimeout(() => {
      if (entry.child && !entry.child.killed) {
        try { entry.child.kill("SIGKILL"); } catch {}
      }
    }, KILL_GRACE_MS);
    await Promise.race([entry.exitPromise, new Promise((r) => setTimeout(r, KILL_GRACE_MS + 1000))]);
    clearTimeout(killTimer);
    sessionRef = entry.sessionRef || sessionRef;
  }

  const safeCwd = resolveSafeCwd(existing.cwd);
  let diffSummary = existing.diffSummary || null;
  if (safeCwd && existing.workspaceBaseline) {
    try {
      diffSummary = await computeWorkspaceDiff(safeCwd, existing.workspaceBaseline, existing.delegationContract, { includePatch: false });
    } catch {}
  }

  const affectedPaths = (diffSummary?.files || []).filter((f) => !f.rolledBack).map((f) => f.path);
  let degraded = false;
  let stateReport = "";
  let interventionReason = reason;

  if (caps.softInterrupt && caps.sessionResume && sessionRef && safeCwd) {
    const config = AGENT_RUNNERS[existing.provider];
    try {
      const resumeArgs = config.buildResumeArgs(sessionRef, STATE_REPORT_PROMPT);
      const { stdout } = await execFileAsync(config.bin, resumeArgs, {
        cwd: safeCwd,
        env: buildChildEnv(),
        encoding: "utf8",
        timeout: RESUME_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
      });
      stateReport = String(stdout || "").trim() || "No state report returned by agent.";
    } catch (err) {
      degraded = true;
      interventionReason = `${reason} (session resume failed: ${err.message})`;
      stateReport = `Workspace changes detected (${affectedPaths.length} file(s)): ${affectedPaths.join(", ") || "none"}.`;
    }
  } else {
    degraded = true;
    const capMsg = !caps.softInterrupt
      ? `Agent "${existing.provider}" does not support native soft-interrupt or session continuation`
      : "No session ID was captured before interruption";
    interventionReason = `${reason} — ${capMsg}`;
    stateReport = `Stopped safely. Real workspace changes (${affectedPaths.length} file(s)): ${affectedPaths.join(", ") || "none"}.`;
  }

  const updated = await updateAgentRun(runId, {
    status: "interrupted",
    endedAt: existing.endedAt || new Date().toISOString(),
    ...(diffSummary ? { diffSummary } : {}),
    ...(sessionRef ? { sessionRef } : {}),
  });

  const intervention = await createIntervention({
    runId,
    triggerType: "operator-soft-interrupt",
    degraded,
    reason: interventionReason,
    stateReport,
    affectedPaths,
    sessionRef,
  });

  return {
    run: { ...updated, capabilities: caps },
    intervention,
    degraded,
    diffSummary,
  };
}

export async function stopAgentRun(runId) {
  await ensureBootRecovery();
  const qIdx = state.queue.findIndex((j) => j.runId === runId);
  if (qIdx !== -1) {
    const [job] = state.queue.splice(qIdx, 1);
    releaseWorkspaceLock(runId, job?.cwd);
    return updateAgentRun(runId, { status: "stopped", endedAt: new Date().toISOString() });
  }

  const entry = state.running.get(runId);
  if (!entry) {
    const existing = await getAgentRun(runId);
    if (!existing) return null;
    releaseWorkspaceLock(runId, existing.cwd);
    if (existing.status === "queued" || existing.status === "running" || existing.status === "soft_interrupting") {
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

  return getRun(runId);
}

export function runnerStats() {
  return {
    running: state.running.size,
    queued: state.queue.length,
    maxConcurrency: maxConcurrency(),
    timeoutMs: timeoutMs(),
    maxPromptChars: getMaxPromptChars(),
  };
}
