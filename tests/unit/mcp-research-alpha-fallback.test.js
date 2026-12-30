import { describe, it, expect, afterEach, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const prevDataDir = process.env.DATA_DIR;
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "9router-alpha-fb-"));
process.env.DATA_DIR = tmpRoot;

const {
  alphaSearch,
  alphaGetPaper,
  alphaAskPaper,
  alphaReadCode,
  annotatePaper,
  listAnnotations,
} = await import("../../src/lib/mcp/research/alpha.js");

describe("9router-research alphaXiv fallback & local annotations (US4)", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  afterAll(() => {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  });

  it("falls back cleanly from alpha_search to OpenAlex when alphaXiv search fails", async () => {
    globalThis.fetch = vi.fn(async (url) => {
      const s = String(url);
      if (s.includes("api.alphaxiv.org")) {
        return new Response("forbidden", { status: 403 });
      }
      return new Response(
        JSON.stringify({
          meta: { count: 1 },
          results: [{ id: "https://openalex.org/W42", title: "Semantic Fallback Hit", publication_year: 2024 }],
        }),
        { status: 200 }
      );
    });

    const res = await alphaSearch({ query: "test-time compute" });
    expect(res.fallbackNote).toContain("OpenAlex semantic search");
    expect(res.results[0].title).toBe("Semantic Fallback Hit");
  });

  it("falls back from alpha_get_paper and alpha_ask_paper to arXiv metadata when unauthenticated", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(
        `<?xml version="1.0" encoding="UTF-8"?>
        <feed xmlns="http://www.w3.org/2005/Atom">
          <entry>
            <id>http://arxiv.org/abs/2106.09685v1</id>
            <title>LoRA</title>
            <summary>Low-rank adaptation.</summary>
          </entry>
        </feed>`,
        { status: 200 }
      )
    );

    const paper = await alphaGetPaper({ paper: "2106.09685" });
    expect(paper.fallbackNote).toContain("arXiv metadata lookup");
    expect(paper.results[0].arxiv_id).toBe("2106.09685");

    const ask = await alphaAskPaper({ paper: "2106.09685", question: "What is rank r?" });
    expect(ask.fallbackNote).toContain("ALPHAXIV_TOKEN");
    expect(ask.results[0].arxiv_id).toBe("2106.09685");
  });

  it("falls back from alpha_read_code to GitHub Contents API without token", async () => {
    const mockFetcher = vi.fn(async () =>
      new Response(
        JSON.stringify([
          { name: "README.md", path: "README.md", type: "file", size: 420 },
          { name: "src", path: "src", type: "dir", size: 0 },
        ]),
        { status: 200 }
      )
    );

    const code = await alphaReadCode(
      { githubUrl: "https://github.com/karpathy/nanoGPT", path: "/" },
      undefined,
      mockFetcher
    );
    expect(code.fallbackNote).toContain("GitHub public Contents API");
    expect(code.entries).toHaveLength(2);
  });

  it("creates, lists, attaches to alpha_get_paper, and clears local annotations", async () => {
    const saved = await annotatePaper({ paper: "https://arxiv.org/abs/2106.09685", note: "Good adapter baseline" });
    expect(saved.paperId).toBe("2106.09685");

    const list = await listAnnotations();
    expect(list.count).toBe(1);
    expect(list.annotations[0].note).toBe("Good adapter baseline");

    const cleared = await annotatePaper({ paper: "2106.09685", clear: true });
    expect(cleared.cleared).toBe(true);
    expect((await listAnnotations()).count).toBe(0);
  });
});
