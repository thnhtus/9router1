import { describe, it, expect } from "vitest";
import { runInSandbox, sandboxAvailability } from "@/lib/mcp/codeMode/sandbox.js";

const limits = { timeoutMs: 2000, maxOutputChars: 5000, maxCallsPerRun: 10 };

function nsSpec() {
  return { demo: { echo: "demo__echo", fail: "demo__fail" } };
}

function callTool(exposed, args) {
  if (exposed === "demo__echo") return Promise.resolve({ content: [{ type: "text", text: `echo:${args?.v}` }] });
  if (exposed === "demo__fail") {
    const e = new Error("upstream boom");
    e.code = "TOOL_ERROR";
    return Promise.reject(e);
  }
  const e = new Error(`unknown tool ${exposed}`);
  e.code = "TOOL_NOT_ALLOWED";
  return Promise.reject(e);
}

describe("code-mode sandbox (isolated-vm)", () => {
  it("is available on this host", async () => {
    const a = await sandboxAvailability();
    expect(a["isolated-vm"].available).toBe(true);
  });

  it("runs code, returns value and captures console", async () => {
    const r = await runInSandbox({
      code: "console.log('hello'); return 1 + 1;",
      nsSpec: nsSpec(), limits, callTool, backend: "isolated-vm",
    });
    expect(r.ok).toBe(true);
    expect(r.output).toContain("2");
    expect(r.output).toContain("hello");
  });

  it("calls upstream tools through mcp namespace", async () => {
    const r = await runInSandbox({
      code: "const a = await mcp.demo.echo({ v: 7 }); return text(a);",
      nsSpec: nsSpec(), limits, callTool, backend: "isolated-vm",
    });
    expect(r.ok).toBe(true);
    expect(r.output).toContain("echo:7");
    expect(r.calls).toBe(1);
  });

  it("propagates tool errors with code", async () => {
    const r = await runInSandbox({
      code: "try { await mcp.demo.fail({}); } catch (e) { return e.code + ':' + e.message; }",
      nsSpec: nsSpec(), limits, callTool, backend: "isolated-vm",
    });
    expect(r.ok).toBe(true);
    expect(r.output).toContain("TOOL_ERROR:upstream boom");
  });

  it("has no require/process/fetch inside the isolate", async () => {
    const r = await runInSandbox({
      code: "return JSON.stringify([typeof require, typeof process, typeof fetch, typeof queueMicrotask]);",
      nsSpec: nsSpec(), limits, callTool, backend: "isolated-vm",
    });
    expect(r.ok).toBe(true);
    expect(r.output).toContain('"undefined","undefined","undefined"');
  });

  it("blocks calls not in nsSpec", async () => {
    const r = await runInSandbox({
      code: "try { await mcp.demo.echo({}); await mcp.call('evil__x', {}); } catch (e) { return 'code=' + e.code; }",
      nsSpec: nsSpec(), limits, callTool, backend: "isolated-vm",
    });
    expect(r.ok).toBe(true);
    expect(r.output).toContain("code=TOOL_NOT_ALLOWED");
  });

  it("maps syntax errors", async () => {
    const r = await runInSandbox({ code: "return (;", nsSpec: nsSpec(), limits, callTool, backend: "isolated-vm" });
    expect(r.ok).toBe(false);
    expect(r.error.code).toBe("SYNTAX_ERROR");
  });

  it("times out infinite loops", async () => {
    const t0 = Date.now();
    const r = await runInSandbox({ code: "while (true) {}", nsSpec: nsSpec(), limits: { ...limits, timeoutMs: 600 }, callTool, backend: "isolated-vm" });
    expect(r.ok).toBe(false);
    expect(["TIMEOUT", "SANDBOX_OOM"]).toContain(r.error.code);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it("enforces maxCallsPerRun", async () => {
    const r = await runInSandbox({
      code: "for (let i = 0; i < 20; i++) { try { await mcp.demo.echo({ v: i }); } catch (e) { return 'stopped:' + e.code; } } return 'no-stop';",
      nsSpec: nsSpec(), limits: { ...limits, maxCallsPerRun: 3 }, callTool, backend: "isolated-vm",
    });
    expect(r.output).toContain("stopped:LIMIT_CALLS");
  });

  it("truncates large output", async () => {
    const r = await runInSandbox({
      code: "console.log('x'.repeat(9000)); return 'done';",
      nsSpec: nsSpec(), limits: { ...limits, maxOutputChars: 1000 }, callTool, backend: "isolated-vm",
    });
    expect(r.ok).toBe(true);
    expect(r.truncated).toBe(true);
    expect(r.output.length).toBeLessThanOrEqual(1100);
  });

  it("applies redaction to output", async () => {
    const r = await runInSandbox({
      code: "return 'token=SECRET_ABC_123';",
      nsSpec: nsSpec(), limits, callTool, backend: "isolated-vm",
      redact: (s) => s.replace(/SECRET_ABC_123/g, "[redacted]"),
    });
    expect(r.output).toContain("[redacted]");
    expect(r.output).not.toContain("SECRET_ABC_123");
  });

  it("vm fallback still works when explicitly selected", async () => {
    const r = await runInSandbox({
      code: "const a = await mcp.demo.echo({ v: 1 }); return text(a);",
      nsSpec: nsSpec(), limits, callTool, backend: "vm", allowVm: true,
    });
    expect(r.ok).toBe(true);
    expect(r.output).toContain("echo:1");
  });
});
