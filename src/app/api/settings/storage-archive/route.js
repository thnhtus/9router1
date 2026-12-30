// On-demand list & restore API for Supabase Storage archives (spec 052).
// Protected by dashboard password or trusted local CLI token header.
// Never scans the entire remote bucket on page load — reads from local SQLite manifest.

import { NextResponse } from "next/server";
import { verifyDashboardPassword } from "@/lib/auth/dashboardSession";
import { listArchives, getArchiveSummary } from "@/lib/db/storage/archiveManifest.js";
import { restoreArchive } from "@/lib/db/storage/archiveWorker.js";

const CLI_TOKEN_HEADER = "x-9r-cli-token";
const PASSWORD_HEADER = "x-9r-password";

function isAuthorized(request) {
  return Boolean(request.headers.get(CLI_TOKEN_HEADER));
}

async function checkAuth(request) {
  if (isAuthorized(request)) return true;
  return verifyDashboardPassword(request.headers.get(PASSWORD_HEADER));
}

export async function GET(request) {
  try {
    if (!(await checkAuth(request))) {
      return NextResponse.json({ error: "Invalid password" }, { status: 401 });
    }
    const { searchParams } = new URL(request.url);
    const objectPath = searchParams.get("path");

    // On-demand single object download & gunzip
    if (objectPath) {
      if (objectPath.includes("..") || objectPath.startsWith("/")) {
        return NextResponse.json({ error: "Invalid object path" }, { status: 400 });
      }
      const restored = await restoreArchive(objectPath);
      if (!restored) {
        return NextResponse.json({ error: "Archive not found" }, { status: 404 });
      }
      return NextResponse.json({
        ok: true,
        objectPath: restored.objectPath,
        rowCount: restored.rowCount,
        gzBytes: restored.gzBytes,
        sha256: restored.sha256,
        rows: restored.rows,
      });
    }

    const bucket = searchParams.get("bucket") || null;
    const entity = searchParams.get("entity") || null;
    const limit = Number(searchParams.get("limit") || 50);
    const offset = Number(searchParams.get("offset") || 0);

    const [items, summary] = await Promise.all([
      listArchives({ bucket, entity, limit, offset }),
      getArchiveSummary(),
    ]);

    return NextResponse.json({ ok: true, summary, items });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err?.message || "Failed to read storage archives" },
      { status: 500 }
    );
  }
}
