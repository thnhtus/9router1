// Wall classification matrix (spec 033 US3 / contracts/wall-classification.md).
import { describe, it, expect } from "vitest";
import { classifyWall, parseWall, WALL_KIND } from "../../open-sse/services/quota/wall.js";
import { wallReading } from "../../open-sse/services/quota/fallback.js";

describe("classifyWall — non-quota model/config errors are not walls", () => {
  it.each([
    ["[404]: Your account 3001310846 has not activated the model glm-5-4-261123. Please activate the model service in the Ark Console.", 404],
    ["[404]: The requested model does not exist.", 404],
    ["[400]: The requested model is not supported.", 400],
    ["[400]: Unknown model: mimo-v2.5. This model is not in our catalog.", 400],
    ["The 'gpt-6-astra' model is not supported when using Codex with a ChatGPT account.", 400],
    ["[410]: Model 'minimax-m2.7' has been retired by the upstream provider and is no longer available.", 410],
    ["This model is temporarily unavailable. Please try again shortly or switch", 400],
    ["Crouton Alpha is no longer available. Run /model and pick another model to keep going.", 403],
  ])("classifyWall returns null for %s", (text, code) => {
    expect(classifyWall(text, code)).toBeNull();
    expect(parseWall({ lastError: text, errorCode: code })).toBeNull();
  });

  it("unrecognised block text does not default to a throttling wall", () => {
    expect(classifyWall("[500]: something went wrong on upstream", 500)).toBeNull();
    expect(classifyWall("[403]: permission denied on resource project", 403)).toBeNull();
    expect(parseWall({ lastError: "[500]: something went wrong on upstream", errorCode: 500 })).toBeNull();
  });
});

describe("classifyWall — quota/credit/plan/rate-limit messages still yield walls", () => {
  it("classifies an insufficient-credits 402 as payment", () => {
    expect(classifyWall("[402]: Insufficient credits. Please top up your balance.", 402)).toBe(WALL_KIND.PAYMENT);
  });

  it("classifies MODEL_NOT_IN_PLAN 403 as a quota wall, not auth", () => {
    const text = "[403]: MODEL_NOT_IN_PLAN: Claude Sonnet 5 available in Pro and above plans or extra on demand usage";
    expect(classifyWall(text, 403)).toBe(WALL_KIND.PAYMENT);
    expect(parseWall({ lastError: text, errorCode: 403 }).kind).toBe(WALL_KIND.PAYMENT);
  });

  it("classifies insufficient user quota 403 as allowance (not auth)", () => {
    const text = "[403]: Insufficient user quota, remaining: $0.000000 (request id: x)";
    const kind = classifyWall(text, 403);
    expect(kind).not.toBe(WALL_KIND.AUTH);
    expect([WALL_KIND.ALLOWANCE, WALL_KIND.PAYMENT]).toContain(kind);
    expect(wallReading(parseWall({ lastError: text, errorCode: 403 }))).not.toBeNull();
  });

  it("classifies billing-required 403 as payment", () => {
    const text = "[403]: This API method requires billing to be enabled. Please enable billing on project #123.";
    expect(classifyWall(text, 403)).toBe(WALL_KIND.PAYMENT);
  });

  it("classifies usage-limit 429 as allowance", () => {
    expect(classifyWall("[429]: The usage limit has been reached", 429)).toBe(WALL_KIND.ALLOWANCE);
  });

  it("classifies plain rate-limit 429 as throttle", () => {
    expect(classifyWall("[429]: Too many requests, please slow down.", 429)).toBe(WALL_KIND.THROTTLE);
  });

  it("parses a numeric allowance and its UTC reset window", () => {
    const before = Date.now();
    const text = "[429]: You have reached the daily limit of 60 free-model requests for your account (it resets at 00:00 UTC). Retry after 55322 seconds, or add credits to use this model.";
    const wall = parseWall({ lastError: text, errorCode: 402 });
    expect(wall.kind).toBe(WALL_KIND.ALLOWANCE);
    expect(wall.limit).toBe(60);
    expect(wall.unit).toBe("requests");
    expect(wall.window).toBe("day");
    expect(wall.resetAtMs).toBeGreaterThan(before - 1000);
  });

  it("keeps authentication rejections non-quota", () => {
    expect(classifyWall("[401]: Invalid API key", 401)).toBe(WALL_KIND.AUTH);
    expect(classifyWall("[403]: session rejected; cookies are no longer valid", 403)).toBe(WALL_KIND.AUTH);
    expect(wallReading(parseWall({ lastError: "[401]: Invalid API key", errorCode: 401 }))).toBeNull();
  });
});
