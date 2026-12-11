// Import standard { "mcpServers": { "<name>": { command, args, env } | { url, headers, type } } } JSON.

import { NextResponse } from "next/server";
import {
  createMcpServer,
  getMcpServerById,
  getMcpServerBySlug,
  normalizeSlug,
  resolveServerAuthMode,
} from "@/lib/db/repos/mcpServersRepo.js";
import { ensureBootstrapped, notifyToolsChanged } from "@/lib/mcp/hubManager.js";
import { probeServerConnection } from "@/lib/mcp/serverProbe.js";
import { validateStdioConfig, validateUpstreamUrl } from "@/lib/mcp/upstreamClient.js";

// Auto-detect is best-effort and bounded: an import of 20 servers must not hang on
// upstreams that never answer.
const DETECT_LIMIT = 3;
const DETECT_TIMEOUT_MS = 3000;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    await ensureBootstrapped();
    const body = await request.json();
    const rawMap = body?.mcpServers && typeof body.mcpServers === "object"
      ? body.mcpServers
      : (body && typeof body === "object" && !Array.isArray(body) ? body : null);

    if (!rawMap) {
      return NextResponse.json({ error: "Expected JSON object with mcpServers map" }, { status: 400 });
    }

    const imported = [];
    const skipped = [];
    const errors = [];

    for (const [rawName, def] of Object.entries(rawMap)) {
      if (!def || typeof def !== "object") continue;
      const slug = normalizeSlug(rawName);
      if (!slug) {
        errors.push({ name: rawName, error: "Could not derive valid slug" });
        continue;
      }

      const existing = await getMcpServerBySlug(slug);
      if (existing) {
        skipped.push({ name: rawName, slug, reason: "already exists" });
        continue;
      }

      try {
        let transport;
        let config = {};
        const secrets = { env: {}, headers: {} };

        if (typeof def.command === "string" && def.command.trim()) {
          transport = "stdio";
          config = {
            command: def.command.trim(),
            args: Array.isArray(def.args) ? def.args.map(String) : [],
            ...(typeof def.cwd === "string" && def.cwd.trim() ? { cwd: def.cwd.trim() } : {}),
          };
          validateStdioConfig(config);
          if (def.env && typeof def.env === "object") {
            secrets.env = def.env;
          }
        } else if (typeof def.url === "string" && def.url.trim()) {
          const url = def.url.trim();
          const rawType = String(def.type || def.transport || "").toLowerCase();
          transport = rawType === "sse" || /\/sse(\b|\/|\?)/i.test(url) ? "sse" : "http";
          const parsed = new URL(url);
          const isLocal = ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname.toLowerCase().replace(/^\[|\]$/g, ""));
          config = { url, allowLocalNetwork: isLocal };
          await validateUpstreamUrl(url, { allowLocalNetwork: isLocal });
          if (def.headers && typeof def.headers === "object") {
            secrets.headers = def.headers;
          }
        } else {
          errors.push({ name: rawName, error: "Entry must specify either command (stdio) or url (http/sse)" });
          continue;
        }

        const created = await createMcpServer({
          slug,
          name: rawName,
          transport,
          enabled: def.disabled === true ? false : true,
          config,
          secrets,
        });
        imported.push(created);
      } catch (e) {
        errors.push({ name: rawName, slug, error: e.message });
      }
    }

    if (imported.length > 0) notifyToolsChanged();

    // OAuth auto-detect (FR-008): an imported HTTP/SSE server that ships no headers is
    // likely OAuth-protected. Probe a few in parallel; the probe flips the ones that answer
    // with an OAuth challenge to authMode=hub_oauth.
    const candidates = imported
      .filter(
        (s) =>
          (s.transport === "http" || s.transport === "sse") &&
          resolveServerAuthMode(s.config) === "none" &&
          !Object.keys(s.secrets?.headers || {}).length
      )
      .slice(0, DETECT_LIMIT);

    await Promise.all(
      candidates.map((s) =>
        Promise.race([
          probeServerConnection(s.id).catch(() => null),
          new Promise((resolve) => setTimeout(resolve, DETECT_TIMEOUT_MS)),
        ])
      )
    );

    const detectedOAuth = [];
    for (const s of candidates) {
      const fresh = await getMcpServerById(s.id).catch(() => null);
      if (fresh && resolveServerAuthMode(fresh.config) === "hub_oauth") detectedOAuth.push(fresh.slug);
    }

    return NextResponse.json({
      importedCount: imported.length,
      skippedCount: skipped.length,
      errorCount: errors.length,
      imported,
      skipped,
      errors,
      ...(detectedOAuth.length ? { detectedOAuth } : {}),
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 400 });
  }
}
