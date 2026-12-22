import { describe, it, expect } from "vitest";
import { markComboMember, benchOrdered, fairnessOrdered } from "../../open-sse/services/combo.js";
import { ERROR_KIND } from "../../open-sse/config/errorConfig.js";

describe("US3 - Shared member health between nested combos by model key", () => {
  it("marks model M benched via worker combo, then auto combo ordering pushes M behind healthy model", () => {
    const modelM = `shared-model-${Math.random()}-m`;
    const modelHealthy = `shared-model-${Math.random()}-healthy`;
    const workerCombo = `worker-${Math.random()}`;
    const autoCombo = `auto-${Math.random()}`;

    // Mark modelM as failed twice with transient error to trigger bench window
    markComboMember(workerCombo, modelM, true, false, 5, ERROR_KIND.TRANSIENT, "timeout");
    markComboMember(workerCombo, modelM, true, false, 5, ERROR_KIND.TRANSIENT, "timeout");

    // Initialize auto's ordering state (combos hydrate on first turn: fairnessState).
    fairnessOrdered([modelM, modelHealthy], autoCombo);

    // Verify modelM is benched
    const models = [modelM, modelHealthy];
    const ordered = benchOrdered(models, autoCombo);

    // M should be pushed after healthy model due to shared bench state
    expect(ordered[0]).toBe(modelHealthy);
    expect(ordered[1]).toBe(modelM);
  });
});
