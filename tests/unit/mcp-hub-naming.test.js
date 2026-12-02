import { describe, it, expect } from "vitest";
import {
  makeExposedToolName,
  matchesToolFilter,
  resolveProfileServers,
  aggregateProfileTools,
  MAX_EXPOSED_TOOL_NAME_LEN,
} from "../../src/lib/mcp/toolNaming.js";
import { filterToolResult } from "../../src/lib/mcp/outputFilter.js";

describe("MCP Hub tool naming & filtering", () => {
  it("prefixes tool names with serverSlug__", () => {
    expect(makeExposedToolName("github", "create_issue")).toBe("github__create_issue");
  });

  it("deterministically truncates tool names longer than 64 chars", () => {
    const longName = "very_long_upstream_mcp_tool_name_that_exceeds_sixty_four_characters_easily";
    const a = makeExposedToolName("super-long-server", longName);
    const b = makeExposedToolName("super-long-server", longName);
    expect(a).toBe(b);
    expect(a.length).toBeLessThanOrEqual(MAX_EXPOSED_TOOL_NAME_LEN);
    expect(a.startsWith("super-long-server__")).toBe(true);
    expect(a).toMatch(/_[0-9a-f]{6}$/);
  });

  it("evaluates all / allow / deny tool filters", () => {
    expect(matchesToolFilter({ mode: "all", tools: [] }, "anything")).toBe(true);
    expect(matchesToolFilter({ mode: "allow", tools: ["read"] }, "read")).toBe(true);
    expect(matchesToolFilter({ mode: "allow", tools: ["read"] }, "write")).toBe(false);
    expect(matchesToolFilter({ mode: "deny", tools: ["delete"] }, "delete")).toBe(false);
    expect(matchesToolFilter({ mode: "deny", tools: ["delete"] }, "read")).toBe(true);
  });

  it("resolves default profile with empty rules to all enabled servers", () => {
    const servers = [
      { id: "s1", slug: "gh", name: "GitHub", enabled: true },
      { id: "s2", slug: "fs", name: "FS", enabled: false },
      { id: "s3", slug: "mem", name: "Memory", enabled: true },
    ];
    const defaultProfile = { id: "p0", slug: "default", isDefault: true, serverRules: [] };
    const resolved = resolveProfileServers(defaultProfile, servers);
    expect(resolved.map((r) => r.server.id)).toEqual(["s1", "s3"]);
  });

  it("resolves custom profile using explicit serverRules and enforces server + profile filters", () => {
    const servers = [
      { id: "s1", slug: "gh", name: "GitHub", enabled: true, toolFilter: { mode: "deny", tools: ["delete_repo"] } },
      { id: "s2", slug: "fs", name: "FS", enabled: true, toolFilter: { mode: "all", tools: [] } },
    ];
    const codingProfile = {
      id: "p1",
      slug: "coding",
      isDefault: false,
      serverRules: [
        { serverId: "s1", enabled: true, toolFilter: { mode: "allow", tools: ["list_issues", "delete_repo"] } },
      ],
    };

    const resolved = resolveProfileServers(codingProfile, servers);
    expect(resolved).toHaveLength(1);

    const { tools, routeMap } = aggregateProfileTools([
      {
        ...resolved[0],
        tools: [
          { name: "list_issues", description: "List issues" },
          { name: "delete_repo", description: "Danger" },
          { name: "create_pr", description: "PR" },
        ],
      },
    ]);

    // delete_repo denied by server; create_pr not in profile allowlist -> only list_issues remains
    expect(tools.map((t) => t.name)).toEqual(["gh__list_issues"]);
    expect(routeMap.get("gh__list_issues")).toEqual({ server: servers[0], originalName: "list_issues" });
  });

  it("filters large text output but preserves error tool results untouched", () => {
    const big = "x".repeat(12000);
    const okRes = filterToolResult({ content: [{ type: "text", text: big }] }, { enabled: true, maxOutputChars: 4000 });
    expect(okRes.content[0].text.length).toBeLessThan(4500);
    expect(okRes.content[0].text).toContain("truncated");

    const errRes = filterToolResult({ isError: true, content: [{ type: "text", text: big }] }, { enabled: true, maxOutputChars: 4000 });
    expect(errRes.content[0].text).toBe(big);
  });
});
