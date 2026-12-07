import { NextResponse } from "next/server";
import { getSettings } from "@/lib/localDb";
import { mergePresetsWithInstructions } from "@/lib/delegationPresets.js";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const settings = await getSettings();
    const presets = mergePresetsWithInstructions(settings?.promptInstructions || []);
    return NextResponse.json({ presets });
  } catch (error) {
    console.log("Error loading delegation presets:", error);
    return NextResponse.json({ error: "Failed to load delegation presets" }, { status: 500 });
  }
}
