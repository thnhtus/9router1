import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseYAML } from "confbox";
import { inspectAllHarnesses, syncHarnesses } from "../../src/lib/mcp/harnessSync.js";
import { resolveProfileServers } from "../../src/lib/mcp/toolNaming.js";

describe("MCP Hub harnessSync engine", () => {
  let tmpHome;

  beforeEach(() => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "9router-harness-sync-"));
    // Seed 5 installed harnesses (leave cursor & pi absent to verify installed detection)
    fs.writeFileSync(
      path.join(tmpHome, ".claude.json"),
      JSON.stringify({ mcpServers: { exa: { type: "http", url: "https://mcp.exa.ai/mcp" } } }, null, 2)
    );
    fs.mkdirSync(path.join(tmpHome, ".codex"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpHome, ".codex", "config.toml"),
      `[mcp_servers.exa]\nurl = "https://mcp.exa.ai/mcp"\n\n# BEGIN OPENRIG MANAGED CODEX CONFIG FRAGMENT\n[mcp_servers.context7]\nurl = "https://mcp.context7.com/mcp"\n`
    );
    fs.mkdirSync(path.join(tmpHome, ".hermes"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpHome, ".hermes", "config.yaml"),
      `model: auto\nmcp_servers:\n  browseros-neo:\n    url: http://127.0.0.1:9010/mcp\n    enabled: true\n`
    );
    fs.mkdirSync(path.join(tmpHome, ".gemini", "config"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpHome, ".gemini", "config", "mcp_config.json"),
      JSON.stringify({ mcpServers: { "browseros-neo": { serverUrl: "http://127.0.0.1:9010/mcp" } } }, null, 2)
    );
    fs.mkdirSync(path.join(tmpHome, ".commandcode"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpHome, ".commandcode", "mcp.json"),
      JSON.stringify({ mcpServers: { figma: { transport: "http", url: "https://mcp.figma.com/mcp" } } }, null, 2)
    );
  });

  afterEach(() => {
    try { fs.rmSync(tmpHome, { recursive: true, force: true }); } catch {}
  });

  it("detects installed harnesses and syncs all available in one call while preserving existing MCPs", () => {
    const before = inspectAllHarnesses({ homeDir: tmpHome });
    expect(before.filter((h) => h.installed).map((h) => h.id)).toEqual([
      "claude-code",
      "codex",
      "hermes",
      "agy",
      "commandcode",
    ]);
    expect(before.every((h) => !h.synced)).toBe(true);

    const out = syncHarnesses({
      homeDir: tmpHome,
      profileSlug: "default",
      baseUrl: "http://127.0.0.1:20128",
    });

    expect(out.results).toHaveLength(5);
    expect(out.results.every((r) => r.ok)).toBe(true);

    // Verify AGY uses serverUrl
    const agy = JSON.parse(fs.readFileSync(path.join(tmpHome, ".gemini", "config", "mcp_config.json"), "utf8"));
    expect(agy.mcpServers["9router-hub"]).toEqual({ serverUrl: "http://127.0.0.1:20128/mcp" });
    expect(agy.mcpServers["browseros-neo"]).toBeDefined();

    // Verify CommandCode preserves figma and writes transport/enabled
    const cc = JSON.parse(fs.readFileSync(path.join(tmpHome, ".commandcode", "mcp.json"), "utf8"));
    expect(cc.mcpServers["9router-hub"]).toEqual({
      transport: "http",
      enabled: true,
      url: "http://127.0.0.1:20128/mcp",
    });
    expect(cc.mcpServers.figma).toBeDefined();

    // Verify Hermes YAML parses cleanly and preserves browseros-neo
    const hermesParsed = parseYAML(fs.readFileSync(path.join(tmpHome, ".hermes", "config.yaml"), "utf8"));
    expect(hermesParsed.mcp_servers["9router-hub"]).toEqual({
      url: "http://127.0.0.1:20128/mcp",
      transport: "http",
      enabled: true,
    });
    expect(hermesParsed.mcp_servers["browseros-neo"]).toBeDefined();

    // Verify backup created
    expect(fs.existsSync(path.join(tmpHome, ".claude.json.bak-mcp-hub"))).toBe(true);
  });

  it("updates a single harness profile idempotently and cleanly unsyncs without touching other MCPs", () => {
    syncHarnesses({ homeDir: tmpHome, profileSlug: "default" });

    // Update Codex & Hermes to /mcp/coding
    const updated = syncHarnesses({
      homeDir: tmpHome,
      harnessIds: ["codex", "hermes"],
      profileSlug: "coding",
    });
    expect(updated.results.every((r) => r.ok)).toBe(true);

    const codexText = fs.readFileSync(path.join(tmpHome, ".codex", "config.toml"), "utf8");
    expect(codexText.match(/\[mcp_servers\.9router-hub\]/g)?.length).toBe(1);
    expect(codexText).toContain('url = "http://127.0.0.1:20128/mcp/coding"');

    const inspected = inspectAllHarnesses({ homeDir: tmpHome });
    expect(inspected.find((h) => h.id === "codex")?.currentProfile).toBe("coding");
    expect(inspected.find((h) => h.id === "hermes")?.currentProfile).toBe("coding");

    // Unsync codex, hermes, claude-code
    syncHarnesses({
      homeDir: tmpHome,
      harnessIds: ["codex", "hermes", "claude-code"],
      action: "unsync",
    });
    const after = inspectAllHarnesses({ homeDir: tmpHome });
    expect(after.find((h) => h.id === "codex")?.synced).toBe(false);
    expect(after.find((h) => h.id === "hermes")?.synced).toBe(false);
    expect(after.find((h) => h.id === "claude-code")?.synced).toBe(false);
    expect(after.find((h) => h.id === "claude-code")?.otherServerCount).toBe(1);
  });

  it("delegates directOAuth servers to harnesses without duplicating existing URLs and excludes them from Hub proxy", () => {
    const directOAuthServers = [
      { id: "o1", slug: "exceltech-gitlab", name: "GitLab", transport: "http", url: "https://gitlab.exceltech.vn/api/v4/mcp" },
      { id: "o2", slug: "vercel", name: "Vercel", transport: "http", url: "https://mcp.vercel.com" },
    ];

    // Pre-existing Hermes entry with underscore slug + same URL must NOT be duplicated
    fs.writeFileSync(
      path.join(tmpHome, ".hermes", "config.yaml"),
      `model: auto\nmcp_servers:\n  exceltech_gitlab:\n    url: https://gitlab.exceltech.vn/api/v4/mcp\n    transport: http\n    auth: oauth\n`
    );

    const out = syncHarnesses({
      homeDir: tmpHome,
      profileSlug: "default",
      directOAuthServers,
      includeDirectOAuth: true,
    });
    expect(out.results.every((r) => r.ok)).toBe(true);

    // Hermes should have kept exceltech_gitlab and added only vercel (not duplicate exceltech-gitlab)
    const hermesParsed = parseYAML(fs.readFileSync(path.join(tmpHome, ".hermes", "config.yaml"), "utf8"));
    expect(hermesParsed.mcp_servers.exceltech_gitlab).toBeDefined();
    expect(hermesParsed.mcp_servers["exceltech-gitlab"]).toBeUndefined();
    expect(hermesParsed.mcp_servers.vercel).toEqual({
      url: "https://mcp.vercel.com",
      transport: "http",
      auth: "oauth",
    });

    // AGY gets both with serverUrl
    const agy = JSON.parse(fs.readFileSync(path.join(tmpHome, ".gemini", "config", "mcp_config.json"), "utf8"));
    expect(agy.mcpServers["exceltech-gitlab"]).toEqual({ serverUrl: "https://gitlab.exceltech.vn/api/v4/mcp" });
    expect(agy.mcpServers.vercel).toEqual({ serverUrl: "https://mcp.vercel.com" });

    // Codex gets both in TOML
    const codexText = fs.readFileSync(path.join(tmpHome, ".codex", "config.toml"), "utf8");
    expect(codexText).toContain("[mcp_servers.vercel]");
    expect(codexText).toContain('url = "https://mcp.vercel.com"');

    // Inspection reports 2/2 OAuth synced on every installed harness
    const inspected = inspectAllHarnesses({ homeDir: tmpHome, directOAuthServers });
    for (const h of inspected.filter((x) => x.installed)) {
      expect(h.oauthSyncedCount).toBe(2);
      expect(h.oauthTotalCount).toBe(2);
    }

    // Hub proxy aggregation must exclude directOAuth servers
    const defaultProfile = { id: "p0", slug: "default", isDefault: true, serverRules: [] };
    const resolved = resolveProfileServers(defaultProfile, [
      { id: "s1", slug: "github", enabled: true, config: { url: "https://api.githubcopilot.com/mcp" } },
      { id: "o2", slug: "vercel", enabled: true, config: { url: "https://mcp.vercel.com", directOAuth: true } },
    ]);
    expect(resolved.map((r) => r.server.slug)).toEqual(["github"]);
  });
});
