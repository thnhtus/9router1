import { describe, it, expect, vi } from "vitest";
import {
  GET_API_TOOL, RUN_CODE_TOOL, isReservedToolName, reservedToolDefs,
  handleCodeModeCall, codeModeSummary, buildProfileApi, visibleTools,
} from "@/lib/mcp/codeMode/index.js";

const profile = { slug: "demo", name: "Demo", codeMode: { enabled: true, sandbox: "isolated-vm", expose: "both" } };
const disabled = { slug: "off", name: "Off", codeMode: {} };

function tools() {
  return [{ name: "demo__echo", description: "echo", inputSchema: { type: "object", properties: { v: { type: "string" } } } }];
}
function routeMap() {
  return new Map([["demo__echo", { server: { id: "s1", slug: "demo" }, originalName: "echo" }]]);
}
const api = () => ({ apiText: "declare const mcp: ...", jsonText: '{"mcp":{}}', nsSpec: { demo: { echo: "demo__echo" } }, hash: "abc123" });

describe("code-mode orchestrator", () => {
  it("reserves exactly the two synthetic names", () => {
    expect(isReservedToolName(RUN_CODE_TOOL)).toBe(true);
    expect(isReservedToolName(GET_API_TOOL)).toBe(true);
    expect(isReservedToolName("9router__run_code_evil")).toBe(false);
    expect(isReservedToolName("demo__echo")).toBe(false);
    expect(reservedToolDefs()).toHaveLength(2);
  });

  it("refuses when the profile has code mode disabled", async () => {
    const r = await handleCodeModeCall({ profile: disabled, toolName: RUN_CODE_TOOL, args: { code: "return 1" }, getApi: api, callTool: vi.fn() });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("not enabled");
  });

  it("returns TS declarations from get_code_api", async () => {
    const r = await handleCodeModeCall({ profile, toolName: GET_API_TOOL, args: {}, getApi: api, callTool: vi.fn() });
    expect(r.isError).toBe(false);
    expect(r.content[0].text).toContain("declare const mcp");
  });

  it("returns JSON manifest when format=json", async () => {
    const r = await handleCodeModeCall({ profile, toolName: GET_API_TOOL, args: { format: "json" }, getApi: api, callTool: vi.fn() });
    expect(r.content[0].text).toContain('"mcp"');
  });

  it("runs code and reports call count", async () => {
    const callTool = vi.fn(async () => ({ content: [{ type: "text", text: "hi" }] }));
    const r = await handleCodeModeCall({
      profile, toolName: RUN_CODE_TOOL,
      args: { code: "const r = await mcp.demo.echo({ v: 'x' }); return text(r);" },
      getApi: api, callTool, sessionId: "sess-1",
    });
    expect(r.isError).toBe(false);
    expect(r.content[0].text).toContain("[ok] 1 call(s)");
    expect(r.content[0].text).toContain("hi");
  });

  it("returns isError with the error code on failure", async () => {
    const r = await handleCodeModeCall({
      profile, toolName: RUN_CODE_TOOL, args: { code: "throw new Error('boom')" },
      getApi: api, callTool: vi.fn(), sessionId: "sess-2",
    });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("RUNTIME_ERROR");
    expect(r.content[0].text).toContain("boom");
  });

  it("rejects empty and oversized code", async () => {
    const empty = await handleCodeModeCall({ profile, toolName: RUN_CODE_TOOL, args: { code: "   " }, getApi: api, callTool: vi.fn() });
    expect(empty.isError).toBe(true);
    expect(empty.content[0].text).toContain("non-empty");

    const big = await handleCodeModeCall({ profile, toolName: RUN_CODE_TOOL, args: { code: "x".repeat(200001) }, getApi: api, callTool: vi.fn() });
    expect(big.isError).toBe(true);
    expect(big.content[0].text).toContain("exceeds");
  });

  it("rate limits to 20 runs per minute per session", async () => {
    let last;
    for (let i = 0; i < 21; i++) {
      last = await handleCodeModeCall({
        profile, toolName: RUN_CODE_TOOL, args: { code: "return 1" },
        getApi: api, callTool: vi.fn(), sessionId: "rate-sess",
      });
    }
    expect(last.isError).toBe(true);
    expect(last.content[0].text).toContain("Rate limited");
  });

  it("runs TypeScript code through the default quickjs sandbox", async () => {
    const qjsProfile = { slug: "demo", name: "Demo", codeMode: { enabled: true, expose: "both" } };
    const callTool = vi.fn(async () => ({ content: [{ type: "text", text: "ts-hi" }] }));
    const r = await handleCodeModeCall({
      profile: qjsProfile, toolName: RUN_CODE_TOOL,
      args: { code: "const r: { content: Array<{ text: string }> } = await mcp.demo.echo({ v: 'x' }); return text(r);" },
      getApi: api, callTool, sessionId: "sess-ts",
    });
    expect(r.isError).toBe(false);
    expect(r.content[0].text).toContain("[ok] 1 call(s)");
    expect(r.content[0].text).toContain("ts-hi");
  });

  it("summarises config with defaults applied", () => {
    const s = codeModeSummary(profile);
    expect(s.enabled).toBe(true);
    expect(s.expose).toBe("both");
    expect(s.sandbox).toBe("isolated-vm");
    expect(s.timeoutMs).toBeGreaterThan(0);
  });

  it("builds a tool API from a routeMap", () => {
    const built = buildProfileApi({ slug: "demo", name: "Demo", codeMode: {} }, tools(), routeMap());
    expect(built.nsSpec.demo.echo).toBe("demo__echo");
    expect(built.apiText).toContain("mcp");
    expect(built.hash).toMatch(/^[0-9a-f]{12}$/);
  });
});

describe("visibleTools", () => {
  const exposed = () => [
    { name: "demo__echo" },
    { name: RUN_CODE_TOOL },
    { name: GET_API_TOOL },
  ];

  it("drops shadowing and duplicate reserved names in both mode", () => {
    const names = visibleTools(exposed(), profile.codeMode).map(t => t.name);
    expect(names).toEqual(["demo__echo", GET_API_TOOL, RUN_CODE_TOOL]);
  });

  it("keeps only the two synthetic tools in code_only", () => {
    const names = visibleTools(exposed(), { enabled: true, expose: "code_only" }).map(t => t.name);
    expect(names).toEqual([GET_API_TOOL, RUN_CODE_TOOL]);
  });

  it("passes upstream tools through untouched when disabled", () => {
    const upstream = [{ name: "demo__echo" }, { name: "other__x" }];
    expect(visibleTools(upstream, {}).map(t => t.name)).toEqual(["demo__echo", "other__x"]);
  });
});

describe("buildProfileApi cache invalidation", () => {
  it("invalidates cache when tool name or schema changes with same tool count", () => {
    const p = { slug: "cache-test", name: "Cache Test", codeMode: { enabled: true } };
    const r1 = new Map([["cache-test__a", { server: { id: "s1", slug: "cache-test" }, originalName: "a" }]]);
    const t1 = [{ name: "cache-test__a", description: "first", inputSchema: { type: "object", properties: { x: { type: "string" } } } }];
    const api1 = buildProfileApi(p, t1, r1);

    // Same count (1), renamed tool
    const r2 = new Map([["cache-test__b", { server: { id: "s1", slug: "cache-test" }, originalName: "b" }]]);
    const t2 = [{ name: "cache-test__b", description: "first", inputSchema: { type: "object", properties: { x: { type: "string" } } } }];
    const api2 = buildProfileApi(p, t2, r2);
    expect(api2.hash).not.toBe(api1.hash);
    expect(api2.nsSpec.cache_test.b).toBe("cache-test__b");

    // Same count (1), same name, changed schema
    const t3 = [{ name: "cache-test__b", description: "first", inputSchema: { type: "object", properties: { y: { type: "number" } } } }];
    const api3 = buildProfileApi(p, t3, r2);
    expect(api3.hash).not.toBe(api2.hash);
    expect(api3.apiText).toContain("y?: number;");

    // Server filter must not overwrite full profile cache
    const filtered = buildProfileApi(p, t3, r2, { server: "nonexistent" });
    expect(filtered.toolCount).toBe(0);
    const api3Again = buildProfileApi(p, t3, r2);
    expect(api3Again.hash).toBe(api3.hash);
  });
});

describe("TRUST_LOCAL fail-closed vm fallback", () => {
  it("blocks vm backend when MCP_CODE_MODE_TRUST_LOCAL is unset", async () => {
    const prev = process.env.MCP_CODE_MODE_TRUST_LOCAL;
    try {
      delete process.env.MCP_CODE_MODE_TRUST_LOCAL;
      vi.resetModules();
      const { handleCodeModeCall: runCall, RUN_CODE_TOOL: tool } = await import("@/lib/mcp/codeMode/index.js");
      const vmProfile = { slug: "vm-off", name: "VM Off", codeMode: { enabled: true, sandbox: "vm" } };
      const res = await runCall({
        profile: vmProfile,
        toolName: tool,
        args: { code: "return 1;" },
        getApi: api,
        callTool: vi.fn(),
        sessionId: "trust-local-off",
      });
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toContain("SANDBOX_INSECURE_FOR_REMOTE");
    } finally {
      if (prev === undefined) delete process.env.MCP_CODE_MODE_TRUST_LOCAL;
      else process.env.MCP_CODE_MODE_TRUST_LOCAL = prev;
      vi.resetModules();
    }
  });

  it("allows vm backend when MCP_CODE_MODE_TRUST_LOCAL=1", async () => {
    const prev = process.env.MCP_CODE_MODE_TRUST_LOCAL;
    try {
      process.env.MCP_CODE_MODE_TRUST_LOCAL = "1";
      vi.resetModules();
      const { handleCodeModeCall: runCall, RUN_CODE_TOOL: tool } = await import("@/lib/mcp/codeMode/index.js");
      const vmProfile = { slug: "vm-on", name: "VM On", codeMode: { enabled: true, sandbox: "vm" } };
      const res = await runCall({
        profile: vmProfile,
        toolName: tool,
        args: { code: "return 42;" },
        getApi: api,
        callTool: vi.fn(),
        sessionId: "trust-local-on",
      });
      expect(res.isError).toBe(false);
      expect(res.content[0].text).toContain("42");
    } finally {
      if (prev === undefined) delete process.env.MCP_CODE_MODE_TRUST_LOCAL;
      else process.env.MCP_CODE_MODE_TRUST_LOCAL = prev;
      vi.resetModules();
    }
  });
});
