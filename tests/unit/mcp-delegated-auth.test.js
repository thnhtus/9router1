import { describe, it, expect } from "vitest";
import {
  DELEGATED_AUTH_REQUEST_HEADER,
  applyDelegatedCredential,
  credentialCacheKey,
  delegatedRedactionValues,
  normalizeDelegatedAuth,
  readDelegatedCredential,
} from "@/lib/mcp/delegatedAuth.js";
import { normalizeServerOptions } from "@/lib/db/repos/mcpServersRepo.js";
import { redactToolResult } from "@/lib/mcp/secretStore.js";

const server = (options = {}) => ({
  id: "srv-1",
  name: "teams",
  transport: "http",
  options,
  secrets: { env: {}, headers: { "X-Static": "static-value" } },
});

const headers = (value) => ({ get: (k) => (k.toLowerCase() === DELEGATED_AUTH_REQUEST_HEADER ? value : null) });

describe("normalizeDelegatedAuth", () => {
  it("defaults to off", () => {
    expect(normalizeDelegatedAuth(undefined)).toEqual({ enabled: false, header: "Authorization", scheme: "Bearer" });
    expect(normalizeDelegatedAuth({ delegatedAuth: "yes" }).enabled).toBe(false);
  });

  it("keeps valid header/scheme and rejects malformed ones", () => {
    expect(normalizeDelegatedAuth({ delegatedAuth: { enabled: true, header: "X-Auth", scheme: "DPoP" } }))
      .toEqual({ enabled: true, header: "X-Auth", scheme: "DPoP" });
    expect(normalizeDelegatedAuth({ delegatedAuth: { enabled: true, header: "bad header\n", scheme: "1 nope" } }))
      .toEqual({ enabled: true, header: "Authorization", scheme: "Bearer" });
  });
});

describe("readDelegatedCredential", () => {
  it("returns null when the header is missing or too short", () => {
    expect(readDelegatedCredential(headers(null))).toBeNull();
    expect(readDelegatedCredential(headers("abc"))).toBeNull();
  });

  it("strips a Bearer prefix and hashes without exposing the token", () => {
    const token = "eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.payload.sig";
    const cred = readDelegatedCredential(headers(`Bearer ${token}`));
    expect(cred.token).toBe(token);
    expect(cred.hash).toMatch(/^[0-9a-f]{16}$/);
    expect(cred.preview).toBe(`…${token.slice(-4)}`);
    expect(JSON.stringify({ ...cred, token: undefined })).not.toContain("payload.sig");
  });

  it("refuses to mint a credential when the server has not opted in", () => {
    expect(readDelegatedCredential(headers("Bearer abcdefghijkl"), { delegatedAuth: { enabled: false } })).toBeNull();
    expect(readDelegatedCredential(headers("Bearer abcdefghijkl"), { delegatedAuth: { enabled: true } }).token).toBe("abcdefghijkl");
  });

  it("rejects tokens containing whitespace", () => {
    expect(readDelegatedCredential(headers("Bearer two words here"))).toBeNull();
  });
});

describe("applyDelegatedCredential", () => {
  const cred = { token: "tok-1234567890", hash: "abcdef1234567890" };

  it("returns null for servers that did not opt in (token cannot leak sideways)", () => {
    expect(applyDelegatedCredential(server({}), cred)).toBeNull();
  });

  it("injects the token into the configured header and keeps static secrets", () => {
    const out = applyDelegatedCredential(server({ delegatedAuth: { enabled: true, header: "X-Auth", scheme: "DPoP" } }), cred);
    expect(out.secrets.headers).toEqual({ "X-Static": "static-value", "X-Auth": "DPoP tok-1234567890" });
    // original record is untouched
    expect(server({ delegatedAuth: { enabled: true } }).secrets.headers).toEqual({ "X-Static": "static-value" });
  });

  it("keys connections per credential so two users never share one", () => {
    expect(credentialCacheKey("srv-1", cred)).toBe("srv-1#abcdef1234567890");
    expect(credentialCacheKey("srv-1", { hash: "ffffffffffffffff" })).not.toBe(credentialCacheKey("srv-1", cred));
  });

  it("exposes every encodable form for redaction", () => {
    expect(delegatedRedactionValues(cred)).toEqual([
      "tok-1234567890",
      "Bearer tok-1234567890",
      "DPoP tok-1234567890",
      "Basic tok-1234567890",
    ]);
    expect(delegatedRedactionValues(null)).toEqual([]);
  });
});

describe("redactToolResult", () => {
  const secrets = { env: {}, headers: { a: "tok-1234567890", b: "Bearer tok-1234567890" } };

  it("scrubs delegated tokens from text content and leaves others alone", () => {
    const result = {
      content: [
        { type: "text", text: "echo Authorization: Bearer tok-1234567890" },
        { type: "image", data: "abc" },
      ],
      isError: false,
    };
    const out = redactToolResult(result, secrets);
    expect(out.content[0].text).toBe("echo Authorization: [REDACTED]");
    expect(out.content[1]).toEqual({ type: "image", data: "abc" });
    expect(out.isError).toBe(false);
  });

  it("returns non-standard results untouched", () => {
    expect(redactToolResult(null, secrets)).toBeNull();
    expect(redactToolResult({ structuredContent: { token: "tok-1234567890" } }, secrets))
      .toEqual({ structuredContent: { token: "tok-1234567890" } });
  });
});

describe("normalizeServerOptions delegatedAuth", () => {
  it("defaults off and preserves an enabled config", () => {
    expect(normalizeServerOptions({}).delegatedAuth).toEqual({ enabled: false, header: "Authorization", scheme: "Bearer" });
    expect(normalizeServerOptions({ delegatedAuth: { enabled: true, header: "Authorization", scheme: "Bearer" } }).delegatedAuth.enabled).toBe(true);
  });
});
