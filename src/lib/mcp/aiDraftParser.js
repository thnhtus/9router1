// Parse and sanitize LLM-generated MCP server drafts before showing them to the user.
// Never executes commands or writes to DB; strictly validates shape, slug, transport, URL, and secrets.

import { normalizeSlug } from "@/lib/db/repos/mcpServersRepo.js";

const VALID_TRANSPORTS = new Set(["stdio", "http", "sse"]);

const PLACEHOLDER_SECRET_RE = /^(<[^>]+>|\$\{[A-Z0-9_]+\}|YOUR_[A-Z0-9_]+|REPLACE_ME|INSERT_.*|sk-\.\.\.|ghp_\.\.\.|xxx+)$/i;

/**
 * Extract the first valid JSON object from an LLM reply (handles ```json fences and prose wrappers).
 */
export function extractJsonObject(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) {
    throw new Error("Model returned an empty response");
  }
  const trimmed = rawText.trim();

  // 1. Direct parse
  try {
    const direct = JSON.parse(trimmed);
    if (direct && typeof direct === "object") return direct;
  } catch { /* fall through */ }

  // 2. Fenced code block ```json ... ``` or ``` ... ```
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    try {
      const parsed = JSON.parse(fenceMatch[1].trim());
      if (parsed && typeof parsed === "object") return parsed;
    } catch { /* fall through */ }
  }

  // 3. Balanced brace slice from first '{' to last '}'
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(trimmed.slice(start, end + 1));
      if (parsed && typeof parsed === "object") return parsed;
    } catch { /* fall through */ }
  }

  throw new Error("Could not parse JSON configuration from model response");
}

function isLocalHostname(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h.endsWith(".local");
}

function isCloudMetadataHost(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  return h === "169.254.169.254" || h === "metadata.google.internal" || h.startsWith("169.254.");
}

function uniqueSlug(base, usedSlugs) {
  const clean = normalizeSlug(base) || "mcp-server";
  if (!usedSlugs.has(clean)) {
    usedSlugs.add(clean);
    return { slug: clean, renamed: false };
  }
  let n = 2;
  while (usedSlugs.has(`${clean.slice(0, 28)}-${n}`)) n++;
  const next = `${clean.slice(0, 28)}-${n}`;
  usedSlugs.add(next);
  return { slug: next, renamed: true };
}

function normalizeRequiredSecrets(rawList, transport, fallbackEnv, fallbackHeaders) {
  const bucketDefault = transport === "stdio" ? "env" : "headers";
  const seen = new Set();
  const out = [];

  const pushEntry = (bucket, key, value, hint) => {
    const k = String(key || "").trim();
    if (!k) return;
    const b = bucket === "env" || bucket === "headers" ? bucket : bucketDefault;
    const dedupeKey = `${b}:${k}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    const valStr = typeof value === "string" ? value.trim() : "";
    const isPlaceholder = !valStr || PLACEHOLDER_SECRET_RE.test(valStr);
    out.push({
      bucket: b,
      key: k,
      value: isPlaceholder ? "" : valStr,
      hint: String(hint || (isPlaceholder && valStr ? `Expected format: ${valStr}` : "")).trim(),
    });
  };

  if (Array.isArray(rawList)) {
    for (const item of rawList) {
      if (!item || typeof item !== "object") continue;
      pushEntry(item.bucket, item.key, item.value, item.hint || item.description);
    }
  }

  if (fallbackEnv && typeof fallbackEnv === "object" && !Array.isArray(fallbackEnv)) {
    for (const [k, v] of Object.entries(fallbackEnv)) {
      pushEntry("env", k, typeof v === "string" ? v : "", "");
    }
  }

  if (fallbackHeaders && typeof fallbackHeaders === "object" && !Array.isArray(fallbackHeaders)) {
    for (const [k, v] of Object.entries(fallbackHeaders)) {
      pushEntry("headers", k, typeof v === "string" ? v : "", "");
    }
  }

  return out;
}

/**
 * Sanitize parsed LLM output into validated MCP Hub server drafts.
 * @param {object} parsed Raw JSON object returned by LLM
 * @param {string[]} existingSlugs Slugs already present in mcpServers DB
 */
export function sanitizeAiMcpDrafts(parsed, existingSlugs = []) {
  const warnings = Array.isArray(parsed?.warnings)
    ? parsed.warnings.filter((w) => typeof w === "string" && w.trim()).map((w) => w.trim())
    : [];

  // Support either { servers: [...] } or standard { mcpServers: { name: def } } or a single server object
  let rawServers = [];
  if (Array.isArray(parsed?.servers)) {
    rawServers = parsed.servers;
  } else if (parsed?.mcpServers && typeof parsed.mcpServers === "object" && !Array.isArray(parsed.mcpServers)) {
    rawServers = Object.entries(parsed.mcpServers).map(([name, def]) => ({
      slug: normalizeSlug(name),
      name,
      ...(def && typeof def === "object" ? def : {}),
    }));
  } else if (parsed && typeof parsed === "object" && (parsed.command || parsed.url || parsed.config)) {
    rawServers = [parsed];
  }

  const usedSlugs = new Set((existingSlugs || []).map((s) => String(s).toLowerCase()));
  const servers = [];

  for (const item of rawServers) {
    if (!item || typeof item !== "object") continue;
    const rawConfig = item.config && typeof item.config === "object" ? item.config : item;
    const rawCommand = typeof rawConfig.command === "string" ? rawConfig.command.trim() : "";
    const rawUrl = typeof rawConfig.url === "string" ? rawConfig.url.trim() : "";

    let transport = String(item.transport || item.type || "").toLowerCase();
    if (!VALID_TRANSPORTS.has(transport)) {
      if (rawCommand) transport = "stdio";
      else if (rawUrl) transport = /\/sse(\b|\/|\?)/i.test(rawUrl) ? "sse" : "http";
      else {
        warnings.push(`Skipped "${item.name || item.slug || "unknown"}": missing command or url.`);
        continue;
      }
    }

    let config = {};
    if (transport === "stdio") {
      if (!rawCommand || rawCommand.includes("\0")) {
        warnings.push(`Skipped "${item.name || item.slug || "stdio"}": invalid command.`);
        continue;
      }
      const args = Array.isArray(rawConfig.args)
        ? rawConfig.args.map((a) => String(a)).filter((a) => !a.includes("\0"))
        : [];
      config = {
        command: rawCommand,
        args,
        ...(typeof rawConfig.cwd === "string" && rawConfig.cwd.trim() && !rawConfig.cwd.includes("\0")
          ? { cwd: rawConfig.cwd.trim() }
          : {}),
      };
    } else {
      let parsedUrl;
      try {
        parsedUrl = new URL(rawUrl);
      } catch {
        warnings.push(`Skipped "${item.name || item.slug || "remote"}": invalid URL "${rawUrl}".`);
        continue;
      }
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        warnings.push(`Skipped "${item.name || item.slug}": only http/https URLs are allowed.`);
        continue;
      }
      if (isCloudMetadataHost(parsedUrl.hostname)) {
        warnings.push(`Blocked "${item.name || item.slug}": cloud metadata URL is forbidden.`);
        continue;
      }
      config = {
        url: parsedUrl.toString(),
        allowLocalNetwork: Boolean(rawConfig.allowLocalNetwork) || isLocalHostname(parsedUrl.hostname),
        ...(item.requiresOAuth || rawConfig.directOAuth ? { directOAuth: true } : {}),
      };
    }

    const baseSlug = item.slug || item.name || (transport === "stdio" ? rawCommand : "remote-mcp");
    const { slug, renamed } = uniqueSlug(baseSlug, usedSlugs);
    if (renamed) {
      warnings.push(`Slug "${normalizeSlug(baseSlug)}" already exists; suggested "${slug}" instead.`);
    }

    const requiredSecrets = normalizeRequiredSecrets(
      item.requiredSecrets,
      transport,
      item.env || rawConfig.env || item.secrets?.env,
      item.headers || rawConfig.headers || item.secrets?.headers
    );

    const rawOpts = item.options && typeof item.options === "object" ? item.options : {};
    const idleTimeoutSec = Number.isFinite(Number(rawOpts.idleTimeoutSec))
      ? Math.min(Math.max(Number(rawOpts.idleTimeoutSec), 0), 86400)
      : (transport === "stdio" ? 600 : 0);

    servers.push({
      slug,
      name: String(item.name || slug).trim(),
      transport,
      config,
      requiredSecrets,
      options: {
        idleTimeoutSec,
        callTimeoutMs: Math.min(Math.max(Number(rawOpts.callTimeoutMs) || 60000, 1000), 300000),
        smartFilterOutput: rawOpts.smartFilterOutput !== false,
      },
      notes: typeof item.notes === "string" ? item.notes.trim() : (typeof item.description === "string" ? item.description.trim() : ""),
      requiresOAuth: Boolean(item.requiresOAuth),
    });
  }

  return { servers, warnings };
}
