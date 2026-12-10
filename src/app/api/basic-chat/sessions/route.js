import { NextResponse } from "next/server";
import {
  listChatSessions,
  getChatSession,
  upsertChatSession,
  bulkImportChatSessions,
  deleteChatSession,
  setActiveChatSession,
} from "@/lib/db/repos/chatSessionsRepo.js";

export const dynamic = "force-dynamic";

// GET /api/basic-chat/sessions — list all sessions (+ active session id)
// Accepts ?active=true to return only the active session
export async function GET(request) {
  const { searchParams } = new URL(request.url);
  try {
    const sessions = await listChatSessions();
    const activeId = searchParams.get("active");
    const activeSessionId = sessions.find((s) => s.isActive)?.id || null;
    const result = activeId === "true"
      ? sessions.find((s) => s.id === activeSessionId) || null
      : sessions;
    return NextResponse.json({ sessions, activeSessionId, session: activeId === "true" ? result : null });
  } catch (error) {
    console.error("Error fetching basic-chat sessions:", error);
    return NextResponse.json({ error: "Failed to fetch sessions" }, { status: 500 });
  }
}

// POST /api/basic-chat/sessions — create session OR bulk-import sessions from localStorage
// Body: { session }   or   { sessions: [...] }  for one-time localStorage import
export async function POST(request) {
  try {
    const body = await request.json();
    if (Array.isArray(body.sessions)) {
      const imported = await bulkImportChatSessions(body.sessions);
      return NextResponse.json({ imported }, { status: 201 });
    }
    if (body.session) {
      const created = await upsertChatSession(body.session);
      if (created.isActive) await setActiveChatSession(created.id);
      return NextResponse.json(created, { status: 201 });
    }
    return NextResponse.json({ error: "session or sessions required" }, { status: 400 });
  } catch (error) {
    console.error("Error creating basic-chat session:", error);
    return NextResponse.json({ error: "Failed to create session" }, { status: 500 });
  }
}

// PUT /api/basic-chat/sessions — upsert one session; optional set-active switch
// Body: { session, activeSessionId? }
export async function PUT(request) {
  try {
    const body = await request.json();
    const { session, activeSessionId } = body || {};
    if (!session?.id) {
      return NextResponse.json({ error: "session.id required" }, { status: 400 });
    }
    const upserted = await upsertChatSession(session);
    if (activeSessionId != null) await setActiveChatSession(activeSessionId);
    return NextResponse.json({ session: upserted, activeSessionId: activeSessionId ?? upserted.id });
  } catch (error) {
    console.error("Error upserting basic-chat session:", error);
    return NextResponse.json({ error: "Failed to save session" }, { status: 500 });
  }
}

// DELETE /api/basic-chat/sessions — delete one session by id (?id= or body { id })
export async function DELETE(request) {
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id") || (await request.json().catch(() => ({}))).id;
    const deleted = await deleteChatSession(id);
    return deleted ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "not found" }, { status: 404 });
  } catch (error) {
    console.error("Error deleting basic-chat session:", error);
    return NextResponse.json({ error: "Failed to delete session" }, { status: 500 });
  }
}
