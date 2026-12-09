import { describe, it, expect } from "vitest";
import { FILTERS } from "../../src/app/api/providers/suggested-models/filters.js";
import xkiroProvider from "../../open-sse/providers/registry/xkiro.js";

describe("suggested-models filters — xkiro-free & openai", () => {
  it("xkiro registry uses xkiro-free modelsFetcher type", () => {
    expect(xkiroProvider.modelsFetcher).toEqual({
      url: "https://api.xkiro.com/v1/models",
      type: "xkiro-free",
    });
    expect(typeof FILTERS[xkiroProvider.modelsFetcher.type]).toBe("function");
  });

  it("xkiro-free keeps only free-tier chat models and sorts by contextLength desc", () => {
    const out = FILTERS["xkiro-free"]([
      {
        id: "openai/gpt-6.2-astra",
        display_name: "GPT-6.2 Astra",
        modality: "chat",
        access_tier: "paid",
        pricing: { input: 8, output: 40 },
        context_length: 1050000,
      },
      {
        id: "qwen/qwen3.8-max:free",
        display_name: "Qwen 3.8 Max",
        modality: "chat",
        access_tier: "free",
        pricing: { input: 0, output: 0 },
        context_length: 1000000,
      },
      {
        id: "cohere/command-a-translate",
        display_name: "Command A Translate",
        modality: "chat",
        access_tier: "free",
        pricing: { input: 0, output: 0 },
        context_length: 8992,
      },
      {
        id: "some/image-model:free",
        display_name: "Free Image",
        modality: "image",
        access_tier: "free",
        pricing: { input: 0, output: 0 },
        context_length: 4096,
      },
    ]);

    expect(out).toEqual([
      { id: "qwen/qwen3.8-max:free", name: "Qwen 3.8 Max", contextLength: 1000000 },
      { id: "cohere/command-a-translate", name: "Command A Translate", contextLength: 8992 },
    ]);
  });

  it("openai filter normalizes OpenAI-style /v1/models entries", () => {
    const out = FILTERS.openai([
      { id: "model-a", display_name: "Model A", context_length: 128000 },
      { id: "model-b", name: "Model B" },
      { id: "" },
      null,
    ]);

    expect(out).toEqual([
      { id: "model-a", name: "Model A", contextLength: 128000 },
      { id: "model-b", name: "Model B" },
    ]);
  });
});
