// Deterministic MCP Hub tool namespacing (`<slug>__<toolName>`), 64-char provider limit
// safe truncation with SHA-256 suffix, and per-server / per-profile allow/deny filtering.

import crypto from "node:crypto";

export const MAX_EXPOSED_TOOL_NAME_LEN = 64;

/**
 * Compute exposed tool name for a given server slug and upstream tool name.
 * Guaranteed <= 64 chars and deterministic across restarts.
 */
export function makeExposedToolName(serverSlug, toolName) {
  const prefix = `${serverSlug}__`;
  const raw = `${prefix}${toolName}`;
  if (raw.length <= MAX_EXPOSED_TOOL_NAME_LEN) return raw;

  const hash = crypto.createHash("sha256").update(raw).digest("hex").slice(0, 6);
  const suffix = `_${hash}`;
  const availableForTool = Math.max(MAX_EXPOSED_TOOL_NAME_LEN - prefix.length - suffix.length, 4);
  return `${prefix}${toolName.slice(0, availableForTool)}${suffix}`;
}

/**
 * Evaluate a single { mode: 'all' | 'allow' | 'deny', tools: string[] } filter.
 */
export function matchesToolFilter(filter, toolName) {
  if (!filter || typeof filter !== "object" || filter.mode === "all" || !filter.mode) {
    return true;
  }
  const set = new Set(Array.isArray(filter.tools) ? filter.tools : []);
  if (filter.mode === "allow") return set.has(toolName);
  if (filter.mode === "deny") return !set.has(toolName);
  return true;
}

/**
 * Resolve which servers are active in a profile and their effective tool filter.
 *
 * Rules:
 * - Server must be globally `enabled: true`.
 * - If profile is `isDefault` and has empty `serverRules`, ALL enabled servers are included.
 * - Otherwise, only servers explicitly listed in `profile.serverRules` with `enabled: true` are included.
 * - Tool must pass BOTH server.toolFilter AND rule.toolFilter (if rule specifies one).
 */
export function resolveProfileServers(profile, allServers) {
  // Exclude Direct OAuth servers from Hub proxy aggregation — they are synced straight to harnesses.
  const enabledServers = (allServers || []).filter((s) => s && s.enabled && !s.config?.directOAuth);
  const rules = Array.isArray(profile?.serverRules) ? profile.serverRules : [];

  if (profile?.isDefault && rules.length === 0) {
    return enabledServers.map((server) => ({
      server,
      profileToolFilter: null,
    }));
  }

  const byId = new Map(enabledServers.map((s) => [s.id, s]));
  const out = [];
  for (const rule of rules) {
    if (!rule?.enabled) continue;
    const server = byId.get(rule.serverId);
    if (!server) continue;
    out.push({
      server,
      profileToolFilter: rule.toolFilter || null,
    });
  }
  return out;
}

/**
 * Build the exposed MCP tools list + reverse lookup map for a profile.
 * @param {Array<{ server: object, profileToolFilter: object|null, tools: Array<object> }>} serverEntries
 * @returns {{ tools: Array<object>, routeMap: Map<string, { server: object, originalName: string }> }}
 */
export function aggregateProfileTools(serverEntries) {
  const tools = [];
  const routeMap = new Map();

  for (const entry of serverEntries) {
    const { server, profileToolFilter, tools: upstreamTools } = entry;
    if (!server || !Array.isArray(upstreamTools)) continue;

    for (const t of upstreamTools) {
      if (!t?.name) continue;
      if (!matchesToolFilter(server.toolFilter, t.name)) continue;
      if (profileToolFilter && !matchesToolFilter(profileToolFilter, t.name)) continue;

      let exposedName = makeExposedToolName(server.slug, t.name);
      // Handle rare hash collision defensively
      if (routeMap.has(exposedName)) {
        let n = 2;
        while (routeMap.has(`${exposedName.slice(0, 61)}_${n}`)) n++;
        exposedName = `${exposedName.slice(0, 61)}_${n}`;
      }

      routeMap.set(exposedName, { server, originalName: t.name });

      const desc = t.description ? `[${server.name}] ${t.description}` : `[${server.name}]`;
      tools.push({
        name: exposedName,
        description: desc,
        inputSchema: t.inputSchema || { type: "object", properties: {} },
        ...(t.annotations ? { annotations: t.annotations } : {}),
      });
    }
  }

  return { tools, routeMap };
}
