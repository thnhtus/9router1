import { describe, it, expect } from "vitest";
import { codeModeResources, codeModeResourceTarget } from "@/lib/mcp/codeMode/index.js";

const profile = { slug: "demo", name: "Demo", codeMode: { enabled: true } };
const on = { enabled: true };

describe("codeModeResources", () => {
  it("exposes the TS and JSON API surfaces for the profile slug", () => {
    const resources = codeModeResources(profile);
    expect(resources.map((r) => r.uri)).toEqual([
      "9router://code-mode/demo/api.d.ts",
      "9router://code-mode/demo/api.json",
    ]);
    expect(resources[0].mimeType).toBe("text/typescript");
    expect(resources[1].mimeType).toBe("application/json");
    expect(resources[0].description).toMatch(/DATA ONLY/);
  });

  it("falls back to the default slug and URL-encodes it", () => {
    const [r] = codeModeResources({});
    expect(r.uri).toBe("9router://code-mode/default/api.d.ts");
  });
});

describe("codeModeResourceTarget", () => {
  it("maps both URIs back to their format", () => {
    expect(codeModeResourceTarget(profile, "9router://code-mode/demo/api.d.ts", on)).toMatchObject({ format: "ts" });
    expect(codeModeResourceTarget(profile, "9router://code-mode/demo/api.json", on)).toMatchObject({ format: "json" });
  });

  it("returns null when Code Mode is disabled or the URI is foreign", () => {
    expect(codeModeResourceTarget(profile, "9router://code-mode/demo/api.d.ts", { enabled: false })).toBe(null);
    expect(codeModeResourceTarget(profile, "9router://code-mode/other/api.d.ts", on)).toBe(null);
    expect(codeModeResourceTarget(profile, "file:///dev/null", on)).toBe(null);
  });
});
