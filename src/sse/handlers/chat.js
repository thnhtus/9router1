import "open-sse/index.js";

import {
  getProviderCredentials,
  markAccountUnavailable,
  clearAccountError,
  extractApiKey,
  isValidApiKey,
} from "../services/auth.js";
import { handleAntigravityQuotaError, clearAntigravityStrikes } from "../services/antigravityQuota.js";
import { getSettings } from "@/lib/localDb";
import { selectPromptInstructions } from "@/lib/promptInstructions";
import { getModelInfo, getComboModels } from "../services/model.js";
import { handleChatCore } from "open-sse/handlers/chatCore.js";
import { COMBO_THINKING_META } from "open-sse/services/responseCache.js";
import { continueOnLength, continueJsonOnLength } from "open-sse/services/lengthContinuation.js";
import { DEFAULT_HEADROOM_URL } from "@/lib/headroom/detect";
import { getTransform as getPxpipeTransform } from "@/lib/pxpipe/loader.js";
import { appendPxpipeEvent } from "@/lib/pxpipe/events.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { runWithAgentTag } from "open-sse/services/agentTag.js";
import { recordAndEmitDelegationRedFlags, recordScanIntervention } from "open-sse/services/delegationDetector.js";
import { runWithModelAgentTrace, runInChatTrace, beginChatAutoTrack, isModelAgentRunRequest, getModelAgentTrace, attachRunDelegationMeta } from "@/lib/modelAgent/requestTrace.js";
import { isWorkflowModel, handleWorkflowChat, triggerChatMessageWorkflows } from "../services/chatWorkflow.js";
import { upstreamResponseHeaders } from "open-sse/utils/upstreamHeaders.js";
import { handleComboChat, handleFusionChat, handleOrchestrateChat, handlePlanExecuteChat, detectRequiredCapabilities } from "open-sse/services/combo.js";
import { augmentModelsWithCapacityAdapter, withCapacityAdapterStripping, getActiveAdapterStrategy } from "open-sse/services/capacityAdapter.js";
import { handleBypassRequest } from "open-sse/utils/bypassHandler.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import { settleConfusedReply } from "open-sse/services/confusedReply.js";
import { noticeTextFromBody, echoedContextFromBody, summarizeNotice, noticeResetMs } from "open-sse/services/responseNormalize.js";
import { peekStreamForContent, reconstructStream } from "open-sse/services/emptyFailover.js";
import { networkRouteKey, isRouteDown, markRouteDown, checkFallbackError } from "open-sse/services/accountFallback.js";
import { disableModels, getDisabledModels } from "@/lib/disabledModelsDb";
import {
  resolveProviderId,
  getProviderAlias,
  isOpenAICompatibleProvider,
  isAnthropicCompatibleProvider,
} from "@/shared/constants/providers.js";
import { detectFormatByEndpoint } from "open-sse/translator/formats.js";
import { resolveSessionIdentity, getSessionAffinity, setSessionAffinity } from "open-sse/utils/sessionManager.js";
import { appendRequestLog } from "@/lib/usageDb.js";
import * as log from "../utils/logger.js";
import { updateProviderCredentials, checkAndRefreshToken } from "../services/tokenRefresh.js";
import { getProjectIdForConnection } from "open-sse/services/projectId.js";
import { stripModelContextMarker } from "open-sse/utils/modelMarkers.js";
import { getKeyAccessContext, enforceKeyAccess, filterAdapterModels } from "../services/keyAccess.js";
import { enforceKeyLimitsForRequest } from "../services/keyLimits.js";
import { resolveSmartChoice } from "../services/systemoneRouter.js";
import { getRoutingProfiles, getModelTiers, buildOrchestrateAssigner } from "@/lib/llmStats.js";
import { augmentModelsWithSmartPool } from "open-sse/services/smartAutoPool.js";
import { consumeEscalationBudget } from "open-sse/services/systemoneRouter.js";
import { retrieveMemories } from "@/lib/db/repos/agentMemoriesRepo.js";
import { embedText } from "@/lib/memory/embed.js";
import { runMemoryLifecycle } from "open-sse/services/memoryGraph.js";
import { scheduleSessionEval, memoryOwnerIdFromKey } from "@/lib/memory/evaluate.js";
import {
  hasClientSkillCatalog,
  pickSkillsLLM,
  pickSkillsEmbedding,
  buildSkillPrompt,
  setSkillPrompt,
  getSkillPrompt,
  hasSkillPrompt,
} from "@/lib/piSkills.js";
import { recordSkillPick } from "@/lib/skillPickStats.js";

// Filter out auto-disabled models from smartAutoPool additions while keeping explicit combo members intact.
async function filterDisabledPoolModels(pooled, protectedModels) {
  if (!Array.isArray(pooled) || pooled.length <= (protectedModels?.length || 0)) return pooled;
  let disabledByAlias;
  try {
    disabledByAlias = await getDisabledModels();
  } catch {
    return pooled;
  }
  if (!disabledByAlias || Object.keys(disabledByAlias).length === 0) return pooled;
  const protectedSet = new Set(protectedModels || []);
  return pooled.filter((entry) => {
    if (protectedSet.has(entry)) return true;
    const slash = typeof entry === "string" ? entry.indexOf("/") : -1;
    if (slash <= 0) return true;
    const prefix = entry.slice(0, slash);
    const modelId = entry.slice(slash + 1);
    const providerId = resolveProviderId(prefix);
    const alias = getProviderAlias(providerId);
    const disabled = [prefix, providerId, alias].some(
      (k) => k && Array.isArray(disabledByAlias[k]) && disabledByAlias[k].includes(modelId)
    );
    return !disabled;
  });
}

// request -> memory block; computed once in handleChat, read by every handleSingleModelChat attempt.
const memoryPrompts = new WeakMap();
// request -> passive delegation scan result; computed once in dispatchChat, read by routing & handleSingleModelChat.
const delegationScans = new WeakMap();

function lastUserText(body) {
  const msgs = body?.messages || (Array.isArray(body?.input) ? body.input : []);
  const m = [...msgs].reverse().find((x) => x?.role === "user");
  const c = m?.content;
  if (typeof c === "string") return c;
  return Array.isArray(c) ? c.map((p) => p?.text || "").join(" ").trim() : "";
}

async function buildMemoryPrompt(body, apiKey) {
  const query = lastUserText(body).slice(0, 4000);
  if (!query) return "";
  const ownerId = memoryOwnerIdFromKey(apiKey) || apiKey;
  const items = await retrieveMemories({ ownerType: "agent", ownerId, queryEmbedding: await embedText(query), topK: 8 });
  let out = "Relevant memory:";
  for (const m of items || []) {
    const line = `\n- ${m.content}`;
    if (out.length + line.length > 2000) break;
    out += line;
  }
  return items?.length ? out : "";
}

/**
 * Handle chat completion request
 * Supports: OpenAI, Claude, Gemini, OpenAI Responses API formats
 * Format detection and translation handled by translator
 */
export function handleChat(request, clientRawRequest = null) {
  return runWithAgentTag(request.headers, () =>
    runWithModelAgentTrace(request.headers, () => handleChatInner(request, clientRawRequest)),
  );
}

async function handleChatInner(request, clientRawRequest = null) {
  let body;
  try {
    body = await request.json();
  } catch {
    log.warn("CHAT", "Invalid JSON body");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid JSON body");
  }

  // Build clientRawRequest for logging (if not provided)
  if (!clientRawRequest) {
    let url = null;
    try { url = new URL(request.url); } catch { url = null; }
    clientRawRequest = {
      endpoint: url?.pathname || "",
      body,
      headers: Object.fromEntries(request.headers.entries())
    };
  }
  // Claude Code marks a 1M-context request as `<model>[1m]`; the marker matches
  // no combo, alias or provider/model pair, so it must not reach resolution.
  // The capability travels in the anthropic-beta header, forwarded as-is.
  const { model: modelStr, contextMarker } = stripModelContextMarker(body.model);
  if (contextMarker) body.model = modelStr;

  const session = resolveSessionIdentity({ headers: clientRawRequest?.headers, body });
  const sessionId = session?.sessionId || null;

  // Request summary is emitted as the unified "▶" line in chatCore (has fmt/thinking/account)

  // Log API key (masked)
  const authHeader = request.headers.get("Authorization");
  const apiKey = extractApiKey(request);
  // Skill-picker self-call: never inject memory/skills into the picker's own request.
  const isSkillPickRequest =
    request.headers.get("x-9r-skill-pick") === "1" ||
    request.headers.get("x-9r-workflow-select") === "1";
  if (authHeader && apiKey) {
    const masked = log.maskKey(apiKey);
    log.debug("AUTH", `API Key: ${masked}`);
  } else {
    log.debug("AUTH", "No API key provided (local mode)");
  }

  // Enforce API key if enabled in settings
  const settings = await getSettings();
  if (settings.requireApiKey) {
    if (!apiKey) {
      log.warn("AUTH", "Missing API key (requireApiKey=true)");
      return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Missing API key");
    }
    const valid = await isValidApiKey(apiKey);
    if (!valid) {
      log.warn("AUTH", "Invalid API key (requireApiKey=true)");
      return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Invalid API key");
    }
  }

  if (!modelStr) {
    log.warn("CHAT", "Missing model");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing model");
  }

  // Per-key access control: a restricted key may call only its listed combos and
  // models. Checked once on the requested target, before bypass, combo expansion
  // and any credential lookup; an allowed combo grants the members it routes to.
  const keyAccess = await getKeyAccessContext(request);
  const keyAccessDenied = await enforceKeyAccess(keyAccess, modelStr);
  if (keyAccessDenied) return keyAccessDenied;
  // Per-key rate limit / budget (429 / 402); no-op without a key or limits.
  const keyLimitDenied = await enforceKeyLimitsForRequest(request);
  if (keyLimitDenied) return keyLimitDenied;

  // Bypass naming/warmup requests before combo rotation to avoid wasting rotation slots
  const userAgent = request?.headers?.get("user-agent") || "";
  const bypassResponse = handleBypassRequest(body, modelStr, userAgent, !!settings.ccFilterNaming);
  if (bypassResponse) return bypassResponse.response || bypassResponse;

  // Virtual workflow model: `workflow/<nameOrId>` executes the multi-step pipeline directly.
  if (isWorkflowModel(modelStr)) {
    return await handleWorkflowChat({ request, body, modelStr, sessionId });
  }

  // Fire matching `chat-message` workflows asynchronously in the background for real user chats.
  triggerChatMessageWorkflows({ request, body, modelStr, sessionId, isSkillPickRequest });

  // Auto-track real chat requests into the Model agents view (source "chat").
  const chatTrace = await beginChatAutoTrackIfEnabled({ request, body, modelStr, clientRawRequest, settings, isSkillPickRequest });
  const dispatch = () => dispatchChat({ request, body, clientRawRequest, modelStr, apiKey, settings, isSkillPickRequest, contextMarker, keyAccess, sessionId });
  return chatTrace ? runInChatTrace(chatTrace, dispatch) : dispatch();
}

/**
 * Everything after the bypass check: memory, skill injection, combo expansion, dispatch.
 * Split out so an auto-tracked chat request can run inside the model-agent trace (ALS).
 */
async function dispatchChat({ request, body, clientRawRequest, modelStr, apiKey, settings, isSkillPickRequest, contextMarker, keyAccess, sessionId }) {
  // Agent memory: off by default; any failure leaves the request untouched.
  if (!isSkillPickRequest && settings.memoryEnabled && apiKey) {
    try {
      const mem = await buildMemoryPrompt(body, apiKey);
      if (mem) memoryPrompts.set(request, mem);
    } catch (e) {
      log.warn("MEMORY", `retrieve skipped: ${e.message}`);
    }
  }

  // Passive delegation red-flag scan: run once per incoming request before routing.
  let scanResult = request && delegationScans.has(request) ? delegationScans.get(request) : null;
  if (!scanResult) {
    try {
      const rig = request?.headers?.get?.("x-rig") || null;
      const seat = request?.headers?.get?.("x-seat") || null;
      const trace = getModelAgentTrace();
      scanResult = recordAndEmitDelegationRedFlags(
        { rig, seat, apiKeyId: apiKey ? "key" : null, model: modelStr, modelAgentRunId: trace?.runId || null },
        body,
        settings.delegationMonitor,
      );
      if (request) delegationScans.set(request, scanResult);
      if (scanResult?.scanEntry) attachRunDelegationMeta(scanResult.scanEntry);
    } catch {}
  }
  const scanEntry = scanResult?.scanEntry || null;
  const errorLoopAlert = scanEntry?.alerts?.find((a) => a.alertType === "error-loop") || null;

  const requiredCapabilities = detectRequiredCapabilities(body);

  // Check if model is a combo (has multiple models with fallback)
  let comboModels = await getComboModels(modelStr);
  let effectiveComboStrategy = comboModels
    ? (settings.comboStrategies?.[modelStr]?.fallbackStrategy || settings.comboStrategy || "fallback")
    : null;

  // Opt-in active auto-escalation on error-loop: floor smart combos at L4, or route a single turn to escalationModel.
  let smartForceMinLevel = 0;
  let smartEscalationReason = null;
  if (settings.delegationMonitor?.autoEscalateOnLoop === true && errorLoopAlert) {
    try {
      if (comboModels && effectiveComboStrategy === "smart") {
        smartForceMinLevel = 4;
        smartEscalationReason = "error-loop";
        if (scanEntry?.id) {
          recordScanIntervention(scanEntry.id, { escalated: true, escalationTarget: "L4-floor", reason: "error-loop" });
          attachRunDelegationMeta(scanEntry);
        }
      } else {
        const escModel = typeof settings.delegationMonitor?.escalationModel === "string"
          ? settings.delegationMonitor.escalationModel.trim()
          : "";
        if (escModel && escModel !== modelStr) {
          const denied = await enforceKeyAccess(keyAccess, escModel);
          if (!denied) {
            modelStr = escModel;
            comboModels = await getComboModels(modelStr);
            effectiveComboStrategy = comboModels
              ? (settings.comboStrategies?.[modelStr]?.fallbackStrategy || settings.comboStrategy || "fallback")
              : null;
            if (scanEntry?.id) {
              recordScanIntervention(scanEntry.id, { escalated: true, escalationTarget: escModel, reason: "error-loop" });
              attachRunDelegationMeta(scanEntry);
            }
          }
        }
      }
    } catch {}
  }

  // Auto skill injection (option 2): for direct targets and non-smart combos.
  // Smart combos let the Jev call pick the skill (option 4) instead.
  if (!isSkillPickRequest && settings.skillAutoInject && apiKey && !hasClientSkillCatalog(body)) {
    const comboStrategy = comboModels ? effectiveComboStrategy : null;
    const smartCombo = comboModels && comboStrategy === "smart";
    if (!smartCombo) {
      try {
        const query = lastUserText(body).slice(0, 2000);
        if (query) {
          const topK = Number(settings.skillMaxSkills) || 2;
          const skillProfileSlug = settings.skillAutoInjectProfile || "default";
          const pick = settings.skillPickMode === "embedding"
            ? await pickSkillsEmbedding(query, { topK, threshold: Number(settings.skillMinConfidence) || 0.3, profileSlug: skillProfileSlug })
            : await pickSkillsLLM({ query, request, apiKey, topK, profileSlug: skillProfileSlug });
          let injected = [];
          if (pick.names.length) {
            const prompt = await buildSkillPrompt(pick.names, { maxChars: Number(settings.skillMaxChars) || 8000, profileSlug: skillProfileSlug });
            if (prompt) {
              setSkillPrompt(request, prompt);
              injected = pick.names;
            }
          }
          recordSkillPick({ source: settings.skillPickMode === "embedding" ? "embedding" : "llm", skills: injected }).catch(() => {});
        }
      } catch (e) {
        log.warn("SKILL", `auto-inject skipped: ${e.message}`);
      }
    }
  }

  if (comboModels) {
    // Check for combo-specific strategy first, fallback to global
    const comboStrategies = settings.comboStrategies || {};
    const comboSpecificStrategy = comboStrategies[modelStr]?.fallbackStrategy;
    const comboStrategy = comboSpecificStrategy || settings.comboStrategy || "fallback";
    const capModels = augmentModelsWithCapacityAdapter(comboModels, requiredCapabilities, settings);
    // Cost pool: Jev candidates for "smart"; last-resort fallback (tried only after every combo model fails) for other strategies.
    const rawPooled = comboStrategies[modelStr]?.smartPool === false ? capModels : await augmentModelsWithSmartPool(capModels, "smart", settings, modelStr, getComboModels);
    const pooled = await filterDisabledPoolModels(rawPooled, capModels);
    const allModels = await filterAdapterModels(keyAccess, pooled, comboModels);
    const fallbackPool = comboStrategy === "smart" ? [] : allModels.filter((m) => !capModels.includes(m));
    const augmentedModels = allModels.filter((m) => !fallbackPool.includes(m));
    const adapterAdded = augmentedModels.filter((m) => !comboModels.includes(m) && capModels.includes(m));

    if (comboStrategy === "fusion" || comboStrategy === "orchestrate" || comboStrategy === "plan-execute") {
      log.info("CHAT", `Combo "${modelStr}" with ${comboModels.length} models (strategy: ${comboStrategy})`);
      const orchestrating = comboStrategy === "orchestrate";
      // Ranking-driven assignment is optional: a null bundle keeps today's planner/round-robin path.
      const ranker = orchestrating ? await buildOrchestrateAssigner(comboModels) : null;
      const multi = comboStrategy === "fusion"
        ? handleFusionChat
        : comboStrategy === "orchestrate"
          ? handleOrchestrateChat
          : handlePlanExecuteChat;
      return multi({
        body,
        models: comboModels,
        handleSingleModel: (b, m, isPanelOrSignal) => {
          // Combo callbacks pass an AbortSignal as the 3rd argument for timeout/hedge
          // attempts; only the literal `true` marks an internal panel call (tools stripped).
          const isPanel = isPanelOrSignal === true;
          let cleanRawReq = clientRawRequest;
          if (isPanel && clientRawRequest) {
            const { tools, tool_choice, ...cleanBody } = clientRawRequest.body || {};
            cleanRawReq = { ...clientRawRequest, body: cleanBody };
          }
          return handleSingleModelChat(b, m, cleanRawReq, request, apiKey);
        },
        log,
        comboName: modelStr,
        judgeModel: comboStrategies[modelStr]?.judgeModel,
        plannerModel: comboStrategies[modelStr]?.judgeModel,
        tuning: comboStrategy === "fusion" ? comboStrategies[modelStr]?.fusionTuning : comboStrategies[modelStr]?.orchestrateTuning,
        profiles: orchestrating ? await getRoutingProfiles(comboModels) : undefined,
        assign: ranker?.assign || null,
        pickPlanner: ranker?.pickPlanner || null,
        sessionId,
        dropFails: Number.isInteger(comboStrategies[modelStr]?.dropFails) ? comboStrategies[modelStr].dropFails : Number(settings?.comboFailoverDeadThreshold) || undefined,
        // Failover resilience (spec 023): client disconnect + per-attempt timeout + hedging
        // + opt-in mid-stream recovery, all configurable per combo.
        signal: request?.signal ?? null,
        attemptTimeoutMs: Number(comboStrategies[modelStr]?.attemptTimeoutMs ?? settings?.comboFailoverFastFailMs) || 0,
        hedgeDelayMs: Number(comboStrategies[modelStr]?.hedgeDelayMs ?? settings?.comboFailoverHedgeDelayMs) || 0,
        midStreamRecovery: comboStrategies[modelStr]?.midStreamRecovery === true,
      });
    }

    const comboStickyLimit = settings.comboStickyRoundRobinLimit;
    const comboCfg = comboStrategies[modelStr] || {};
    const forceModel = await resolveForcedLane(request, augmentedModels);
    log.info("CHAT", `Combo "${modelStr}" with ${augmentedModels.length} models (strategy: ${comboStrategy}, sticky: ${comboStickyLimit})`);
    return handleComboChat({
      body,
      models: augmentedModels,
      handleSingleModel: withCapacityAdapterStripping(
        (b, m) => handleSingleModelChat(b, m, clientRawRequest, request, apiKey),
        adapterAdded
      ),
      log,
      comboName: modelStr,
      comboStrategy,
      comboStickyLimit,
      sessionId,
      fallbackPool,
      smartPolicy: comboCfg.smartPolicy || "smart",
      maxConcurrency: Number(comboCfg.maxConcurrency) || 0,
      dropFails: Number.isInteger(comboCfg.dropFails) ? comboCfg.dropFails : Number(settings?.comboFailoverDeadThreshold) || undefined,
      sessionSticky: comboCfg.sessionSticky !== false,
      shuffle: comboCfg.shuffle === true,
      confidenceThreshold: typeof comboCfg.confidenceThreshold === "number" ? comboCfg.confidenceThreshold : 0.7,
      smartWaitMs: typeof comboCfg.smartWaitMs === "number" ? comboCfg.smartWaitMs : 1200,
      // Failover resilience (spec 023).
      signal: request?.signal ?? null,
      attemptTimeoutMs: Number(comboCfg.attemptTimeoutMs ?? settings?.comboFailoverFastFailMs) || 0,
      hedgeDelayMs: Number(comboCfg.hedgeDelayMs ?? settings?.comboFailoverHedgeDelayMs) || 0,
      midStreamRecovery: comboCfg.midStreamRecovery === true,
      skipBenched: settings?.comboFailoverSkipBenched !== false,
      maxInFlight: Number(settings?.comboFailoverMaxInFlight) || 2,
      probeThreshold: Number(settings?.comboFailoverProbeThreshold) || 0,
      probeMaxParallel: Number(settings?.comboFailoverProbeMaxParallel) || 0,
      forceModel,
      oneTurn: modelStr === "auto" ? {
        models: ["team", "council"],
        threshold: 0.4,
        // team is uncapped; council is capped at 10/day.
        consume: async (choice) => choice !== "council" || consumeEscalationBudget("auto", choice, 10),
      } : null,
      resolveSmartChoice: comboStrategy === "smart"
        ? (b, m) => resolveSmartChoice({
            body: b,
            models: m,
            routerModel: comboCfg.routerModel,
            comboName: modelStr,
            log,
            request,
            skillAutoInject: !!settings.skillAutoInject,
            skillProfileSlug: settings.skillAutoInjectProfile || "default",
            skillMaxChars: Number(settings.skillMaxChars) || 8000,
            forceMinLevel: smartForceMinLevel,
            escalationReason: smartEscalationReason,
          })
        : null,
    });
  }

  // Single model request — may still switch to a capacity-adapter model if the
  // target lacks a capability the request needs (e.g. no vision, request has an image).
  const soloAugmented = await filterAdapterModels(keyAccess, augmentModelsWithCapacityAdapter([modelStr], requiredCapabilities, settings), [modelStr]);
  if (soloAugmented.length > 1) {
    const adapterAdded = soloAugmented.filter((m) => m !== modelStr);
    log.info("CHAT", `Capacity adapter for [${[...requiredCapabilities].join(",")}] on "${modelStr}" → trying ${soloAugmented.join(", ")}`);
    return handleComboChat({
      body,
      models: soloAugmented,
      handleSingleModel: withCapacityAdapterStripping(
        (b, m) => handleSingleModelChat(b, m, clientRawRequest, request, apiKey),
        adapterAdded
      ),
      log,
      comboName: modelStr,
      comboStrategy: getActiveAdapterStrategy(requiredCapabilities, settings)
    });
  }

  return handleSingleModelChat(body, modelStr, clientRawRequest, request, apiKey, contextMarker ? `${modelStr.slice(modelStr.indexOf("/") + 1)}[${contextMarker}]` : null);
}

/**
 * Starts an auto-tracked chat run (Model agents, source "chat") when enabled.
 * Returns the trace, or null when the request stays untracked:
 * - toggle off (settings.modelAgentAutoTrack)
 * - child request of a model-agent run (x-9r-model-agent-run, already recorded there)
 * - 9router self-calls (skill picker, x-9r-skill-pick)
 * - requests without a user prompt
 */
async function beginChatAutoTrackIfEnabled({ request, body, modelStr, clientRawRequest, settings, isSkillPickRequest }) {
  if (!settings.modelAgentAutoTrack) return null;
  if (isModelAgentRunRequest(request.headers)) return null;
  if (isSkillPickRequest) return null;
  const prompt = lastUserText(body);
  if (!prompt) return null;
  return beginChatAutoTrack({
    model: modelStr,
    prompt: prompt.slice(0, 32000),
    endpoint: clientRawRequest?.endpoint || "",
  });
}


// A wall notice is short prose (the Synap402 block is ~350 chars, quota walls are typically
// under ~1200 chars). Peek holds the commit until the accumulated text reaches this many chars
// or the stream finishes — long enough to judge a notice, short enough to not hold genuine output.
const WALL_PEEK_MIN_CHARS = 200;

/**
 * Peek a 2xx response for a usage/allowance wall (a notice instead of model output).
 *
 * JSON bodies are inspected in place (clone + parse). SSE streams are peeked to their first
 * frames: a stream that starts with a wall is cancelled and reported as a notice; a stream with
 * real output is returned rebuilt from the buffered head, so the client still receives every
 * byte and framing.
 *
 * @returns {Promise<{notice: string, response: Response}>} notice text ("" when the body is real output)
 */
async function detectWallNotice(response) {
  const contentType = response?.headers?.get?.("content-type") || "";

  if (contentType.includes("application/json")) {
    try {
      const parsed = await response.clone().json();
      const notice = noticeTextFromBody(parsed);
      const echo = notice ? "" : echoedContextFromBody(parsed);
      return { notice, echo, response };
    } catch {
      return { notice: "", echo: "", response };
    }
  }

  // Streams: only inspect bodies we can hand back. `bodyUsed` means someone already read it.
  if (!contentType.includes("text/event-stream") || !response?.body || response.bodyUsed) {
    return { notice: "", echo: "", response };
  }

  const peeked = await peekStreamForContent(response.body, { minNoticeChars: WALL_PEEK_MIN_CHARS });
  if (peeked.outcome === "notice" && peeked.text) {
    try { peeked.reader?.cancel?.(); } catch { /* already closed */ }
    return { notice: peeked.text, echo: "", response };
  }
  if (peeked.outcome === "echo" && peeked.text) {
    try { peeked.reader?.cancel?.(); } catch { /* already closed */ }
    return { notice: "", echo: peeked.text, response };
  }
  const replayBody = reconstructStream(peeked.head, peeked.reader, peeked.pendingRead);
  return {
    notice: "",
    echo: "",
    response: new Response(replayBody, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    }),
  };
}

/**
 * Handle single model chat request
 */
async function handleSingleModelChat(body, modelStr, clientRawRequest = null, request = null, apiKey = null, requestedModel = null, { skipContinue = false } = {}) {
  const modelInfo = await getModelInfo(modelStr);

  // If provider is null, this might be a combo name - check and handle
  if (!modelInfo.provider) {
    const comboModels = await getComboModels(modelStr);
    if (comboModels) {
      const chatSettings = await getSettings();
      // Check for combo-specific strategy first, fallback to global
      const comboStrategies = chatSettings.comboStrategies || {};
      const comboSpecificStrategy = comboStrategies[modelStr]?.fallbackStrategy;
      const comboStrategy = comboSpecificStrategy || chatSettings.comboStrategy || "fallback";
      const requiredCapabilities = detectRequiredCapabilities(body);
      // Nested combo (a combo member that is itself a combo): the access decision
      // was made on the outer target; only drop adapter models the key may not call.
      const keyAccess = await getKeyAccessContext(request);
      const capModels = augmentModelsWithCapacityAdapter(comboModels, requiredCapabilities, chatSettings);
      // No smart pool here: this combo was reached through an outer combo/pool,
      // re-adding the pool would let it route back into itself forever.
      const augmentedModels = await filterAdapterModels(keyAccess, capModels, comboModels);
      const adapterAdded = augmentedModels.filter((m) => !comboModels.includes(m) && capModels.includes(m));

      const nestedSession = resolveSessionIdentity({ headers: clientRawRequest?.headers, body });
      const nestedSessionId = nestedSession?.sessionId || null;
      if (comboStrategy === "fusion" || comboStrategy === "orchestrate" || comboStrategy === "plan-execute") {
        log.info("CHAT", `Combo "${modelStr}" with ${comboModels.length} models (strategy: ${comboStrategy})`);
        const orchestrating = comboStrategy === "orchestrate";
        const ranker = orchestrating ? await buildOrchestrateAssigner(comboModels) : null;
        const multi = comboStrategy === "fusion"
          ? handleFusionChat
          : comboStrategy === "orchestrate"
            ? handleOrchestrateChat
            : handlePlanExecuteChat;
        return multi({
          body,
          models: comboModels,
          handleSingleModel: (b, m, isPanelOrSignal) => {
            const isPanel = isPanelOrSignal === true;
            let cleanRawReq = clientRawRequest;
            if (isPanel && clientRawRequest) {
              const { tools, tool_choice, ...cleanBody } = clientRawRequest.body || {};
              cleanRawReq = { ...clientRawRequest, body: cleanBody };
            }
            return handleSingleModelChat(b, m, cleanRawReq, request, apiKey);
          },
          log,
          comboName: modelStr,
          judgeModel: comboStrategies[modelStr]?.judgeModel,
          plannerModel: comboStrategies[modelStr]?.judgeModel,
          tuning: comboStrategy === "fusion" ? comboStrategies[modelStr]?.fusionTuning : comboStrategies[modelStr]?.orchestrateTuning,
          profiles: orchestrating ? await getRoutingProfiles(comboModels) : undefined,
          assign: ranker?.assign || null,
          pickPlanner: ranker?.pickPlanner || null,
          sessionId: nestedSessionId,
          signal: request?.signal ?? null,
          attemptTimeoutMs: Number(comboStrategies[modelStr]?.attemptTimeoutMs ?? chatSettings?.comboFailoverFastFailMs) || 0,
          hedgeDelayMs: Number(comboStrategies[modelStr]?.hedgeDelayMs ?? chatSettings?.comboFailoverHedgeDelayMs) || 0,
          midStreamRecovery: comboStrategies[modelStr]?.midStreamRecovery === true,
        });
      }

      const comboStickyLimit = chatSettings.comboStickyRoundRobinLimit;
      const comboCfg = comboStrategies[modelStr] || {};
      log.info("CHAT", `Combo "${modelStr}" with ${augmentedModels.length} models (strategy: ${comboStrategy}, sticky: ${comboStickyLimit})`);
      return handleComboChat({
        body,
        models: augmentedModels,
        handleSingleModel: withCapacityAdapterStripping(
          (b, m) => handleSingleModelChat(b, m, clientRawRequest, request, apiKey),
          adapterAdded
        ),
        log,
        comboName: modelStr,
        comboStrategy,
        comboStickyLimit,
        sessionId: nestedSessionId,
        smartPolicy: comboCfg.smartPolicy || "smart",
        maxConcurrency: Number(comboCfg.maxConcurrency) || 0,
        sessionSticky: comboCfg.sessionSticky !== false,
        shuffle: comboCfg.shuffle === true,
        confidenceThreshold: typeof comboCfg.confidenceThreshold === "number" ? comboCfg.confidenceThreshold : 0.7,
        smartWaitMs: typeof comboCfg.smartWaitMs === "number" ? comboCfg.smartWaitMs : 1200,
        signal: request?.signal ?? null,
        attemptTimeoutMs: Number(comboCfg.attemptTimeoutMs ?? chatSettings?.comboFailoverFastFailMs) || 0,
        hedgeDelayMs: Number(comboCfg.hedgeDelayMs ?? chatSettings?.comboFailoverHedgeDelayMs) || 0,
        midStreamRecovery: comboCfg.midStreamRecovery === true,
        skipBenched: chatSettings?.comboFailoverSkipBenched !== false,
        maxInFlight: Number(chatSettings?.comboFailoverMaxInFlight) || 2,
        probeThreshold: Number(chatSettings?.comboFailoverProbeThreshold) || 0,
        probeMaxParallel: Number(chatSettings?.comboFailoverProbeMaxParallel) || 0,
        resolveSmartChoice: comboStrategy === "smart"
          ? (b, m) => resolveSmartChoice({
              body: b,
              models: m,
              routerModel: comboCfg.routerModel,
              comboName: modelStr,
              log,
              request,
              skillAutoInject: !!chatSettings.skillAutoInject,
              skillProfileSlug: chatSettings.skillAutoInjectProfile || "default",
              skillMaxChars: Number(chatSettings.skillMaxChars) || 8000,
            })
          : null,
      });
    }
    log.warn("CHAT", "Invalid model format", { model: modelStr });
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid model format");
  }

  const { provider, model } = modelInfo;

  // Routing shown in the unified "▶" line (client model → provider/model)

  // Extract userAgent from request
  const userAgent = request?.headers?.get("user-agent") || "";

  // Additive (session-affinity WIP / spec 044 failover path): handleSingleModelChat has no
  // sessionId parameter, and the combo branch's nestedSessionId is block-scoped inside the
  // comboModels block above. Resolve the client session for the direct provider path from the
  // same identity source (mirrors the combo branch and the eval-schedule call site) so the
  // getSessionAffinity/setSessionAffinity block below has a defined value instead of throwing
  // ReferenceError: sessionId is not defined.
  const sessionId = resolveSessionIdentity({ headers: clientRawRequest?.headers, body })?.sessionId || null;

  // Try with available accounts (fallback on errors)
  const excludeConnectionIds = new Set();
  let lastError = null;
  let lastStatus = null;
  let lastHeaders = null;
  // A web-mirror account that answered with the "pasted material" boilerplate is
  // asked once more; if every account does it, the request fails loudly instead.
  const confusedState = { retries: 0 };

  while (true) {
    const preferredConnectionId = sessionId ? getSessionAffinity(provider, sessionId)?.connectionId || null : null;
    const credentials = await getProviderCredentials(provider, excludeConnectionIds, model, { requestedModel: requestedModel || model, preferredConnectionId });

    // Pin the session to the first chosen target (retain the key on fallback).
    if (sessionId && credentials?.connectionId) {
      if (preferredConnectionId && credentials.connectionId !== preferredConnectionId) {
        try {
          appendRequestLog({
            event: "session_affinity_fallback",
            provider,
            model,
            sessionId,
            from: preferredConnectionId,
            to: credentials.connectionId,
            reason: "preferred_target_unavailable",
            status: "CACHE_DIAG",
          }).catch(() => {});
        } catch {}
      } else if (!preferredConnectionId) {
        setSessionAffinity(provider, sessionId, credentials.connectionId, model);
      }
    }

    // All accounts unavailable
    if (!credentials || credentials.allRateLimited) {
      if (credentials?.allBudgetExhausted) {
        // Over the declared budget is a client-facing allowance refusal, not a
        // transient outage (FR-013): 402 + Retry-After, never a silent fallback.
        const refusal = credentials.budgetResponse;
        log.warn("CHAT", `[${provider}/${model}] ${refusal?.message || credentials.lastError}`);
        return unavailableResponse(HTTP_STATUS.PAYMENT_REQUIRED, `[${provider}/${model}] ${refusal?.message || credentials.lastError}`, credentials.retryAfter, credentials.retryAfterHuman, refusal?.headers || null, { upstream_status: HTTP_STATUS.PAYMENT_REQUIRED });
      }
      if (credentials?.allRateLimited) {
        const errorMsg = lastError || credentials.lastError || "Unavailable";
        const status = HTTP_STATUS.SERVICE_UNAVAILABLE;
        log.warn("CHAT", `[${provider}/${model}] ${errorMsg} (${credentials.retryAfterHuman})`);
        // upstream_status: the real provider status behind this synthetic 503, so a combo can tell
        // "model gone" (404) from quota/auth lockouts instead of seeing every lockout as 503.
        const upstreamStatus = lastStatus || Number(credentials.lastErrorCode) || null;
        return unavailableResponse(status, `[${provider}/${model}] ${errorMsg}`, credentials.retryAfter, credentials.retryAfterHuman, lastHeaders, upstreamStatus ? { upstream_status: upstreamStatus } : null);
      }
      if (excludeConnectionIds.size === 0) {
        log.warn("AUTH", `No active credentials for provider: ${provider}`);
        return errorResponse(HTTP_STATUS.NOT_FOUND, `No active credentials for provider: ${provider}`);
      }
      // Every account echoed the prompt: the mirror cannot do this request, say so
      // instead of handing the client a canned "you pasted a prompt" paragraph.
      if (confusedState.retries > 0) {
        return errorResponse(HTTP_STATUS.BAD_GATEWAY, `[${provider}/${model}] Web mirror echoed the prompt instead of answering (confused reply)`);
      }
      log.warn("CHAT", "No more accounts available", { provider });
      return errorResponse(lastStatus || HTTP_STATUS.SERVICE_UNAVAILABLE, lastError || "All accounts unavailable", lastHeaders);
    }

    // Skip accounts whose egress route just failed at transport level — same proxy, same failure.
    const routeKey = networkRouteKey(provider, credentials.providerSpecificData);
    // noauth always resolves to the same virtual connection, so fail fast instead of looping.
    if (isRouteDown(routeKey) && credentials.connectionId === "noauth") {
      return errorResponse(HTTP_STATUS.BAD_GATEWAY, `[${provider}/${model}] Network route down, retry shortly`);
    }
    if (isRouteDown(routeKey)) {
      excludeConnectionIds.add(credentials.connectionId);
      lastError ||= `Network route down (${provider})`;
      lastStatus ||= HTTP_STATUS.BAD_GATEWAY;
      continue;
    }

    // Account selection shown in the unified "▶" line (acc:...)
    const refreshedCredentials = await checkAndRefreshToken(provider, credentials);

    // Ensure real project ID is available for providers that need it (P0 fix: cold miss)
    if ((provider === "antigravity" || provider === "gemini-cli") && !refreshedCredentials.projectId) {
      const pid = await getProjectIdForConnection(credentials.connectionId, refreshedCredentials.accessToken, provider);
      if (pid) {
        refreshedCredentials.projectId = pid;
        // Persist to DB in background so subsequent requests have it immediately
        updateProviderCredentials(credentials.connectionId, { projectId: pid }).catch(() => { });
      }
    }

    // Use shared chatCore
    const chatSettings = await getSettings();
    const providerThinking = (chatSettings.providerThinking || {})[provider] || null;
    const promptInstructionEntries = chatSettings.promptInstructionsEnabled
      ? selectPromptInstructions(chatSettings.promptInstructions, provider, model)
      : [];
    let promptInstructionsText = promptInstructionEntries
      .map((e) => e.text.trim())
      .join("\n\n");
    try {
      const scanEntry = request && delegationScans.has(request) ? delegationScans.get(request)?.scanEntry : null;
      const errorLoopAlert = scanEntry?.alerts?.find((a) => a.alertType === "error-loop") || null;
      if (chatSettings.delegationMonitor?.loopBreakerNudge === true && errorLoopAlert) {
        const nudgeText = `[Delegation Loop-Breaker] Recent tool calls repeated the same error ${errorLoopAlert.consecutiveCount || "multiple"} times (${errorLoopAlert.toolName || "tool"}). Do NOT repeat the identical command or edit. Diagnose the root cause, try a fundamentally different approach, or report the exact blocker clearly.`;
        promptInstructionsText = promptInstructionsText ? `${promptInstructionsText}\n\n${nudgeText}` : nudgeText;
        if (scanEntry?.id && !scanEntry.interventions?.nudged) {
          recordScanIntervention(scanEntry.id, { nudged: true, reason: "error-loop" });
          attachRunDelegationMeta(scanEntry);
        }
      }
    } catch {}
    const result = await handleChatCore({
      body: { ...body, model: `${provider}/${model}` },
      comboThinking: body?.[COMBO_THINKING_META]?.thinking,
      modelInfo: { provider, model },
      credentials: refreshedCredentials,
      log,
      clientRawRequest,
      connectionId: credentials.connectionId,
      userAgent,
      apiKey,
      ccFilterNaming: !!chatSettings.ccFilterNaming,
      rtkEnabled: !!chatSettings.rtkEnabled,
      headroomEnabled: !!chatSettings.headroomEnabled,
      headroomUrl: chatSettings.headroomUrl || DEFAULT_HEADROOM_URL,
      headroomCompressUserMessages: !!chatSettings.headroomCompressUserMessages,
      headroomTimeoutMs: chatSettings.headroomTimeoutMs,
      cavemanEnabled: !!chatSettings.cavemanEnabled,
      cavemanLevel: chatSettings.cavemanLevel || "full",
      ponytailEnabled: !!chatSettings.ponytailEnabled,
      ponytailLevel: chatSettings.ponytailLevel || "full",
      customPromptEnabled: !!chatSettings.customPromptEnabled || memoryPrompts.has(request) || hasSkillPrompt(request) || promptInstructionsText.length > 0,
      customPrompt: [chatSettings.customPromptEnabled ? chatSettings.customPrompt : "", promptInstructionsText, memoryPrompts.get(request), getSkillPrompt(request)].filter(Boolean).join("\n\n"),
      promptInstructionIds: promptInstructionEntries.map((e) => e.id).filter(Boolean),
      pxpipeEnabled: !!chatSettings.pxpipeEnabled,
      pxpipeMinChars: chatSettings.pxpipeMinChars,
      pxpipeTimeoutMs: chatSettings.pxpipeTimeoutMs,
      // Lazily warms the in-process module on first use; null when not installed (fail-open)
      pxpipeTransform: chatSettings.pxpipeEnabled ? await getPxpipeTransform() : null,
      onPxpipeEvent: appendPxpipeEvent,
      contextBudgetEnabled: !!chatSettings.contextBudgetEnabled,
      contextBudgetTokens: chatSettings.contextBudgetTokens,
      contextBudgetKeepToolResults: chatSettings.contextBudgetKeepToolResults,
      contextBudgetFoldCap: chatSettings.contextBudgetFoldCap,
      contextBudgetFoldHistory: chatSettings.contextBudgetFoldHistory,
      contextBudgetHistoryCap: chatSettings.contextBudgetHistoryCap,
      contextBudgetKeepHistory: chatSettings.contextBudgetKeepHistory,
      providerThinking,
      // Per-provider user overrides (custom headers / connect timeout) from settings
      providerOverrides: (chatSettings.providerOverrides || {})[provider] || null,
      // Detect source format by endpoint + body
      sourceFormatOverride: (() => {
        try { return request?.url ? detectFormatByEndpoint(new URL(request.url).pathname, body) : null; }
        catch { return null; }
      })(),
      onCredentialsRefreshed: async (newCreds) => {
        await updateProviderCredentials(credentials.connectionId, {
          ...newCreds,
          existingProviderSpecificData: credentials.providerSpecificData,
          testStatus: "active"
        });
      },
      onRequestSuccess: async () => {
        await clearAccountError(credentials.connectionId, credentials, model);
        // "Consecutive" strikes: a success clears the breaker for this pair.
        clearAntigravityStrikes(credentials.connectionId, model);
      }
    });

    if (result.success) {
      // Agent memory capture: fire-and-forget, never delays or fails the reply.
      if (chatSettings.memoryEnabled && apiKey) {
        const memOwnerId = memoryOwnerIdFromKey(apiKey) || apiKey;
        runMemoryLifecycle({ ownerType: "agent", ownerId: memOwnerId, query: lastUserText(body) }, memOwnerId)
          .catch((e) => log.warn("MEMORY", `capture skipped: ${e.message}`));
      }
      // Jev session auto-file: debounced per session, no-op unless memoryEvalEnabled.
      if (chatSettings.memoryEvalEnabled) {
        const sessionId = resolveSessionIdentity({ headers: clientRawRequest?.headers, body })?.sessionId;
        if (sessionId) scheduleSessionEval(sessionId, { ownerType: "agent", ownerId: memoryOwnerIdFromKey(apiKey) || apiKey });
      }
      // Web-mirror providers can answer a long system prompt with "it looks like you
      // pasted…"; that reply is dropped and the next account is asked instead. `hasTools`
      // tightens it: when the request carried tools, a "I have no bash tool" reply is false
      // on its face and is dropped even without the follow-up "paste it here" half.
      const confused = await settleConfusedReply({
        result,
        provider,
        credentials,
        exclude: excludeConnectionIds,
        state: confusedState,
        log,
        hasTools: Array.isArray(body?.tools) && body.tools.length > 0,
      });
      if (confused.retry) continue;
      result.response = confused.response;

      // A 200-status body can still be a usage wall (quota / allowance / payment notice)
      // rather than model output — streaming or not. That is an account-level failure: drop the
      // account and ask the next one instead of handing the notice to the client as an answer.
      const wall = await detectWallNotice(result.response);
      result.response = wall.response;
      if (wall.notice) {
        const wallSummary = summarizeNotice(wall.notice);
        const connectionId = credentials.connectionId || credentials.id;
        lastError = `[usage wall] ${wallSummary}`;
        lastStatus = HTTP_STATUS.SERVICE_UNAVAILABLE;
        lastHeaders = upstreamResponseHeaders(wall.response?.headers);
        if (!connectionId || connectionId === "noauth") {
          log.warn("CHAT", `[${provider}/${model}] usage-wall notice on a no-auth provider: ${wallSummary}`);
          return errorResponse(lastStatus, `[${provider}/${model}] ${lastError}`);
        }
        log.warn("FALLBACK", `⇄ ACC:${credentials.connectionName} WALL NOTICE (${wallSummary}) → NEXT ACCOUNT`);
        excludeConnectionIds.add(connectionId);
        // Persist the cooldown the notice itself names (e.g. "resets at 00:00 UTC") so the NEXT
        // request skips this account until then; falls back to the standard 429 backoff.
        markAccountUnavailable(connectionId, 429, wallSummary, provider, model, noticeResetMs(wall.notice)).catch(() => {});
        // The loop top returns lastError/lastStatus once no account is left to try.
        continue;
      }
      if (wall.echo) {
        const echoSummary = summarizeNotice(wall.echo, 200);
        const connectionId = credentials.connectionId || credentials.id;
        lastError = `[context echo] Upstream echoed harness context instead of answering: ${echoSummary}`;
        lastStatus = HTTP_STATUS.BAD_GATEWAY;
        lastHeaders = upstreamResponseHeaders(wall.response?.headers);
        if (!connectionId || connectionId === "noauth") {
          log.warn("CHAT", `[${provider}/${model}] echoed harness context on a no-auth provider: ${echoSummary}`);
          return errorResponse(lastStatus, `[${provider}/${model}] ${lastError}`);
        }
        log.warn("FALLBACK", `⇄ ACC:${credentials.connectionName} CONTEXT ECHO (${echoSummary}) → NEXT ACCOUNT`);
        excludeConnectionIds.add(connectionId);
        continue;
      }

      if (!skipContinue && chatSettings.autoContinueOnLength !== false) {
        const contOpts = {
          body,
          models: [modelStr],
          from: 0,
          handleSingleModel: (b, m) => handleSingleModelChat(b, m, clientRawRequest, request, apiKey, requestedModel, { skipContinue: true }),
          log,
        };
        const ct = result.response?.headers?.get?.("content-type") || "";
        if (ct.includes("application/json")) return continueJsonOnLength(result.response, contOpts);
        return continueOnLength(result.response, contOpts);
      }
      return result.response;
    }

    // Antigravity 409/429: refresh live quota to get exact resetAt before locking
    let quotaResetMs = null;
    let resetsAtMs = result.resetsAtMs;
    if (provider === "antigravity" && (result.status === 409 || result.status === 429)) {
      quotaResetMs = await handleAntigravityQuotaError(
        credentials.connectionId, result.status, model,
        refreshedCredentials.accessToken, credentials.providerSpecificData
      );
      if (quotaResetMs) resetsAtMs = quotaResetMs;
    }

    // Transport failure is the route's fault, not the account's: trip the route, don't lock the account.
    if (result.networkError) {
      log.warn("FALLBACK", `⇄ ROUTE ${routeKey} DOWN (network) → NEXT ACCOUNT`);
      markRouteDown(routeKey);
      if (credentials.connectionId === "noauth") return result.response;
      excludeConnectionIds.add(credentials.connectionId);
      lastError = result.error;
      lastStatus = result.status;
      continue;
    }

    // Deprecated/decommissioned model: auto-disable in disabledModels (reversible in UI)
    // and return immediately without rotating across other accounts of the same provider.
    const providerId = resolveProviderId(provider);
    const classified = checkFallbackError(result.status, result.error, 0, providerId);
    if (classified.deprecated) {
      const storageAlias = (isOpenAICompatibleProvider(providerId) || isAnthropicCompatibleProvider(providerId))
        ? providerId
        : getProviderAlias(providerId);
      if (storageAlias && model) {
        disableModels(storageAlias, [model]).catch(() => {});
        log.warn("MODEL", `Auto-disabled deprecated model ${storageAlias}/${model} (${result.status})`);
      }
      if (credentials.connectionId !== "noauth") {
        await markAccountUnavailable(credentials.connectionId, result.status, result.error, provider, model, resetsAtMs);
      }
      return result.response;
    }

    // Exhausted Antigravity model is blocked only in RAM cache until upstream resetAt.
    // Do not persist a modelLock_* for this path.
    const shouldFallback = provider === "antigravity" && quotaResetMs
      ? true
      : (await markAccountUnavailable(credentials.connectionId, result.status, result.error, provider, model, resetsAtMs)).shouldFallback;

    if (shouldFallback) {
      log.warn("FALLBACK", `⇄ ACC:${credentials.connectionName} UNAVAILABLE (${result.status}) → NEXT ACCOUNT`);
      excludeConnectionIds.add(credentials.connectionId);
      lastError = result.error;
      lastStatus = result.status;
      lastHeaders = upstreamResponseHeaders(result.response?.headers);
      continue;
    }

    return result.response;
  }
}

// User override: `x-jev-model: <combo member>` pins that model; `x-jev-lane: free|cheap|mid|premium`
// pins the first combo member in that cost tier. Unknown values are ignored (Jev decides).
export async function resolveForcedLane(request, models) {
  const h = request?.headers;
  const model = h?.get?.("x-jev-model")?.trim();
  if (model && models.includes(model)) return model;
  const lane = h?.get?.("x-jev-lane")?.trim().toLowerCase();
  if (!lane) return null;
  const tiers = await getModelTiers(models);
  return models.find((m) => tiers[m] === lane) || null;
}
