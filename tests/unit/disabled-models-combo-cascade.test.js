// Disabling (removing) a model from a provider also removes it from every combo that references it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it, expect, beforeEach, afterEach, vi } from "vitest";

let tempDir;
beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-disabled-"));
  process.env.DATA_DIR = tempDir;
  delete global._dbAdapter;
  vi.resetModules();
});
afterEach(() => {
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

it("disableModels removes the model from combos by alias and provider id, leaving others intact", async () => {
  const combos = await import("@/lib/db/repos/combosRepo.js");
  const disabled = await import("@/lib/db/repos/disabledModelsRepo.js");

  await combos.createCombo({
    name: "c1",
    models: ["cmc/a", "commandcode/a", "cmc/b", "other/a", "worker", "cmc/nested/a"],
  });
  await combos.createCombo({ name: "c2", models: ["cmc/a"] });

  await disabled.disableModels("cmc", ["a", "nested/a"]);

  expect((await combos.getComboByName("c1")).models).toEqual(["cmc/b", "other/a", "worker"]);
  expect((await combos.getComboByName("c2")).models).toEqual([]);
  expect(await disabled.getDisabledByProvider("cmc")).toEqual(["a", "nested/a"]);

  // Re-enabling a model does not put it back into combos.
  await disabled.enableModels("cmc", ["a"]);
  expect((await combos.getComboByName("c1")).models).toEqual(["cmc/b", "other/a", "worker"]);
});

it("disableModels ignores null/non-string ids when merging", async () => {
  const disabled = await import("@/lib/db/repos/disabledModelsRepo.js");
  await disabled.disableModels("synap", [null, "x", 3]);
  expect(await disabled.getDisabledByProvider("synap")).toEqual(["x"]);
});

it("deleteCustomModel also removes the model from combos (llm only)", async () => {
  const combos = await import("@/lib/db/repos/combosRepo.js");
  const alias = await import("@/lib/db/repos/aliasRepo.js");

  await alias.addCustomModel({ providerAlias: "cmc", id: "custom-x", type: "llm" });
  await alias.addCustomModel({ providerAlias: "cmc", id: "audio-x", type: "tts" });
  await combos.createCombo({ name: "cc", models: ["cmc/custom-x", "cmc/audio-x", "cmc/keep"] });

  await alias.deleteCustomModel({ providerAlias: "cmc", id: "custom-x", type: "llm" });
  expect((await combos.getComboByName("cc")).models).toEqual(["cmc/audio-x", "cmc/keep"]);

  await alias.deleteCustomModel({ providerAlias: "cmc", id: "audio-x", type: "tts" });
  expect((await combos.getComboByName("cc")).models).toEqual(["cmc/audio-x", "cmc/keep"]);
});
