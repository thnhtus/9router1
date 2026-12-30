import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const {
  hfSearch,
  datasetInfo,
  listRepoFiles,
  readRepoFile,
  setHuggingFaceRetryDelayForTests,
} = await import("../../src/lib/mcp/research/huggingface.js");

describe("9router-research Hugging Face tools (US3)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    setHuggingFaceRetryDelayForTests(0);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setHuggingFaceRetryDelayForTests(undefined);
    vi.restoreAllMocks();
  });

  it("searches Hugging Face models/datasets and formats concise metadata", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify([
          { id: "Qwen/Qwen2.5-7B-Instruct", author: "Qwen", downloads: 120000, likes: 450, tags: ["text-generation"] },
        ]),
        { status: 200 }
      )
    );

    const res = await hfSearch({ query: "qwen2.5", repoType: "model", limit: 5 });
    expect(res.repoType).toBe("model");
    expect(res.results[0].id).toBe("Qwen/Qwen2.5-7B-Instruct");
    expect(res.results[0].url).toBe("https://huggingface.co/Qwen/Qwen2.5-7B-Instruct");
  });

  it("inspects dataset info and repo files, retrying once on HTTP 429", async () => {
    let calls = 0;
    globalThis.fetch = vi.fn(async (url) => {
      calls += 1;
      if (calls === 1) {
        return new Response("too many requests", { status: 429, headers: { "retry-after": "0" } });
      }
      if (String(url).includes("/tree/")) {
        return new Response(
          JSON.stringify([{ path: "README.md", type: "file", size: 1200 }]),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          id: "HuggingFaceH4/ultrachat_200k",
          downloads: 50000,
          cardData: { dataset_info: { splits: [{ name: "train_sft" }] } },
        }),
        { status: 200 }
      );
    });

    const info = await datasetInfo("HuggingFaceH4/ultrachat_200k");
    expect(calls).toBe(2);
    expect(info.datasetInfo.splits[0].name).toBe("train_sft");

    const tree = await listRepoFiles({ repo: "HuggingFaceH4/ultrachat_200k", repoType: "dataset" });
    expect(tree.count).toBe(1);
    expect(tree.files[0].path).toBe("README.md");
  });

  it("blocks binary weight and archive files before fetching", async () => {
    globalThis.fetch = vi.fn();
    for (const bad of ["model.safetensors", "weights/model.gguf", "pytorch_model.bin", "shard.parquet", "archive.zip"]) {
      await expect(
        readRepoFile({ repo: "openai-community/gpt2", repoType: "model", path: bad })
      ).rejects.toThrow(/Refusing to read likely large or binary/);
    }
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("reads small text files and truncates when exceeding maxChars", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response("A".repeat(300), {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8" },
      })
    );
    const res = await readRepoFile({
      repo: "openai-community/gpt2",
      repoType: "model",
      path: "config.json",
      maxChars: 100,
    });
    expect(res.truncated).toBe(true);
    expect(res.sizeChars).toBe(300);
    expect(res.content).toContain("[truncated: 200 chars omitted]");
  });
});
