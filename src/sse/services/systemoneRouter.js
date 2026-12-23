import { getModelInfo } from "../services/model.js";
import { getProviderCredentials } from "../services/auth.js";
import { checkAndRefreshToken } from "../services/tokenRefresh.js";
import { createHash } from "node:crypto";
import { getRoutingProfiles, getModelTiers, readCatalog, pickByLevel } from "@/lib/llmStats.js";
import { getSkillCatalog, buildSkillPrompt, setSkillPrompt, hasClientSkillCatalog } from "@/lib/piSkills.js";
import { appendJevLog, countJevSkip, recordBreakerEvent, loadOpenBreaker } from "@/lib/jevLogs.js";
import { recordSkillPick } from "@/lib/skillPickStats.js";
import { handleSystemoneCore } from "open-sse/handlers/systemoneCore.js";
import { assessDelegationRisk } from "open-sse/services/delegationRisk.js";
import { attachRunRiskMeta } from "@/lib/modelAgent/requestTrace.js";
import { getComboFairness, hydrateComboFairness, FAIR_ERR_TURNS } from "open-sse/services/combo.js";
import {
  DEFAULT_SYSTEMONE_ROUTER_MODEL,
  DEFAULT_SYSTEMONE_TIMEOUT_MS,
  extractPromptState,
  buildChoiceCriteria,
  parseSystemOneRouteAnswer,
  groupRouteByTier,
} from "open-sse/services/systemoneRouter.js";

// Jev question instructions; also shown read-only on the Jev Router page.
export const JEV_PROMPTS = {
  skill: "Pick the ONE most relevant skill for the task from the criteria below, or \"none\" if no skill clearly fits.",
  route: "Pick the best fitting model whose role and scores match the task complexity, reversibility, and blast radius. Use the cheapest tier that fits the level: for L1-L2 prefer free or cheap models (any provider); reserve premium/paid models (Claude, GPT) for L3-L4, high-risk domains (auth, payments, irreversible migrations, security/compliance), or when no cheaper model fits. When several models fit equally, spread picks across providers instead of repeating the same one. Compare models from every provider on equal terms (Claude, GPT, Gemini, GLM, DeepSeek, Mistral, Grok, free/open models); do not favor one provider family by default. A model with missing profile fields is not disqualified; judge it on the info given and its fit for the level. Score the task on 4 levels: L1 trivial lookup/formatting, L2 single-file edit or simple answer, L3 multi-file feature or debugging, L4 architecture/migration/irreversible change. If the task touches auth, payments, security/compliance, or irreversible data writes, raise the level to L3-L4. Avoid models marked unreliable or failed recently.",
  level: "Task level: L1 trivial lookup/formatting/chit-chat, L2 simple answer or single-file edit, L3 multi-file feature or debugging, L4 architecture/migration/irreversible change. Raise to L3-L4 if high blast radius or irreversible (auth, payments, money, legal text, data migrations, security/compliance, strict output schema).",
};

// Same prompt + same candidates → same decision; skip the Jev round trip.
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 500;
const routeCache = new Map();

// Circuit breaker: after BREAKER_FAILS consecutive failures, skip Jev for BREAKER_COOLDOWN_MS
// so a down/rate-limited router doesn't add a doomed call to every combo request.
const BREAKER_FAILS = 3;
const BREAKER_COOLDOWN_MS = 30 * 1000;
// On globalThis so the dashboard API route sees the same state even if Next bundles routes separately.
const breaker = (globalThis.__jevBreaker ??= { fails: 0, openUntil: 0, skipped: 0, restored: null });
// Restore a still-active pause from the DB once per process, so a restart doesn't hammer a down router.
const breakerReady = () => (breaker.restored ??= loadOpenBreaker()
  .then((until) => { if (until > breaker.openUntil) breaker.openUntil = until; })
  .catch(() => {}));

/** For the dashboard: is Jev paused, until when, and how many calls were skipped since start. */
export const getJevBreakerState = () => ({
  open: Date.now() < breaker.openUntil, openUntil: breaker.openUntil || null,
  skipped: breaker.skipped, failStreak: breaker.fails,
});

/** Append the combo's measured reliability so Jev stops re-picking a model that keeps failing (e.g. 429). */
export function addHealth(criteria, comboName) {
  const s = comboName && getComboFairness(comboName);
  if (!s) return criteria;
  for (const m of Object.keys(criteria)) {
    const st = s.members.get(m);
    const runs = (st?.ok || 0) + (st?.fail || 0);
    if (!st?.fail && !st?.deprecated) continue;
    const notes = [];
    if (st.deprecated) notes.push("DEPRECATED — do not pick");
    if (st.fail) {
      notes.push(`fail rate ${Math.round((st.fail / runs) * 100)}% of ${runs} runs`);
      if (st.errSeq != null && s.seq - st.errSeq <= FAIR_ERR_TURNS) notes.push("failed recently");
      if (st.fail / runs >= 0.2) notes.push("unreliable");
      if (st.failStreak) notes.push(`unreachable ${st.failStreak}x in a row`);
    }
    criteria[m] = [criteria[m], ...notes].filter(Boolean).join("; ");
  }
  return criteria;
}

/** Members that failed within FAIR_ERR_TURNS turns, are benched, or are deprecated: the formula skips them. */
export function recentFailures(comboName) {
  const s = comboName && getComboFairness(comboName);
  const out = new Set();
  if (!s) return out;
  const now = Date.now();
  for (const [m, st] of s.members) {
    if (st?.deprecated || (st?.benchUntil || 0) > now || (st?.errSeq != null && s.seq - st.errSeq <= FAIR_ERR_TURNS)) {
      out.add(m);
    }
  }
  return out;
}

export function cacheKey(body, models, skillOn, skillProfileSlug = "default", catalogVersion = "", forceMinLevel = 0) {
  return createHash("sha256")
    .update(JSON.stringify([extractPromptState(body), models, skillOn, skillProfileSlug, catalogVersion, forceMinLevel]))
    .digest("hex");
}

// Injects the Jev-picked skill into the request; runs on cache hits too so the skill survives TTL reuse.
// Only a skill name from the live catalog is loaded; anything else is ignored.
async function applySkill(opts, route) {
  if (!opts?.skillAutoInject || !opts.request) return;
  const profileSlug = opts.skillProfileSlug || "default";
  const { skills } = await getSkillCatalog({ profileSlug });
  const picked = route?.skill && skills.some((s) => s.name === route.skill) ? route.skill : null;
  if (!picked) {
    recordSkillPick({ source: "jev", skills: [] }).catch(() => {});
    return;
  }
  const prompt = await buildSkillPrompt([picked], { maxChars: opts.skillMaxChars || 8000, profileSlug });
  if (prompt) setSkillPrompt(opts.request, prompt);
  recordSkillPick({ source: "jev", skills: prompt ? [picked] : [] }).catch(() => {});
}

/**
 * Dispatch an in-process System One decision evaluation for a combo request.
 * Resolves the configured router model's provider and credentials, sends the choice
 * query with a short timeout, and returns the parsed routing decision.
 *
 * Never throws: on missing credentials, timeout, or upstream failure, returns null
 * so combo dispatch fails open to standard model ordering.
 *
 * @param {object} opts
 * @param {object} opts.body - Client request body
 * @param {string[]} opts.models - Combo model candidate array
 * @param {string} [opts.routerModel] - System One router model (defaults to oc/jev-1.13-free)
 * @param {object} [opts.log] - Logger
 * @param {number} [opts.timeoutMs=DEFAULT_SYSTEMONE_TIMEOUT_MS] - Hard ceiling for router evaluation
 * @returns {Promise<{ choice: string, confidence: number|null, probabilities: Record<string, number>|null } | null>}
 */
const TRIVIAL_RE = /^(hi|hello|hey|alo|chào|xin chào|ping|test|thanks|thank you|cảm ơn|ok|oke)[\s!.?]*$|^[\d\s+\-*/().=?]+$/i;
// Greeting or bare arithmetic only, single turn (no [earlier] context): anything else goes to Jev.
export function isTrivialPrompt(state) {
  return typeof state === "string" && state.length < 60 && !state.includes("[earlier]") && TRIVIAL_RE.test(state.trim());
}

export async function resolveSmartChoice(opts) {
  if (!Array.isArray(opts?.models) || opts.models.length <= 1) return null;
  const skillProfileSlug = opts.skillProfileSlug || "default";
  const catalogVersion = opts.skillAutoInject
    ? (await getSkillCatalog({ profileSlug: skillProfileSlug }).catch(() => ({ version: "" }))).version
    : "";
  const key = cacheKey(opts.body, opts.models, !!opts.skillAutoInject, skillProfileSlug, catalogVersion, Number(opts.forceMinLevel) || 0);
  const hit = routeCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    await applySkill(opts, hit.route);
    return hit.route;
  }

  await breakerReady();
  if (Date.now() < breaker.openUntil) { // open: no call, no log row — just count the skip
    breaker.skipped++;
    countJevSkip(opts.comboName).catch(() => {});
    return null;
  }
  if (breaker.openUntil) { // pause just ended: record the close once
    breaker.openUntil = 0;
    recordBreakerEvent({ kind: "close" }).catch(() => {});
  }

  const trace = { comboName: opts.comboName || null, models: opts.models };
  const started = Date.now();
  let route = null;
  try {
    route = await evaluate(opts, trace);
    // Only router faults trip the breaker; an empty prompt is not a failure.
    if (route) breaker.fails = 0;
    else if (trace.error !== "empty prompt state" && ++breaker.fails >= BREAKER_FAILS) {
      breaker.openUntil = Date.now() + BREAKER_COOLDOWN_MS;
      recordBreakerEvent({ kind: "open", failStreak: breaker.fails, reason: trace.error || null, until: breaker.openUntil }).catch(() => {});
      breaker.fails = 0;
      opts.log?.warn?.("COMBO", `smart-router: ${BREAKER_FAILS} failures in a row, pausing Jev for ${BREAKER_COOLDOWN_MS / 1000}s`);
    }
    if (route) {
      // C: when the formula chose this request, prevent groupRouteByTier from
      // overwriting route.choice with Jev's probability-based pick.
      const formulaPeers = trace.formulaPick != null ? route.peers : null;
      route = groupRouteByTier(route, await getModelTiers(opts.models));
      if (formulaPeers) Object.assign(route, { choice: trace.formulaPick, peers: formulaPeers });
      if (routeCache.size >= CACHE_MAX) routeCache.delete(routeCache.keys().next().value);
      routeCache.set(key, { route, at: Date.now() });
      await applySkill(opts, route);
    }
    return route;
  } finally {
    // Per-request audit trail for the Jev Router page; never blocks or breaks routing.
    appendJevLog({ ...trace, choice: route?.choice || null, confidence: route?.confidence ?? null, latencyMs: Date.now() - started })
      .catch(() => {});
  }
}

async function evaluate({
  body,
  models,
  routerModel = DEFAULT_SYSTEMONE_ROUTER_MODEL,
  log,
  timeoutMs = DEFAULT_SYSTEMONE_TIMEOUT_MS,
  comboName = null,
  request = null,
  skillAutoInject = false,
  skillProfileSlug = "default",
  forceMinLevel = 0,
  escalationReason = null,
}, trace) {
  const targetModel = (typeof routerModel === "string" && routerModel.trim())
    ? routerModel.trim()
    : DEFAULT_SYSTEMONE_ROUTER_MODEL;
  trace.routerModel = targetModel;

  const baseState = extractPromptState(body);
  if (!baseState) {
    log?.debug?.("COMBO", "smart-router: empty prompt state, skipping classification");
    trace.error = "empty prompt state";
    return null;
  }

  const riskAssessment = assessDelegationRisk(baseState);

  // ponytail: greeting/arithmetic-only fast path skips the ~340ms (p50) Jev call; widen TRIVIAL_RE if logs show more cheap repeats.
  if (riskAssessment.risk !== "high" && !(Number(forceMinLevel) >= 2) && models.includes("worker") && isTrivialPrompt(baseState)) {
    trace.fastPath = true;
    return { choice: "worker", confidence: 0.95, probabilities: { worker: 0.95 }, level: 1, levelConfidence: 0.95, source: "fast-path", rationale: "fast-path: trivial prompt" };
  }

  const hints = [];
  if ((baseState.match(/\n\s*[-*\d]+\./g) || []).length >= 4) hints.push("multi-step task");
  if (/(migrat|refactor whole|toàn bộ|kiến trúc|architecture|database schema|irrevocable|production drop|dọn sạch)/i.test(baseState)) hints.push("high-stakes/irreversible");
  if (riskAssessment.risk === "high") hints.push(`high-risk:${riskAssessment.reasons.join("+")}`);
  const state = hints.length ? `${baseState}\n[task-signals: ${hints.join(", ")}]` : baseState;

  // Profiles (role, cost tier, llm-stats scores) let Jev trade capability for cost.
  const criteria = { ...buildChoiceCriteria(models), ...(await getRoutingProfiles(models)) };
  if (Object.keys(criteria).length === 0) return null;
  if (comboName) await hydrateComboFairness(comboName);
  addHealth(criteria, comboName);

  try {
    const modelInfo = await getModelInfo(targetModel);
    if (!modelInfo?.provider) {
      log?.warn?.("COMBO", `smart-router: unrecognized router model "${targetModel}"`);
      trace.error = `smart-router: unrecognized router model "${targetModel}"`;
      return null;
    }

    const { provider, model } = modelInfo;
    const credentials = await getProviderCredentials(provider, new Set(), model);
    if (!credentials || credentials.allRateLimited) {
      log?.warn?.("COMBO", `smart-router: no credentials available for router provider "${provider}"`);
      trace.error = `smart-router: no credentials available for router provider "${provider}"`;
      return null;
    }

    const refreshedCredentials = await checkAndRefreshToken(provider, credentials);
    const questions = {
      route: {
        type: "choice",
        instructions: JEV_PROMPTS.route,
        criteria,
      },
      // Same call, no extra round trip: the level gates lossy token savers (chatCore).
      level: {
        type: "choice",
        instructions: JEV_PROMPTS.level,
        criteria: { L1: null, L2: null, L3: null, L4: null },
      },
    };

    // Option 4: Jev also picks the skill in the same call (no extra round trip).
    // Skipped when the client already ships its own <available_skills> catalog.
    if (skillAutoInject && request && !hasClientSkillCatalog(body)) {
      const { skills } = await getSkillCatalog({ profileSlug: skillProfileSlug });
      if (skills.length) {
        // Choice questions need `criteria` (keys are the allowed answers). Cap
        // the catalog so the payload stays small; `none` is always offered.
        const skillCriteria = { none: "no skill is relevant" };
        for (const s of skills.slice(0, 50)) skillCriteria[s.name] = s.description || null;
        questions.skill = { type: "choice", instructions: JEV_PROMPTS.skill, criteria: skillCriteria };
      }
    }

    const systemoneBody = trace.request = {
      model,
      state,
      questions,
    };

    // timeoutMs aborts the fetch itself, so a hung router never leaves a socket open.
    const result = await handleSystemoneCore({
      body: systemoneBody,
      modelInfo: { provider, model },
      credentials: refreshedCredentials,
      log,
      onRequestSuccess: () => {},
      timeoutMs,
    });

    trace.status = result?.success ? 200 : (result?.status ?? null);
    if (!result?.success || !result.response) {
      log?.warn?.("COMBO", `smart-router: evaluation failed (${result?.status || "error"})`);
      trace.error = result?.error || `evaluation failed (${result?.status || "error"})`;
      return null;
    }

    const json = trace.response = await result.response.json();
    const route = parseSystemOneRouteAnswer(json);
    if (route && questions.skill) {
      const name = typeof json.answers?.skill?.choice === "string" ? json.answers.skill.choice.trim() : "";
      if (name && name !== "none") route.skill = name;
    }
    if (!route || !route.choice) {
      log?.warn?.("COMBO", "smart-router: response missing valid route choice");
      trace.error = "smart-router: response missing valid route choice";
      return null;
    }

    // C: the formula owns the model pick; Jev only supplies the level. On an
    // unknown level or all-uncatalogued candidates, fall back to Jev's choice.
    // Enforce high-risk delegation floor so auth/payment/migration tasks never downgrade.
    if (riskAssessment.risk === "high") {
      route.level = Math.max(Number(route.level) || 0, riskAssessment.minLevel);
    }
    let escalatedBy = null;
    const minLvl = Number(forceMinLevel) || 0;
    if (minLvl > 0) {
      route.level = Math.max(Number(route.level) || 0, minLvl);
      escalatedBy = escalationReason || "error-loop";
    }
    const catalog = await readCatalog();
    const jevChoice = route.choice;
    if (catalog?.models && route.level) {
      const picked = pickByLevel(models, route.level, catalog.models, Math.random, recentFailures(comboName));
      if (picked) {
        trace.formulaPick = picked.choice;
        route.choice = picked.choice;
        route.peers = picked.peers;
      }
    }
    if (json && typeof json === "object") {
      json._formula = trace.formulaPick
        ? { pick: trace.formulaPick, level: route.level, risk: riskAssessment.risk, riskReasons: riskAssessment.reasons, escalatedBy, jevChoice, peers: route.peers }
        : { pick: null, level: route.level ?? null, risk: riskAssessment.risk, riskReasons: riskAssessment.reasons, escalatedBy, jevChoice, reason: !route.level ? "no level" : !catalog?.models ? "no catalog" : "<2 catalogued" };
    }
    try {
      attachRunRiskMeta({
        risk: riskAssessment.risk,
        level: route.level ?? null,
        reasons: Array.isArray(riskAssessment.reasons) ? riskAssessment.reasons : [],
        escalatedBy,
        comboName: comboName || null,
        choice: route.choice || null,
        jevChoice: jevChoice || null,
      });
    } catch {}

    // Spec 036: provenance for the recorded difficulty (router-answered, incl. formula pick).
    route.source = "router";
    return route;
  } catch (err) {
    log?.warn?.("COMBO", `smart-router: evaluation aborted (${err?.message || String(err)})`);
    trace.error = `smart-router: evaluation aborted (${err?.message || String(err)})`;
    return null;
  }
}
