// Streamable HTTP MCP Hub Gateway endpoint.
// Rewritten from /mcp -> /api/mcp-gateway/default and /mcp/:profile -> /api/mcp-gateway/:profile.

import { NextResponse } from "next/server";
import {
  handleJsonRpcMessage,
  createSession,
  getSession,
  attachSessionSse,
  detachSessionSse,
  deleteSession,
  ensureBootstrapped,
} from "@/lib/mcp/hubManager.js";
import { getMcpProfileBySlug } from "@/lib/db/repos/mcpProfilesRepo.js";
import { readDelegatedCredential } from "@/lib/mcp/delegatedAuth.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SSE_HEARTBEAT_MS = 25000;

export async function POST(request, { params }) {
  const { profile: profileSlug = "default" } = await params;
  const sessionId = request.headers.get("mcp-session-id") || null;
  // Per-user delegated token (Microsoft/Graph-style servers). Kept in memory only.
  const credential = readDelegatedCredential(request.headers);

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
      { status: 400 }
    );
  }

  // Handle JSON-RPC batch requests
  if (Array.isArray(body)) {
    if (body.length === 0) {
      return NextResponse.json(
        { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request: empty batch" } },
        { status: 400 }
      );
    }
    const results = [];
    let newSessionId = null;
    for (const item of body) {
      const res = await handleJsonRpcMessage(profileSlug, item, { sessionId: newSessionId || sessionId, credential });
      if (res.newSessionId) newSessionId = res.newSessionId;
      if (res.payload !== null) results.push(res.payload);
    }
    const headers = {};
    if (newSessionId) headers["Mcp-Session-Id"] = newSessionId;
    if (results.length === 0) {
      return new Response(null, { status: 202, headers });
    }
    return NextResponse.json(results, { status: 200, headers });
  }

  // Single JSON-RPC message
  const res = await handleJsonRpcMessage(profileSlug, body, { sessionId, credential });
  const headers = {};
  if (res.newSessionId) headers["Mcp-Session-Id"] = res.newSessionId;

  if (res.status === 202 || res.payload === null) {
    return new Response(null, { status: 202, headers });
  }
  return NextResponse.json(res.payload, { status: res.status, headers });
}

export async function GET(request, { params }) {
  await ensureBootstrapped();
  const { profile: profileSlug = "default" } = await params;
  const profile = await getMcpProfileBySlug(profileSlug);
  if (!profile) {
    return NextResponse.json({ error: `Unknown MCP profile: ${profileSlug}` }, { status: 404 });
  }

  const requestedSid = request.headers.get("mcp-session-id");
  let sess = requestedSid ? getSession(requestedSid) : null;
  if (requestedSid && !sess) {
    return NextResponse.json({ error: "Unknown or expired Mcp-Session-Id" }, { status: 404 });
  }
  if (!sess) {
    sess = createSession(profile.slug);
  }

  const encoder = new TextEncoder();
  const sid = sess.id;
  let heartbeat = null;

  const stream = new ReadableStream({
    start(controller) {
      const send = (chunk) => {
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          detachSessionSse(sid);
        }
      };
      attachSessionSse(sid, send);
      send(`: connected profile=${profile.slug} session=${sid}\n\n`);
      heartbeat = setInterval(() => {
        send(": keepalive\n\n");
      }, SSE_HEARTBEAT_MS);
    },
    cancel() {
      if (heartbeat) clearInterval(heartbeat);
      detachSessionSse(sid);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "Mcp-Session-Id": sid,
    },
  });
}

export async function DELETE(request) {
  const sessionId = request.headers.get("mcp-session-id");
  if (!sessionId) {
    return NextResponse.json({ error: "Mcp-Session-Id header required" }, { status: 400 });
  }
  const existed = deleteSession(sessionId);
  return new Response(null, { status: existed ? 204 : 404 });
}
