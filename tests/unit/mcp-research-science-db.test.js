import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const { scienceDatabaseSearch, setSemanticScholarRetryDelayForTests } = await import(
  "../../src/lib/mcp/research/scienceDatabases.js"
);
const { setArxivRetryDelayForTests } = await import(
  "../../src/lib/mcp/research/scienceDatabaseArxiv.js"
);
const { resetNcbiRateLimitForTests } = await import(
  "../../src/lib/mcp/research/ncbiRateLimit.js"
);
const { parseDoiQuery } = await import(
  "../../src/lib/mcp/research/scienceDatabaseUtils.js"
);

describe("9router-research science_database_search (US1)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    setArxivRetryDelayForTests(0);
    setSemanticScholarRetryDelayForTests(0);
    resetNcbiRateLimitForTests();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setArxivRetryDelayForTests(undefined);
    setSemanticScholarRetryDelayForTests(undefined);
    vi.restoreAllMocks();
  });

  it("normalizes DOIs from URLs, prefixes, percent encoding, and trailing punctuation", () => {
    expect(parseDoiQuery("https://doi.org/10.1038%2Fs41586-021-03819-2.")).toBe(
      "10.1038/s41586-021-03819-2"
    );
    expect(parseDoiQuery("doi: 10.48550/arXiv.2106.09685;")).toBe(
      "10.48550/arXiv.2106.09685"
    );
  });

  it("validates unsupported source and empty query cleanly", async () => {
    await expect(
      scienceDatabaseSearch({ source: "unknown_db", query: "test" })
    ).rejects.toThrow(/Unsupported source/);
    await expect(
      scienceDatabaseSearch({ source: "openalex", query: "   " })
    ).rejects.toThrow(/non-empty query/);
  });

  it("parses arXiv Atom XML entries and retries HTTP 429 cleanly", async () => {
    let calls = 0;
    globalThis.fetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("rate limited", { status: 429, headers: { "retry-after": "0" } });
      }
      return new Response(
        `<?xml version="1.0" encoding="UTF-8"?>
        <feed xmlns="http://www.w3.org/2005/Atom">
          <entry>
            <id>http://arxiv.org/abs/2106.09685v2</id>
            <title>LoRA: Low-Rank Adaptation of Large Language Models</title>
            <summary>We propose Low-Rank Adaptation.</summary>
            <author><name>Edward J. Hu</name></author>
            <published>2021-06-17T00:00:00Z</published>
          </entry>
        </feed>`,
        { status: 200, headers: { "content-type": "application/atom+xml" } }
      );
    });

    const res = await scienceDatabaseSearch({ source: "arxiv", query: "2106.09685" });
    expect(calls).toBe(2);
    expect(res.source).toBe("arxiv");
    expect(res.results).toHaveLength(1);
    expect(res.results[0].arxiv_id).toBe("2106.09685");
    expect(res.results[0].title).toContain("LoRA");
  });

  it("queries OpenAlex, forwards optional API key without exposing it in endpoint provenance", async () => {
    let capturedUrl = "";
    globalThis.fetch = vi.fn(async (url) => {
      capturedUrl = String(url);
      return new Response(
        JSON.stringify({
          meta: { count: 1 },
          results: [
            {
              id: "https://openalex.org/W2741809807",
              title: "Attention Is All You Need",
              publication_year: 2017,
              cited_by_count: 90000,
              open_access: { is_oa: true, oa_status: "green" },
              authorships: [{ author: { id: "A1", display_name: "Ashish Vaswani" } }],
            },
          ],
        }),
        { status: 200 }
      );
    });

    const res = await scienceDatabaseSearch(
      { source: "openalex", query: "attention is all you need", limit: 3 },
      { secrets: { env: { OPENALEX_API_KEY: "oa-secret-xyz" } } }
    );
    expect(capturedUrl).toContain("api_key=oa-secret-xyz");
    expect(res.provenance.endpoints[0]).toContain("api_key=%5Bredacted%5D");
    expect(res.provenance.endpoints[0]).not.toContain("oa-secret-xyz");
    expect(res.results[0].openalexId).toBe("W2741809807");
  });

  it("queries Semantic Scholar and falls back to OpenAlex when unavailable", async () => {
    globalThis.fetch = vi.fn(async (url) => {
      const s = String(url);
      if (s.includes("semanticscholar.org")) {
        return new Response("down", { status: 503, statusText: "Service Unavailable" });
      }
      return new Response(
        JSON.stringify({
          meta: { count: 1 },
          results: [{ id: "https://openalex.org/W1", title: "Fallback Paper", publication_year: 2024 }],
        }),
        { status: 200 }
      );
    });

    const res = await scienceDatabaseSearch({ source: "semanticscholar", query: "scaling laws" });
    expect(res.fallbackNote).toContain("Semantic Scholar was unavailable");
    expect(res.source).toBe("openalex");
    expect(res.results[0].title).toBe("Fallback Paper");
  });

  it("queries Crossref DOI records and surfaces retraction notices", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          message: {
            DOI: "10.1000/test-retracted",
            title: ["Retracted Study"],
            "is-referenced-by-count": 12,
            "updated-by": [
              { type: "retraction", DOI: "10.1000/retraction", source: "publisher", updated: { "date-parts": [[2025, 1, 15]] } },
            ],
          },
        }),
        { status: 200 }
      )
    );

    const res = await scienceDatabaseSearch({
      source: "crossref",
      query: "10.1000/test-retracted",
    });
    expect(res.results[0].isRetracted).toBe(true);
    expect(res.results[0].updatedBy[0].type).toBe("retraction");
  });

  it("preserves ordered JATS inline text and section boundaries in Europe PMC fulltext", async () => {
    globalThis.fetch = vi.fn(async (url) => {
      const s = String(url);
      if (s.includes("/search?")) {
        return new Response(
          JSON.stringify({
            resultList: {
              result: [
                {
                  id: "PMC9046468",
                  source: "PMC",
                  pmcid: "PMC9046468",
                  pmid: "35486828",
                  isOpenAccess: "Y",
                  inPMC: "Y",
                  inEPMC: "Y",
                  title: "Sample Study",
                },
              ],
            },
          }),
          { status: 200 }
        );
      }
      return new Response(
        `<article>
          <front><article-meta><title-group><article-title>Sample H<sub>2</sub>O Study</article-title></title-group></article-meta></front>
          <body>
            <sec sec-type="methods">
              <title>Methods</title>
              <p>We measured <italic>in vitro</italic> CO<sub>2</sub> uptake.</p>
            </sec>
          </body>
        </article>`,
        { status: 200 }
      );
    });

    const res = await scienceDatabaseSearch({ source: "europepmc", query: "fulltext:PMC9046468" });
    expect(res.mode).toBe("fulltext");
    expect(res.results[0].fullTextAvailable).toBe(true);
    expect(res.results[0].sections[0].textSnippet).toContain("in vitro CO2 uptake");
  });

  it("queries PubMed search and bioRxiv/medRxiv preprint DOI lookup", async () => {
    globalThis.fetch = vi.fn(async (url) => {
      const s = String(url);
      if (s.includes("esearch.fcgi")) {
        return new Response(
          JSON.stringify({ esearchresult: { count: "1", idlist: ["35486828"] } }),
          { status: 200 }
        );
      }
      if (s.includes("esummary.fcgi")) {
        return new Response(
          JSON.stringify({
            result: {
              "35486828": { title: "PubMed Title", fulljournalname: "Nature", pubdate: "2022" },
            },
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          messages: [{ total: 1 }],
          collection: [{ doi: "10.1101/2024.01.01.000001", title: "Preprint Title", version: "1" }],
        }),
        { status: 200 }
      );
    });

    const pm = await scienceDatabaseSearch({ source: "pubmed", query: "crispr" });
    expect(pm.results[0].pmid).toBe("35486828");

    const bio = await scienceDatabaseSearch({
      source: "biorxiv",
      query: "10.1101/2024.01.01.000001",
    });
    expect(bio.results[0].doi).toBe("10.1101/2024.01.01.000001");
    expect(bio.results[0].url).toContain("biorxiv.org/content/10.1101/2024.01.01.000001v1");
  });
});
