import { describe, it, expect, afterEach, vi } from "vitest";

const { getBuiltinAdapter, listBuiltinAdapters } = await import(
  "../../src/lib/mcp/builtinAdapters.js"
);
const { UpstreamMcpClient } = await import(
  "../../src/lib/mcp/upstreamClient.js"
);

describe("9router-research MCP adapter registration & secret hygiene (US5)", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("registers 9router-research in builtinAdapters without breaking existing adapters", async () => {
    const list = listBuiltinAdapters().map((a) => a.id);
    expect(list).toContain("9router-memory");
    expect(list).toContain("9router-skills");
    expect(list).toContain("9router-research");

    const adapter = getBuiltinAdapter("9router-research");
    const tools = await adapter.listTools();
    expect(tools.map((t) => t.name)).toEqual([
      "science_database_search",
      "hf_search",
      "hf_dataset_info",
      "hf_repo_files",
      "hf_repo_read_file",
      "alpha_search",
      "alpha_get_paper",
      "alpha_ask_paper",
      "alpha_read_code",
      "alpha_annotate_paper",
      "alpha_list_annotations",
    ]);
  });

  it("forwards per-server secrets to 9router-research via UpstreamMcpClient and redacts secrets from errors", async () => {
    const secretVal = "super-secret-openalex-token-999";
    globalThis.fetch = vi.fn(async () => {
      throw new Error(`upstream boom with token ${secretVal}`);
    });

    const client = new UpstreamMcpClient({
      id: "srv-research",
      slug: "research",
      transport: "builtin",
      config: { builtinId: "9router-research" },
      secrets: { env: { OPENALEX_API_KEY: secretVal } },
    });

    await client.connect();
    expect(client.status).toBe("connected");

    const res = await client.callTool("science_database_search", {
      source: "openalex",
      query: "transformers",
    });
    expect(res.isError).toBe(true);
    const text = res.content[0].text;
    expect(text).not.toContain(secretVal);
    expect(text).toContain("[REDACTED]");
  });
});
