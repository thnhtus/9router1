import { describe, it, expect } from "vitest";
import { usageDedupeKey, toSnakeRow } from "../../src/lib/db/storage/mapping.js";
import { aggregateEntryToDay } from "../../src/lib/db/repos/usageRepo.js";

describe("US2 usage accounting helpers", () => {
  it("dedupe key is deterministic and field-sensitive", () => {
    const e = { timestamp: "2026-12-29T00:00:00.000Z", provider: "p", model: "m", connectionId: "c", apiKey: "k" };
    expect(usageDedupeKey(e, 10, 20)).toBe(usageDedupeKey(e, 10, 20));
    expect(usageDedupeKey(e, 10, 20)).not.toBe(usageDedupeKey(e, 11, 20));
  });
  it("aggregates daily delta shape", () => {
    const day = aggregateEntryToDay({}, { provider: "p", model: "m", combo: "auto", connectionId: "c1", endpoint: "chat", tokens: { prompt_tokens: 3, completion_tokens: 4 }, cost: 0.5 });
    expect(day.requests).toBe(1);
    expect(day.promptTokens).toBe(3);
    expect(day.byProvider.p.requests).toBe(1);
    expect(day.byEndpoint["chat|m|p"].cost).toBe(0.5);
  });
  it("maps usage row to canonical snake columns", () => {
    expect(toSnakeRow({ dedupeKey: "x", promptTokens: 1 })).toEqual({ dedupe_key: "x", prompt_tokens: 1 });
  });
});
