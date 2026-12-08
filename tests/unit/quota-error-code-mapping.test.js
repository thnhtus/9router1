/**
 * Error-code mapping (specs/006-quota-tracker-expansion, task T019).
 *
 * Covers all five mapErrorCode classes with the real provider message strings
 * produced by handlers in open-sse/services/usage/*.js, and asserts the whole
 * handler message corpus only ever yields the fixed vocabulary or null.
 */
import { describe, it, expect } from "vitest";
import { mapErrorCode, ERROR_CODE } from "../../open-sse/services/quota/normalize.js";

const ALLOWED = new Set(Object.values(ERROR_CODE));

// Real strings grepped from open-sse/services/usage/*.js
const REAL_MESSAGES = [
  "Antigravity quota API authentication expired. Chat may still work.",
  "Claude connected. Usage details require admin access.",
  "CodeBuddy CN credential invalid or expired.",
  "Command Code API key not available. Add a key to view usage.",
  "Command Code authentication failed. Check the API key.",
  "Cursor access token not available. Reconnect Cursor to view quota.",
  "Cursor authentication failed. Reconnect the Cursor provider.",
  "Cursor usage endpoint is not configured.",
  "DeepSeek API key not available. Add a key to view usage.",
  "DeepSeek authentication failed. Check the API key.",
  "DeepSeek balance response was not JSON.",
  "Gemini CLI access token not available.",
  "GLM API key invalid or expired.",
  "GLM API key not available.",
  "Grok CLI authentication expired. Please re-authorize.",
  "Groq API key not available. Add a key to view usage.",
  "Groq authentication failed. Check the API key.",
  "Groq connected. No rate-limit data reported for this key yet.",
  "iFlow connected. Usage tracked per request.",
  "Kimi access token or API key not available.",
  "Kimi Coding connected. Usage tracked per request.",
  "MiniMax API key invalid or inactive. Use an active Token/Coding Plan key.",
  "MiniMax API key not available.",
  "Ollama Cloud API key not available.",
  "OpenRouter API key not available. Add a key to view usage.",
  "OpenRouter authentication failed. Check the API key.",
  "Qoder usage unavailable: no access token",
  "Usage API not implemented for foo",
  "Vercel AI Gateway API key not available.",
  "Vercel AI Gateway API key invalid or expired.",
  "fetch failed",
];

describe("mapErrorCode — five classes with real handler messages", () => {
  it("[auth] expired / re-authorize / authentication failed", () => {
    expect(mapErrorCode("Cursor authentication failed. Reconnect the Cursor provider.")).toBe(ERROR_CODE.AUTH);
    expect(mapErrorCode("Grok CLI authentication expired. Please re-authorize.")).toBe(ERROR_CODE.AUTH);
    expect(mapErrorCode("CodeBuddy CN credential invalid or expired.")).toBe(ERROR_CODE.AUTH);
    expect(mapErrorCode("MiniMax API key invalid or inactive. Use an active Token/Coding Plan key.")).toBe(ERROR_CODE.AUTH);
  });

  it("[missing_credentials] key not available / no access token", () => {
    expect(mapErrorCode("Groq API key not available. Add a key to view usage.")).toBe(ERROR_CODE.MISSING_CREDENTIALS);
    expect(mapErrorCode("DeepSeek API key not available. Add a key to view usage.")).toBe(ERROR_CODE.MISSING_CREDENTIALS);
    expect(mapErrorCode("Cursor access token not available. Reconnect Cursor to view quota.")).toBe(ERROR_CODE.AUTH);
    expect(mapErrorCode("Qoder usage unavailable: no access token")).toBe(ERROR_CODE.MISSING_CREDENTIALS);
  });

  it("[rate_limit] rate-limit message", () => {
    expect(mapErrorCode("429 Too Many Requests")).toBe(ERROR_CODE.RATE_LIMIT);
  });

  it("[network] fetch failed / timeout", () => {
    expect(mapErrorCode("fetch failed")).toBe(ERROR_CODE.NETWORK);
    expect(mapErrorCode("request timeout")).toBe(ERROR_CODE.NETWORK);
    expect(mapErrorCode("ECONNRESET")).toBe(ERROR_CODE.NETWORK);
  });

  it("[unsupported] not implemented / no endpoint", () => {
    expect(mapErrorCode("Usage API not implemented for foo")).toBe(ERROR_CODE.UNSUPPORTED);
    expect(mapErrorCode("Cursor usage endpoint is not configured.")).toBe(ERROR_CODE.UNSUPPORTED);
  });

  it("informational messages map to null, not a fabricated code", () => {
    expect(mapErrorCode("iFlow connected. Usage tracked per request.")).toBeNull();
    expect(mapErrorCode("Kimi Coding connected. Usage tracked per request.")).toBeNull();
    expect(mapErrorCode("MiniMax connected. No quota data was returned.")).toBeNull();
  });
});

describe("mapErrorCode — vocabulary closure over the real corpus", () => {
  it("never returns a value outside ERROR_CODE or null", () => {
    for (const message of REAL_MESSAGES) {
      const code = mapErrorCode(message);
      if (code !== null) expect(ALLOWED.has(code)).toBe(true);
    }
  });

  it("non-string / empty inputs return null", () => {
    for (const input of [null, undefined, "", "   ", 0, {}, []]) {
      expect(mapErrorCode(input)).toBeNull();
    }
  });
});
