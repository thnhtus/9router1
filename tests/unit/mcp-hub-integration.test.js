import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Isolate SQLite DB in a temp DATA_DIR before importing DB / Hub modules
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-mcp-hub-test-"));
process.env.DATA_DIR = tmpDir;

// Create a tiny real stdio MCP server script for end-to-end multiplexing tests
const mockServerScript = path.join(tmpDir, "mock-stdio-mcp.mjs");
fs.writeFileSync(
  mockServerScript,
  `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: msg.params?.protocolVersion || "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "mock-math", version: "1.0.0" },
      },
    }) + "\\n");
  } else if (msg.method === "tools/list") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        tools: [
          {
            name: "add",
            description: "Add two numbers",
            inputSchema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } }, required: ["a", "b"] },
          },
          {
            name: "secret_env_echo",
            description: "Verify env isolation",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      },
    }) + "\\n");
  } else if (msg.method === "tools/call") {
    const { name, arguments: args = {} } = msg.params || {};
    if (name === "add") {
      // Introduce small variable delay to verify out-of-order multiplexing accuracy
      const delay = ((args.a || 0) % 3) * 15;
      setTimeout(() => {
        process.stdout.write(JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: { content: [{ type: "text", text: String((args.a || 0) + (args.b || 0)) }] },
        }) + "\\n");
      }, delay);
    } else if (name === "secret_env_echo") {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          content: [{
            type: "text",
            text: JSON.stringify({
              hasServerEnv: process.env.TEST_MCP_ENV === "hello-mcp",
              leakedJwt: Boolean(process.env.JWT_SECRET),
            }),
          }],
        },
      }) + "\\n");
    }
  }
});
`,
  "utf8"
);

const { createMcpServer } = await import("../../src/lib/db/repos/mcpServersRepo.js");
const { createMcpProfile } = await import("../../src/lib/db/repos/mcpProfilesRepo.js");
const {
  handleJsonRpcMessage,
  getHubStatus,
  shutdownMcpHub,
  attachSessionSse,
  notifyToolsChanged,
} = await import("../../src/lib/mcp/hubManager.js");

describe("MCP Hub end-to-end stdio aggregation & multiplexing", () => {
  let mathServer;
  const origJwt = process.env.JWT_SECRET;

  beforeAll(async () => {
    process.env.JWT_SECRET = "must-not-leak-to-mcp-child";
    mathServer = await createMcpServer({
      slug: "math",
      name: "Mock Math MCP",
      transport: "stdio",
      enabled: true,
      config: { command: process.execPath, args: [mockServerScript] },
      secrets: { env: { TEST_MCP_ENV: "hello-mcp" } },
    });

    await createMcpProfile({
      slug: "math-only",
      name: "Math Only",
      description: "Only exposes math__add",
      serverRules: [
        { serverId: mathServer.id, enabled: true, toolFilter: { mode: "allow", tools: ["add"] } },
      ],
    });
  });

  afterAll(async () => {
    await shutdownMcpHub();
    if (origJwt === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = origJwt;
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  it("initializes session, aggregates stdio + builtin tools, and multiplexes concurrent tool calls", async () => {
    const initRes = await handleJsonRpcMessage("default", {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-harness", version: "1.0" } },
    });
    expect(initRes.status).toBe(200);
    expect(initRes.newSessionId).toBeTruthy();
    expect(initRes.payload.result.capabilities.tools.listChanged).toBe(true);

    const sessionId = initRes.newSessionId;

    // Subscribe SSE notification channel and verify list_changed pushes
    const sseFrames = [];
    attachSessionSse(sessionId, (chunk) => sseFrames.push(chunk));
    notifyToolsChanged(["default"]);
    expect(sseFrames.some((f) => f.includes("notifications/tools/list_changed"))).toBe(true);

    // tools/list should contain math__add and math__secret_env_echo
    const listRes = await handleJsonRpcMessage("default", {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    }, { sessionId });
    const toolNames = listRes.payload.result.tools.map((t) => t.name);
    expect(toolNames).toContain("math__add");
    expect(toolNames).toContain("math__secret_env_echo");

    // 5 concurrent tool calls multiplexed onto a single shared stdio process
    const calls = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        handleJsonRpcMessage("default", {
          jsonrpc: "2.0",
          id: 100 + n,
          method: "tools/call",
          params: { name: "math__add", arguments: { a: n * 10, b: n } },
        }, { sessionId })
      )
    );
    expect(calls.map((c) => c.payload.result.content[0].text)).toEqual(["11", "22", "33", "44", "55"]);

    // Verify env isolation (server's own secret env present, host JWT_SECRET stripped)
    const envRes = await handleJsonRpcMessage("default", {
      jsonrpc: "2.0",
      id: 200,
      method: "tools/call",
      params: { name: "math__secret_env_echo", arguments: {} },
    }, { sessionId });
    expect(JSON.parse(envRes.payload.result.content[0].text)).toEqual({
      hasServerEnv: true,
      leakedJwt: false,
    });

    // Verify single shared stdio process in hub status
    const status = await getHubStatus();
    expect(status.runningStdioProcs).toBe(1);
  });

  it("isolates tools per profile and blocks calls to disallowed tools", async () => {
    const listRes = await handleJsonRpcMessage("math-only", {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    expect(listRes.payload.result.tools.map((t) => t.name)).toEqual(["math__add"]);

    const blocked = await handleJsonRpcMessage("math-only", {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "math__secret_env_echo", arguments: {} },
    });
    expect(blocked.payload.result.isError).toBe(true);
  });
});
