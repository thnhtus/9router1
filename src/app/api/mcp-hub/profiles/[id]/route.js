import { NextResponse } from "next/server";
import {
  getMcpProfileById,
  updateMcpProfile,
  deleteMcpProfile,
} from "@/lib/db/repos/mcpProfilesRepo.js";
import { notifyToolsChanged } from "@/lib/mcp/hubManager.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request, { params }) {
  try {
    const { id } = await params;
    const profile = await getMcpProfileById(id);
    if (!profile) return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    return NextResponse.json({ profile });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function PATCH(request, { params }) {
  try {
    const { id } = await params;
    const body = await request.json();
    const updated = await updateMcpProfile(id, body);
    if (!updated) return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    notifyToolsChanged([updated.slug]);
    return NextResponse.json({ profile: updated });
  } catch (err) {
    const status = /already exists|Invalid|required|Slug/i.test(err.message) ? 400 : 500;
    return NextResponse.json({ error: err.message }, { status });
  }
}

export async function DELETE(_request, { params }) {
  try {
    const { id } = await params;
    const existing = await getMcpProfileById(id);
    if (!existing) return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    await deleteMcpProfile(id);
    notifyToolsChanged([existing.slug]);
    return NextResponse.json({ deleted: true });
  } catch (err) {
    const status = /Cannot delete/i.test(err.message) ? 400 : 500;
    return NextResponse.json({ error: err.message }, { status });
  }
}
