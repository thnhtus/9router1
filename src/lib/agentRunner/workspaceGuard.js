import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { DATA_DIR } from "../dataDir.js";
import { classifyPath, hasTraversalSegment, normalizeRelPath } from "./scopeMatcher.js";
import { redactDelegationText } from "./redact.js";

const execFileAsync = promisify(execFile);

const DIRTY_SNAPSHOT_CAP = 512 * 1024;
const PATCH_CAP = 32 * 1024;
const GIT_TIMEOUT_MS = 8000;

function defaultBaselinesRoot() {
  return path.join(DATA_DIR, "delegation-baselines");
}

async function runGit(cwd, args) {
  return execFileAsync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 4 * 1024 * 1024,
  });
}

function sha256File(absPath) {
  const buf = fs.readFileSync(absPath);
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function resolveInsideCwd(safeCwd, relPath) {
  const norm = normalizeRelPath(relPath);
  if (!norm || hasTraversalSegment(norm)) return null;
  const realRoot = fs.realpathSync(safeCwd);
  const abs = path.resolve(realRoot, norm);
  if (abs !== realRoot && !abs.startsWith(realRoot + path.sep)) return null;
  if (fs.existsSync(abs)) {
    const realTarget = fs.realpathSync(abs);
    if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) return null;
  } else {
    const parent = path.dirname(abs);
    if (fs.existsSync(parent)) {
      const realParent = fs.realpathSync(parent);
      if (realParent !== realRoot && !realParent.startsWith(realRoot + path.sep)) return null;
    }
  }
  return { abs, norm };
}

function parsePorcelainZ(raw) {
  if (!raw) return [];
  const tokens = raw.split("\0");
  const entries = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!tok) continue;
    const xy = tok.slice(0, 2);
    const filePath = tok.slice(3);
    if ((xy[0] === "R" || xy[0] === "C") && i + 1 < tokens.length) {
      i += 1; // skip original path
    }
    entries.push({ xy, path: normalizeRelPath(filePath) });
  }
  return entries;
}

function mapChangeType(xy) {
  if (xy === "??" || xy.includes("A")) return "added";
  if (xy.includes("D")) return "deleted";
  if (xy.includes("R")) return "renamed";
  return "modified";
}

export async function captureWorkspaceBaseline(runId, safeCwd, baselinesRoot = defaultBaselinesRoot()) {
  const capturedAt = new Date().toISOString();
  try {
    const { stdout } = await runGit(safeCwd, ["rev-parse", "--is-inside-work-tree"]);
    if (stdout.trim() !== "true") {
      return { vcs: "none", headSha: null, capturedAt, baselineDir: null, preExistingDirty: {} };
    }
  } catch {
    return { vcs: "none", headSha: null, capturedAt, baselineDir: null, preExistingDirty: {} };
  }

  let headSha = null;
  try {
    const { stdout } = await runGit(safeCwd, ["rev-parse", "HEAD"]);
    headSha = stdout.trim() || null;
  } catch {
    headSha = null;
  }

  let statusRaw = "";
  try {
    const { stdout } = await runGit(safeCwd, ["status", "--porcelain=v1", "-uall", "-z"]);
    statusRaw = stdout;
  } catch {
    statusRaw = "";
  }

  const entries = parsePorcelainZ(statusRaw);
  const preExistingDirty = {};
  let baselineDir = null;

  if (entries.length > 0) {
    baselineDir = path.join(baselinesRoot, String(runId));
    fs.mkdirSync(baselineDir, { recursive: true, mode: 0o700 });
    let seq = 0;
    for (const entry of entries) {
      const resolved = resolveInsideCwd(safeCwd, entry.path);
      if (!resolved) continue;
      if (!fs.existsSync(resolved.abs)) {
        preExistingDirty[resolved.norm] = { status: entry.xy, sha256: null, snapshotFile: null };
        continue;
      }
      const stat = fs.statSync(resolved.abs);
      if (!stat.isFile()) continue;
      const hash = sha256File(resolved.abs);
      let snapshotFile = null;
      if (stat.size <= DIRTY_SNAPSHOT_CAP) {
        seq += 1;
        snapshotFile = `${String(seq).padStart(4, "0")}.bin`;
        const dest = path.join(/*turbopackIgnore: true*/ baselineDir, snapshotFile);
        fs.copyFileSync(resolved.abs, dest);
        try { fs.chmodSync(dest, 0o600); } catch {}
      }
      preExistingDirty[resolved.norm] = { status: entry.xy, sha256: hash, snapshotFile };
    }
  }

  return { vcs: "git", headSha, capturedAt, baselineDir, preExistingDirty };
}

async function buildFilePatch(safeCwd, relPath, changeType, headSha) {
  let raw = "";
  try {
    if (changeType === "added") {
      const resolved = resolveInsideCwd(safeCwd, relPath);
      if (resolved && fs.existsSync(resolved.abs)) {
        const content = fs.readFileSync(resolved.abs, "utf8");
        const lines = content.split("\n").slice(0, 200).map((l) => `+${l}`).join("\n");
        raw = `--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1 @@\n${lines}`;
      }
    } else if (headSha) {
      const { stdout } = await runGit(safeCwd, ["diff", headSha, "--", relPath]);
      raw = stdout || "";
    } else {
      const { stdout } = await runGit(safeCwd, ["diff", "--", relPath]);
      raw = stdout || "";
    }
  } catch {
    raw = "";
  }
  const redacted = redactDelegationText(raw);
  if (redacted.length > PATCH_CAP) {
    return `${redacted.slice(0, PATCH_CAP)}\n... [truncated at ${PATCH_CAP} bytes]`;
  }
  return redacted;
}

export async function computeWorkspaceDiff(
  safeCwd,
  baseline,
  contract = null,
  { includePatch = false, previousRolledBack = [] } = {},
) {
  const capturedAt = new Date().toISOString();
  if (!baseline || baseline.vcs !== "git") {
    return {
      vcs: "none",
      available: false,
      reason: "Workspace is not a git repository",
      capturedAt,
      counts: { inScope: 0, outOfScope: 0, forbidden: 0 },
      files: [],
    };
  }

  const rolledSet = new Set(Array.isArray(previousRolledBack) ? previousRolledBack : []);
  let statusRaw = "";
  try {
    const { stdout } = await runGit(safeCwd, ["status", "--porcelain=v1", "-uall", "-z"]);
    statusRaw = stdout;
  } catch (err) {
    return {
      vcs: "git",
      available: false,
      reason: `Failed to inspect git status: ${err.message}`,
      capturedAt,
      counts: { inScope: 0, outOfScope: 0, forbidden: 0 },
      files: [],
    };
  }

  const entries = parsePorcelainZ(statusRaw);
  const seen = new Set();
  const files = [];
  const scopeCfg = contract ? { inScope: contract.inScope || [], outOfScope: contract.outOfScope || [] } : {};

  for (const entry of entries) {
    const resolved = resolveInsideCwd(safeCwd, entry.path);
    if (!resolved || seen.has(resolved.norm)) continue;
    seen.add(resolved.norm);

    const pre = baseline.preExistingDirty?.[resolved.norm] || null;
    const exists = fs.existsSync(resolved.abs);
    const currentHash = exists && fs.statSync(resolved.abs).isFile() ? sha256File(resolved.abs) : null;

    // Exclude unchanged pre-existing dirty/untracked files from agent attribution
    if (pre && pre.sha256 === currentHash && !rolledSet.has(resolved.norm)) {
      continue;
    }

    const changeType = mapChangeType(entry.xy);
    const scopeClass = classifyPath(resolved.norm, scopeCfg);
    const item = {
      path: resolved.norm,
      changeType,
      scopeClass,
      preExistingDirty: Boolean(pre),
      rolledBack: rolledSet.has(resolved.norm),
    };
    if (includePatch) {
      item.patch = await buildFilePatch(safeCwd, resolved.norm, changeType, baseline.headSha);
    }
    files.push(item);
  }

  // Keep already-rolled-back files visible in summary so UI shows audit state
  for (const rbPath of rolledSet) {
    if (!seen.has(rbPath)) {
      files.push({
        path: rbPath,
        changeType: "reverted",
        scopeClass: classifyPath(rbPath, scopeCfg),
        preExistingDirty: Boolean(baseline.preExistingDirty?.[rbPath]),
        rolledBack: true,
        ...(includePatch ? { patch: "" } : {}),
      });
    }
  }

  const counts = {
    inScope: files.filter((f) => !f.rolledBack && f.scopeClass === "in-scope").length,
    outOfScope: files.filter((f) => !f.rolledBack && f.scopeClass === "out-of-scope").length,
    forbidden: files.filter((f) => !f.rolledBack && f.scopeClass === "forbidden").length,
  };

  return { vcs: "git", available: true, capturedAt, counts, files };
}

export async function rollbackWorkspacePaths(safeCwd, baseline, diffSummary, paths, contract = null) {
  if (!baseline || baseline.vcs !== "git") {
    throw new Error("Rollback is unavailable: workspace is not a git repository");
  }
  if (!Array.isArray(paths) || paths.length === 0) {
    throw new Error("paths array is required");
  }

  const knownFiles = new Map((diffSummary?.files || []).map((f) => [f.path, f]));
  const previousRolled = new Set(
    (diffSummary?.files || []).filter((f) => f.rolledBack).map((f) => f.path),
  );
  const restored = [];
  const skipped = [];

  for (const rawPath of paths) {
    const resolved = resolveInsideCwd(safeCwd, rawPath);
    if (!resolved) {
      throw new Error(`Invalid or unsafe path: "${rawPath}"`);
    }
    const entry = knownFiles.get(resolved.norm);
    if (!entry) {
      skipped.push({ path: resolved.norm, reason: "not_in_run_diff" });
      continue;
    }

    const pre = baseline.preExistingDirty?.[resolved.norm] || null;
    if (pre && pre.snapshotFile && baseline.baselineDir) {
      const snapPath = path.join(baseline.baselineDir, pre.snapshotFile);
      if (fs.existsSync(snapPath)) {
        fs.mkdirSync(path.dirname(resolved.abs), { recursive: true });
        fs.copyFileSync(snapPath, resolved.abs);
        restored.push(resolved.norm);
        previousRolled.add(resolved.norm);
        continue;
      }
    }

    if (entry.changeType === "added" && !pre) {
      if (fs.existsSync(resolved.abs)) {
        fs.unlinkSync(resolved.abs);
      }
      restored.push(resolved.norm);
      previousRolled.add(resolved.norm);
      continue;
    }

    // Tracked file clean at baseline -> restore from HEAD
    await runGit(safeCwd, ["checkout", "HEAD", "--", resolved.norm]);
    restored.push(resolved.norm);
    previousRolled.add(resolved.norm);
  }

  const nextSummary = await computeWorkspaceDiff(safeCwd, baseline, contract, {
    includePatch: false,
    previousRolledBack: [...previousRolled],
  });

  return { restored, skipped, diffSummary: nextSummary };
}

export function cleanupWorkspaceBaseline(baseline, baselinesRoot = defaultBaselinesRoot()) {
  if (!baseline?.baselineDir) return;
  try {
    const rootResolved = path.resolve(/*turbopackIgnore: true*/ baselinesRoot);
    const targetResolved = path.resolve(baseline.baselineDir);
    if (targetResolved.startsWith(rootResolved + path.sep) && fs.existsSync(targetResolved)) {
      fs.rmSync(targetResolved, { recursive: true, force: true });
    }
  } catch {
    // ignore cleanup errors
  }
}
