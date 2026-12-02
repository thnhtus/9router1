import { describe, it, expect } from "vitest";
import { extractJsonObject, sanitizeAiMcpDrafts } from "../../src/lib/mcp/aiDraftParser.js";

describe("MCP Hub AI draft parser & sanitizer", () => {
  it("extracts JSON from plain text, markdown code fences, and prose wrappers", () => {
    expect(extractJsonObject('{"servers":[]}')).toEqual({ servers: [] });
    expect(extractJsonObject('Here you go:\n```json\n{"servers":[{"slug":"a"}]}\n```')).toEqual({
      servers: [{ slug: "a" }],
    });
    expect(extractJsonObject('Result: {"servers":[{"slug":"b"}]} done.')).toEqual({
      servers: [{ slug: "b" }],
    });
    expect(() => extractJsonObject("not json at all")).toThrow(/parse JSON/i);
  });

  it("sanitizes stdio and http drafts, strips placeholder secrets, and renames colliding slugs", () => {
    const parsed = {
      servers: [
        {
          slug: "github",
          name: "GitHub MCP",
          transport: "stdio",
          config: { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"] },
          requiredSecrets: [
            { bucket: "env", key: "GITHUB_PERSONAL_ACCESS_TOKEN", value: "${GITHUB_TOKEN}", hint: "GitHub PAT" },
          ],
        },
        {
          slug: "local-mcp",
          name: "Local MCP",
          transport: "http",
          config: { url: "http://127.0.0.1:9010/mcp" },
        },
      ],
    };

    const { servers, warnings } = sanitizeAiMcpDrafts(parsed, ["github"]);
    expect(servers).toHaveLength(2);
    expect(servers[0].slug).toBe("github-2");
    expect(servers[0].options.idleTimeoutSec).toBe(600);
    expect(servers[0].requiredSecrets[0].value).toBe("");
    expect(servers[0].requiredSecrets[0].hint).toBe("GitHub PAT");
    expect(warnings.some((w) => w.includes("already exists"))).toBe(true);

    expect(servers[1].config.allowLocalNetwork).toBe(true);
    expect(servers[1].options.idleTimeoutSec).toBe(0);
  });

  it("blocks cloud metadata SSRF URLs and non-http schemes", () => {
    const { servers, warnings } = sanitizeAiMcpDrafts({
      servers: [
        { name: "Metadata", transport: "http", config: { url: "http://169.254.169.254/latest/meta-data" } },
        { name: "File", transport: "http", config: { url: "file:///etc/passwd" } },
      ],
    });
    expect(servers).toHaveLength(0);
    expect(warnings).toHaveLength(2);
  });

  it("accepts standard mcpServers map returned by LLM", () => {
    const { servers } = sanitizeAiMcpDrafts({
      mcpServers: {
        playwright: {
          command: "npx",
          args: ["-y", "@playwright/mcp@latest"],
          env: { PLAYWRIGHT_HEADLESS: "1" },
        },
      },
    });
    expect(servers).toHaveLength(1);
    expect(servers[0].slug).toBe("playwright");
    expect(servers[0].transport).toBe("stdio");
    expect(servers[0].requiredSecrets).toEqual([
      { bucket: "env", key: "PLAYWRIGHT_HEADLESS", value: "1", hint: "" },
    ]);
  });
});
