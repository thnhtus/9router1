import { describe, it, expect } from "vitest";
import http from "node:http";
import {
  encryptSecrets,
  decryptSecrets,
  mergeSecretsPatch,
  maskSecretsForClient,
  redactSecretsInText,
} from "../../src/lib/mcp/secretStore.js";
import { buildSanitizedChildEnv, UpstreamMcpClient, validateUpstreamUrl } from "../../src/lib/mcp/upstreamClient.js";
import { isOAuthChallengeError } from "../../src/lib/mcp/oauthProvider.js";

describe("MCP Hub secret store & child process security", () => {
  it("encrypts and decrypts env & headers with AES-256-GCM", () => {
    const raw = {
      env: { GITHUB_TOKEN: "ghp_supersecret123456" },
      headers: { Authorization: "Bearer sk_live_abcdef987654" },
    };
    const blob = encryptSecrets(raw, "unit-test-secret");
    expect(blob).toMatch(/^v1:/);
    expect(blob).not.toContain("ghp_supersecret");
    expect(blob).not.toContain("sk_live_abcdef");

    const decrypted = decryptSecrets(blob, "unit-test-secret");
    expect(decrypted).toEqual(raw);

    // Wrong key or tampered ciphertext fails safely to empty secrets
    expect(decryptSecrets(blob, "wrong-secret")).toEqual({ env: {}, headers: {} });
    expect(decryptSecrets(blob.slice(0, -2) + "ff", "unit-test-secret")).toEqual({ env: {}, headers: {} });
  });

  it("merges secret patches (keep, update, delete) and masks for UI", () => {
    const base = { env: { A: "secret_value_1111", B: "secret_value_2222" }, headers: {} };
    const merged = mergeSecretsPatch(base, {
      env: { B: null, C: "new_secret_3333" },
      headers: { "X-Api-Key": "key_99998888" },
    });
    expect(merged).toEqual({
      env: { A: "secret_value_1111", C: "new_secret_3333" },
      headers: { "X-Api-Key": "key_99998888" },
    });

    const masked = maskSecretsForClient(merged);
    expect(masked.env.A).toEqual({ set: true, preview: "sec…1111" });
    expect(masked.headers["X-Api-Key"].preview).toBe("key…8888");
    expect(JSON.stringify(masked)).not.toContain("secret_value_1111");
  });

  it("redacts stored secret values from stderr/error strings", () => {
    const secrets = { env: { TOKEN: "ghp_1234567890abcdef" }, headers: {} };
    const clean = redactSecretsInText("Auth failed for ghp_1234567890abcdef on github", secrets);
    expect(clean).toBe("Auth failed for [REDACTED] on github");
  });

  it("strips sensitive 9router host env vars from spawned stdio child processes", () => {
    const origJwt = process.env.JWT_SECRET;
    const origPass = process.env.INITIAL_PASSWORD;
    const origPeer = process.env.NINEROUTER_PEER_TOKEN;
    process.env.JWT_SECRET = "host-jwt-secret";
    process.env.INITIAL_PASSWORD = "host-password";
    process.env.NINEROUTER_PEER_TOKEN = "host-peer-token";

    try {
      const childEnv = buildSanitizedChildEnv({ CUSTOM_MCP_KEY: "allowed-for-this-server" });
      expect(childEnv.JWT_SECRET).toBeUndefined();
      expect(childEnv.INITIAL_PASSWORD).toBeUndefined();
      expect(childEnv.NINEROUTER_PEER_TOKEN).toBeUndefined();
      expect(childEnv.CUSTOM_MCP_KEY).toBe("allowed-for-this-server");
      expect(childEnv.PATH).toBe(process.env.PATH);
    } finally {
      if (origJwt === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = origJwt;
      if (origPass === undefined) delete process.env.INITIAL_PASSWORD; else process.env.INITIAL_PASSWORD = origPass;
      if (origPeer === undefined) delete process.env.NINEROUTER_PEER_TOKEN; else process.env.NINEROUTER_PEER_TOKEN = origPeer;
    }
  });

  it("enforces SSRF URL validation and always blocks cloud metadata endpoints", async () => {
    await expect(validateUpstreamUrl("file:///etc/passwd")).rejects.toThrow(/http/i);
    await expect(validateUpstreamUrl("http://169.254.169.254/latest/meta-data", { allowLocalNetwork: true })).rejects.toThrow(/metadata/i);
    await expect(validateUpstreamUrl("http://127.0.0.1:8080/mcp", { allowLocalNetwork: false })).rejects.toThrow(/Blocked URL/i);
    const localOk = await validateUpstreamUrl("http://127.0.0.1:8080/mcp", { allowLocalNetwork: true });
    expect(localOk.hostname).toBe("127.0.0.1");
  });

  it("decrypts legacy secrets encrypted under an earlier env/machine-id fallback tier", () => {
    const origApiSecret = process.env.API_KEY_SECRET;
    const origJwtSecret = process.env.JWT_SECRET;
    const raw = { env: {}, headers: { Authorization: "Bearer ghp_legacy_token_123456" } };

    try {
      delete process.env.API_KEY_SECRET;
      delete process.env.JWT_SECRET;
      const legacyBlob = encryptSecrets(raw);

      process.env.API_KEY_SECRET = "newly-added-api-key-secret";
      process.env.JWT_SECRET = "newly-added-jwt-secret";
      expect(decryptSecrets(legacyBlob)).toEqual(raw);

      // Explicit overrideSecret remains strict
      expect(decryptSecrets(legacyBlob, "wrong-explicit-secret")).toEqual({ env: {}, headers: {} });
    } finally {
      if (origApiSecret === undefined) delete process.env.API_KEY_SECRET; else process.env.API_KEY_SECRET = origApiSecret;
      if (origJwtSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = origJwtSecret;
    }
  });

  it("preserves HTTP 401 status code from Streamable HTTP errors for OAuth detection", async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(401, {
        "Content-Type": "text/plain; charset=utf-8",
        "WWW-Authenticate": 'Bearer error="invalid_request"',
      });
      res.end("bad request: missing required Authorization header");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;

    try {
      const client = new UpstreamMcpClient({
        id: "gh-test",
        slug: "github",
        name: "GitHub Copilot MCP",
        transport: "http",
        config: { url: `http://127.0.0.1:${port}/mcp`, allowLocalNetwork: true },
        secrets: { env: {}, headers: {} },
      });

      let caught;
      try {
        await client.connect();
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeDefined();
      expect(caught.code).toBe(401);
      expect(isOAuthChallengeError(caught)).toBe(true);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
