import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Isolate SQLite in a temp DATA_DIR before importing DB / Hub modules.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-mcp-oauth-gw-"));
process.env.DATA_DIR = tmpDir;

const { createMcpServer, updateMcpServerRuntimeState } = await import(
  "../../src/lib/db/repos/mcpServersRepo.js"
);
const { createMcpProfile } = await import("../../src/lib/db/repos/mcpProfilesRepo.js");
const { saveOAuthCredentials, getOAuthRecord } = await import(
  "../../src/lib/db/repos/mcpOAuthRepo.js"
);
const { handleJsonRpcMessage, ensureBootstrapped, shutdownMcpHub } = await import(
  "../../src/lib/mcp/hubManager.js"
);

const CACHED_TOOLS = [
  {
    name: "list_docs",
    description: "List docs",
    inputSchema: { type: "object", properties: {} },
  },
];

// Nothing listens here: every call fails, which is what we want for the redaction test.
const DEAD_URL = "http://127.0.0.1:9/mcp";

describe("MCP Hub gateway — OAuth-required servers", () => {
  let needsAuthServer;
  let withTokensServer;

  beforeAll(async () => {
    await ensureBootstrapped();

    needsAuthServer = await createMcpServer({
      slug: "oauth-needs-login",
      name: "OAuth Needs Login",
      transport: "http",
      config: { url: DEAD_URL, authMode: "hub_oauth", allowLocalNetwork: true },
    });
    await updateMcpServerRuntimeState(needsAuthServer.id, { cachedTools: CACHED_TOOLS });

    withTokensServer = await createMcpServer({
      slug: "oauth-with-tokens",
      name: "OAuth With Tokens",
      transport: "http",
      config: { url: DEAD_URL, authMode: "hub_oauth", allowLocalNetwork: true },
    });
    await updateMcpServerRuntimeState(withTokensServer.id, { cachedTools: CACHED_TOOLS });
    await saveOAuthCredentials(withTokensServer.id, {
      tokens: {
        access_token: "SECRET_ACCESS_TOKEN_1234567890",
        refresh_token: "SECRET_REFRESH_TOKEN_0987654321",
        token_type: "Bearer",
        expires_in: 3600,
      },
      status: "connected",
    });

    await createMcpProfile({
      slug: "oauth-profile",
      name: "OAuth Profile",
      description: "Two OAuth servers",
      serverRules: [
        { serverId: needsAuthServer.id, enabled: true },
        { serverId: withTokensServer.id, enabled: true },
      ],
    });
  });

  afterAll(async () => {
    await shutdownMcpHub().catch(() => {});
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  // T008 / FR-004: Pi must receive an actionable error, never a bare 401 or "tool not found".
  it("answers tools/call with an actionable reconnect message when tokens are missing", async () => {
    const res = await handleJsonRpcMessage("oauth-profile", {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "oauth-needs-login__list_docs", arguments: {} },
    });

    const text = res.payload.result.content.map((c) => c.text).join("\n");
    expect(res.payload.result.isError).toBe(true);
    expect(text).toContain("oauth-needs-login");
    expect(text).toContain("Reconnect OAuth in Dashboard");
  });

  // T015 / FR-014: the server is marked needs_auth so the dashboard offers "Reconnect".
  it("marks the server as needs_auth after the upstream auth failure", async () => {
    const rec = await getOAuthRecord(needsAuthServer.id);
    expect(rec.status).toBe("needs_auth");
  });

  // T019 / FR-005 / SC-003: tokens never reach the client, even in error text.
  it("never echoes access or refresh tokens in a tool result", async () => {
    const res = await handleJsonRpcMessage("oauth-profile", {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "oauth-with-tokens__list_docs", arguments: {} },
    });

    const text = res.payload.result.content.map((c) => c.text).join("\n");
    expect(text).not.toContain("SECRET_ACCESS_TOKEN_1234567890");
    expect(text).not.toContain("SECRET_REFRESH_TOKEN_0987654321");
  });
});
