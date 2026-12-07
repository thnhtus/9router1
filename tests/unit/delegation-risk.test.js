import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { assessDelegationRisk } from "../../open-sse/services/delegationRisk.js";

describe("Delegation Risk-Aware Triage (US5)", () => {
  it("has zero imports from src/ (Constitution Principle I)", () => {
    const src = fs.readFileSync(path.resolve("..", "open-sse/services/delegationRisk.js"), "utf8");
    expect(src).not.toMatch(/from\s+["'](@\/|\.\.\/src\/)/);
  });

  it("classifies auth, payment, and irreversible migration tasks as high risk with floor >= L3", () => {
    const auth = assessDelegationRisk("Update JWT authentication middleware and session cookie signing");
    expect(auth.risk).toBe("high");
    expect(auth.minLevel).toBeGreaterThanOrEqual(3);
    expect(auth.reasons).toContain("auth-security");

    const payment = assessDelegationRisk("Fix Stripe checkout billing webhook and refund ledger");
    expect(payment.risk).toBe("high");
    expect(payment.minLevel).toBe(4);
    expect(payment.reasons).toContain("payment-billing");

    const migration = assessDelegationRisk("Run production database migration and DROP COLUMN legacy_id");
    expect(migration.risk).toBe("high");
    expect(migration.minLevel).toBe(4);
    expect(migration.reasons).toContain("irreversible-migration");
  });

  it("keeps routine tasks low risk and fails open on malformed inputs", () => {
    const routine = assessDelegationRisk("Format the README table and fix typo");
    expect(routine.risk).toBe("low");
    expect(routine.minLevel).toBe(1);

    expect(assessDelegationRisk(null)).toEqual({ risk: "low", minLevel: 1, reasons: [] });
    expect(assessDelegationRisk(12345)).toEqual({ risk: "low", minLevel: 1, reasons: [] });
  });
});
