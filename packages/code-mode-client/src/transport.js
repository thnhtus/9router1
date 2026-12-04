// Minimal MCP Streamable-HTTP transport for the 9Router hub gateway.
// One POST per JSON-RPC message; the session id comes back in a response header.

export class McpTransportError extends Error {
  constructor(message, { code = -32000, data = undefined, status = 0 } = {}) {
    super(message);
    this.name = "McpTransportError";
    this.code = code;
    this.data = data;
    this.status = status;
  }
}

function joinUrl(base, path) {
  if (!base) throw new McpTransportError("baseUrl is required");
  const trimmed = String(base).replace(/\/+$/, "");
  if (/\/api\/mcp-gateway\/[^/]+$/.test(trimmed) || /\/mcp(\/[^/]+)?$/.test(trimmed)) return trimmed;
  return `${trimmed}${path}`;
}

export function createTransport({
  baseUrl,
  profile = "default",
  headers = {},
  fetchImpl = globalThis.fetch,
  protocolVersion = "2025-06-18",
} = {}) {
  if (typeof fetchImpl !== "function") {
    throw new McpTransportError("fetch is not available; pass fetchImpl");
  }
  const url = joinUrl(baseUrl, `/api/mcp-gateway/${encodeURIComponent(profile)}`);
  const state = { sessionId: null, nextId: 1, serverInfo: null, capabilities: null, protocolVersion: null };

  function requestHeaders(extra) {
    const base = { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers };
    if (state.sessionId) base["mcp-session-id"] = state.sessionId;
    return { ...base, ...extra };
  }

  async function post(body, { expectResult = true } = {}) {
    const res = await fetchImpl(url, { method: "POST", headers: requestHeaders(), body: JSON.stringify(body) });
    const sid = res.headers?.get?.("mcp-session-id");
    if (sid) state.sessionId = sid;

    if (res.status === 202) return null;
    const text = await res.text();
    let payload = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        throw new McpTransportError(`Non-JSON response (${res.status}): ${text.slice(0, 200)}`, { status: res.status });
      }
    }
    if (payload?.error) {
      throw new McpTransportError(payload.error.message || "JSON-RPC error", {
        code: payload.error.code,
        data: payload.error.data,
        status: res.status,
      });
    }
    if (!res.ok) {
      throw new McpTransportError(`HTTP ${res.status} from MCP gateway`, { status: res.status });
    }
    if (expectResult && !payload) {
      throw new McpTransportError("Empty JSON-RPC response", { status: res.status });
    }
    return payload;
  }

  async function request(method, params) {
    const id = state.nextId++;
    const payload = await post({ jsonrpc: "2.0", id, method, params });
    if (payload?.id !== id) {
      throw new McpTransportError(`JSON-RPC id mismatch (sent ${id}, got ${payload?.id})`);
    }
    return payload.result;
  }

  async function notify(method, params) {
    await post({ jsonrpc: "2.0", method, params }, { expectResult: false });
  }

  return {
    get url() {
      return url;
    },
    get sessionId() {
      return state.sessionId;
    },
    get serverInfo() {
      return state.serverInfo;
    },
    get capabilities() {
      return { ...(state.capabilities || {}) };
    },
    request,
    notify,
    async initialize({ clientInfo = { name: "@9router/code-mode-client", version: "0.1.0" } } = {}) {
      if (state.sessionId) return { sessionId: state.sessionId, serverInfo: state.serverInfo };
      const result = await request("initialize", {
        protocolVersion,
        capabilities: { roots: { listChanged: false } },
        clientInfo,
      });
      state.serverInfo = result?.serverInfo || null;
      state.capabilities = result?.capabilities || null;
      state.protocolVersion = result?.protocolVersion || protocolVersion;
      await notify("notifications/initialized", {});
      return { sessionId: state.sessionId, serverInfo: state.serverInfo, capabilities: state.capabilities };
    },
    async listTools() {
      const seen = [];
      let cursor;
      do {
        const result = await request("tools/list", cursor ? { cursor } : {});
        seen.push(...(result?.tools || []));
        cursor = result?.nextCursor;
      } while (cursor);
      return seen;
    },
    async callTool(name, args = {}) {
      return request("tools/call", { name, arguments: args });
    },
    async listResources() {
      try {
        const result = await request("resources/list", {});
        return result?.resources || [];
      } catch (err) {
        if (err?.code === -32601) return [];
        throw err;
      }
    },
    async readResource(uri) {
      const result = await request("resources/read", { uri });
      return result?.contents || [];
    },
  };
}

/** Join every text block of a tools/call result into one string. */
export function toolResultText(result) {
  const blocks = Array.isArray(result?.content) ? result.content : [];
  return blocks
    .filter((b) => b?.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n");
}
