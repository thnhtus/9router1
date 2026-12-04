// @9router/code-mode-client — client-side Code Mode runtime for the 9Router MCP hub.
//
// Combines a Streamable-HTTP transport (hub gateway) with a local node:vm
// sandbox. The hub exposes the profile's API surface (tools) as synthetic MCP
// tools; the client re-maps those back to a namespaced `mcp.*` proxy so a
// snippet reads the same way whether it runs on the hub side or in the client.

import { createTransport, toolResultText } from "./transport.js";
import { createCodeModeRuntime, normalizeRuntimeLimits } from "./runtime.js";

export { createTransport, toolResultText, createCodeModeRuntime, normalizeRuntimeLimits };

export class CodeModeClient {
  /**
   * @param {object} opts
   * @param {string} opts.baseUrl hub origin (e.g. "http://127.0.0.1:20128")
   * @param {string} [opts.profile] MCP profile slug (default "default")
   * @param {object} [opts.headers] extra headers (auth, cookies)
   * @param {Function} [opts.fetchImpl] fetch implementation
   * @param {object} [opts.nsSpec] { ns: { fn: exposedToolName } } mapping
   * @param {object} [opts.limits] runtime limits override
   * @param {object} [opts.clientInfo] initialize clientInfo
   */
  constructor(opts = {}) {
    this.opts = opts;
    this.transport = createTransport({
      baseUrl: opts.baseUrl,
      profile: opts.profile,
      headers: opts.headers,
      fetchImpl: opts.fetchImpl,
    });
    this._toolMap = null; // { ns: { fn: exposedName } }
    this._reverse = null; // { exposedName: { ns, fn } }
    this._runtime = null;
  }

  get serverInfo() {
    return this.transport.serverInfo;
  }
  get capabilities() {
    return this.transport.capabilities;
  }

  async initialize() {
    await this.transport.initialize({ clientInfo: this.opts.clientInfo });
    const tools = await this.transport.listTools();
    const nsSpec = this.opts.nsSpec || (await this.loadApi());
    // Build reverse map from the hub's synthetic tool list.
    const names = new Set(tools.map((t) => t.name));
    this._reverse = {};
    const nsSpec2 = {};
    for (const [ns, fns] of Object.entries(nsSpec)) {
      const bucket = {};
      for (const [fn, exposed] of Object.entries(fns || {})) {
        if (names.has(exposed)) {
          bucket[fn] = exposed;
          this._reverse[exposed] = { ns, fn };
        }
      }
      nsSpec2[ns] = bucket;
    }
    this._toolMap = nsSpec2;
    this._runtime = createCodeModeRuntime({
      callTool: (exposed, args) => this.transport.callTool(exposed, args),
      nsSpec: nsSpec2,
      limits: normalizeRuntimeLimits(this.opts.limits || {}),
    });
    return { serverInfo: this.serverInfo, capabilities: this.capabilities };
  }

  /**
   * Load the profile API surface (nsSpec) from the hub: prefers the MCP resource,
   * falls back to the 9router__get_code_api tool for older servers.
   * @returns {Promise<Record<string, Record<string, string>>>}
   */
  async loadApi() {
    if (this._autoNsSpec) return this._autoNsSpec;
    const slug = encodeURIComponent(this.opts.profile || "default");
    let manifest = null;
    try {
      const contents = await this.transport.readResource(`9router://code-mode/${slug}/api.json`);
      const text = (contents || []).map((c) => c?.text).filter((t) => typeof t === "string").join("\n");
      if (text) manifest = JSON.parse(text);
    } catch {
      manifest = null;
    }
    if (!manifest) {
      try {
        const result = await this.transport.callTool("9router__get_code_api", { format: "json" });
        manifest = JSON.parse(toolResultText(result));
      } catch (err) {
        throw new Error(`Code Mode API unavailable for profile "${this.opts.profile || "default"}": ${err?.message || err}`);
      }
    }
    this._autoNsSpec = manifest?.nsSpec || {};
    return this._autoNsSpec;
  }

  /** List the namespaced tools that are actually exposed upstream. */
  availableTools() {
    return Object.entries(this._reverse || {}).map(([exposed, { ns, fn }]) => ({ exposed, ns, fn }));
  }

  /**
   * Run a snippet in the client-side sandbox.
   * @returns {Promise<{ok:boolean, output:string, error:string|null, calls:number, durationMs:number}>}
   */
  async run(code) {
    if (!this._runtime) await this.initialize();
    return this._runtime.run(code);
  }
}
