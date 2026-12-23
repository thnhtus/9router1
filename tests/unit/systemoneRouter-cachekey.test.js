import { describe, it, expect } from "vitest";
import { cacheKey } from "../../src/sse/services/systemoneRouter.js";

const body = { messages: [{ role: "user", content: "hello world" }] };
const models = ["oc/jev-1"];

describe("cacheKey (skill profile / catalog version sensitivity)", () => {
  it("is stable for identical inputs", () => {
    expect(cacheKey(body, models, false)).toBe(cacheKey(body, models, false));
  });

  it("differs when skillProfileSlug differs", () => {
    expect(cacheKey(body, models, false, "default")).not.toBe(cacheKey(body, models, false, "frontend"));
  });

  it("differs when catalogVersion differs", () => {
    expect(cacheKey(body, models, true, "default", "v1")).not.toBe(cacheKey(body, models, true, "default", "v2"));
  });

  it("includes skillOn in the key", () => {
    expect(cacheKey(body, models, false, "default", "")).not.toBe(cacheKey(body, models, true, "default", ""));
  });
});
