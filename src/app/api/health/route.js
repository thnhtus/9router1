import { NextResponse } from "next/server";
import { health as storageHealth } from "@/lib/db/storageBackend.js";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "*",
};

export async function GET() {
  let storage = null;
  try {
    storage = await storageHealth();
  } catch {
    storage = { error: "unavailable" };
  }
  return NextResponse.json({ ok: true, storage }, { headers: CORS_HEADERS });
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}
