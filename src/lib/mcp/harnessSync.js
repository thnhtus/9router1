// Local harness discovery & idempotent MCP Hub sync/unsync engine.
// Supports Claude Code, Codex CLI, Hermes, Antigravity (AGY), CommandCode, Cursor, and Pi.
// Strictly operates on fixed, known user-home config paths (no arbitrary file paths from caller).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseYAML } from "confbox";

const HUB_KEY = "9router-hub";

function getHomeDir(overrideHome) {
  return overrideHome || process.env.MCP_HUB_TEST_HOME || os.homedir();
}

export function getHarnessDefinitions(overrideHome) {
  const home = getHomeDir(overrideHome);
  return [
    {
      id: "claude-code",
      name: "Claude Code",
      format: "json",
      detectPaths: [path.join(home, ".claude.json"), path.join(home, ".claude")],
      configPath: path.join(home, ".claude.json"),
      urlField: "url",
      buildEntry: (url) => ({ type: "http", url }),
      buildOAuthEntry: (srv) => ({ type: srv.transport === "sse" ? "sse" : "http", url: srv.url }),
    },
    {
      id: "codex",
      name: "Codex CLI",
      format: "toml",
      detectPaths: [path.join(home, ".codex")],
      configPath: path.join(home, ".codex", "config.toml"),
    },
    {
      id: "hermes",
      name: "Hermes",
      format: "yaml",
      detectPaths: [path.join(home, ".hermes")],
      configPath: path.join(home, ".hermes", "config.yaml"),
    },
    {
      id: "agy",
      name: "Antigravity (AGY)",
      format: "json",
      detectPaths: [path.join(home, ".gemini", "antigravity-cli"), path.join(home, ".gemini", "config")],
      configPath: path.join(home, ".gemini", "config", "mcp_config.json"),
      urlField: "serverUrl",
      buildEntry: (url) => ({ serverUrl: url }),
      buildOAuthEntry: (srv) => ({ serverUrl: srv.url }),
    },
    {
      id: "commandcode",
      name: "CommandCode",
      format: "json",
      detectPaths: [path.join(home, ".commandcode")],
      configPath: path.join(home, ".commandcode", "mcp.json"),
      urlField: "url",
      buildEntry: (url) => ({ transport: "http", enabled: true, url }),
      buildOAuthEntry: (srv) => ({
        transport: srv.transport === "sse" ? "sse" : "http",
        url: srv.url,
      }),
    },
    {
      id: "cursor",
      name: "Cursor",
      format: "json",
      detectPaths: [path.join(home, ".cursor")],
      configPath: path.join(home, ".cursor", "mcp.json"),
      urlField: "url",
      buildEntry: (url) => ({ url }),
      buildOAuthEntry: (srv) => ({ url: srv.url }),
    },
    {
      id: "pi",
      name: "Pi",
      format: "json",
      detectPaths: [path.join(home, ".pi", "agent")],
      configPath: path.join(home, ".pi", "agent", "mcp-adapter.json"),
      urlField: "url",
      buildEntry: (url) => ({ url, openUi: false }),
      buildOAuthEntry: (srv) => ({ url: srv.url, openUi: false }),
    },
  ];
}

function normalizeUrlForMatch(raw) {
  if (!raw || typeof raw !== "string") return "";
  return raw.trim().replace(/\/+$/, "").toLowerCase();
}

function backupOnce(filePath) {
  const bak = `${filePath}.bak-mcp-hub`;
  if (!fs.existsSync(bak) && fs.existsSync(filePath)) {
    fs.copyFileSync(filePath, bak);
  }
}

export function extractProfileFromHubUrl(url) {
  if (!url || typeof url !== "string") return null;
  try {
    const u = new URL(url);
    const m = u.pathname.match(/^\/mcp(?:\/([a-z0-9-]+))?\/?$/i);
    if (!m) return null;
    return m[1] ? m[1].toLowerCase() : "default";
  } catch {
    return null;
  }
}

export function buildHubUrl(baseUrl, profileSlug = "default") {
  const cleanBase = String(baseUrl || "http://127.0.0.1:20128").replace(/\/+$/, "");
  const slug = String(profileSlug || "default").trim().toLowerCase();
  return !slug || slug === "default" ? `${cleanBase}/mcp` : `${cleanBase}/mcp/${slug}`;
}

// ─── JSON helpers ────────────────────────────────────────────────────────────

function collectJsonUrls(servers) {
  const urls = new Set();
  for (const [k, v] of Object.entries(servers || {})) {
    if (k === HUB_KEY || !v || typeof v !== "object") continue;
    const u = normalizeUrlForMatch(v.url || v.serverUrl || "");
    if (u) urls.add(u);
  }
  return urls;
}

function inspectJsonHarness(def) {
  if (!fs.existsSync(def.configPath)) {
    return { synced: false, currentUrl: null, otherServerCount: 0, configuredUrls: new Set() };
  }
  try {
    const data = JSON.parse(fs.readFileSync(def.configPath, "utf8"));
    const servers = data?.mcpServers && typeof data.mcpServers === "object" ? data.mcpServers : {};
    const entry = servers[HUB_KEY];
    const currentUrl = entry ? (entry[def.urlField] || entry.url || entry.serverUrl || null) : null;
    const otherServerCount = Object.keys(servers).filter((k) => k !== HUB_KEY).length;
    return {
      synced: Boolean(currentUrl),
      currentUrl,
      otherServerCount,
      configuredUrls: collectJsonUrls(servers),
    };
  } catch (err) {
    return { synced: false, currentUrl: null, otherServerCount: 0, configuredUrls: new Set(), parseError: err.message };
  }
}

function writeJsonHarness(def, url, { remove = false, directOAuthServers = [], hubOnly = false } = {}) {
  fs.mkdirSync(path.dirname(def.configPath), { recursive: true });
  backupOnce(def.configPath);
  let data = {};
  if (fs.existsSync(def.configPath)) {
    data = JSON.parse(fs.readFileSync(def.configPath, "utf8"));
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`Invalid JSON root in ${def.configPath}`);
  }
  data.mcpServers = data.mcpServers && typeof data.mcpServers === "object" ? data.mcpServers : {};
  if (remove) {
    delete data.mcpServers[HUB_KEY];
  } else if (url) {
    data.mcpServers[HUB_KEY] = def.buildEntry(url);
  }

  let oauthAdded = 0;
  if (!remove && !hubOnly && Array.isArray(directOAuthServers) && directOAuthServers.length > 0) {
    const existingUrls = collectJsonUrls(data.mcpServers);
    for (const srv of directOAuthServers) {
      if (!srv?.slug || !srv?.url) continue;
      const norm = normalizeUrlForMatch(srv.url);
      if (existingUrls.has(norm) || data.mcpServers[srv.slug]) continue;
      data.mcpServers[srv.slug] = def.buildOAuthEntry(srv);
      existingUrls.add(norm);
      oauthAdded++;
    }
  }

  const serialized = JSON.stringify(data, null, 2) + "\n";
  JSON.parse(serialized);
  fs.writeFileSync(def.configPath, serialized, "utf8");
  return { oauthAdded };
}

// ─── TOML helpers (Codex) ────────────────────────────────────────────────────

const CODEX_SECTION_RE = /(^|\n)\[mcp_servers\.["']?9router-hub["']?\][^\n]*\n[\s\S]*?(?=\n\[|\n# BEGIN |\n# END |$)/;

function collectTomlMcpInfo(text) {
  const names = new Set();
  const urls = new Set();
  const sectionMatches = [...text.matchAll(/^\[mcp_servers\.([^\]]+)\][^\n]*\n([\s\S]*?)(?=\n\[|\n# BEGIN |\n# END |$)/gm)];
  for (const m of sectionMatches) {
    const name = m[1].replace(/^["']|["']$/g, "");
    names.add(name);
    if (name === HUB_KEY) continue;
    const urlMatch = m[2].match(/^\s*url\s*=\s*"([^"]+)"/m);
    if (urlMatch) {
      const norm = normalizeUrlForMatch(urlMatch[1]);
      if (norm) urls.add(norm);
    }
  }
  return { names, urls };
}

function inspectTomlHarness(def) {
  if (!fs.existsSync(def.configPath)) {
    return { synced: false, currentUrl: null, otherServerCount: 0, configuredUrls: new Set() };
  }
  const text = fs.readFileSync(def.configPath, "utf8");
  const { names, urls } = collectTomlMcpInfo(text);
  const otherServerCount = [...names].filter((k) => k !== HUB_KEY).length;
  const blockMatch = text.match(CODEX_SECTION_RE);
  if (!blockMatch) {
    return { synced: false, currentUrl: null, otherServerCount, configuredUrls: urls };
  }
  const urlMatch = blockMatch[0].match(/^\s*url\s*=\s*"([^"]+)"/m);
  const currentUrl = urlMatch ? urlMatch[1] : null;
  return { synced: Boolean(currentUrl), currentUrl, otherServerCount, configuredUrls: urls };
}

function insertCodexBlock(text, block) {
  const marker = "# BEGIN OPENRIG MANAGED CODEX CONFIG FRAGMENT";
  if (text.includes(marker)) {
    return text.replace(marker, `${block}\n\n${marker}`);
  }
  return text.trimEnd() ? `${text.trimEnd()}\n\n${block}\n` : `${block}\n`;
}

function writeTomlHarness(def, url, { remove = false, directOAuthServers = [], hubOnly = false } = {}) {
  fs.mkdirSync(path.dirname(def.configPath), { recursive: true });
  backupOnce(def.configPath);
  let text = fs.existsSync(def.configPath) ? fs.readFileSync(def.configPath, "utf8") : "";

  if (remove) {
    if (CODEX_SECTION_RE.test(text)) {
      text = text.replace(CODEX_SECTION_RE, "\n").replace(/\n{3,}/g, "\n\n").trimStart();
    }
  } else if (url) {
    const newBlock = `[mcp_servers.${HUB_KEY}]\nurl = "${url}"`;
    if (CODEX_SECTION_RE.test(text)) {
      text = text.replace(CODEX_SECTION_RE, (_m, lead) => `${lead}${newBlock}`);
    } else {
      text = insertCodexBlock(text, newBlock);
    }
  }

  let oauthAdded = 0;
  if (!remove && !hubOnly && Array.isArray(directOAuthServers) && directOAuthServers.length > 0) {
    const { names, urls } = collectTomlMcpInfo(text);
    const additions = [];
    for (const srv of directOAuthServers) {
      if (!srv?.slug || !srv?.url) continue;
      const norm = normalizeUrlForMatch(srv.url);
      if (urls.has(norm) || names.has(srv.slug)) continue;
      const key = /^[a-zA-Z0-9_-]+$/.test(srv.slug) ? srv.slug : `"${srv.slug}"`;
      additions.push(`[mcp_servers.${key}]\nurl = "${srv.url}"`);
      urls.add(norm);
      names.add(srv.slug);
      oauthAdded++;
    }
    if (additions.length > 0) {
      text = insertCodexBlock(text, additions.join("\n\n"));
    }
  }

  fs.writeFileSync(def.configPath, text.endsWith("\n") ? text : `${text}\n`, "utf8");
  return { oauthAdded };
}

// ─── YAML helpers (Hermes) ───────────────────────────────────────────────────

// Matches a 2-space indented `  9router-hub:` entry and all its 4-space indented child lines.
const HERMES_ENTRY_RE = /(^|\n)  9router-hub:\n(?:    [^\n]*\n?)*/;

function collectYamlUrls(servers) {
  const urls = new Set();
  for (const [k, v] of Object.entries(servers || {})) {
    if (k === HUB_KEY || !v || typeof v !== "object") continue;
    const u = normalizeUrlForMatch(v.url || "");
    if (u) urls.add(u);
  }
  return urls;
}

function inspectYamlHarness(def) {
  if (!fs.existsSync(def.configPath)) {
    return { synced: false, currentUrl: null, otherServerCount: 0, configuredUrls: new Set() };
  }
  try {
    const text = fs.readFileSync(def.configPath, "utf8");
    const parsed = parseYAML(text) || {};
    const servers = parsed?.mcp_servers && typeof parsed.mcp_servers === "object" ? parsed.mcp_servers : {};
    const entry = servers[HUB_KEY];
    const currentUrl = entry?.url || null;
    const otherServerCount = Object.keys(servers).filter((k) => k !== HUB_KEY).length;
    return {
      synced: Boolean(currentUrl),
      currentUrl,
      otherServerCount,
      configuredUrls: collectYamlUrls(servers),
    };
  } catch (err) {
    return { synced: false, currentUrl: null, otherServerCount: 0, configuredUrls: new Set(), parseError: err.message };
  }
}

function insertYamlMcpEntries(text, entriesBlock) {
  if (/^mcp_servers:\s*$/m.test(text)) {
    return text.replace(/^mcp_servers:\s*\n/m, `mcp_servers:\n${entriesBlock}`);
  }
  if (/^mcp_servers:\s*\{\s*\}\s*$/m.test(text)) {
    return text.replace(/^mcp_servers:\s*\{\s*\}\s*$/m, `mcp_servers:\n${entriesBlock}`);
  }
  return text.trimEnd() ? `${text.trimEnd()}\n\nmcp_servers:\n${entriesBlock}` : `mcp_servers:\n${entriesBlock}`;
}

function writeYamlHarness(def, url, { remove = false, directOAuthServers = [], hubOnly = false } = {}) {
  fs.mkdirSync(path.dirname(def.configPath), { recursive: true });
  backupOnce(def.configPath);
  let text = fs.existsSync(def.configPath) ? fs.readFileSync(def.configPath, "utf8") : "";

  if (remove) {
    if (HERMES_ENTRY_RE.test(text)) {
      text = text.replace(HERMES_ENTRY_RE, "$1");
    }
  } else if (url) {
    const newEntry = `  ${HUB_KEY}:\n    url: ${url}\n    transport: http\n    enabled: true\n`;
    if (HERMES_ENTRY_RE.test(text)) {
      text = text.replace(HERMES_ENTRY_RE, (_m, lead) => `${lead}${newEntry}`);
    } else {
      text = insertYamlMcpEntries(text, newEntry);
    }
  }

  let oauthAdded = 0;
  if (!remove && !hubOnly && Array.isArray(directOAuthServers) && directOAuthServers.length > 0) {
    const parsed = parseYAML(text) || {};
    const existingMap = parsed?.mcp_servers && typeof parsed.mcp_servers === "object" ? parsed.mcp_servers : {};
    const existingUrls = collectYamlUrls(existingMap);
    const additions = [];
    for (const srv of directOAuthServers) {
      if (!srv?.slug || !srv?.url) continue;
      const norm = normalizeUrlForMatch(srv.url);
      if (existingUrls.has(norm) || existingMap[srv.slug]) continue;
      const t = srv.transport === "sse" ? "sse" : "http";
      additions.push(`  ${srv.slug}:\n    url: ${srv.url}\n    transport: ${t}\n    auth: oauth\n`);
      existingUrls.add(norm);
      oauthAdded++;
    }
    if (additions.length > 0) {
      text = insertYamlMcpEntries(text, additions.join(""));
    }
  }

  // Verify resulting YAML parses cleanly before writing
  parseYAML(text);
  fs.writeFileSync(def.configPath, text.endsWith("\n") ? text : `${text}\n`, "utf8");
  return { oauthAdded };
}

// ─── Public API ──────────────────────────────────────────────────────────────

export function inspectAllHarnesses({ homeDir, directOAuthServers = [] } = {}) {
  const defs = getHarnessDefinitions(homeDir);
  const validOAuth = (directOAuthServers || []).filter((s) => s?.slug && s?.url);

  return defs.map((def) => {
    const installed = def.detectPaths.some((p) => fs.existsSync(p));
    let info;
    if (def.format === "json") info = inspectJsonHarness(def);
    else if (def.format === "toml") info = inspectTomlHarness(def);
    else info = inspectYamlHarness(def);

    const configuredUrls = info.configuredUrls || new Set();
    const syncedOAuthSlugs = [];
    const missingOAuthSlugs = [];
    for (const srv of validOAuth) {
      if (configuredUrls.has(normalizeUrlForMatch(srv.url))) {
        syncedOAuthSlugs.push(srv.slug);
      } else {
        missingOAuthSlugs.push(srv.slug);
      }
    }

    const home = getHomeDir(homeDir);
    const displayPath = def.configPath.startsWith(home)
      ? `~${def.configPath.slice(home.length)}`
      : def.configPath;

    return {
      id: def.id,
      name: def.name,
      format: def.format,
      configPath: def.configPath,
      displayPath,
      installed,
      synced: info.synced,
      currentUrl: info.currentUrl,
      currentProfile: extractProfileFromHubUrl(info.currentUrl),
      otherServerCount: info.otherServerCount,
      oauthSyncedCount: syncedOAuthSlugs.length,
      oauthTotalCount: validOAuth.length,
      missingOAuthSlugs,
      ...(info.parseError ? { parseError: info.parseError } : {}),
    };
  });
}

export function syncHarnesses({
  harnessIds = null,
  profileSlug = "default",
  baseUrl = "http://127.0.0.1:20128",
  action = "sync",
  directOAuthServers = [],
  includeDirectOAuth = true,
  oauthOnly = false,
  homeDir,
} = {}) {
  const defs = getHarnessDefinitions(homeDir);
  const byId = new Map(defs.map((d) => [d.id, d]));

  let targetDefs;
  if (Array.isArray(harnessIds) && harnessIds.length > 0) {
    targetDefs = harnessIds.map((id) => byId.get(id)).filter(Boolean);
  } else {
    targetDefs = defs.filter((d) => d.detectPaths.some((p) => fs.existsSync(p)));
  }

  const url = oauthOnly ? null : buildHubUrl(baseUrl, profileSlug);
  const remove = action === "unsync";
  const oauthList = includeDirectOAuth ? (directOAuthServers || []) : [];
  const results = [];

  for (const def of targetDefs) {
    try {
      let writeRes = { oauthAdded: 0 };
      if (def.format === "json") {
        writeRes = writeJsonHarness(def, url, { remove, directOAuthServers: oauthList, hubOnly: !includeDirectOAuth });
      } else if (def.format === "toml") {
        writeRes = writeTomlHarness(def, url, { remove, directOAuthServers: oauthList, hubOnly: !includeDirectOAuth });
      } else {
        writeRes = writeYamlHarness(def, url, { remove, directOAuthServers: oauthList, hubOnly: !includeDirectOAuth });
      }

      results.push({
        id: def.id,
        name: def.name,
        ok: true,
        action: remove ? "unsynced" : "synced",
        url: remove ? null : url,
        oauthAdded: writeRes.oauthAdded || 0,
      });
    } catch (err) {
      results.push({
        id: def.id,
        name: def.name,
        ok: false,
        error: err.message,
      });
    }
  }

  return {
    url: remove ? null : url,
    profileSlug,
    results,
    harnesses: inspectAllHarnesses({ homeDir, directOAuthServers }),
  };
}
