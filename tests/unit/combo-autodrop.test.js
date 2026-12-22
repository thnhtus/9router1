// Combo auto-drop: a member unreachable COMBO_DROP_FAILS routings in a row is removed from the combo.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it, expect, beforeEach, afterEach, vi } from "vitest";
import { __resetGlobalComboMemberState } from "../../open-sse/services/combo.js";

let tempDir;
beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-drop-"));
  process.env.DATA_DIR = tempDir;
  delete global._dbAdapter;
  vi.resetModules();
  __resetGlobalComboMemberState();
});
afterEach(() => {
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

it("drops after 5 dead routings, decrements on success, ignores request-scoped, keeps last member", async () => {
  const repo = await import("@/lib/db/repos/combosRepo.js");
  const { markComboMember, COMBO_DROP_FAILS, getComboHealthMap } = await import("../../open-sse/services/combo.js");
  await repo.createCombo({ name: "c", models: ["a", "b"] });

  for (let i = 0; i < COMBO_DROP_FAILS - 1; i++) expect(markComboMember("c", "a", true)).toBeNull();
  markComboMember("c", "a"); // success decrements the streak by 1 (never resets)
  for (let i = 0; i < 10; i++) markComboMember("c", "a", true, false); // request-scoped: no count, but a bench can remain
  // The member keeps its residual failStreak (4 → 3) and may still be benched; it must not be removed.
  const afterScoped = (await getComboHealthMap()).c?.a;
  expect(afterScoped?.failStreak).toBe(COMBO_DROP_FAILS - 2);
  expect(afterScoped?.removedAt ?? null).toBeNull();

  // One permanent failure later the streak reaches the threshold and drops (4 → 5).
  for (let i = 0; i < COMBO_DROP_FAILS - 4; i++) markComboMember("c", "a", true);
  expect((await getComboHealthMap()).c.a.failStreak).toBe(COMBO_DROP_FAILS - 1);
  expect(await markComboMember("c", "a", true)).toBe(true);
  expect((await repo.getComboByName("c")).models).toEqual(["b"]);
  expect((await getComboHealthMap()).c.a.removedAt).toBeTruthy();

  for (let i = 0; i < COMBO_DROP_FAILS - 1; i++) markComboMember("c", "b", true);
  expect(await markComboMember("c", "b", true)).toBe(false); // last member stays
  expect((await repo.getComboByName("c")).models).toEqual(["b"]);

  // Custom threshold (2) and disabled (0)
  await repo.createCombo({ name: "c2", models: ["x", "y"] });
  expect(markComboMember("c2", "x", true, true, 0)).toBeNull(); // streak=1, 0 = never drop
  expect(await markComboMember("c2", "x", true, true, 2)).toBe(true); // streak=2 >= 2 → dropped
  expect((await repo.getComboByName("c2")).models).toEqual(["y"]);

  // Fusion panel + Orchestrate worker honor dropFails too
  const { handleFusionChat, handleOrchestrateChat } = await import("../../open-sse/services/combo.js");
  const noopLog = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} };
  const jsonRes = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  await repo.createCombo({ name: "fus", models: ["good", "bad"] });
  for (let i = 0; i < 2; i++) {
    await handleFusionChat({
      body: { messages: [{ role: "user", content: "Explain fusion routing carefully" }] },
      models: ["good", "bad"],
      comboName: "fus",
      dropFails: 2,
      log: noopLog,
      handleSingleModel: async (_b, m) => m === "bad"
        ? jsonRes(404, { error: { message: "model not found" } })
        : jsonRes(200, { choices: [{ message: { role: "assistant", content: "ok" } }] }),
    });
  }
  await new Promise((r) => setTimeout(r, 20));
  expect((await repo.getComboByName("fus")).models).toEqual(["good"]);

  await repo.createCombo({ name: "orch", models: ["p", "w1", "w2"] });
  for (let i = 0; i < 2; i++) {
    await handleOrchestrateChat({
      body: { messages: [{ role: "user", content: "Step 1 analyze logs, step 2 compare outputs, step 3 write report" }] },
      models: ["p", "w1", "w2"],
      comboName: "orch",
      plannerModel: "p",
      dropFails: 2,
      log: noopLog,
      handleSingleModel: async (_b, m, isPanel) => {
        if (m === "p" && isPanel) return jsonRes(200, { choices: [{ message: { role: "assistant", content: JSON.stringify({ subtasks: [{ title: "A", worker: "w2", instruction: "do A" }, { title: "B", worker: "w1", instruction: "do B" }] }) } }] });
        if (m === "w2") return jsonRes(404, { error: { message: "model not found" } });
        return jsonRes(200, { choices: [{ message: { role: "assistant", content: "done" } }] });
      },
    });
  }
  await new Promise((r) => setTimeout(r, 20));
  expect((await repo.getComboByName("orch")).models).toEqual(["p", "w1"]);

  // A synthetic 503 (all accounts locked, recoverable) never counts dead: the worker keeps failing 503
  // without draining toward the drop threshold, and only a 404 drops it.
  await repo.createCombo({ name: "orch503", models: ["p", "wq"] });
  for (let i = 0; i < 3; i++) {
    await handleOrchestrateChat({
      body: { messages: [{ role: "user", content: "Step 1 analyze logs, step 2 compare outputs, step 3 write report" }] },
      models: ["p", "wq"],
      comboName: "orch503",
      plannerModel: "p",
      dropFails: 2,
      log: noopLog,
      handleSingleModel: async (_b, m, isPanel) => {
        if (m === "p" && isPanel) return jsonRes(200, { choices: [{ message: { role: "assistant", content: JSON.stringify({ subtasks: [{ title: "A", worker: "wq", instruction: "do A" }] }) } }] });
        if (m === "wq") return jsonRes(503, { error: { message: "all accounts locked" } });
        return jsonRes(200, { choices: [{ message: { role: "assistant", content: "done" } }] });
      },
    });
  }
  await new Promise((r) => setTimeout(r, 20));
  expect((await repo.getComboByName("orch503")).models).toEqual(["p", "wq"]); // 503 is recoverable, no drop
  expect((await getComboHealthMap()).orch503?.wq?.failStreak ?? 0).toBe(0);

  // 429 rate-limits don't count toward auto-drop
  await repo.createCombo({ name: "rl", models: ["r1", "r2"] });
  for (let i = 0; i < 3; i++) {
    await handleFusionChat({
      body: { messages: [{ role: "user", content: "Explain rate limits" }] },
      models: ["r1", "r2"],
      comboName: "rl",
      dropFails: 2,
      log: noopLog,
      handleSingleModel: async (_b, m) => m === "r1"
        ? jsonRes(429, { error: { message: "rate limit" } })
        : jsonRes(200, { choices: [{ message: { role: "assistant", content: "ok" } }] }),
    });
  }
  expect((await repo.getComboByName("rl")).models).toEqual(["r1", "r2"]);
  expect((await getComboHealthMap()).rl?.r1?.failStreak ?? 0).toBe(0);

  // Concurrent drops on the same combo don't clobber each other; drops log to jevBreakerEvents without tripping breaker
  await repo.createCombo({ name: "race", models: ["m1", "m2", "m3"] });
  markComboMember("race", "m1", true, true, 2);
  markComboMember("race", "m2", true, true, 2);
  await Promise.all([
    markComboMember("race", "m1", true, true, 2),
    markComboMember("race", "m2", true, true, 2),
  ]);
  expect((await repo.getComboByName("race")).models).toEqual(["m3"]);
  await new Promise((r) => setTimeout(r, 20));
  const { listJevDrops, loadOpenBreaker } = await import("@/lib/jevLogs.js");
  const drops = await listJevDrops();
  expect(drops.some((d) => d.reason === "race: m1")).toBe(true);
  expect(drops.some((d) => d.reason === "race: m2")).toBe(true);
  expect(await loadOpenBreaker()).toBe(0);

  // Restore clears failStreak & removedAt
  const { clearComboMemberHealth } = await import("../../open-sse/services/combo.js");
  await clearComboMemberHealth("c", ["a"]);
  expect((await getComboHealthMap()).c?.a).toBeUndefined();
});

test("never drops a member that is itself a combo", async () => {
  const repo = await import("@/lib/db/repos/combosRepo.js");
  const { markComboMember } = await import("../../open-sse/services/combo.js");
  await repo.createCombo({ name: "leaf", models: ["x/1"] });
  await repo.createCombo({ name: "parent", models: ["leaf", "y/2"] });
  for (let i = 0; i < 6; i++) await markComboMember("parent", "leaf", true, true);
  expect((await repo.getComboByName("parent")).models).toContain("leaf");
});

// chat.js wraps a locked account in a synthetic 503 and carries the real provider status
// in error.upstream_status. A 404 behind that envelope means the model is gone (drop);
// a 429 behind it is a quota lockout (keep).
it("carries the failure kind into the drop log, health map and trace", async () => {
  const repo = await import("@/lib/db/repos/combosRepo.js");
  const { handleComboChat, getComboHealthMap } = await import("../../open-sse/services/combo.js");
  const { listComboTraces } = await import("../../open-sse/services/comboTrace.js");
  const { listJevDrops } = await import("@/lib/jevLogs.js");
  const noopLog = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} };
  const ok = () => Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] });
  const modelGone = () => Response.json({ error: { message: "model not found" } }, { status: 404 });

  await repo.createCombo({ name: "kindmix", models: ["p/gone", "q/live"] });
  // Failed member is demoted immediately for FAIR_ERR_TURNS turns, then retried and fails
  // again; 5 dead routings therefore need ~6 turns each.
  for (let i = 0; i < 30; i++) {
    const r = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["p/gone", "q/live"], comboName: "kindmix", comboStrategy: "fallback", dropFails: 5, log: noopLog,
      handleSingleModel: async (_b, m) => (m === "p/gone" ? modelGone() : ok()),
    });
    await r.json().catch(() => {});
  }
  await new Promise((r) => setTimeout(r, 30));
  const drops = await listJevDrops();
  expect(drops.some((d) => d.reason === "kindmix: p/gone (model)")).toBe(true);
  expect((await getComboHealthMap()).kindmix["p/gone"].removedKind).toBe("model");
  const run = listComboTraces()
    .filter((r) => r.combo === "kindmix")
    .find((r) => r.attempts.some((a) => a.model === "p/gone" && a.status === "failed"));
  expect(run.attempts.find((a) => a.model === "p/gone").kind).toBe("model");
});

it("re-classifies the synthetic 503 envelope by upstream_status", async () => {
  const repo = await import("@/lib/db/repos/combosRepo.js");
  const { handleComboChat, getComboHealthMap } = await import("../../open-sse/services/combo.js");
  const noopLog = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} };
  const ok = () => Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] });
  const lockout = (upstream) => Response.json({
    error: { message: `[p/m] upstream said ${upstream}`, upstream_status: upstream },
  }, { status: 503 });

  await repo.createCombo({ name: "gone", models: ["x/1", "y/2"] });
  for (let i = 0; i < 10; i++) {
    await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["x/1", "y/2"], comboName: "gone", comboStrategy: "fallback", dropFails: 2, log: noopLog,
      handleSingleModel: async (_b, m) => (m === "x/1" ? lockout(404) : ok()),
    });
  }
  await new Promise((r) => setTimeout(r, 20));
  expect((await repo.getComboByName("gone")).models).toEqual(["y/2"]);

  await repo.createCombo({ name: "quota", models: ["x/1", "y/2"] });
  for (let i = 0; i < 2; i++) {
    await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["x/1", "y/2"], comboName: "quota", comboStrategy: "fallback", dropFails: 2, log: noopLog,
      handleSingleModel: async (_b, m) => (m === "x/1" ? lockout(429) : ok()),
    });
  }
  await new Promise((r) => setTimeout(r, 20));
  expect((await repo.getComboByName("quota")).models).toEqual(["x/1", "y/2"]);
  const health = await getComboHealthMap();
  expect(health.quota?.x?.failStreak ?? 0).toBe(0);
}, 20000);

it("does not drop a member on thrown transport errors", async () => {
  const repo = await import("@/lib/db/repos/combosRepo.js");
  const { handleComboChat, getComboHealthMap } = await import("../../open-sse/services/combo.js");
  const noopLog = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} };
  const ok = () => Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] });
  await repo.createCombo({ name: "net", models: ["x/1", "y/2"] });
  for (let i = 0; i < 6; i++) {
    await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["x/1", "y/2"], comboName: "net", comboStrategy: "fallback", dropFails: 2, log: noopLog,
      handleSingleModel: async (_b, m) => { if (m === "x/1") throw new Error("socket hang up"); return ok(); },
    });
  }
  await new Promise((r) => setTimeout(r, 20));
  expect((await repo.getComboByName("net")).models).toEqual(["x/1", "y/2"]);
  expect((await getComboHealthMap()).net?.["x/1"]?.failStreak ?? 0).toBe(0);
});

it("returns 503 when all members fail with credential kind", async () => {
  const repo = await import("@/lib/db/repos/combosRepo.js");
  const { handleComboChat } = await import("../../open-sse/services/combo.js");
  const noopLog = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} };
  await repo.createCombo({ name: "nocred", models: ["x/1"] });
  const res = await handleComboChat({
    body: { messages: [{ role: "user", content: "hi" }] },
    models: ["x/1"], comboName: "nocred", comboStrategy: "fallback", dropFails: 5, log: noopLog,
    handleSingleModel: async () => Response.json({ error: { message: "No active credentials for provider: openai" } }, { status: 404 }),
  });
  expect(res.status).toBe(503);
});

it("reads retryAfter from envelope error.retryAfter for exhaustion response", async () => {
  const repo = await import("@/lib/db/repos/combosRepo.js");
  const { handleComboChat } = await import("../../open-sse/services/combo.js");
  const noopLog = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} };
  await repo.createCombo({ name: "ra", models: ["x/1"] });
  const when = new Date(Date.now() + 60000).toISOString();
  const res = await handleComboChat({
    body: { messages: [{ role: "user", content: "hi" }] },
    models: ["x/1"], comboName: "ra", comboStrategy: "fallback", dropFails: 5, log: noopLog,
    handleSingleModel: async () => Response.json({ error: { message: "rate limited", retryAfter: when } }, { status: 429 }),
  });
  expect([429,503]).toContain(res.status);
  const body = await res.json();
  expect(body.error?.retryAfter).toBe(when);
  expect(res.headers.get("retry-after")).toBeTruthy();
});

it("immediately drops 410 ModelDeprecated members on first failure in fallback, fusion, and orchestrate", async () => {
  const repo = await import("@/lib/db/repos/combosRepo.js");
  const { handleComboChat, handleFusionChat, handleOrchestrateChat, getComboHealthMap, clearComboMemberHealth } = await import("../../open-sse/services/combo.js");
  const { listJevDrops } = await import("@/lib/jevLogs.js");
  const noopLog = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} };
  const ok = () => Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] });
  const deprecated410 = () => Response.json({
    type: "error",
    error: { type: "ModelDeprecated", message: "Model beam-free has been deprecated." },
    metadata: { model: "beam-free" },
  }, { status: 410 });

  // 1. Standard fallback combo: drops on 1st failure (even with dropFails=5)
  await repo.createCombo({ name: "dep-fb", models: ["oc/beam-free", "oc/live-free"] });
  const r1 = await handleComboChat({
    body: { messages: [{ role: "user", content: "hi" }] },
    models: ["oc/beam-free", "oc/live-free"],
    comboName: "dep-fb",
    comboStrategy: "fallback",
    dropFails: 5,
    log: noopLog,
    handleSingleModel: async (_b, m) => (m === "oc/beam-free" ? deprecated410() : ok()),
  });
  expect(r1.status).toBe(200);
  await new Promise((r) => setTimeout(r, 30));
  expect((await repo.getComboByName("dep-fb")).models).toEqual(["oc/live-free"]);
  const fbHealth = (await getComboHealthMap())["dep-fb"]["oc/beam-free"];
  expect(fbHealth.deprecated).toBe(true);
  expect(fbHealth.removedAt).toBeTruthy();

  // 2. Fusion combo: drops on 1st failure
  await repo.createCombo({ name: "dep-fus", models: ["oc/beam-free", "oc/live-free"] });
  await handleFusionChat({
    body: { messages: [{ role: "user", content: "Explain fusion routing carefully" }] },
    models: ["oc/beam-free", "oc/live-free"],
    comboName: "dep-fus",
    dropFails: 5,
    log: noopLog,
    handleSingleModel: async (_b, m) => (m === "oc/beam-free" ? deprecated410() : ok()),
  });
  await new Promise((r) => setTimeout(r, 30));
  expect((await repo.getComboByName("dep-fus")).models).toEqual(["oc/live-free"]);

  // 3. Orchestrate combo: drops worker on 1st failure
  await repo.createCombo({ name: "dep-orch", models: ["p/planner", "oc/beam-free", "oc/live-free"] });
  await handleOrchestrateChat({
    body: { messages: [{ role: "user", content: "Step 1 analyze logs, step 2 compare outputs, step 3 write report" }] },
    models: ["p/planner", "oc/beam-free", "oc/live-free"],
    comboName: "dep-orch",
    plannerModel: "p/planner",
    dropFails: 5,
    log: noopLog,
    handleSingleModel: async (_b, m, isPanel) => {
      if (m === "p/planner" && isPanel) {
        return Response.json({
          choices: [{
            message: {
              role: "assistant",
              content: JSON.stringify({
                subtasks: [
                  { title: "A", worker: "oc/beam-free", instruction: "do A" },
                  { title: "B", worker: "oc/live-free", instruction: "do B" },
                ],
              }),
            },
          }],
        });
      }
      if (m === "oc/beam-free") return deprecated410();
      return ok();
    },
  });
  await new Promise((r) => setTimeout(r, 30));
  expect((await repo.getComboByName("dep-orch")).models).toEqual(["p/planner", "oc/live-free"]);

  const drops = await listJevDrops();
  expect(drops.some((d) => d.reason === "dep-fb: oc/beam-free (deprecated)")).toBe(true);

  // clearComboMemberHealth clears deprecated flag too
  await clearComboMemberHealth("dep-fb", ["oc/beam-free"]);
  const clearedFb = (await getComboHealthMap())["dep-fb"]?.["oc/beam-free"];
  expect(clearedFb?.deprecated ?? false).toBe(false);
  expect(clearedFb?.removedAt ?? null).toBeNull();
  expect(clearedFb?.blocked ?? false).toBe(false);
  expect(clearedFb?.failStreak ?? 0).toBe(0);
});

it("benches un-droppable deprecated models (dropFails=0, fallbackPool, and last member)", async () => {
  const repo = await import("@/lib/db/repos/combosRepo.js");
  const { handleComboChat, getComboHealthMap, getComboBench, __resetGlobalComboMemberState } = await import("../../open-sse/services/combo.js");
  __resetGlobalComboMemberState();
  const noopLog = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} };
  const ok = () => Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] });
  const deprecated410 = () => Response.json({
    type: "error",
    error: { type: "ModelDeprecated", message: "Model beam-free has been deprecated." },
    metadata: { model: "beam-free" },
  }, { status: 410 });

  __resetGlobalComboMemberState();
  // dropFails=0: never removed from DB, but immediately benched and demoted on next turn
  await repo.createCombo({ name: "nodrop", models: ["oc/beam-free", "oc/live-free"] });
  const attempts1 = [];
  await handleComboChat({
    body: { messages: [{ role: "user", content: "hi" }] },
    models: ["oc/beam-free", "oc/live-free"],
    comboName: "nodrop",
    comboStrategy: "fallback",
    dropFails: 0,
    log: noopLog,
    handleSingleModel: async (_b, m) => {
      attempts1.push(m);
      return m === "oc/beam-free" ? deprecated410() : ok();
    },
  });
  expect(attempts1).toEqual(["oc/beam-free", "oc/live-free"]);
  expect((await repo.getComboByName("nodrop")).models).toEqual(["oc/beam-free", "oc/live-free"]);
  expect(getComboBench("nodrop")["oc/beam-free"]).toBeGreaterThan(0);
  expect((await getComboHealthMap()).nodrop["oc/beam-free"].deprecated).toBe(true);
  expect((await getComboHealthMap()).nodrop["oc/beam-free"].blocked).toBe(true);

  const attempts2 = [];
  await handleComboChat({
    body: { messages: [{ role: "user", content: "hi" }] },
    models: ["oc/beam-free", "oc/live-free"],
    comboName: "nodrop",
    comboStrategy: "fallback",
    dropFails: 0,
    log: noopLog,
    handleSingleModel: async (_b, m) => {
      attempts2.push(m);
      return m === "oc/beam-free" ? deprecated410() : ok();
    },
  });
  expect(attempts2).toEqual(["oc/live-free"]);

  // fallbackPool member returning 410 is benched behind healthy pool members
  __resetGlobalComboMemberState();
  await repo.createCombo({ name: "pooldep", models: ["p/down"] });
  const poolAttempts1 = [];
  await handleComboChat({
    body: { messages: [{ role: "user", content: "hi" }] },
    models: ["p/down"],
    fallbackPool: ["oc/beam-free", "oc/live-free"],
    comboName: "pooldep",
    comboStrategy: "fallback",
    dropFails: 5,
    log: noopLog,
    handleSingleModel: async (_b, m) => {
      poolAttempts1.push(m);
      if (m === "oc/live-free") return ok();
      if (m === "oc/beam-free") return deprecated410();
      return Response.json({ error: { message: "down" } }, { status: 500 });
    },
  });
  expect(poolAttempts1).toEqual(["p/down", "oc/beam-free", "oc/live-free"]);

  const poolAttempts2 = [];
  await handleComboChat({
    body: { messages: [{ role: "user", content: "hi" }] },
    models: ["p/down"],
    fallbackPool: ["oc/beam-free", "oc/live-free"],
    comboName: "pooldep",
    comboStrategy: "fallback",
    dropFails: 5,
    log: noopLog,
    handleSingleModel: async (_b, m) => {
      poolAttempts2.push(m);
      return m === "oc/live-free" ? ok() : Response.json({ error: { message: "down" } }, { status: 500 });
    },
  });
  expect(poolAttempts2).toEqual(["p/down", "oc/live-free"]);

  // Last remaining member stays in combo.models, marked deprecated
  __resetGlobalComboMemberState();
  await repo.createCombo({ name: "lastone", models: ["oc/beam-free"] });
  const rLast = await handleComboChat({
    body: { messages: [{ role: "user", content: "hi" }] },
    models: ["oc/beam-free"],
    comboName: "lastone",
    comboStrategy: "fallback",
    dropFails: 5,
    log: noopLog,
    handleSingleModel: async () => deprecated410(),
  });
  expect(rLast.status).toBe(410);
  await new Promise((r) => setTimeout(r, 30));
  expect((await repo.getComboByName("lastone")).models).toEqual(["oc/beam-free"]);
  expect((await getComboHealthMap()).lastone["oc/beam-free"].deprecated).toBe(true);
});
