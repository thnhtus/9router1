import { describe, expect, it } from "vitest";
import { isValidCron5, getNextCronRunAt, parseCron5 } from "../../src/lib/agentRunner/workflowScheduler.js";

describe("workflow schedule cron", () => {
  it("validates 5-field cron", () => {
    expect(isValidCron5("*/5 * * * *")).toBe(true);
    expect(isValidCron5("0 9 * * 1-5")).toBe(true);
    expect(isValidCron5("* * *")).toBe(false);
    expect(isValidCron5("nope")).toBe(false);
  });

  it("computes next run for every-5-min cron", () => {
    const from = new Date("2026-01-01T10:03:10.000Z");
    const next = getNextCronRunAt("*/5 * * * *", from);
    expect(next).toBeTruthy();
    const d = new Date(next);
    expect(d.getSeconds()).toBe(0);
    expect(d.getMinutes() % 5).toBe(0);
    expect(d.getTime()).toBeGreaterThan(from.getTime());
  });

  it("parses ranges/lists/steps", () => {
    const p = parseCron5("0,30 9-10 * * 1-5");
    expect(p.minute.has(0)).toBe(true);
    expect(p.minute.has(30)).toBe(true);
    expect(p.hour.has(9)).toBe(true);
    expect(p.hour.has(10)).toBe(true);
    expect(p.dayOfWeek.has(1)).toBe(true);
    expect(p.dayOfWeek.has(5)).toBe(true);
  });

  it("does not replay missed windows (next is after now)", () => {
    const from = new Date("2026-01-01T00:00:30.000Z");
    const next = new Date(getNextCronRunAt("0 * * * *", from));
    expect(next.getTime()).toBeGreaterThanOrEqual(new Date("2026-01-01T01:00:00.000Z").getTime());
  });
});
