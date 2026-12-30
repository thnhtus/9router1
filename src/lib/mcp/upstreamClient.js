// Upstream MCP client wrapper around @modelcontextprotocol/sdk.
// Handles stdio (with sanitized env allowlist & redacted stderr ring buffer),
// Streamable HTTP, legacy SSE (with SSRF guard), and built-in in-process adapters.

import fs from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { assertPublicUrlResolved } from "@/shared/utils/ssrfGuard.js";
import { getBuiltinAdapter } from "./builtinAdapters.js";
import { redactSecretsInText } from "./secretStore.js";

const STDERR_BUFFER_MAX_BYTES = 32 * 1024;

// Minimal safe baseline env vars inherited by spawned stdio MCP servers.
// Explicitly excludes 9router's own secrets (JWT_SECRET, API_KEY_SECRET, INITIAL_PASSWORD,
// MACHINE_ID_SALT, NINEROUTER_PEER_TOKEN, etc.).
const SAFE_ENV_KEYS = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "TMPDIR",
  "TEMP",
  "TMP",
  "TERM",
  "COLORTERM",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "NODE_TLS_REJECT_UNAUTHORIZED",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "APPDATA",
  "LOCALAPPDATA",
  "USERPROFILE",
  "SYSTEMROOT",
  "COMSPEC",
  "PATHEXT",
]);

const SAFE_ENV_PREFIXES = ["LC_", "XDG_"];

export function buildSanitizedChildEnv(serverEnv = {}) {
  const out = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v !== "string") continue;
    if (SAFE_ENV_KEYS.has(k) || SAFE_ENV_PREFIXES.some((p) => k.startsWith(p))) {
      out[k] = v;
    }
  }
  if (serverEnv && typeof serverEnv === "object") {
    for (const [k, v] of Object.entries(serverEnv)) {
      if (typeof k === "string" && k.trim() && typeof v === "string") {
        out[k.trim()] = v;
      }
    }
  }
  return out;
}

/**
 * Validate remote MCP URL. Always requires http/https and blocks cloud metadata endpoints.
 * When allowLocalNetwork is false (default), enforces full SSRF guard (no loopback/private/RFC1918).
 */
export async function validateUpstreamUrl(rawUrl, { allowLocalNetwork = false } = {}) {
  if (!rawUrl || typeof rawUrl !== "string") {
    throw new Error("Upstream URL is required");
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid upstream URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http:// and https:// URLs are supported");
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  // Always block cloud metadata IPs even when allowLocalNetwork is enabled
  if (host === "169.254.169.254" || host === "metadata.google.internal" || host.startsWith("169.254.")) {
    throw new Error("Blocked URL: cloud metadata endpoint");
  }
  if (!allowLocalNetwork) {
    await assertPublicUrlResolved(rawUrl);
  }
  return parsed;
}

export function validateStdioConfig(config) {
  const command = typeof config?.command === "string" ? config.command.trim() : "";
  if (!command || command.includes("\0")) {
    throw new Error("Valid command is required for stdio server");
  }
  const rawArgs = config?.args;
  const args = Array.isArray(rawArgs)
    ? rawArgs.map((a) => {
        if (typeof a !== "string" || a.includes("\0")) {
          throw new Error("All stdio args must be valid strings");
        }
        return a;
      })
    : [];

  let cwd;
  if (typeof config?.cwd === "string" && config.cwd.trim()) {
    const trimmed = config.cwd.trim();
    if (trimmed.includes("\0")) throw new Error("Invalid cwd");
    if (!fs.existsSync(trimmed) || !fs.statSync(trimmed).isDirectory()) {
      throw new Error(`Working directory does not exist: ${trimmed}`);
    }
    cwd = trimmed;
  }

  return { command, args, cwd };
}

export function createSsrfCheckedFetch({ allowLocalNetwork = false, headers = {} } = {}) {
  return async (input, init = {}) => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    await validateUpstreamUrl(urlStr, { allowLocalNetwork });

    const mergedHeaders = new Headers(init.headers || {});
    for (const [k, v] of Object.entries(headers || {})) {
      if (!mergedHeaders.has(k)) mergedHeaders.set(k, v);
    }
    return fetch(input, { ...init, headers: mergedHeaders });
  };
}

export class UpstreamMcpClient {
  constructor(serverRecord, { onClose, onError, onToolsChanged, authProvider = null, getRedactionValues = null } = {}) {
    this.server = serverRecord;
    this.onClose = onClose;
    this.onError = onError;
    this.onToolsChanged = onToolsChanged;
    this.authProvider = authProvider;
    this.getRedactionValues = typeof getRedactionValues === "function" ? getRedactionValues : null;
    this._cachedOAuthRedactions = [];

    this.client = null;
    this.transport = null;
    this.builtin = null;
    this.status = "stopped"; // stopped | starting | connected | error
    this.lastError = null;
    this.pid = null;
    this.tools = Array.isArray(serverRecord.cachedTools) ? serverRecord.cachedTools : [];
    this.stderrLog = "";
    this.lastUsedAt = Date.now();
  }

  appendStderr(chunk) {
    const raw = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    const safe = redactSecretsInText(raw, this.server.secrets, this._cachedOAuthRedactions);
    this.stderrLog += safe;
    if (this.stderrLog.length > STDERR_BUFFER_MAX_BYTES) {
      this.stderrLog = this.stderrLog.slice(this.stderrLog.length - STDERR_BUFFER_MAX_BYTES);
    }
  }

  async _refreshRedactionCache() {
    if (!this.getRedactionValues) return [];
    try {
      const vals = await this.getRedactionValues();
      if (Array.isArray(vals)) this._cachedOAuthRedactions = vals;
    } catch {
      // keep previous cache
    }
    return this._cachedOAuthRedactions;
  }

  async connect() {
    this.status = "starting";
    this.lastError = null;

    const { transport: kind, config = {}, secrets = { env: {}, headers: {} } } = this.server;

    try {
      if (kind === "builtin") {
        const adapter = getBuiltinAdapter(config.builtinId);
        if (!adapter) throw new Error(`Unknown built-in MCP adapter: ${config.builtinId}`);
        this.builtin = adapter;
        this.tools = await adapter.listTools();
        this.status = "connected";
        this.lastUsedAt = Date.now();
        return this.tools;
      }

      const client = new Client(
        { name: "9router-mcp-hub", version: "1.0.0" },
        { capabilities: {} }
      );

      let transport;
      if (kind === "stdio") {
        const { command, args, cwd } = validateStdioConfig(config);
        const env = buildSanitizedChildEnv(secrets.env);
        transport = new StdioClientTransport({
          command,
          args,
          env,
          ...(cwd ? { cwd } : {}),
          stderr: "pipe",
        });
        if (transport.stderr) {
          transport.stderr.on("data", (d) => this.appendStderr(d));
        }
      } else if (kind === "http" || kind === "sse") {
        const allowLocalNetwork = Boolean(config.allowLocalNetwork);
        const parsedUrl = await validateUpstreamUrl(config.url, { allowLocalNetwork });
        const customFetch = createSsrfCheckedFetch({
          allowLocalNetwork,
          headers: secrets.headers,
        });
        const requestInit = Object.keys(secrets.headers || {}).length > 0
          ? { headers: { ...secrets.headers } }
          : undefined;

        if (kind === "http") {
          transport = new StreamableHTTPClientTransport(parsedUrl, {
            fetch: customFetch,
            requestInit,
            ...(this.authProvider ? { authProvider: this.authProvider } : {}),
          });
        } else {
          transport = new SSEClientTransport(parsedUrl, {
            fetch: customFetch,
            requestInit,
            ...(this.authProvider ? { authProvider: this.authProvider } : {}),
          });
        }
      } else {
        throw new Error(`Unsupported MCP transport: ${kind}`);
      }

      transport.onclose = () => {
        if (this.status !== "stopped") {
          this.status = "stopped";
          this.pid = null;
          this.onClose?.();
        }
      };

      transport.onerror = (err) => {
        const msg = redactSecretsInText(err?.message || String(err), this.server.secrets, this._cachedOAuthRedactions);
        this.lastError = msg;
        this.appendStderr(`[transport error] ${msg}\n`);
        this.onError?.(msg);
      };

      await this._refreshRedactionCache();
      const connectTimeoutMs = Math.min(Math.max(Number(this.server.options?.callTimeoutMs) || 30000, 5000), 60000);
      await client.connect(transport, { timeout: connectTimeoutMs });
      await this._refreshRedactionCache();

      this.client = client;
      this.transport = transport;
      this.pid = typeof transport.pid === "number" ? transport.pid : null;
      this.status = "connected";
      this.lastUsedAt = Date.now();

      await this.refreshTools();
      return this.tools;
    } catch (err) {
      const extra = await this._refreshRedactionCache();
      const msg = redactSecretsInText(err?.message || String(err), this.server.secrets, extra);
      this.status = "error";
      this.lastError = msg;
      await this.close({ preserveError: true }).catch(() => {});
      if (err?.code === "OAUTH_REAUTH_REQUIRED") throw err;
      const wrapped = new Error(msg);
      if (err?.code !== undefined) wrapped.code = err.code;
      if (err?.status !== undefined) wrapped.status = err.status;
      if (err?.statusCode !== undefined) wrapped.statusCode = err.statusCode;
      if (err?.wwwAuthenticate !== undefined) wrapped.wwwAuthenticate = err.wwwAuthenticate;
      if (err?.headers !== undefined) wrapped.headers = err.headers;
      throw wrapped;
    }
  }

  async refreshTools() {
    this.lastUsedAt = Date.now();
    if (this.builtin) {
      this.tools = await this.builtin.listTools();
      return this.tools;
    }
    if (!this.client || this.status !== "connected") {
      throw new Error(`Server "${this.server.slug}" is not connected`);
    }
    const timeout = Number(this.server.options?.callTimeoutMs) || 60000;
    const res = await this.client.listTools(undefined, { timeout });
    this.tools = Array.isArray(res?.tools) ? res.tools : [];
    return this.tools;
  }

  async callTool(name, args = {}) {
    this.lastUsedAt = Date.now();
    if (this.builtin) {
      return this.builtin.callTool(name, args, {
        secrets: this.server.secrets,
        config: this.server.config,
        serverId: this.server.id,
      });
    }
    if (!this.client || this.status !== "connected") {
      throw new Error(`Server "${this.server.slug}" is not connected`);
    }
    const timeout = Number(this.server.options?.callTimeoutMs) || 60000;
    return this.client.callTool(
      { name, arguments: args && typeof args === "object" ? args : {} },
      undefined,
      { timeout }
    );
  }

  async close({ preserveError = false } = {}) {
    const t = this.transport;
    const c = this.client;
    this.transport = null;
    this.client = null;
    this.builtin = null;
    this.pid = null;
    if (!preserveError) {
      this.status = "stopped";
    }
    try {
      if (c) await c.close();
      else if (t) await t.close();
    } catch {
      /* ignore close errors */
    }
  }
}
