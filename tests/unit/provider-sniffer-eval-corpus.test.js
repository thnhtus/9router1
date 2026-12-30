import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const EVAL_SCRIPT = path.join(REPO_ROOT, "scripts", "provider-sniffer-eval.mjs");
const BASELINE_PATH = path.join(REPO_ROOT, "specs", "051-sniffer-evidence-accuracy", "baseline.json");

describe("provider-sniffer offline eval corpus thresholds", () => {
  it("meets accuracy, zero false-free, table retention, and decisive coverage thresholds", () => {
    const stdout = execFileSync(process.execPath, [EVAL_SCRIPT, "--offline"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    const report = JSON.parse(stdout);
    const m = report.metrics;
    const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8")).metrics;

    expect(report.mode).toBe("current");
    expect(m.falseFree).toBe(0);
    expect(m.accuracy).toBeGreaterThanOrEqual(0.9);
    expect(m.tableRetention).toBe(1);
    expect(m.decisiveCoverage).toBeGreaterThanOrEqual(0.9);
    expect(m.falseCardRate).toBeLessThanOrEqual(baseline.falseCardRate * 0.7);
  });
});
