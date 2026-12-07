import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  captureWorkspaceBaseline,
  computeWorkspaceDiff,
  rollbackWorkspacePaths,
  cleanupWorkspaceBaseline,
} from "../../src/lib/agentRunner/workspaceGuard.js";

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

describe("Workspace Guard & Selective Rollback (US2)", () => {
  let tmpRepo;
  let baselinesRoot;

  beforeEach(() => {
    tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "9r-wg-repo-"));
    baselinesRoot = fs.mkdtempSync(path.join(os.tmpdir(), "9r-wg-base-"));
    git(tmpRepo, ["init"]);
    git(tmpRepo, ["config", "user.email", "test@9router.local"]);
    git(tmpRepo, ["config", "user.name", "Test"]);
    fs.mkdirSync(path.join(tmpRepo, "src/auth"), { recursive: true });
    fs.writeFileSync(path.join(tmpRepo, "src/allowed.js"), "export const a = 1;\n");
    fs.writeFileSync(path.join(tmpRepo, "src/auth/jwt.js"), "export const secret = 'orig';\n");
    fs.writeFileSync(path.join(tmpRepo, "src/preexisting.js"), "export const p = 1;\n");
    git(tmpRepo, ["add", "."]);
    git(tmpRepo, ["commit", "-m", "init"]);

    // Pre-existing uncommitted operator edit
    fs.writeFileSync(path.join(tmpRepo, "src/preexisting.js"), "export const p = 2; // operator wip\n");
  });

  afterEach(() => {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
    fs.rmSync(baselinesRoot, { recursive: true, force: true });
  });

  it("attributes only post-baseline changes, classifies scopes, and selectively rolls back", async () => {
    const baseline = await captureWorkspaceBaseline("run-test-1", tmpRepo, baselinesRoot);
    expect(baseline.vcs).toBe("git");
    expect(baseline.preExistingDirty["src/preexisting.js"]).toBeTruthy();

    // Simulate agent edits: 1 in-scope, 1 forbidden, 1 untracked out-of-scope, plus untouched preexisting.js
    fs.writeFileSync(path.join(tmpRepo, "src/allowed.js"), "export const a = 42;\n");
    fs.writeFileSync(path.join(tmpRepo, "src/auth/jwt.js"), "export const secret = 'sk-leak1234567890abcdef1234';\n");
    fs.writeFileSync(path.join(tmpRepo, "notes.txt"), "extra file\n");

    const contract = { inScope: ["src/allowed.js"], outOfScope: ["src/auth/**"] };
    const diff = await computeWorkspaceDiff(tmpRepo, baseline, contract, { includePatch: true });

    expect(diff.available).toBe(true);
    expect(diff.files.find((f) => f.path === "src/preexisting.js")).toBeUndefined();
    expect(diff.counts).toEqual({ inScope: 1, outOfScope: 1, forbidden: 1 });

    const forbidden = diff.files.find((f) => f.path === "src/auth/jwt.js");
    expect(forbidden.scopeClass).toBe("forbidden");
    expect(forbidden.patch).toContain("[REDACTED]");
    expect(forbidden.patch).not.toContain("sk-leak1234567890abcdef1234");

    // Selective rollback of forbidden + untracked out-of-scope file
    const rb = await rollbackWorkspacePaths(tmpRepo, baseline, diff, ["src/auth/jwt.js", "notes.txt"], contract);
    expect(rb.restored).toEqual(["src/auth/jwt.js", "notes.txt"]);
    expect(fs.readFileSync(path.join(tmpRepo, "src/auth/jwt.js"), "utf8")).toBe("export const secret = 'orig';\n");
    expect(fs.existsSync(path.join(tmpRepo, "notes.txt"))).toBe(false);

    // Safe in-scope edit and pre-existing operator edit remain intact
    expect(fs.readFileSync(path.join(tmpRepo, "src/allowed.js"), "utf8")).toBe("export const a = 42;\n");
    expect(fs.readFileSync(path.join(tmpRepo, "src/preexisting.js"), "utf8")).toBe("export const p = 2; // operator wip\n");

    cleanupWorkspaceBaseline(baseline, baselinesRoot);
    expect(fs.existsSync(baseline.baselineDir)).toBe(false);
  });

  it("restores pre-existing dirty snapshot if agent modifies a previously dirty file and operator rolls it back", async () => {
    const baseline = await captureWorkspaceBaseline("run-test-2", tmpRepo, baselinesRoot);
    fs.writeFileSync(path.join(tmpRepo, "src/preexisting.js"), "export const p = 999; // agent clobbered\n");

    const diff = await computeWorkspaceDiff(tmpRepo, baseline, { inScope: [], outOfScope: [] });
    expect(diff.files.some((f) => f.path === "src/preexisting.js")).toBe(true);

    await rollbackWorkspacePaths(tmpRepo, baseline, diff, ["src/preexisting.js"]);
    expect(fs.readFileSync(path.join(tmpRepo, "src/preexisting.js"), "utf8")).toBe("export const p = 2; // operator wip\n");
  });

  it("degrades gracefully for non-git directories", async () => {
    const plainDir = fs.mkdtempSync(path.join(os.tmpdir(), "9r-wg-nogit-"));
    try {
      const baseline = await captureWorkspaceBaseline("run-nogit", plainDir, baselinesRoot);
      expect(baseline.vcs).toBe("none");
      const diff = await computeWorkspaceDiff(plainDir, baseline, null);
      expect(diff.available).toBe(false);
    } finally {
      fs.rmSync(plainDir, { recursive: true, force: true });
    }
  });
});
