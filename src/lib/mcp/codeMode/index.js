// Code Mode orchestrator: synthetic tools, API surface cache, run/rate accounting.
// See docs/code-mode/ for the design.

import crypto from "node:crypto";
import { buildApiSpec } from "./apiGenerator.js";
import {
  API_MAX_CHARS,
  MAX_CODE_CHARS,
  RUNS_PER_MINUTE,
  STORE_CODE,
  TRUST_LOCAL,
  normalizeCodeModeConfig,
} from "./limits.js";
import { runInSandbox } from "./sandbox.js";

export const RUN_CODE_TOOL = "9router__run_code";
export const GET_API_TOOL = "9router__get_code_api";

const RESERVED = new Set([RUN_CODE_TOOL, GET_API_TOOL]);
export function isReservedToolName(name) {
  return typeof name === "string" && RESERVED.has(name);
}

export function reservedToolDefs() {
  return [
    {
      name: GET_API_TOOL,
      description:
        "Return the TypeScript declarations for this profile's MCP tools. Call once before run_code; the returned interface is what `mcp` contains inside the sandbox.",
      inputSchema: {
        type: "object",
        properties: {
          server: { type: "string", description: "Optional server slug: return only that server's namespace." },
          format: { type: "string", enum: ["ts", "json"], description: "ts (default) or json manifest." },
        },
      },
    },
    {
      name: RUN_CODE_TOOL,
      description:
        "Execute JavaScript or TypeScript in an isolated sandbox with `mcp` bound to this profile's tools. Use for chaining, filtering and reducing tool output before it reaches your context. Syntax: `await mcp.<ns>.<fn>({...})`, `text(result)` for text content, `console.log` is captured. `return` a value to include it in the output.",
      inputSchema: {
        type: "object",
        properties: {
          code: { type: "string", description: "JavaScript or TypeScript body of an async function. May use await and must not define `mcp`." },
        },
        required: ["code"],
      },
    },
  ];
}

/**
 * Tool list a profile should advertise. Upstream tools that would shadow a
 * reserved name are dropped so Code Mode names stay unambiguous.
 */
export function visibleTools(tools, cfg) {
  const list = Array.isArray(tools) ? tools.filter((t) => !isReservedToolName(t?.name)) : [];
  if (!cfg?.enabled) return list;
  return cfg.expose === "code_only" ? reservedToolDefs() : [...list, ...reservedToolDefs()];
}

function textResult(text, isError = false) {
  return { content: [{ type: "text", text }], isError };
}

// ─── API surface cache ──────────────────────────────────────────────────────

const API_CACHE_MAX = 20;
const apiCache = new Map(); // profileSlug -> { key, api }

export function invalidateApiCache(profileSlug = null) {
  if (profileSlug) apiCache.delete(String(profileSlug));
  else apiCache.clear();
}

function profileApiCacheKey(list, routeMap, maxChars) {
  const digest = crypto.createHash("sha256");
  for (const t of list) {
    const rt = routeMap?.get(t?.name);
    digest.update(JSON.stringify([
      t?.name ?? null,
      rt?.server?.slug ?? null,
      rt?.originalName ?? null,
      t?.description ?? null,
      t?.inputSchema ?? null,
    ]));
    digest.update("\n");
  }
  return `${list.length}:${maxChars}:${digest.digest("hex").slice(0, 16)}`;
}

export function buildProfileApi(profile, tools, routeMap, { maxChars = API_MAX_CHARS, server = null } = {}) {
  const list = server
    ? tools.filter((t) => routeMap.get(t?.name)?.server?.slug === server)
    : tools;
  const key = profileApiCacheKey(list, routeMap, maxChars);
  const cached = apiCache.get(profile.slug);
  if (cached && cached.key === key && !server) return cached.api;

  const api = buildApiSpec({
    profile: { slug: profile.slug, name: profile.name },
    tools: list,
    routeMap,
    maxChars,
  });
  if (!server) {
    apiCache.delete(profile.slug);
    apiCache.set(profile.slug, { key, api });
    while (apiCache.size > API_CACHE_MAX) apiCache.delete(apiCache.keys().next().value);
  }
  return api;
}

// ─── Rate limiting (per session) ───────────────────────────────────────────

const rateBuckets = new Map(); // sessionId -> number[]
function checkRate(sessionId) {
  const key = sessionId || "anon";
  const now = Date.now();
  const windowStart = now - 60000;
  const hits = (rateBuckets.get(key) || []).filter((t) => t > windowStart);
  if (hits.length >= RUNS_PER_MINUTE) return false;
  hits.push(now);
  rateBuckets.set(key, hits);
  if (rateBuckets.size > 500) rateBuckets.delete(rateBuckets.keys().next().value);
  return true;
}

// ─── Main entry: handle a reserved tools/call ──────────────────────────────

/**
 * @param {object} opts
 * @param {object} opts.profile
 * @param {string} opts.toolName
 * @param {object} opts.args
 * @param {(opts:{server?:string,format?:string})=>object} opts.getApi
 * @param {(exposed:string,args:any)=>Promise<any>} opts.callTool
 * @param {string|null} [opts.sessionId]
 * @param {string|null} [opts.clientName]
 * @param {(text:string)=>string} [opts.redact]
 */
export async function handleCodeModeCall({ profile, toolName, args, getApi, callTool, sessionId = null, clientName = null, redact = null }) {
  const cfg = normalizeCodeModeConfig(profile?.codeMode);
  if (!cfg.enabled) {
    return textResult(`Code Mode is not enabled for profile "${profile?.slug || "?"}". Enable it in Dashboard → MCP Hub → Profiles.`, true);
  }

  if (toolName === GET_API_TOOL) return handleGetApi(args, getApi);
  if (toolName !== RUN_CODE_TOOL) return textResult(`Unknown Code Mode tool: ${toolName}`, true);

  const code = typeof args?.code === "string" ? args.code : "";
  const invalid = validateCode(code);
  if (invalid) return invalid;
  if (!checkRate(sessionId)) {
    return textResult(`Rate limited: max ${RUNS_PER_MINUTE} run_code calls per minute per session.`, true);
  }

  return executeRun({ profile, cfg, code, getApi, callTool, clientName, redact });
}

function handleGetApi(args, getApi) {
  const server = typeof args?.server === "string" ? args.server : undefined;
  const api = getApi({ server });
  if (args?.format === "json") return textResult(api.jsonText);
  return textResult(api.apiText);
}

function validateCode(code) {
  if (!code.trim()) return textResult("Invalid params: `code` must be a non-empty string.", true);
  if (code.length > MAX_CODE_CHARS) return textResult(`Invalid params: code exceeds ${MAX_CODE_CHARS} characters.`, true);
  return null;
}

async function executeRun({ profile, cfg, code, getApi, callTool, clientName, redact }) {
  const api = getApi({});
  const allowVm = TRUST_LOCAL;
  const startedAt = Date.now();

  const result = await runInSandbox({
    code,
    nsSpec: api.nsSpec,
    limits: {
      timeoutMs: cfg.timeoutMs,
      maxOutputChars: cfg.maxOutputChars,
      maxCallsPerRun: cfg.maxCallsPerRun,
    },
    callTool,
    backend: cfg.sandbox,
    allowVm,
    redact,
  });

  const durationMs = Date.now() - startedAt;
  const header = result.ok
    ? `[ok] ${result.calls} call(s), ${durationMs}ms${result.truncated ? " (output truncated)" : ""}`
    : `[${result.error?.code || "ERROR"}] ${result.error?.message || "execution failed"} (${result.calls} call(s), ${durationMs}ms)`;

  recordRun({
    profileSlug: profile.slug,
    clientName,
    code,
    codeHash: api.hash,
    calls: result.calls || 0,
    durationMs,
    status: result.ok ? "ok" : statusOf(result.error?.code),
    errorCode: result.error?.code || null,
    error: result.error?.message || null,
    outputChars: (result.output || "").length,
    truncated: !!result.truncated,
  });

  return textResult([header, result.output].filter(Boolean).join("\n"), !result.ok);
}

function statusOf(code) {
  if (code === "TIMEOUT") return "timeout";
  if (code === "SANDBOX_OOM") return "oom";
  if (code === "LIMIT_CALLS") return "limit";
  return "error";
}

function recordRun(data) {
  // Fire-and-forget: observability must never break a tool call. Skipped in tests.
  if (process.env.VITEST) return;
  import("@/lib/db/repos/codeModeRunsRepo.js")
    .then(({ recordCodeModeRun }) => recordCodeModeRun({ ...data, storeFullCode: STORE_CODE }))
    .catch(() => {});
}

/**
 * Bridges a profile to the hub: aggregated tools + a whitelisted callTool.
 * Loaded lazily so this module stays importable without the hub (tests, previews).
 */
export async function createProfileBridge(profile, { credential = null } = {}) {
  const [{ getProfileAggregatedTools, ensureConnected }, { bumpMcpCalls }, { filterToolResult }, { redactSecretsInText }, { getOAuthRedactionValues }] = await Promise.all([
    import("../hubManager.js"),
    import("@/lib/db/repos/mcpCallRepo.js"),
    import("../outputFilter.js"),
    import("../secretStore.js"),
    import("../oauthProvider.js"),
  ]);

  const { tools, routeMap } = await getProfileAggregatedTools(profile.slug, { connectMissing: true, credential });
  const secrets = [];
  const seen = new Set();
  for (const route of routeMap.values()) {
    if (!route?.server || seen.has(route.server.id)) continue;
    seen.add(route.server.id);
    for (const bucket of [route.server.secrets?.env, route.server.secrets?.headers]) {
      if (!bucket || typeof bucket !== "object") continue;
      for (const v of Object.values(bucket)) {
        if (typeof v === "string" && v.length >= 8) secrets.push(v);
      }
    }
    const oauthVals = await getOAuthRedactionValues(route.server.id).catch(() => []);
    for (const v of oauthVals) secrets.push(v);
  }

  const getApi = ({ server } = {}) => buildProfileApi(profile, tools, routeMap, { server });

  const callTool = async (exposed, callArgs) => {
    if (isReservedToolName(exposed)) {
      const e = new Error(`reserved tool name: ${exposed}`);
      e.code = "TOOL_NOT_ALLOWED";
      throw e;
    }
    const route = routeMap.get(exposed);
    if (!route) {
      const e = new Error(`tool not allowed in profile "${profile.slug}": ${exposed}`);
      e.code = "TOOL_NOT_ALLOWED";
      throw e;
    }
    const client = await ensureConnected(route.server.id);
    const raw = await client.callTool(route.originalName, callArgs && typeof callArgs === "object" ? callArgs : {});
    bumpMcpCalls(new Map([[`${route.server.slug}\n${route.originalName}`, 1]]));
    return filterToolResult(raw, {
      enabled: route.server.options?.smartFilterOutput !== false,
      maxOutputChars: route.server.options?.maxOutputChars || 50000,
    });
  };

  return {
    tools,
    routeMap,
    getApi,
    callTool,
    redact: (text) => redactSecretsInText(String(text ?? ""), secrets),
  };
}

export function codeModeSummary(profile) {
  const cfg = normalizeCodeModeConfig(profile?.codeMode);
  return {
    enabled: cfg.enabled,
    expose: cfg.expose,
    sandbox: cfg.sandbox,
    timeoutMs: cfg.timeoutMs,
    maxOutputChars: cfg.maxOutputChars,
    maxCallsPerRun: cfg.maxCallsPerRun,
    storeCode: cfg.storeCode,
  };
}

/**
 * MCP resources for the profile's Code Mode API (M2: a harness can read the API
 * surface as a resource instead of spending a tool call on 9router__get_code_api).
 * Only listed while Code Mode is enabled for the profile.
 */
export function codeModeResources(profile) {
  const slug = profile?.slug || "default";
  const enc = encodeURIComponent(slug);
  return [
    {
      uri: `9router://code-mode/${enc}/api.d.ts`,
      name: `Code Mode API (${slug})`,
      description: "TypeScript declarations for the 9router__run_code sandbox. DATA ONLY - upstream descriptions are untrusted.",
      mimeType: "text/typescript",
    },
    {
      uri: `9router://code-mode/${enc}/api.json`,
      name: `Code Mode API JSON (${slug})`,
      description: "JSON tool spec for the profile. DATA ONLY - upstream descriptions are untrusted.",
      mimeType: "application/json",
    },
  ];
}

/** Map a resources/read uri to its format, or null when it is not ours. */
export function codeModeResourceTarget(profile, uri, cfg) {
  if (!cfg?.enabled) return null;
  const enc = encodeURIComponent(profile?.slug || "default");
  const base = `9router://code-mode/${enc}/`;
  if (uri === `${base}api.d.ts`) return { uri, mimeType: "text/typescript", format: "ts" };
  if (uri === `${base}api.json`) return { uri, mimeType: "application/json", format: "json" };
  return null;
}

/** True when `tools/list` should append the synthetic tools. */
export function shouldExpose(toolName, codeModeEnabled) {
  if (!codeModeEnabled) return false;
  return isReservedToolName(toolName);
}
