import { completeHubOAuthCallback } from "@/lib/mcp/oauthProvider.js";
import { notifyToolsChanged, restartServer } from "@/lib/mcp/hubManager.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderPopupHtml(payload) {
  const safeJson = JSON.stringify(payload).replace(/</g, "\\u003c");
  const title = payload.ok ? "MCP OAuth Connected" : "MCP OAuth Failed";
  const heading = payload.ok
    ? `Connected ${escapeHtml(payload.serverSlug || "MCP server")}`
    : "OAuth Authorization Failed";
  const detail = payload.ok
    ? "You can close this window now."
    : escapeHtml(payload.error || "Unknown error");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0b0d12; color: #e5e7eb; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 24px; }
    .card { max-width: 420px; border: 1px solid #262b36; border-radius: 12px; padding: 20px 24px; background: #121620; text-align: center; }
    h1 { font-size: 16px; margin: 0 0 8px; }
    p { font-size: 13px; color: #9ca3af; margin: 0; word-break: break-word; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${heading}</h1>
    <p>${detail}</p>
  </div>
  <script>
    (function () {
      var data = ${safeJson};
      try {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage(data, window.location.origin);
        }
      } catch (e) {}
      try {
        var ch = new BroadcastChannel("mcp_oauth_callback");
        ch.postMessage(data);
        ch.close();
      } catch (e) {}
      try {
        localStorage.setItem("mcp_oauth_callback", JSON.stringify({ data: data, ts: Date.now() }));
      } catch (e) {}
      setTimeout(function () { window.close(); }, ${payload.ok ? 400 : 1800});
    })();
  </script>
</body>
</html>`;
}

export async function GET(request) {
  const url = new URL(request.url);
  const state = url.searchParams.get("state") || "";
  const code = url.searchParams.get("code") || "";
  const error = url.searchParams.get("error") || "";
  const errorDescription = url.searchParams.get("error_description") || "";

  const res = await completeHubOAuthCallback({ state, code, error, errorDescription });

  if (res.ok && res.serverId) {
    try {
      await restartServer(res.serverId);
    } catch {
      notifyToolsChanged();
    }
  }

  const html = renderPopupHtml({
    type: "mcp_oauth_callback",
    serverId: res.serverId,
    serverSlug: res.serverSlug,
    ok: res.ok,
    status: res.status,
    error: res.error || null,
  });

  return new Response(html, {
    status: res.ok ? 200 : 400,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}
