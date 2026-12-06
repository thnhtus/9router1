import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const prevDataDir = process.env.DATA_DIR;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9r-mcp-oauth-repo-"));
process.env.DATA_DIR = tempDir;

const {
  createOAuthState,
  consumeOAuthState,
  saveOAuthCredentials,
  getOAuthRecord,
  clearOAuthTokens,
  extractOAuthSecretValues,
  updateOAuthManualClient,
  maskOAuthMeta,
} = await import("@/lib/db/repos/mcpOAuthRepo.js");
const {
  createMcpServer,
  getMcpServerById,
  deleteMcpServer,
  resolveServerAuthMode,
} = await import("@/lib/db/repos/mcpServersRepo.js");
const { redactSecretsInText } = await import("@/lib/mcp/secretStore.js");

describe("mcpOAuthRepo & mcpServersRepo OAuth support", () => {
  let serverId;

  beforeAll(async () => {
    const srv = await createMcpServer({
      slug: "oauth-repo-test",
      name: "OAuth Repo Test",
      transport: "http",
      config: { url: "https://mcp.example.com/mcp", authMode: "hub_oauth" },
      oauthManualClient: {
        clientId: "client_abc_123456",
        clientSecret: "super_secret_client_value_999",
        scopes: "mcp:read mcp:write",
      },
    });
    serverId = srv.id;
  });

  afterAll(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
  });

  it("resolves legacy directOAuth and explicit authMode consistently", () => {
    expect(resolveServerAuthMode({ directOAuth: true })).toBe("direct_oauth");
    expect(resolveServerAuthMode({ authMode: "hub_oauth" })).toBe("hub_oauth");
    expect(resolveServerAuthMode({ authMode: "none" })).toBe("none");
    expect(resolveServerAuthMode({})).toBe("none");
  });

  it("rejects hub_oauth combined with delegatedAuth", async () => {
    await expect(
      createMcpServer({
        slug: "bad-combo",
        name: "Bad Combo",
        transport: "http",
        config: { url: "https://mcp.example.com/mcp", authMode: "hub_oauth" },
        options: { delegatedAuth: { enabled: true } },
      })
    ).rejects.toThrow(/mutually|together|Invalid/i);
  });

  it("masks manualClient secret in server DTO and extracts for redaction", async () => {
    const srv = await getMcpServerById(serverId);
    expect(srv.oauthMeta.mode).toBe("hub_oauth");
    expect(srv.oauthMeta.hasManualClient).toBe(true);
    expect(srv.oauthMeta.manualClient.clientId).toBe("client_abc_123456");
    expect(srv.oauthMeta.manualClient.hasClientSecret).toBe(true);
    expect(JSON.stringify(srv)).not.toContain("super_secret_client_value_999");

    const vals = await extractOAuthSecretValues(serverId);
    expect(vals).toContain("super_secret_client_value_999");
  });

  it("encrypts tokens at rest, masks oauthMeta, and redacts tokens", async () => {
    await saveOAuthCredentials(serverId, {
      tokens: {
        access_token: "tok_access_secret_12345678",
        refresh_token: "tok_refresh_secret_87654321",
        token_type: "Bearer",
        expires_in: 3600,
        issuer: "https://auth.example.com",
      },
      status: "connected",
      issuer: "https://auth.example.com",
      lastRefreshedAt: new Date().toISOString(),
    });

    const rec = await getOAuthRecord(serverId, { includeSecrets: true });
    expect(rec.status).toBe("connected");
    expect(rec.credentials.tokens.access_token).toBe("tok_access_secret_12345678");
    expect(rec.meta.hasTokens).toBe(true);
    expect(rec.meta.hasRefreshToken).toBe(true);
    expect(JSON.stringify(rec.meta)).not.toContain("tok_access_secret_12345678");
    expect(JSON.stringify(rec.meta)).not.toContain("tok_refresh_secret_87654321");

    const vals = await extractOAuthSecretValues(serverId);
    const scrubbed = redactSecretsInText("leaked tok_access_secret_12345678 and tok_refresh_secret_87654321", vals);
    expect(scrubbed).toBe("leaked [REDACTED] and [REDACTED]");
  });

  it("enforces single-use and TTL on PKCE states", async () => {
    const { state } = await createOAuthState({
      serverId,
      codeVerifier: "verifier_xyz_123",
      redirectUri: "http://127.0.0.1:20128/api/mcp-hub/oauth/callback",
    });

    const first = await consumeOAuthState(state);
    expect(first).not.toBeNull();
    expect(first.codeVerifier).toBe("verifier_xyz_123");

    // Replay must fail
    const second = await consumeOAuthState(state);
    expect(second).toBeNull();

    // Expired state must fail
    const expired = await createOAuthState({
      serverId,
      codeVerifier: "verifier_expired",
      redirectUri: "http://127.0.0.1:20128/api/mcp-hub/oauth/callback",
      ttlMs: -1000,
    });
    expect(await consumeOAuthState(expired.state)).toBeNull();
  });

  it("clears tokens while preserving manualClient, and cascades on server delete", async () => {
    await clearOAuthTokens(serverId, { status: "needs_auth", lastError: "revoked" });
    const rec = await getOAuthRecord(serverId, { includeSecrets: true });
    expect(rec.status).toBe("needs_auth");
    expect(rec.credentials.tokens).toBeUndefined();
    expect(rec.credentials.manualClient.clientId).toBe("client_abc_123456");

    await updateOAuthManualClient(serverId, { clientSecret: null });
    const afterSecretClear = await getOAuthRecord(serverId, { includeSecrets: true });
    expect(afterSecretClear.credentials.manualClient.clientSecret).toBeUndefined();

    expect(maskOAuthMeta(null, "none").mode).toBe("none");

    await deleteMcpServer(serverId);
    expect(await getOAuthRecord(serverId)).toBeNull();
  });
});
