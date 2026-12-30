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

  it("runs TypeScript inside isolated-vm too", async () => {
    const r = await runInSandbox({
      code: "interface Res { out: string } const a: Res = { out: text(await mcp.demo.echo({ v: 'ts' })) }; return a.out;",
      nsSpec: nsSpec(), limits, callTool, backend: "isolated-vm",
    });
    expect(r.ok).toBe(true);
    expect(r.output).toContain("echo:ts");
  });
});

describe("code-mode sandbox (quickjs child process)", () => {
  it("is available on this host", async () => {
    const a = await sandboxAvailability();
    expect(a.quickjs.available).toBe(true);
  });

  it("runs plain JS, returns value and captures console", async () => {
    const r = await runInSandbox({
      code: "console.log('hello-qjs'); return 2 + 3;",
      nsSpec: nsSpec(), limits: { ...limits, timeoutMs: 5000 }, callTool, backend: "quickjs",
    });
    expect(r.ok).toBe(true);
    expect(r.output).toContain("5");
    expect(r.output).toContain("hello-qjs");
  });

  it("runs TypeScript (interface, type, annotations, as, enum, generics)", async () => {
    const tsCode = `
      interface EchoInput { v: string; }
      type Out = { msg: string };
      enum Tag { OK = "ok" }
      const id = <T,>(x: T): T => x;
      const input = { v: id<string>(Tag.OK) } as EchoInput;
      const res = await mcp.demo.echo(input);
      const out: Out = { msg: text(res) };
      return out.msg;
    `;
    const r = await runInSandbox({
      code: tsCode,
      nsSpec: nsSpec(), limits: { ...limits, timeoutMs: 5000 }, callTool, backend: "quickjs",
    });
    expect(r.ok).toBe(true);
    expect(r.output).toContain("echo:ok");
    expect(r.calls).toBe(1);
  });

  it("keeps every result when one parallel call fails", async () => {
    const r = await runInSandbox({
      code: `
        const [a, b] = await Promise.allSettled([mcp.demo.echo({ v: 1 }), mcp.demo.fail({})]);
        return text(a.value) + ',' + b.status + ':' + b.reason.code;
      `,
      nsSpec: nsSpec(), limits: { ...limits, timeoutMs: 5000 }, callTool, backend: "quickjs",
    });
    expect(r.ok).toBe(true);
    expect(r.output).toContain("echo:1,rejected:TOOL_ERROR");
    expect(r.calls).toBe(2);
  });

  it("rejects calls past maxCallsPerRun across parallel calls", async () => {
    let invoked = 0;
    const countingCall = (exposed, args) => {
      invoked += 1;
      return callTool(exposed, args);
    };
    const r = await runInSandbox({
      code: "const rs = await Promise.allSettled([...Array(6)].map(() => mcp.demo.echo({ v: 1 }))); return rs.map((x) => x.status === 'rejected' ? x.reason.code : 'ok').join(',');",
      nsSpec: nsSpec(), limits: { ...limits, timeoutMs: 5000, maxCallsPerRun: 3 }, callTool: countingCall, backend: "quickjs",
    });
    expect(r.ok).toBe(true);
    expect(invoked).toBe(3);
    expect(r.output).toContain("LIMIT_CALLS");
  });

  it("runs parallel calls concurrently in isolated-vm", async () => {
    let inFlight = 0;
    let peak = 0;
    const slowCall = async (exposed, args) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 50));
      inFlight -= 1;
      return { content: [{ type: "text", text: `echo:${args?.v}` }] };
    };
    const r = await runInSandbox({
      code: "await Promise.all([mcp.demo.echo({ v: 1 }), mcp.demo.echo({ v: 2 }), mcp.demo.echo({ v: 3 })]);",
      nsSpec: nsSpec(), limits: { ...limits, timeoutMs: 5000 }, callTool: slowCall, backend: "isolated-vm",
    });
    expect(r.ok).toBe(true);
    expect(r.calls).toBe(3);
    expect(peak).toBeGreaterThan(1);
  });

  it("supports concurrent tool calls via Promise.all", async () => {
    const r = await runInSandbox({
      code: "const [a, b] = await Promise.all([mcp.demo.echo({ v: 1 }), mcp.demo.echo({ v: 2 })]); return text(a) + ',' + text(b);",
      nsSpec: nsSpec(), limits: { ...limits, timeoutMs: 5000 }, callTool, backend: "quickjs",
    });
    expect(r.ok).toBe(true);
    expect(r.output).toContain("echo:1,echo:2");
    expect(r.calls).toBe(2);
  });

  it("propagates tool errors with code", async () => {
    const r = await runInSandbox({
      code: "try { await mcp.demo.fail({}); } catch (e) { return e.code + ':' + e.message; }",
      nsSpec: nsSpec(), limits: { ...limits, timeoutMs: 5000 }, callTool, backend: "quickjs",
    });
    expect(r.ok).toBe(true);
    expect(r.output).toContain("TOOL_ERROR:upstream boom");
  });

  it("has no require/process/fetch/Buffer inside QuickJS", async () => {
    const r = await runInSandbox({
      code: "return JSON.stringify([typeof require, typeof process, typeof fetch, typeof Buffer]);",
      nsSpec: nsSpec(), limits: { ...limits, timeoutMs: 5000 }, callTool, backend: "quickjs",
    });
    expect(r.ok).toBe(true);
    expect(r.output).toContain('["undefined","undefined","undefined","undefined"]');
  });

  it("isolates child process with empty env", async () => {
    process.env.__CM_TEST_SECRET = "TOP_SECRET_VALUE";
    try {
      const r = await runInSandbox({
        code: "return typeof process === 'undefined' ? 'no-process' : JSON.stringify(process.env);",
        nsSpec: nsSpec(), limits: { ...limits, timeoutMs: 5000 }, callTool, backend: "quickjs",
      });
      expect(r.ok).toBe(true);
      expect(r.output).toContain("no-process");
      expect(r.output).not.toContain("TOP_SECRET_VALUE");
    } finally {
      delete process.env.__CM_TEST_SECRET;
    }
  });

  it("blocks calls not in nsSpec", async () => {
    const r = await runInSandbox({
      code: "try { await mcp.call('evil__x', {}); } catch (e) { return 'code=' + e.code; }",
      nsSpec: nsSpec(), limits: { ...limits, timeoutMs: 5000 }, callTool, backend: "quickjs",
    });
    expect(r.ok).toBe(true);
    expect(r.output).toContain("code=TOOL_NOT_ALLOWED");
  });

  it("maps syntax errors for invalid JS/TS", async () => {
    const r = await runInSandbox({
      code: "const x: string = (;",
      nsSpec: nsSpec(), limits: { ...limits, timeoutMs: 5000 }, callTool, backend: "quickjs",
    });
    expect(r.ok).toBe(false);
    expect(r.error.code).toBe("SYNTAX_ERROR");
  });

  it("times out infinite loops", async () => {
    const t0 = Date.now();
    const r = await runInSandbox({
      code: "while (true) {}",
      nsSpec: nsSpec(), limits: { ...limits, timeoutMs: 600 }, callTool, backend: "quickjs",
    });
    expect(r.ok).toBe(false);
    expect(["TIMEOUT", "SANDBOX_OOM"]).toContain(r.error.code);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it("enforces maxCallsPerRun", async () => {
    const r = await runInSandbox({
      code: "for (let i = 0; i < 20; i++) { try { await mcp.demo.echo({ v: i }); } catch (e) { return 'stopped:' + e.code; } } return 'no-stop';",
      nsSpec: nsSpec(), limits: { ...limits, timeoutMs: 5000, maxCallsPerRun: 3 }, callTool, backend: "quickjs",
    });
    expect(r.ok).toBe(true);
    expect(r.output).toContain("stopped:LIMIT_CALLS");
  });

  it("truncates large output", async () => {
    const r = await runInSandbox({
      code: "console.log('x'.repeat(9000)); return 'done';",
      nsSpec: nsSpec(), limits: { ...limits, timeoutMs: 5000, maxOutputChars: 1000 }, callTool, backend: "quickjs",
    });
    expect(r.ok).toBe(true);
    expect(r.truncated).toBe(true);
    expect(r.output.length).toBeLessThanOrEqual(1100);
  });

  it("applies redaction to output", async () => {
    const r = await runInSandbox({
      code: "return 'token=SECRET_ABC_123';",
      nsSpec: nsSpec(), limits: { ...limits, timeoutMs: 5000 }, callTool, backend: "quickjs",
      redact: (s) => s.replace(/SECRET_ABC_123/g, "[redacted]"),
    });
    expect(r.ok).toBe(true);
    expect(r.output).toContain("[redacted]");
    expect(r.output).not.toContain("SECRET_ABC_123");
  });
});

describe("code-mode sandbox contracts & defaults", () => {
  it("defaults allowVm to false (fail-closed) when omitted", async () => {
    const r = await runInSandbox({
      code: "return 1;",
      nsSpec: nsSpec(), limits, callTool, backend: "vm",
    });
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe("SANDBOX_INSECURE_FOR_REMOTE");
  });

  it("mcp.listTools() returns string[] across quickjs and vm backends", async () => {
    const qjs = await runInSandbox({
      code: "return await mcp.listTools();",
      nsSpec: nsSpec(), limits: { ...limits, timeoutMs: 5000 }, callTool, backend: "quickjs",
    });
    expect(qjs.ok).toBe(true);
    const qjsTools = JSON.parse(qjs.output);
    expect(Array.isArray(qjsTools)).toBe(true);
    expect(qjsTools.every((x) => typeof x === "string")).toBe(true);
    expect(qjsTools).toContain("echo");

    const vmRes = await runInSandbox({
      code: "return await mcp.listTools();",
      nsSpec: nsSpec(), limits, callTool, backend: "vm", allowVm: true,
    });
    expect(vmRes.ok).toBe(true);
    const vmTools = JSON.parse(vmRes.output);
    expect(vmTools).toEqual(qjsTools);
  });

  it("prepareCode returns TS_STRIP_UNAVAILABLE when no stripper is available", async () => {
    const { prepareCode } = await import("@/lib/mcp/codeMode/tsStrip.js");
    const r = await prepareCode("const x: number = 1; return x;", {
      stripTs: true,
      getTransform: async () => null,
      getNodeStrip: async () => null,
    });
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe("TS_STRIP_UNAVAILABLE");
  });
});
