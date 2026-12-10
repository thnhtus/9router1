import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { makeKv } from "@/lib/db/helpers/kvStore.js";

const kv = makeKv("translatorLogs");

const ALLOWED_FILES = [
  "1_req_client.json",
  "2_req_source.json",
  "3_req_openai.json",
  "4_req_target.json",
  "5_res_provider.txt",
  "6_res_openai.txt",
  "7_res_client.txt",
  "7_res_client.json",
];

export async function POST(request) {
  try {
    const { file, content } = await request.json();

    if (!file || content === undefined) {
      return NextResponse.json({ success: false, error: "File and content required" }, { status: 400 });
    }

    if (!ALLOWED_FILES.includes(file)) {
      return NextResponse.json({ success: false, error: "Invalid file name" }, { status: 400 });
    }

    const payload = { content: typeof content === "string" ? content : JSON.stringify(content), updatedAt: new Date().toISOString() };
    try {
      await kv.set(file, payload);
    } catch (err) {
      // fail-open fallback to legacy disk
      const logsDir = path.join(process.cwd(), "logs", "translator");
      if (!fs.existsSync(logsDir)) fs.mkdirSync(logsDir, { recursive: true });
      fs.writeFileSync(path.join(logsDir, file), payload.content, "utf-8");
      console.warn("[translator/save] DB write failed, fell back to disk:", err.message);
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Error saving file:", error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
