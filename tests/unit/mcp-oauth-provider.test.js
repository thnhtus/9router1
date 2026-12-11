import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const prevDataDir = process.env.DATA_DIR;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9r-mcp-oauth-prov-"));
process.env.DATA_DIR = tempDir;

const { createMcpServer, getMcpServerById, resolveServerAuthMode } = await import("@/lib/db/repos/mcpServersRepo.js");
const { getOAuthRecord, saveOAuthCredentials, clearOAuthTokens } = await import("@/lib/db/repos/mcpOAuthRepo.js");
const {
  startHubOAuthFlow,
  completeHubOAuthCallback,
  createHubOAuthProvider,
  McpOAuthRequiredError,
  withRefreshLock,
} = await import("@/lib/mcp/oauthProvider.js");
const { auth } = await import("@modelcontextprotocol/sdk/client/auth.js");
const { createSsrfCheckedFetch } = await import("@/lib/mcp/upstreamClient.js");

function createMockOAuthServer() {
  let dcrCalls = 0;
  let refreshCalls = 0;
  let rejectRefresh = false;
  const authCodes = new Map();
  let port = 0;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString("utf8");

    const json = (status, obj) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(obj));
    };

    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return json(200, {
        issuer: `http://127.0.0.1:${port}`,
        authorization_endpoint: `http://127.0.0.1:${port}/authorize`,
        token_endpoint: `http://127.0.0.1:${port}/token`,
        registration_endpoint: `http://127.0.0.1:${port}/register`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
      });
    }

    if (url.pathname === "/register" && req.method === "POST") {
      dcrCalls += 1;
      const parsed = JSON.parse(body || "{}");
      return json(201, {
        client_id: `dcr_client_${dcrCalls}`,
        redirect_uris: parsed.redirect_uris || [],
        grant_types: parsed.grant_types || ["authorization_code", "refresh_token"],
        token_endpoint_auth_method: "none",
      });
    }

    if (url.pathname === "/token" && req.method === "POST") {
      const params = new URLSearchParams(body);
      const grantType = params.get("grant_type");

      if (grantType === "authorization_code") {
        const code = params.get("code");
        const verifier = params.get("code_verifier");
        const entry = authCodes.get(code);
        if (!entry) return json(400, { error: "invalid_grant" });
        const expected = crypto.createHash("sha256").update(verifier || "").digest("base64url");
        if (entry.challenge && expected !== entry.challenge) {
          return json(400, { error: "invalid_grant", error_description: "PKCE mismatch" });
        }
        authCodes.delete(code);
        return json(200, {
          access_token: "access_initial_token_123456",
          refresh_token: "refresh_initial_token_123456",
          token_type: "Bearer",
          expires_in: 3600,
          scope: params.get("scope") || "mcp:read",
        });
      }

      if (grantType === "refresh_token") {
        refreshCalls += 1;
        if (rejectRefresh) {
          return json(400, { error: "invalid_grant", error_description: "Refresh token revoked" });
        }
        return json(200, {
          access_token: `access_refreshed_${refreshCalls}_9999`,
          refresh_token: `refresh_rotated_${refreshCalls}_9999`,
          token_type: "Bearer",
          expires_in: 3600,
        });
      }
      return json(400, { error: "unsupported_grant_type" });
    }

    return json(404, { error: "not_found" });
  });

  return {
    async start() {
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      port = server.address().port;
      return port;
    },
    stop: () => new Promise((resolve) => server.close(resolve)),
    issueCode(challenge, code = `code_${crypto.randomUUID()}`) {
      authCodes.set(code, { challenge });
      return code;
    },
    setRejectRefresh(v) { rejectRefresh = v; },
    stats: () => ({ dcrCalls, refreshCalls }),
  };
}

describe("HubOAuthProvider & flows", () => {
  const mock = createMockOAuthServer();
  let port = 0;

  beforeAll(async () => {
    port = await mock.start();
  });

  afterAll(async () => {
    await mock.stop();
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
  });

  it("blocks localhost OAuth URLs when allowLocalNetwork is false (SSRF guard)", async () => {
    const srv = await createMcpServer({
      slug: "ssrf-block",
      name: "SSRF Block",
      transport: "http",
      config: { url: `http://127.0.0.1:${port}/mcp`, authMode: "hub_oauth", allowLocalNetwork: false },
    });
    await expect(
      startHubOAuthFlow(srv, { redirectUri: "http://127.0.0.1:20128/api/mcp-hub/oauth/callback" })
    ).rejects.toThrow(/Loopback|private|Blocked/i);
  });

  it("completes DCR + PKCE interactive start and callback exchange", async () => {
    const srv = await createMcpServer({
      slug: "dcr-srv",
      name: "DCR Server",
      transport: "http",
      config: { url: `http://127.0.0.1:${port}/mcp`, authMode: "hub_oauth", allowLocalNetwork: true },
    });

    const startRes = await startHubOAuthFlow(srv, {
      redirectUri: "http://127.0.0.1:20128/api/mcp-hub/oauth/callback",
    });
    expect(startRes.alreadyConnected).toBe(false);
    const authUrl = new URL(startRes.authorizationUrl);
    const challenge = authUrl.searchParams.get("code_challenge");
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(mock.stats().dcrCalls).toBe(1);

    const code = mock.issueCode(challenge);
    const cbRes = await completeHubOAuthCallback({
      state: startRes.state,
      code,
    });
    expect(cbRes.ok).toBe(true);
    expect(cbRes.status).toBe("connected");

    const updated = await getMcpServerById(srv.id);
    expect(updated.oauthMeta.status).toBe("connected");
    expect(updated.oauthMeta.hasTokens).toBe(true);
    expect(updated.oauthMeta.hasRefreshToken).toBe(true);
  });

  it("uses manual clientId/clientSecret/scopes without calling DCR", async () => {
    const dcrBefore = mock.stats().dcrCalls;
    const srv = await createMcpServer({
      slug: "manual-srv",
      name: "Manual Server",
      transport: "http",
      config: { url: `http://127.0.0.1:${port}/mcp`, authMode: "hub_oauth", allowLocalNetwork: true },
      oauthManualClient: {
        clientId: "static_client_id",
        clientSecret: "static_client_secret_999",
        scopes: "custom:scope",
      },
    });

    const startRes = await startHubOAuthFlow(srv, {
      redirectUri: "http://127.0.0.1:20128/api/mcp-hub/oauth/callback",
    });
    expect(mock.stats().dcrCalls).toBe(dcrBefore);
    const authUrl = new URL(startRes.authorizationUrl);
    expect(authUrl.searchParams.get("client_id")).toBe("static_client_id");
    expect(authUrl.searchParams.get("scope")).toBe("custom:scope");

    const code = mock.issueCode(authUrl.searchParams.get("code_challenge"));
    const cbRes = await completeHubOAuthCallback({ state: startRes.state, code });
    expect(cbRes.ok).toBe(true);
  });

  it("rejects a replayed callback without wiping credentials already stored", async () => {
    const srv = await createMcpServer({
      slug: "replay-srv",
      name: "Replay Server",
      transport: "http",
      config: { url: `http://127.0.0.1:${port}/mcp`, authMode: "hub_oauth", allowLocalNetwork: true },
    });

    const startRes = await startHubOAuthFlow(srv, {
      redirectUri: "http://127.0.0.1:20128/api/mcp-hub/oauth/callback",
    });
    const challenge = new URL(startRes.authorizationUrl).searchParams.get("code_challenge");
    const code = mock.issueCode(challenge);

    const first = await completeHubOAuthCallback({ state: startRes.state, code });
    expect(first.ok).toBe(true);
    const connected = await getOAuthRecord(srv.id, { includeSecrets: true });
    expect(connected.status).toBe("connected");
    expect(connected.meta.hasTokens).toBe(true);

    // Double-submit / browser refresh: the single-use state is gone.
    const second = await completeHubOAuthCallback({ state: startRes.state, code });
    expect(second.ok).toBe(false);
    expect(second.error).toMatch(/Invalid or expired OAuth state/);

    // The successful login must survive the replay.
    const after = await getOAuthRecord(srv.id, { includeSecrets: true });
    expect(after.status).toBe("connected");
    expect(after.meta.hasTokens).toBe(true);
    expect(after.credentials.tokens.access_token).toBe("access_initial_token_123456");
  });

  it("runs a single flight for concurrent refresh-lock callers", async () => {
    let calls = 0;
    const callers = Array.from({ length: 5 }, () =>
      withRefreshLock("flight-srv", async () => {
        calls += 1;
        await new Promise((r) => setTimeout(r, 20));
        return "done";
      })
    );
    await expect(Promise.all(callers)).resolves.toEqual(["done", "done", "done", "done", "done"]);
    expect(calls).toBe(1);

    // The lock is released once the flight settles, so the next caller runs again.
    await withRefreshLock("flight-srv", async () => {
      calls += 1;
    });
    expect(calls).toBe(2);
  });

  it("coalesces concurrent refreshes via withRefreshLock and transitions to needs_auth on failure", async () => {
    const srv = await createMcpServer({
      slug: "refresh-srv",
      name: "Refresh Server",
      transport: "http",
      config: { url: `http://127.0.0.1:${port}/mcp`, authMode: "hub_oauth", allowLocalNetwork: true },
    });

    await saveOAuthCredentials(srv.id, {
      clientInfo: { client_id: "dcr_client_1", issuer: `http://127.0.0.1:${port}` },
      tokens: {
        access_token: "expired_token_1234",
        refresh_token: "valid_refresh_1234",
        token_type: "Bearer",
        issuer: `http://127.0.0.1:${port}`,
      },
      status: "connected",
    });

    const beforeRefreshes = mock.stats().refreshCalls;
    const fetchFn = createSsrfCheckedFetch({ allowLocalNetwork: true });

    await Promise.all([
      withRefreshLock(srv.id, async () => {
        const provider = createHubOAuthProvider(srv, { mode: "background" });
        return auth(provider, { serverUrl: srv.config.url, fetchFn });
      }),
      withRefreshLock(srv.id, async () => {
        const provider = createHubOAuthProvider(srv, { mode: "background" });
        return auth(provider, { serverUrl: srv.config.url, fetchFn });
      }),
    ]);

    expect(mock.stats().refreshCalls - beforeRefreshes).toBe(1);

    // Now simulate revoked refresh token
    mock.setRejectRefresh(true);
    const provider = createHubOAuthProvider(srv, { mode: "background" });
    await expect(
      auth(provider, { serverUrl: srv.config.url, fetchFn })
    ).rejects.toThrow(McpOAuthRequiredError);

    const rec = await getOAuthRecord(srv.id, { includeSecrets: true });
    expect(rec.status).toBe("needs_auth");
    expect(rec.credentials.tokens).toBeUndefined();
    expect(rec.credentials.clientInfo.client_id).toBe("dcr_client_1");
    mock.setRejectRefresh(false);
  });

  it("preserves direct_oauth coexistence and cleans up on clearOAuthTokens", async () => {
    const legacy = await createMcpServer({
      slug: "legacy-direct",
      name: "Legacy Direct",
      transport: "http",
      config: { url: "https://mcp.example.com/mcp", directOAuth: true },
    });
    expect(resolveServerAuthMode(legacy.config)).toBe("direct_oauth");

    await clearOAuthTokens(legacy.id, { clearClientInfo: true, status: "unauthenticated" });
    const rec = await getOAuthRecord(legacy.id);
    expect(rec.status).toBe("unauthenticated");
  });
});
