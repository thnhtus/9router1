// /v1/models/info: prompt-cache capability is exposed per LLM model.
import { describe, it, expect } from "vitest";

// Import the real route module and drive its GET handler, so the projection is
// tested where it lives (not a copy of it).
import { GET } from "../../src/app/api/v1/models/info/route.js";

async function projectPromptCache(providerId, modelId) {
  const res = await GET(new Request(`http://local/v1/models/info?id=${providerId}/${modelId}`));
  if (res.status !== 200) return null;
  const json = await res.json();
  return json.promptCache;
}

describe("models/info promptCache projection", () => {
  it("reports a caching provider as supported", async () => {
    expect(await projectPromptCache("anthropic", "claude-sonnet-4-20250514")).toEqual({ support: "yes", mode: "auto" });
  });

  it("reports a passthrough provider", async () => {
    expect(await projectPromptCache("alicode", "qwen3.5-plus")).toEqual({ support: "yes", mode: "passthrough" });
  });

  it("reports unknown providers explicitly instead of omitting the field", async () => {
    expect(await projectPromptCache("morph", "morph-v3-large")).toEqual({ support: "unknown", mode: "passthrough" });
  });

  it("reports no-support providers", async () => {
    expect(await projectPromptCache("kimchi", "minimax-m3")).toEqual({ support: "no", mode: "none" });
  });
});
