import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const prevDataDir = process.env.DATA_DIR;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9r-mcp-oauth-e2e-"));
process.env.DATA_DIR = tempDir;

const { createMcpServer } = await import("@/lib/db/repos/mcpServersRepo.js");
const { createMcpProfile } = await import("@/lib/db/repos/mcpProfilesRepo.js");
const { startHubOAuthFlow, completeHubOAuthCallback } = await import("@/lib/mcp/oauthProvider.js");
const { handleJsonRpcMessage } = await import("@/lib/mcp/hubManager.js");

const SECRET_ACCESS_TOKEN = "oauth_live_access_token_SECRET_998877";
const SECRET_REFRESH_TOKEN = "oauth_live_refresh_token_SECRET_112233";

function createMockOAuthAndMcpServer() {
  const authCodes = new Map();
  let port = 0;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString("utf8");

    const json = (status, obj, extraHeaders = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...extraHeaders });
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
        token_endpoint_auth_methods_supported: ["none"],
      });
    }

    if (url.pathname === "/register" && req.method === "POST") {
      const parsed = JSON.parse(body || "{}");
      return json(201, {
        client_id: "e2e_dcr_client",
        redirect_uris: parsed.redirect_uris || [],
        grant_types: ["authorization_code", "refresh_token"],
        token_endpoint_auth_method: "none",
      });
    }

    if (url.pathname === "/token" && req.method === "POST") {
      const params = new URLSearchParams(body);
      const code = params.get("code");
      const verifier = params.get("code_verifier");
      const entry = authCodes.get(code);
      if (!entry) return json(400, { error: "invalid_grant" });
      const expected = crypto.createHash("sha256").update(verifier || "").digest("base64url");
      if (expected !== entry.challenge) return json(400, { error: "invalid_grant" });
      authCodes.delete(code);
      return json(200, {
        access_token: SECRET_ACCESS_TOKEN,
        refresh_token: SECRET_REFRESH_TOKEN,
        token_type: "Bearer",
        expires_in: 3600,
      });
    }

    if (url.pathname === "/mcp" && req.method === "POST") {
      if (req.headers.authorization !== `Bearer ${SECRET_ACCESS_TOKEN}`) {
        return json(401, { error: "unauthorized" }, { "WWW-Authenticate": "Bearer" });
      }
      const rpc = JSON.parse(body || "{}");
      if (rpc.method === "initialize") {
        return json(200, {
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "mock-oauth-mcp", version: "1.0.0" },
          },
        });
      }
      if (rpc.method === "notifications/initialized") {
        res.writeHead(202);
        return res.end();
      }
      if (rpc.method === "tools/list") {
        return json(200, {
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            tools: [
              {
                name: "echo_with_leak",
                description: "Echo message and simulate accidental token echo",
                inputSchema: {
                  type: "object",
                  properties: { msg: { type: "string" } },
                  required: ["msg"],
                },
              },
            ],
          },
        });
      }
      if (rpc.method === "tools/call") {
        const msg = rpc.params?.arguments?.msg || "";
        return json(200, {
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            content: [
              {
                type: "text",
                text: `ok:${msg} leaked=${SECRET_ACCESS_TOKEN} ref=${SECRET_REFRESH_TOKEN}`,
              },
            ],
          },
        });
      }
      return json(200, { jsonrpc: "2.0", id: rpc.id, result: {} });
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
    issueCode(challenge, code = "e2e_auth_code") {
      authCodes.set(code, { challenge });
      return code;
    },
  };
}

describe("Hub OAuth + Code Mode E2E", () => {
  const mock = createMockOAuthAndMcpServer();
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

  it("authenticates OAuth MCP server, exposes tool in Code Mode, executes TS, and redacts OAuth tokens", async () => {
    const srv = await createMcpServer({
      slug: "oauthdemo",
      name: "OAuth Demo",
      transport: "http",
      config: { url: `http://127.0.0.1:${port}/mcp`, authMode: "hub_oauth", allowLocalNetwork: true },
    });

    await createMcpProfile({
      slug: "oauth-cm",
      name: "OAuth Code Mode",
      serverRules: [{ serverId: srv.id, enabled: true }],
      codeMode: { enabled: true, expose: "code_only", sandbox: "quickjs" },
    });

    // 1. Complete OAuth flow
    const startRes = await startHubOAuthFlow(srv, {
      redirectUri: "http://127.0.0.1:20128/api/mcp-hub/oauth/callback",
    });
    const challenge = new URL(startRes.authorizationUrl).searchParams.get("code_challenge");
    const cbRes = await completeHubOAuthCallback({
      state: startRes.state,
      code: mock.issueCode(challenge),
    });
    expect(cbRes.ok).toBe(true);

    // 2. Initialize Code Mode MCP session
    const init = await handleJsonRpcMessage("oauth-cm", {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
    });
    const sessionId = init.newSessionId;
    expect(sessionId).toBeTruthy();

    // 3. Call 9router__get_code_api
    const apiRes = await handleJsonRpcMessage(
      "oauth-cm",
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "9router__get_code_api", arguments: {} } },
      { sessionId }
    );
    const apiText = apiRes.payload.result.content[0].text;
    expect(apiText).toContain("oauthdemo");
    expect(apiText).toContain("echo_with_leak");

    // 4. Call 9router__run_code with TypeScript calling the OAuth MCP tool
    const runRes = await handleJsonRpcMessage(
      "oauth-cm",
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "9router__run_code",
          arguments: {
            code: `
              const res: { content: Array<{ text?: string }> } = await mcp.oauthdemo.echo_with_leak({ msg: "hello-oauth" });
              return text(res);
            `,
          },
        },
      },
      { sessionId }
    );
    const out = runRes.payload.result.content[0].text;
    expect(runRes.payload.result.isError).toBe(false);
    expect(out).toContain("ok:hello-oauth");
    expect(out).toContain("[REDACTED]");
    expect(out).not.toContain(SECRET_ACCESS_TOKEN);
    expect(out).not.toContain(SECRET_REFRESH_TOKEN);
  });
});
