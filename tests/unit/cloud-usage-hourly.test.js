import { describe, it, expect } from "vitest";
import {
  toBucketHour,
  recordUsageHourly,
  getUsageHourly,
  cleanupUsageHourly,
} from "../../cloud/src/services/usage.js";

function createUsageMockD1({ fail = false } = {}) {
  const rows = new Map();
  return {
    rows,
    DB: {
      prepare(sql) {
        let bound = [];
        const stmt = {
          bind(...params) {
            bound = params;
            return stmt;
          },
          async run() {
            if (fail) throw new Error("D1 quota exceeded");
            if (/INSERT INTO usage_hourly/i.test(sql)) {
              const [machineId, bucketHour, provider, model, errInc, pTok, cTok, updatedAt] = bound;
              const key = `${machineId}|${bucketHour}|${provider}|${model}`;
              const prev = rows.get(key) || {
                machineId,
                bucketHour,
                provider,
                model,
                requests: 0,
                errors: 0,
                promptTokens: 0,
                completionTokens: 0,
                updatedAt,
              };
              prev.requests += 1;
              prev.errors += errInc;
              prev.promptTokens += pTok;
              prev.completionTokens += cTok;
              prev.updatedAt = updatedAt;
              rows.set(key, prev);
              return { meta: { changes: 1 } };
            }
            if (/DELETE FROM usage_hourly WHERE bucketHour < \?/i.test(sql)) {
              const cutoff = bound[0];
              let changes = 0;
              for (const [k, r] of rows) {
                if (r.bucketHour < cutoff) {
                  rows.delete(k);
                  changes++;
                }
              }
              return { meta: { changes } };
            }
            return { meta: { changes: 0 } };
          },
          async all() {
            if (fail) throw new Error("D1 read failed");
            const machineId = bound[0];
            const results = [...rows.values()]
              .filter((r) => r.machineId === machineId)
              .sort((a, b) => b.bucketHour.localeCompare(a.bucketHour));
            return { results };
          },
        };
        return stmt;
      },
    },
  };
}

describe("cloud/src/services/usage.js", () => {
  it("aggregates multiple requests into a single hourly bucket", async () => {
    const env = createUsageMockD1();
    const ts = "2026-12-30T08:15:30Z";
    expect(toBucketHour(ts)).toBe("2026-12-30T08:00:00Z");

    await recordUsageHourly(env, {
      machineId: "m1",
      provider: "openai",
      model: "gpt-4o",
      promptTokens: 100,
      completionTokens: 50,
      timestamp: ts,
    });
    await recordUsageHourly(env, {
      machineId: "m1",
      provider: "openai",
      model: "gpt-4o",
      isError: true,
      promptTokens: 20,
      completionTokens: 0,
      timestamp: "2026-12-30T08:55:00Z",
    });

    expect(env.rows.size).toBe(1);
    const list = await getUsageHourly(env, "m1");
    expect(list[0]).toMatchObject({
      bucketHour: "2026-12-30T08:00:00Z",
      requests: 2,
      errors: 1,
      promptTokens: 120,
      completionTokens: 50,
    });
  });

  it("is fail-open when D1 throws an error", async () => {
    const env = createUsageMockD1({ fail: true });
    const res = await recordUsageHourly(env, {
      machineId: "m1",
      provider: "openai",
      model: "gpt-4o",
    });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/D1 quota exceeded/);
  });

  it("prunes expired usage buckets by retentionDays", async () => {
    const env = createUsageMockD1();
    const oldTs = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();
    const freshTs = new Date().toISOString();

    await recordUsageHourly(env, { machineId: "m1", provider: "openai", model: "a", timestamp: oldTs });
    await recordUsageHourly(env, { machineId: "m1", provider: "openai", model: "b", timestamp: freshTs });

    const deleted = await cleanupUsageHourly(env, 30);
    expect(deleted).toBe(1);
    expect(env.rows.size).toBe(1);
  });
});
