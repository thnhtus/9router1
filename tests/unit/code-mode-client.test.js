import { describe, it, expect, vi } from "vitest";
import { createTransport, toolResultText } from "../../packages/code-mode-client/src/transport.js";
import { createCodeModeRuntime } from "../../packages/code-mode-client/src/runtime.js";
import { CodeModeClient } from "../../packages/code-mode-client/src/index.js";

function jsonResponse(payload, { sessionId = null, status = 200 } = {}) {
  const headers = { get: (k) => (k.toLowerCase() === "mcp-session-id" ? sessionId : null) };
  return {
    ok: status >= 200 && status < 300,
    status,
    headers,
    text: async () => (payload === null ? "" : JSON.stringify(payload)),
  };
}

describe("code-mode-client transport", () => {
  it("logs in, keeps the session id, and sends it on later calls", async () => {
    const calls = [];
    const fetchImpl = vi.fn(async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, headers: init.headers, body });
      if (body.method === "initialize") {
        return jsonResponse(
          { jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "hub" } } },
          { sessionId: "sess-1" }
        );
      }
      if (body.method === "notifications/initialized") return jsonResponse(null, { status: 202 });
      return jsonResponse({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "demo__echo" }] } });
    });

    const t = createTransport({ baseUrl: "http://hub.local", profile: "work", fetchImpl });
    const info = await t.initialize();
    expect(info.sessionId).toBe("sess-1");
    expect(info.serverInfo.name).toBe("hub");
    expect(calls[0].url).toBe("http://hub.local/api/mcp-gateway/work");

    const tools = await t.listTools();
    expect(tools).toEqual([{ name: "demo__echo" }]);
    expect(calls.at(-1).headers["mcp-session-id"]).toBe("sess-1");
  });

  it("surfaces JSON-RPC errors with their code", async () => {
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body);
      return jsonResponse({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
    };
    const t = createTransport({ baseUrl: "http://hub.local", fetchImpl });
    await expect(t.request("nope", {})).rejects.toMatchObject({ code: -32601, message: "Method not found" });
  });

  it("treats an unsupported resources/list as no resources", async () => {
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body);
      return jsonResponse({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
    };
    const t = createTransport({ baseUrl: "http://hub.local", fetchImpl });
    await expect(t.listResources()).resolves.toEqual([]);
  });

  it("joins text blocks and ignores non-text ones", () => {
    expect(toolResultText({ content: [{ type: "text", text: "a" }, { type: "image" }, { type: "text", text: "b" }] })).toBe("a\nb");
    expect(toolResultText({})).toBe("");
  });
});

describe("code-mode-client runtime", () => {
  const nsSpec = { demo: { echo: "demo__echo", boom: "demo__boom" } };

  it("returns values and captures console output", async () => {
    const rt = createCodeModeRuntime({ nsSpec, callTool: async () => ({ content: [] }) });
    const r = await rt.run('console.log("hi"); return 2 + 3;');
    expect(r).toMatchObject({ ok: true, calls: 0 });
    expect(r.output).toContain("5");
    expect(r.output).toContain("hi");
  });

  it("proxies namespaced calls and counts them", async () => {
    const callTool = vi.fn(async () => ({ content: [{ type: "text", text: "pong" }] }));
    const rt = createCodeModeRuntime({ nsSpec, callTool });
    const r = await rt.run('const res = await mcp.demo.echo({ msg: "ping" }); return text(res);');
    expect(r.ok).toBe(true);
    expect(r.output).toBe("pong");
    expect(r.calls).toBe(1);
    expect(callTool).toHaveBeenCalledWith("demo__echo", { msg: "ping" });
  });

  it("fails on LIMIT_CALLS and RUNTIME_ERROR without leaking internals", async () => {
    const rt = createCodeModeRuntime({ nsSpec, limits: { maxCalls: 2 }, callTool: async () => ({}) });
    const limited = await rt.run("await mcp.demo.echo({}); await mcp.demo.echo({}); await mcp.demo.echo({});");
    expect(limited.ok).toBe(false);
    expect(limited.error).toContain("LIMIT_CALLS");

    const boom = await rt.run("throw new Error('nope');");
    expect(boom.ok).toBe(false);
    expect(boom.error).toBe("RUNTIME_ERROR: nope");
  });

  it("rejects empty code and truncates oversized output", async () => {
    const rt = createCodeModeRuntime({ nsSpec, limits: { maxOutputChars: 2000 }, callTool: async () => ({}) });
    expect((await rt.run("  ")).error).toContain("INVALID_ARGS");
    const big = await rt.run('return "x".repeat(5000);');
    expect(big.ok).toBe(true);
    expect(big.output.length).toBeLessThan(2100);
    expect(big.output).toContain("truncated");
  });

  it("does not expose node globals", async () => {
    const rt = createCodeModeRuntime({ nsSpec, callTool: async () => ({}) });
    const r = await rt.run("return [typeof require, typeof process, typeof fetch].join(',');");
    expect(r.output).toBe("undefined,undefined,undefined");
  });
});

describe("code-mode-client end to end (fake hub)", () => {
  it("auto-loads nsSpec from the code-mode resource and runs a snippet", async () => {
    const manifest = { profile: "default", hash: "abc", nsSpec: { demo: { echo: "demo__echo" } } };
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body);
      if (body.method === "initialize") {
        return jsonResponse({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "hub" } } }, { sessionId: "s" });
      }
      if (body.method === "notifications/initialized") return jsonResponse(null, { status: 202 });
      if (body.method === "tools/list") {
        return jsonResponse({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "demo__echo" }, { name: "9router__run_code" }] } });
      }
      if (body.method === "resources/read") {
        return jsonResponse({ jsonrpc: "2.0", id: body.id, result: { contents: [{ uri: body.params.uri, mimeType: "application/json", text: JSON.stringify(manifest) }] } });
      }
      if (body.method === "tools/call") {
        expect(body.params.name).toBe("demo__echo");
        return jsonResponse({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: "ok!" }] } });
      }
      return jsonResponse({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
    };

    const client = new CodeModeClient({ baseUrl: "http://hub.local", fetchImpl });
    const init = await client.initialize();
    expect(init.serverInfo.name).toBe("hub");
    expect(client.availableTools()).toEqual([{ exposed: "demo__echo", ns: "demo", fn: "echo" }]);

    const r = await client.run('return text(await mcp.demo.echo({ q: 1 }));');
    expect(r).toMatchObject({ ok: true, output: "ok!", calls: 1 });
  });
});
