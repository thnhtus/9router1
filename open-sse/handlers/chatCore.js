import { detectFormat, getTargetFormat, resolveTransport } from "../services/provider.js";
import { translateRequest } from "../translator/index.js";
import { applyThinking, extractThinking, stripThinkingSuffix } from "../translator/concerns/thinkingUnified.js";
import { FORMATS } from "../translator/formats.js";
import { normalizeClaudePassthrough } from "../translator/formats/claude.js";
import { applyPromptCachePolicy } from "../translator/concerns/cacheAnchor.js";
import { createStreamController } from "../utils/streamHandler.js";
import { refreshWithRetry } from "../services/tokenRefresh.js";
import { createRequestLogger } from "../utils/requestLogger.js";
import { beginModelAgentRequest, finishModelAgentRequest as finishAgentRequest } from "@/lib/modelAgent/requestTrace.js";
import { getModelTargetFormat, getModelSupportedFormats, getModelStrip, getModelUpstreamId, getModelType, PROVIDER_ID_TO_ALIAS } from "../config/providerModels.js";
import { PROVIDERS } from "../config/providers.js";
import { createErrorResult, parseUpstreamError, formatProviderError } from "../utils/error.js";
import { isNetworkError } from "../services/accountFallback.js";
import { upstreamResponseHeaders } from "../utils/upstreamHeaders.js";
import { recordRateLimitHeaders } from "../services/usage/rateLimitHeaderCache.js";
import { HTTP_STATUS, TOKEN_SAVER_HEADER } from "../config/runtimeConfig.js";
import { handleBypassRequest } from "../utils/bypassHandler.js";
import { trackPendingRequest, appendRequestLog, saveRequestDetail } from "@/lib/usageDb.js";
import { bumpTokenSaverHourly } from "@/lib/db/repos/tokenSaverRepo.js";
import { bumpPromptInstructions } from "@/lib/db/repos/promptInstructionRepo.js";
import { getExecutor } from "../executors/index.js";

import { supportsGrokCliReasoningEffort } from "../config/grokCli.js";
import { buildRequestDetail, extractRequestConfig } from "./chatCore/requestDetail.js";
import { handleForcedSSEToJson } from "./chatCore/sseToJsonHandler.js";
import { handleNonStreamingResponse } from "./chatCore/nonStreamingHandler.js";
import { handleStreamingResponse, buildOnStreamComplete } from "./chatCore/streamingHandler.js";
import { detectClientTool, isNativePassthrough } from "../utils/clientDetector.js";
import { dedupeTools } from "../utils/toolDeduper.js";
import { takeRenamedToolNames } from "../utils/opencodeFingerprint.js";
import { injectCaveman } from "../rtk/caveman.js";
import { injectPonytail } from "../rtk/ponytail.js";
import { injectCustomPrompt } from "../rtk/customPrompt.js";
import { compressMessages, formatRtkLog } from "../rtk/index.js";
import { compressWithHeadroom, formatHeadroomLog, formatHeadroomSizeLog, isHeadroomPhantomSavings } from "../rtk/headroom.js";
import { compressWithPxpipe } from "../rtk/pxpipe.js";
import { applyContextBudget } from "../services/contextBudget.js";
import { getCapabilitiesForModel } from "../providers/capabilities.js";
import { stripUnsupportedModalities } from "../translator/concerns/modality.js";
import { prefetchRemoteImages } from "../translator/concerns/prefetch.js";
import { defaultClaudeToolType, shouldDefaultClaudeToolType } from "../translator/concerns/toolCall.js";
import { resolveSessionId, resolveCacheSessionId } from "../utils/sessionManager.js";
import {
  buildResponseCacheKey,
  SKIP_RESPONSE_CACHE,
  COMBO_THINKING_META,
  shouldBypassResponseCache,
  noteCacheBypass,
  getCachedResponseAsync,
  buildCachedJsonResponse,
  buildCachedStreamResponse,
  resolveCacheIdentity,
  runWithSingleflight,
  runStreamingWithSingleflight,
  resolveEffectiveCachePolicy,
  extractPromptText,
  extractSystemHash,
} from "../services/responseCache.js";
import { canonicalizeUsage } from "../utils/usageTracking.js";
import { getPricingForModel, calculateCostFromTokens } from "../providers/pricing.js";
import { getResponseCachePolicy, resolvePromptCachePolicy } from "../config/responseCacheConfig.js";
import { SMART_SIGNAL } from "../services/systemoneRouter.js";

const CAVEMAN_LOCK_KEY = "__9routerCavemanSessionLocks";
const CAVEMAN_LOCK_MAX = 2000;
const CAVEMAN_LOCK_TTL_MS = 60 * 60 * 1000;

function getCavemanLockMap() {
  if (!globalThis[CAVEMAN_LOCK_KEY]) globalThis[CAVEMAN_LOCK_KEY] = new Map();
  return globalThis[CAVEMAN_LOCK_KEY];
}

export function clearCavemanSessionLocks() {
  getCavemanLockMap().clear();
}

export function resolveSessionCaveman(sessionId, { enabled, level, lossySaverAllowed }) {
  if (!enabled || !level) return false;
  if (!sessionId || typeof sessionId !== "string") return Boolean(lossySaverAllowed);
  const map = getCavemanLockMap();
  const existing = map.get(sessionId);
  const t = Date.now();
  if (existing && (t - existing.updatedAt) <= CAVEMAN_LOCK_TTL_MS) {
    map.delete(sessionId);
    map.set(sessionId, { ...existing, updatedAt: t });
    return existing.active;
  }
  const active = Boolean(lossySaverAllowed);
  if (map.has(sessionId)) map.delete(sessionId);
  while (map.size >= CAVEMAN_LOCK_MAX) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  map.set(sessionId, { active, updatedAt: t });
  return active;
}

/**
 * Core chat handler - shared between SSE and Worker
 * @param {object} options.body - Request body
 * @param {object} options.modelInfo - { provider, model }
 * @param {object} options.credentials - Provider credentials
 * @param {string} options.sourceFormatOverride - Override detected source format (e.g. "openai-responses")
 */
/**
 * Remove translator-internal continuity fields from the outbound upstream
 * body. The Responses→Chat request translator stashes reasoning
 * `encrypted_content` on assistant messages so a later openai→responses
 * round-trip can restore the store=false continuity blob; that stash must
 * never reach an upstream provider. Chat-native proxies reject the unknown
 * assistant-message field and answer every turn with a literal "400" body
 * (observed with multi-turn Codex sessions via OpenAI-compatible nodes).
 */
export function stripContinuityFields(body) {
  if (!body || !Array.isArray(body.messages)) return body;
  for (const msg of body.messages) {
    if (msg && typeof msg === "object") {
      delete msg.encrypted_content;
      delete msg.reasoning_encrypted_content;
    }
  }
  return body;
}

export async function handleChatCore({ body, modelInfo, credentials, log, onCredentialsRefreshed, onRequestSuccess, onDisconnect, clientRawRequest, connectionId, userAgent, apiKey, ccFilterNaming, rtkEnabled, headroomEnabled, headroomUrl, headroomCompressUserMessages, headroomTimeoutMs, cavemanEnabled, cavemanLevel, ponytailEnabled, ponytailLevel, customPromptEnabled, customPrompt, promptInstructionIds, pxpipeEnabled, pxpipeMinChars, pxpipeTimeoutMs, pxpipeTransform, onPxpipeEvent, contextBudgetEnabled, contextBudgetTokens, contextBudgetKeepToolResults, contextBudgetFoldCap, contextBudgetFoldHistory, contextBudgetHistoryCap, contextBudgetKeepHistory, sourceFormatOverride, providerThinking, providerOverrides, comboThinking }) {
  const { provider, model } = modelInfo;
  const requestStartTime = Date.now();
  // Stable per-session color so all lines of one CLI conversation share a tag
  const sessionSeed = (() => {
    try {
      return resolveSessionId({ headers: clientRawRequest?.headers, body, connectionId, scope: provider });
    } catch {
      return connectionId || "";
    }
  })();
  const reqTag = log?.tagForSession ? log.tagForSession(sessionSeed) : (log?.nextTag ? log.nextTag() : "");

  const sourceFormat = sourceFormatOverride || detectFormat(body);

  // Check for bypass patterns (warmup, skip, cc naming)
  const bypassResponse = handleBypassRequest(body, model, userAgent, ccFilterNaming);
  if (bypassResponse) return bypassResponse;

  const alias = PROVIDER_ID_TO_ALIAS[provider] || provider;
  const modelTargetFormat = getModelTargetFormat(alias, model);
  // Multi-endpoint providers: pick transport matching sourceFormat → zero translation.
  // Per-model guard: only use the transport when the model declares support for that
  // sourceFormat — opencode-go models differ in endpoint support (kimi/glm only do
  // /chat/completions), so without this guard a claude-format request would wrongly
  // route kimi to /messages.
  const modelSupportedFormats = getModelSupportedFormats(alias, model);
  const runtimeTransport = resolveTransport(provider, sourceFormat);
  // Per-model guard: when a model declares supportedFormats, only use the
  // sourceFormat-matched transport if that format is declared (opencode-go models
  // differ — kimi/glm only do /chat/completions). Undeclared models keep the
  // upstream default (use the transport), preserving behavior for glm/deepseek/...
  // When the client's wire format is NOT among the model's supportedFormats, fall
  // back to the transport for the model's declared targetFormat so the URL always
  // matches the translated body. Without this, a Responses-only model (e.g. Muse
  // Spark: supportedFormats ["openai-responses"]) requested by an OpenAI client is
  // translated to the Responses body (`input`) yet POSTed to the default Chat
  // Completions URL, and upstream rejects it: "unknown parameter `input`".
  const modelTargetTransport = modelTargetFormat ? resolveTransport(provider, modelTargetFormat) : null;
  const useTransport = (!modelSupportedFormats || modelSupportedFormats.includes(sourceFormat))
    ? runtimeTransport
    : modelTargetTransport;
  // A source-format-matched endpoint keeps the request lossless. Prefer it
  // over a model-level targetFormat, which is only the fallback for clients
  // whose wire format has no supported transport (for example MiniMax-M3:
  // OpenAI clients should stay on /chat/completions; other clients can fall
  // back to its declared Claude target).
  const targetFormat = useTransport?.format || modelTargetFormat || getTargetFormat(provider, credentials);
  if (useTransport && credentials) credentials.runtimeTransport = useTransport;
  const stripList = getModelStrip(alias, model);

  // Inject provider-level thinking config override (only if client hasn't set)
  // on/off → extended type (body.thinking), none/low/medium/high → effort type (body.reasoning_effort)
  if (providerThinking?.mode && providerThinking.mode !== "auto") {
    const mode = providerThinking.mode;
    if (mode === "on" && !body.thinking) {
      console.log("Injecting provider-level thinking config override: on");
      body = { ...body, thinking: { type: "enabled", budget_tokens: 10000 } };
    } else if (mode === "off" && !body.thinking) {
      body = { ...body, thinking: { type: "disabled" } };
    } else if (!body.reasoning_effort) {
      body = { ...body, reasoning_effort: mode };
    }
  }

  const upstreamModel = getModelUpstreamId(alias, model, body);

  // Per-request opt-out: client can bypass all token savers via header
  const tokenSaverEnabled = clientRawRequest?.headers?.[TOKEN_SAVER_HEADER]?.toLowerCase() !== "off";

  // Jev already classified this turn for smart combos (or heuristic fallback while Jev is slow).
  // Lossy savers (Headroom/Caveman) only run on simple tasks (L1/L2) with a confident classification; L3/L4 keep full fidelity.
  const smartSignal = body?.[SMART_SIGNAL] || null;
  let lossySaverAllowed = true;
  if (smartSignal?.level != null) {
    const confident = smartSignal.levelLowProbability != null
      ? smartSignal.levelLowProbability >= 0.8
      : (smartSignal.levelConfidence ?? 0) >= 0.7;
    lossySaverAllowed = smartSignal.level <= 2 && confident;
  }
  if ((headroomEnabled || cavemanEnabled) && smartSignal?.level != null && !lossySaverAllowed) {
    log?.info?.("TOKEN_SAVER", `lossy savers off: Jev task L${smartSignal.level} (${smartSignal.source || "jev"}, confidence ${smartSignal.levelConfidence ?? "N/A"}, L1+L2 ${smartSignal.levelLowProbability ?? "N/A"})`);
  }

  // Cursor's translator rewrites tool_result into user text, so RTK must run on
  // the source body before translation. Every other pair translates the tool
  // shapes 1:1 — keep the post-translate pass there so those providers are
  // untouched (and a retry never re-compresses an already-compressed body).
  const preTranslateRtk = provider === "cursor"
    ? compressMessages(body, tokenSaverEnabled && rtkEnabled)
    : null;
  const preTranslateRtkLine = formatRtkLog(preTranslateRtk);
  if (preTranslateRtkLine) console.log(preTranslateRtkLine);

  const clientRequestedStreaming = body.stream === true || sourceFormat === FORMATS.ANTIGRAVITY || sourceFormat === FORMATS.GEMINI || sourceFormat === FORMATS.GEMINI_CLI;
  const providerRequiresStreaming = PROVIDERS[provider]?.forceStream === true;
  // OpenAI's wire default is stream:false, so an omitted `stream` must answer with
  // JSON. Treating "omitted" as streaming made every plain POST (curl, SDKs that
  // don't set it, anything behind a JSON-parsing proxy) read an SSE body as an
  // empty completion. The Accept header is the only remaining signal: `*/*` and
  // `application/json` stay JSON, an SSE-only request still gets SSE.
  const acceptHeader = clientRawRequest?.headers?.accept || "";
  const clientPrefersJson = acceptHeader.includes("application/json");
  const clientPrefersSSE = acceptHeader.includes("text/event-stream");
  let stream = providerRequiresStreaming || clientRequestedStreaming || (clientPrefersSSE && !clientPrefersJson);

  // Image generation models require non-streaming (Google v1internal:generateContent)
  const modelType = getModelType(alias, model);
  const isImageGenModel = modelType === "imageGen" || /image|imagen|image-generation/i.test(model);
  if (isImageGenModel && (provider === "antigravity" || provider === "gemini-cli")) {
    stream = false;
  }

  // DeepSeek-TUI: interactive TUI panel sends stream:true and needs SSE.
  // Non-interactive mode (-p flag) sends without stream and can't parse SSE.
  // Only force non-streaming when client didn't explicitly request it.
  const detectedTool = detectClientTool(clientRawRequest?.headers || {}, body);
  if (detectedTool === "deepseek-tui" && body.stream !== true) stream = false;

  // Check client Accept header preference for non-streaming requests
  // This fixes AI SDK compatibility where clients send Accept: application/json
  if (clientPrefersJson && !clientPrefersSSE && body.stream !== true && !providerRequiresStreaming) {
    stream = false;
  }

  const reqLogger = await createRequestLogger(sourceFormat, targetFormat, model);
  if (clientRawRequest) reqLogger.logClientRawRequest(clientRawRequest.endpoint, clientRawRequest.body, clientRawRequest.headers);
  reqLogger.logRawRequest(body);
  log?.debug?.("FORMAT", `${sourceFormat} → ${targetFormat} | stream=${stream}`);

  // Native passthrough: CLI tool and provider are the same ecosystem
  // Skip all translation/normalization — only model and Bearer are swapped
  const clientTool = detectClientTool(clientRawRequest?.headers || {}, body);
  const passthrough = isNativePassthrough(clientTool, provider);

  // Expose raw client headers to translators/executors for session-id resolution
  if (credentials) credentials.rawHeaders = clientRawRequest?.headers || {};

  // Auto-strip media blocks the model can't read (vision/audio/pdf) before translation.
  if (!passthrough) {
    const caps = getCapabilitiesForModel(provider, model);
    if (stripUnsupportedModalities(body, sourceFormat, caps)) {
      log?.debug?.("MODALITY", `stripped unsupported media for ${provider}/${model}`);
    }
    // Convert remote image URLs to base64 for targets that can't fetch URLs.
    try {
      const n = await prefetchRemoteImages(body, sourceFormat, targetFormat, { signal: undefined });
      if (n > 0) log?.debug?.("MODALITY", `prefetched ${n} remote image(s) for ${targetFormat}`);
    } catch (e) { log?.warn?.("MODALITY", `image prefetch failed: ${e.message}`); }
  }

  let translatedBody;
  let toolNameMap;
  let customToolNames;
  if (passthrough) {
    log?.debug?.("PASSTHROUGH", `${clientTool} → ${provider} | native lossless`);
    translatedBody = { ...body, model: stripThinkingSuffix(upstreamModel) };
    if (provider === "codex") {
      const suffixThinking = {};
      applyThinking(sourceFormat, upstreamModel, suffixThinking, provider);
      if (suffixThinking.reasoning_effort) {
        const reasoning = translatedBody.reasoning;
        translatedBody.reasoning = {
          ...(reasoning && typeof reasoning === "object" && !Array.isArray(reasoning) ? reasoning : {}),
          effort: suffixThinking.reasoning_effort,
        };
        delete translatedBody.reasoning_effort;
      }
    }
    // Normalize newer Cowork/CC beta shapes (adaptive thinking, mid-conversation system) the API rejects
    if (clientTool === "claude") normalizeClaudePassthrough(translatedBody, translatedBody.model);
  } else {
    translatedBody = translateRequest(sourceFormat, targetFormat, upstreamModel, body, stream, credentials, provider, reqLogger, stripList, connectionId, clientTool);
    if (!translatedBody) {
      trackPendingRequest(model, provider, connectionId, false, true);
      return createErrorResult(HTTP_STATUS.BAD_REQUEST, `Failed to translate request for ${sourceFormat} → ${targetFormat}`);
    }
    toolNameMap = translatedBody._toolNameMap;
    delete translatedBody._toolNameMap;
    customToolNames = translatedBody._customToolNames;
    delete translatedBody._customToolNames;
    translatedBody.model = stripThinkingSuffix(upstreamModel);
    stripContinuityFields(translatedBody);
  }
  // Spec 040 FR-011: internal role routing is explicit per phase, never a serialized top-level body field.
  if (translatedBody && typeof translatedBody === "object" && Object.prototype.hasOwnProperty.call(translatedBody, "role")) {
    delete translatedBody.role;
  }

  // Tool normalization: MCP-equivalent built-in dedup (Claude clients) + same-name
  // dedup for DeepSeek models (upstream rejects duplicate tool names on all endpoints).
  if (Array.isArray(translatedBody.tools)) {
    const { tools: deduped, stripped } = dedupeTools(translatedBody.tools, { clientTool, model });
    if (stripped.length > 0) {
      translatedBody.tools = deduped;
      log?.debug?.("TOOLDEDUP", `stripped ${stripped.length}: ${stripped.slice(0, 3).join(", ")}${stripped.length > 3 ? "..." : ""}`);
    }
  }

  // Token savers: applied at the final body just before dispatch
  // Covers both passthrough (source shape) and translated (target shape) flows
  const finalFormat = passthrough ? sourceFormat : targetFormat;

  // Request line: one correlated summary (fmt + thinking + counts + account)
  if (log?.line) {
    const clientModel = clientRawRequest?.body?.model || `${provider}/${model}`;
    const msgN = translatedBody.messages?.length || translatedBody.input?.length || translatedBody.contents?.length || body.messages?.length || body.input?.length || 0;
    const toolN = translatedBody.tools?.length || body.tools?.length || 0;
    const fmtStr = passthrough ? `FMT: ${sourceFormat} (passthrough)` : `FMT: ${sourceFormat}→${targetFormat}`;
    const showThinking = provider !== "grok-cli" || supportsGrokCliReasoningEffort(model);
    const think = showThinking ? log.fmtThink?.(extractThinking(translatedBody)) : null;
    const acc = credentials?.connectionName || credentials?.connectionId?.slice(0, 8) || "-";
    const parts = [
      `POST ${clientModel} → ${provider}/${model}`,
      fmtStr,
      stream ? "STREAM" : "JSON",
      `${msgN} MSG`,
    ];
    if (toolN) parts.push(`${toolN} TOOL`);
    if (think) parts.push(`THINK:${think}`);
    parts.push(`ACC:${acc}`);
    log.line(reqTag, "▶", parts.join(" · "));
  }

  // TTS models don't support tool messages/function calling
  if (getModelType(alias, model) === "tts" && translatedBody.messages) {
    translatedBody.messages = translatedBody.messages.filter(msg => msg.role !== "tool");
    delete translatedBody.tools;
  }

  // Claude tool schema requires `type` to be explicitly set; strict gateways (e.g., MiniMax)
  // reject legacy payloads that omit it with HTTP 400. Default to "custom" when missing.
  // Provider-scoped via quirks (shouldDefaultClaudeToolType): only gateways that declare
  // requireClaudeToolType get the explicit type. Applying it unconditionally breaks
  // Claude-format endpoints that only accept the legacy typeless tool shape — DeepSeek's
  // Anthropic-compatible endpoint 400s with "unknown variant `custom`" (#3905).
  if (shouldDefaultClaudeToolType(provider, finalFormat, translatedBody.tools, PROVIDERS)) {
    translatedBody.tools = defaultClaudeToolType(translatedBody.tools);
  }

  // RTK: compress tool_result content. Skipped when already done pre-translate.
  const rtkStats = preTranslateRtk || compressMessages(translatedBody, tokenSaverEnabled && rtkEnabled);

  // Headroom: optional external proxy compression; fail open if proxy is absent.
  const headroomDiagnostics = {};
  const headroomStats = await compressWithHeadroom(translatedBody, { enabled: tokenSaverEnabled && headroomEnabled && lossySaverAllowed, url: headroomUrl, model: upstreamModel, format: finalFormat, compressUserMessages: headroomCompressUserMessages, timeoutMs: headroomTimeoutMs, diagnostics: headroomDiagnostics });
  const headroomLine = formatHeadroomLog(headroomStats);
  const headroomSizeLine = formatHeadroomSizeLog(headroomDiagnostics);
  if (headroomLine) {
    log?.info?.("HEADROOM", `${headroomLine}${headroomSizeLine ? ` | ${headroomSizeLine}` : ""}`);
    if (isHeadroomPhantomSavings(headroomStats, headroomDiagnostics)) {
      log?.warn?.("HEADROOM", `reported token delta, but messages and outbound JSON shrank <5% | ${formatHeadroomSizeLog(headroomDiagnostics)}`);
    }
  } else if (tokenSaverEnabled && headroomEnabled && lossySaverAllowed) log?.warn?.("HEADROOM", `skipped: ${headroomDiagnostics.reason || "compression unavailable"}${headroomDiagnostics.endpoint ? ` (${headroomDiagnostics.endpoint})` : ""}`);

  // Token-saver flags accumulator for the single "⚙" log line below.
  const xf = [];

  if (rtkStats?.hits?.length) xf.push(`RTK:${rtkStats.hits.length}`);

  // Caveman: inject terse-style system prompt (session-locked so Jev level shifts
  // never flip Caveman on/off mid-session and bust KV prompt cache)
  const applyCaveman = tokenSaverEnabled && resolveSessionCaveman(sessionSeed, {
    enabled: cavemanEnabled,
    level: cavemanLevel,
    lossySaverAllowed,
  });
  if (applyCaveman) {
    injectCaveman(translatedBody, finalFormat, cavemanLevel);
    xf.push(`CAVEMAN:${cavemanLevel}`);
  }

  // Ponytail: inject lazy-senior-dev system prompt
  if (tokenSaverEnabled && ponytailEnabled && ponytailLevel) {
    injectPonytail(translatedBody, finalFormat, ponytailLevel);
    xf.push(`PONYTAIL:${ponytailLevel}`);
  }

  // Custom prompt: user-authored instruction, independent of the savers above
  if (customPromptEnabled && injectCustomPrompt(translatedBody, finalFormat, customPrompt)) {
    xf.push(`CUSTOMPROMPT:${customPrompt.trim().length}c`);
  }

  // PXPIPE: image bulky context (Claude-format bodies only), last saver before dispatch
  let pxpipeSummary = null;
  if (pxpipeEnabled) {
    const pxpipeResult = await compressWithPxpipe(translatedBody, {
      enabled: true, format: finalFormat, model: upstreamModel,
      minChars: pxpipeMinChars, timeoutMs: pxpipeTimeoutMs, transform: pxpipeTransform,
    });
    pxpipeSummary = pxpipeResult.summary;
    if (pxpipeResult.body) translatedBody = pxpipeResult.body;
    if (pxpipeSummary?.applied) xf.push(`PXPIPE:${pxpipeSummary.imageCount}img`);
    try { onPxpipeEvent?.({ provider, model, ...pxpipeSummary }); } catch { /* stats must not break requests */ }
  }

  // Context budget: fold old tool results when the prompt exceeds the token ceiling.
  // Keeps tool_call/tool_result pairing and recent turns intact; never splits requests.
  let contextBudgetResult = null;
  if (contextBudgetEnabled !== false) {
    contextBudgetResult = applyContextBudget(translatedBody, {
      sessionId: sessionSeed,
      budgetTokens: contextBudgetTokens,
      keepToolResults: contextBudgetKeepToolResults,
      foldCapChars: contextBudgetFoldCap,
      foldHistory: contextBudgetFoldHistory !== false,
      historyCapChars: contextBudgetHistoryCap,
      keepHistory: contextBudgetKeepHistory,
    });
    if (contextBudgetResult.applied) {
      xf.push(`CONTEXTBUDGET:${contextBudgetResult.folded}`);
      const detail = contextBudgetResult.foldedHistory
        ? `folded ${contextBudgetResult.foldedToolResults} tool + ${contextBudgetResult.foldedHistory} turns`
        : `folded ${contextBudgetResult.foldedToolResults} tool`;
      if (log?.line) log.line(reqTag, "⚙", `context ${Math.round(contextBudgetResult.before/1000)}k→${Math.round(contextBudgetResult.after/1000)}k tokens (${detail})`);
    }
  }

  if (xf.length && log?.line) log.line(reqTag, "⚙", xf.join(" · "));
  // Re-evaluate xf-based tokenSavers below includes context budget flag already in xf.
  let tokenSavers = null;
  if (xf.length || headroomStats) {
    const headroomSummary = headroomStats
      ? { before: headroomStats.tokens_before || 0, after: headroomStats.tokens_after || 0, saved: headroomStats.tokens_saved || 0 }
      : null;
    tokenSavers = {
      flags: xf,
      rtkHits: rtkStats?.hits?.length || 0,
      headroom: headroomSummary,
      jev: {
        level: smartSignal?.level ?? null,
        source: smartSignal?.source || "none",
        lossySaverAllowed: lossySaverAllowed ? "allowed" : "blocked",
        lossySaverApplied: Boolean(headroomStats) || xf.some((f) => f.startsWith("CAVEMAN:")),
      },
    };
  }

  // Hourly token-saver counters (Jev level + flags). Fire-and-forget.
  if (smartSignal?.level != null || tokenSavers || xf.length) {
    const flags = tokenSavers?.flags || xf;
    const hasLossy = headroomEnabled || cavemanEnabled;
    const lossyApplied = Boolean(headroomStats) || flags.some((f) => f.startsWith("CAVEMAN:"));
    bumpTokenSaverHourly({
      level: smartSignal?.level != null ? `L${smartSignal.level}` : "",
      lossyApplied: lossyApplied ? 1 : 0,
      lossyBlocked: hasLossy && !lossyApplied && !lossySaverAllowed ? 1 : 0,
      lossyOff: !hasLossy ? 1 : 0,
      rtkHits: rtkStats?.hits?.length || 0,
      headroomSaved: headroomStats?.tokens_saved || 0,
      caveman: flags.some((f) => f.startsWith("CAVEMAN:")) ? 1 : 0,
      pxpipe: flags.some((f) => f.startsWith("PXPIPE:")) ? 1 : 0,
      custom: flags.some((f) => f.startsWith("CUSTOMPROMPT:")) ? 1 : 0,
      ponytail: flags.some((f) => f.startsWith("PONYTAIL:")) ? 1 : 0,
    });
  }

  // Per-instruction attribution: which named prompt instructions reached a real request.
  if (customPromptEnabled && Array.isArray(promptInstructionIds) && promptInstructionIds.length) {
    bumpPromptInstructions(promptInstructionIds);
  }

  // Pin cache breakpoints to the final body — every saver above can reshape
  // system/tools/messages, and a stale anchor costs a full prefix rewrite.
  // One policy call for every provider: the capability record (registry `cache`
  // block) decides between anchoring, passthrough and stripping. Precedence is
  // per-provider override > global autoPromptCache > default.
  const promptCachePolicy = resolvePromptCachePolicy({ provider });
  applyPromptCachePolicy(translatedBody, {
    provider,
    model: upstreamModel || model,
    format: finalFormat,
    sessionSeed,
    policy: promptCachePolicy,
    onDiagnostic: (event) => {
      try { appendRequestLog({ ...event, status: "CACHE_DIAG" }).catch(() => {}); } catch {}
    },
  });

  const executor = getExecutor(provider);
  trackPendingRequest(model, provider, connectionId, true);
  beginModelAgentRequest({ model, provider });
  appendRequestLog({ model, provider, connectionId, status: "PENDING" }).catch(() => { });

  const msgCount = translatedBody.messages?.length || translatedBody.input?.length || translatedBody.contents?.length || translatedBody.request?.contents?.length || 0;
  log?.debug?.("REQUEST", `${provider.toUpperCase()} | ${model} | ${msgCount} msgs`);

  // Response cache (opt-in, fail-open): identical non-tool requests return stored JSON or SSE replay.
  const cacheEndpoint = clientRawRequest?.endpoint || "";
  const effectiveCachePolicy = resolveEffectiveCachePolicy({ provider, model, endpoint: cacheEndpoint });
  const activeCacheScope = effectiveCachePolicy.cacheScope;
  const cacheBody = (activeCacheScope === "cross-provider" || activeCacheScope === "global")
    ? body
    : (translatedBody || body);
  const cacheBypass = shouldBypassResponseCache({
    clientRequestedStreaming,
    body: cacheBody,
    headers: clientRawRequest?.headers,
    provider,
    model,
    endpoint: cacheEndpoint,
    skipCache: Boolean(body?.[SKIP_RESPONSE_CACHE]),
  });
  if (cacheBypass.bypass) {
    noteCacheBypass(cacheBypass.reason);
    if (cacheBypass.reason !== "disabled") {
      log?.debug?.("RESPONSE_CACHE", `bypass reason=${cacheBypass.reason} provider=${provider} model=${model}`);
    }
  }
  const comboThinkingMeta = body?.[COMBO_THINKING_META];
  const effectiveComboThinking = comboThinkingMeta ? comboThinkingMeta.thinking : comboThinking;
  const cacheKey = cacheBypass.bypass ? null : buildResponseCacheKey({ provider, model, sourceFormat, credentials, body: cacheBody, endpoint: cacheEndpoint, sessionId: resolveCacheSessionId({ headers: clientRawRequest?.headers, body, scope: provider }), comboThinking: effectiveComboThinking });
  const cacheTenantId = resolveCacheIdentity(credentials) || "anon";
  const cachePromptText = effectiveCachePolicy.semanticEnabled ? extractPromptText(cacheBody) : "";
  const cacheSystemHash = effectiveCachePolicy.semanticEnabled ? extractSystemHash(cacheBody) : "";
  const cacheBypassReason = cacheBypass.bypass
    ? cacheBypass.reason
    : (!cacheKey ? noteCacheBypass("no_identity") : null);
  if (cacheKey) {
    const cached = await getCachedResponseAsync(cacheKey, {
      provider,
      model,
      endpoint: cacheEndpoint,
      sourceFormat,
      tenantId: cacheTenantId,
      body: cacheBody,
      systemHash: cacheSystemHash,
    });
    if (cached) {
      try {
        const hitResponse = clientRequestedStreaming
          ? buildCachedStreamResponse(cached, sourceFormat, model)
          : buildCachedJsonResponse(cached, model);
        log?.info?.("RESPONSE_CACHE", `hit layer=${cached.layer || "l1"} stream=${Boolean(clientRequestedStreaming)} provider=${provider} model=${model}`);
        if (log?.line) log.line(reqTag, "♻️", `CACHE HIT (${(cached.layer || "l1").toUpperCase()}) · ${provider}/${model}`);
        trackPendingRequest(model, provider, connectionId, false);
        appendRequestLog({ model, provider, connectionId, status: "200 CACHE_HIT" }).catch(() => { });
        saveRequestDetail(buildRequestDetail({
          provider, model, connectionId,
          latency: { ttft: 0, total: Date.now() - requestStartTime },
          // The replayed response already carries the original usage: record it
          // instead of {0,0} so request details don't lose the cache split.
          tokens: cached.usage || { prompt_tokens: 0, completion_tokens: 0 },
          request: extractRequestConfig(body, stream),
          providerRequest: translatedBody || null,
          response: {
            success: true,
            thinking: null,
            usage: cached.usage || null,
            cached: true,
            layer: cached.layer || "l1",
            ...(cached.layer === "semantic" ? { semanticScore: cached.semanticScore ?? null, matchedCacheKey: cached.key || null } : {}),
          },
          pxpipe: pxpipeSummary,
          tokenSavers,
          sessionId: sessionSeed,
          status: "cached"
        })).catch(() => { });
        finishAgentRequest({ status: "completed" });
        return { success: true, response: hitResponse };
      } catch { /* fail-open to upstream on replay error */ }
    }
  }

  const runUpstream = async () => {
    const streamController = createStreamController({
      onDisconnect: (reason) => {
        trackPendingRequest(model, provider, connectionId, false);
        if (onDisconnect) onDisconnect(reason);
      },
      onError: () => trackPendingRequest(model, provider, connectionId, false),
      log, provider, model, reqTag
    });

    const proxyOptions = {
      connectionProxyEnabled: credentials?.providerSpecificData?.connectionProxyEnabled === true,
      connectionProxyUrl: credentials?.providerSpecificData?.connectionProxyUrl || "",
      connectionNoProxy: credentials?.providerSpecificData?.connectionNoProxy || "",
      vercelRelayUrl: credentials?.providerSpecificData?.vercelRelayUrl || "",
      // Strict pools must never silently fall back to a direct connection —
      // honored on the Cursor AgentService h2 path and in proxyFetch (#4333).
      proxyPoolId: credentials?.providerSpecificData?.connectionProxyPoolId || null,
      strictProxy: credentials?.providerSpecificData?.strictProxy === true,
    };

    if (proxyOptions.vercelRelayUrl) {
      const connectionName = credentials?.connectionName || credentials?.connectionId || "unknown";
      const poolId = credentials?.providerSpecificData?.connectionProxyPoolId || "none";
      log?.info?.("PROXY", `${provider.toUpperCase()} | ${model} | conn=${connectionName} | pool=${poolId} | vercel-relay=${proxyOptions.vercelRelayUrl}`);
    } else if (proxyOptions.connectionProxyEnabled && proxyOptions.connectionProxyUrl) {
      let maskedProxyUrl = proxyOptions.connectionProxyUrl;
      try {
        const parsed = new URL(proxyOptions.connectionProxyUrl);
        const host = parsed.hostname || "";
        const port = parsed.port ? `:${parsed.port}` : "";
        const protocol = parsed.protocol || "http:";
        maskedProxyUrl = `${protocol}//${host}${port}`;
      } catch {
        // Keep raw if URL parsing fails
      }

      const poolId = credentials?.providerSpecificData?.connectionProxyPoolId || "none";
      const connectionName = credentials?.connectionName || credentials?.connectionId || "unknown";
      log?.info?.("PROXY", `${provider.toUpperCase()} | ${model} | conn=${connectionName} | pool=${poolId} | url=${maskedProxyUrl}`);
    }

    if (proxyOptions.connectionProxyEnabled && proxyOptions.connectionNoProxy) {
      const connectionName = credentials?.connectionName || credentials?.connectionId || "unknown";
      log?.debug?.("PROXY", `${provider.toUpperCase()} | ${model} | conn=${connectionName} | no_proxy=${proxyOptions.connectionNoProxy}`);
    }

    // Execute request
    let providerResponse, providerUrl, providerHeaders, finalBody;
    // Most executors return their registry format. Cursor AgentService is an
    // exception: it is decoded by the executor into OpenAI-compatible output.
    let providerResponseFormat = targetFormat;
    try {
      const result = await executor.execute({
        model,
        body: translatedBody,
        stream,
        credentials,
        providerSessionId: sessionSeed,
        clientTool,
        signal: streamController.signal,
        log,
        proxyOptions,
        providerOverrides,
      });
      providerResponse = result.response;
      providerUrl = result.url;
      providerHeaders = result.headers;
      finalBody = result.transformedBody;
      providerResponseFormat = result.responseFormat || targetFormat;
      // Rate-limit headers ride on normal traffic (specs/008 FR-020). Recorded here,
      // fire-and-forget: never awaited, never allowed to touch the response (FR-024).
      try {
        recordRateLimitHeaders(connectionId, providerResponse?.headers);
      } catch { /* fail-open */ }
      const renamedToolNames = takeRenamedToolNames(translatedBody);
      if (renamedToolNames?.size) {
        toolNameMap = new Map([...(toolNameMap || []), ...renamedToolNames]);
      }
      reqLogger.logTargetRequest(providerUrl, providerHeaders, finalBody);
    } catch (error) {
      trackPendingRequest(model, provider, connectionId, false, true);
      finishAgentRequest({ status: error.name === "AbortError" ? "interrupted" : "failed", error: error.message || String(error) });
      appendRequestLog({ model, provider, connectionId, status: `FAILED ${error.name === "AbortError" ? 499 : HTTP_STATUS.BAD_GATEWAY}` }).catch(() => { });
      saveRequestDetail(buildRequestDetail({
        provider, model, connectionId,
        latency: { ttft: 0, total: Date.now() - requestStartTime },
        tokens: { prompt_tokens: 0, completion_tokens: 0 },
        request: extractRequestConfig(body, stream),
        providerRequest: translatedBody || null,
        response: { error: error.message || String(error), status: error.name === "AbortError" ? 499 : 502, thinking: null },
        pxpipe: pxpipeSummary,
        tokenSavers,
        sessionId: sessionSeed,
        status: "error"
      })).catch(() => { });

      if (error.name === "AbortError") {
        streamController.handleError(error);
        return createErrorResult(499, "Request aborted");
      }
      const errMsg = formatProviderError(error, provider, model, HTTP_STATUS.BAD_GATEWAY);
      if (log?.errorLine) {
        log.errorLine(reqTag, "✗", `ERROR 502 · ${provider}/${model} · ${Date.now() - requestStartTime}ms\n    ${errMsg}${error.stack ? `\n    ${error.stack}` : ""}`);
      }
      return { ...createErrorResult(HTTP_STATUS.BAD_GATEWAY, errMsg), networkError: isNetworkError(error) };
    }

    // Handle 401/403 - try token refresh (skip for noAuth providers)
    if (!executor.noAuth && (providerResponse.status === HTTP_STATUS.UNAUTHORIZED || providerResponse.status === HTTP_STATUS.FORBIDDEN)) {
      try {
        const newCredentials = await refreshWithRetry(async () => {
          const result = await executor.refreshCredentials(credentials, log);
          if (result?.refreshToken && result.refreshToken !== credentials.refreshToken) {
            if (result.accessToken) credentials.accessToken = result.accessToken;
            credentials.refreshToken = result.refreshToken;
          }
          return result;
        }, 3, log);
        if (newCredentials?.accessToken || newCredentials?.copilotToken) {
          if (log?.line) log.line(reqTag, "🔑", `TOKEN REFRESHED · ${provider}/${model}`);
          Object.assign(credentials, newCredentials);
          if (onCredentialsRefreshed) {
            try { await onCredentialsRefreshed(newCredentials); } catch (e) { log?.warn?.("TOKEN", `onCredentialsRefreshed failed: ${e.message}`); }
          }
          try {
            const retryResult = await executor.execute({
              model,
              body: translatedBody,
              stream,
              credentials,
              providerSessionId: sessionSeed,
              clientTool,
              signal: streamController.signal,
              log,
              proxyOptions,
              providerOverrides,
            });
            if (retryResult.response.ok) {
              providerResponse = retryResult.response;
              providerUrl = retryResult.url;
              providerResponseFormat = retryResult.responseFormat || targetFormat;
            }
          } catch { log?.warn?.("TOKEN", `${provider.toUpperCase()} | retry after refresh failed`); }
        } else {
          log?.warn?.("TOKEN", `${provider.toUpperCase()} | refresh failed`);
        }
      } catch (e) {
        log?.warn?.("TOKEN", `${provider.toUpperCase()} | refresh threw: ${e.message}`);
      }
    }

    // Provider returned error
    if (!providerResponse.ok) {
      const { statusCode, message, resetsAtMs } = await parseUpstreamError(providerResponse, executor);
      trackPendingRequest(model, provider, connectionId, false, true);
      finishAgentRequest({ status: "failed", error: message || `HTTP ${statusCode}` });
      appendRequestLog({ model, provider, connectionId, status: `FAILED ${statusCode}` }).catch(() => { });
      saveRequestDetail(buildRequestDetail({
        provider, model, connectionId,
        latency: { ttft: 0, total: Date.now() - requestStartTime },
        tokens: { prompt_tokens: 0, completion_tokens: 0 },
        request: extractRequestConfig(body, stream),
        providerRequest: finalBody || translatedBody || null,
        response: { error: message, status: statusCode, thinking: null },
        pxpipe: pxpipeSummary,
        tokenSavers,
        sessionId: sessionSeed,
        status: "error"
      })).catch(() => { });

      const errMsg = formatProviderError(new Error(message), provider, model, statusCode);
      if (log?.errorLine) {
        const urlStr = providerUrl ? `\n    URL: ${providerUrl}` : "";
        log.errorLine(reqTag, "✗", `ERROR ${statusCode} · ${provider}/${model} · ${Date.now() - requestStartTime}ms${urlStr}\n    ${errMsg}`);
      }
      reqLogger.logError(new Error(message), finalBody || translatedBody);
      return createErrorResult(statusCode, errMsg, resetsAtMs, upstreamResponseHeaders(providerResponse.headers));
    }

    const sharedCtx = { provider, model, sourceFormat, body, stream, translatedBody, finalBody, requestStartTime, connectionId, apiKey, clientRawRequest, onRequestSuccess, pxpipe: pxpipeSummary, tokenSavers, sessionId: sessionSeed, reqTag, log, responseCacheKey: cacheKey, responseCacheBypassReason: cacheBypassReason, tenantId: cacheTenantId, cacheEndpoint, cachePromptText, cacheSystemHash };
    const appendLog = (extra) => appendRequestLog({ model, provider, connectionId, ...extra }).catch(() => { });
    const trackDone = () => trackPendingRequest(model, provider, connectionId, false);

    if (!clientRequestedStreaming && (providerRequiresStreaming || providerResponseFormat === FORMATS.OPENAI_RESPONSES)) {
      const result = await handleForcedSSEToJson({ ...sharedCtx, providerResponse, sourceFormat, targetFormat: providerResponseFormat, customToolNames, toolNameMap, trackDone, appendLog });
      if (result) { streamController.handleComplete(); return result; }
    }

    if (!stream) {
      const result = await handleNonStreamingResponse({ ...sharedCtx, providerResponse, sourceFormat, targetFormat: providerResponseFormat, reqLogger, toolNameMap, customToolNames, trackDone, appendLog });
      streamController.handleComplete();
      return result;
    }

    const { onStreamComplete, streamDetailId } = buildOnStreamComplete({ ...sharedCtx });
    return handleStreamingResponse({ ...sharedCtx, providerResponse, sourceFormat, targetFormat: providerResponseFormat, userAgent, reqLogger, toolNameMap, customToolNames, streamController, onStreamComplete, streamDetailId, credentials });
  };

  const cachePolicy = getResponseCachePolicy();
  if (!clientRequestedStreaming && cacheKey && cachePolicy.singleflightEnabled) {
    const sf = await runWithSingleflight(cacheKey, async () => {
      const outcome = await runUpstream();
      if (!outcome?.success || !outcome?.response) return { ok: false, outcome };
      try {
        const cloned = outcome.response.clone();
        const parsedBody = await cloned.json();
        const canonical = canonicalizeUsage(parsedBody?.usage);
        let savedCost = 0;
        try {
          const pricing = getPricingForModel(provider, model);
          if (canonical && pricing) savedCost = calculateCostFromTokens(canonical, pricing);
        } catch {}
        return {
          ok: true,
          outcome,
          body: parsedBody,
          status: outcome.response.status || 200,
          usage: canonical || parsedBody?.usage || null,
          savedCost,
          createdAt: Date.now(),
        };
      } catch {
        return { ok: false, outcome };
      }
    });
    if (sf.shared && sf.result?.ok) {
      trackPendingRequest(model, provider, connectionId, false);
      appendRequestLog({ model, provider, connectionId, status: "200 CACHE_HIT" }).catch(() => { });
      finishAgentRequest({ status: "completed" });
      return {
        success: true,
        response: buildCachedJsonResponse({
          body: sf.result.body,
          status: sf.result.status,
          createdAt: sf.result.createdAt,
          layer: "l1",
        }),
      };
    }
    if (sf.result?.outcome) {
      if (sf.shared) {
        trackPendingRequest(model, provider, connectionId, false, !sf.result.outcome.success);
        finishAgentRequest({
          status: sf.result.outcome.success ? "completed" : "failed",
          error: sf.result.outcome.error || "",
        });
      }
      return sf.result.outcome;
    }
  }

  if (clientRequestedStreaming && cacheKey && cachePolicy.singleflightEnabled && cachePolicy.streamEnabled) {
    const sfStream = await runStreamingWithSingleflight(cacheKey, runUpstream);
    if (sfStream.shared && sfStream.outcome) {
      trackPendingRequest(model, provider, connectionId, false);
      appendRequestLog({ model, provider, connectionId, status: "200 CACHE_HIT" }).catch(() => { });
      finishAgentRequest({ status: "completed" });
      return sfStream.outcome;
    }
    if (sfStream.outcome) {
      if (sfStream.shared) {
        trackPendingRequest(model, provider, connectionId, false, !sfStream.outcome.success);
        finishAgentRequest({
          status: sfStream.outcome.success ? "completed" : "failed",
          error: sfStream.outcome.error || "",
        });
      }
      return sfStream.outcome;
    }
  }

  return runUpstream();
}

export function isTokenExpiringSoon(expiresAt, bufferMs = 5 * 60 * 1000) {
  if (!expiresAt) return false;
  return new Date(expiresAt).getTime() - Date.now() < bufferMs;
}
