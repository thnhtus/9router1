import { NextResponse } from "next/server";
import { getCustomModels, getDisabledModels } from "@/lib/localDb";
import { AI_MODELS } from "@/shared/constants/config";
import { getProviderAlias } from "@/shared/constants/providers";
import { buildAllGroups, getGroupingSettings } from "@/lib/modelGroups.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const HEADERS = { "Cache-Control": "no-store" };

function serializeMember(fp) {
  return {
    fullId: fp.fullId,
    capSig: fp.capSig,
    accTier: fp.accTier,
    ctxBucket: fp.ctxBucket,
    contextWindow: fp.contextWindow,
    caps: {
      vision: !!fp.caps?.vision,
      reasoning: !!fp.caps?.reasoning,
      tools: !!fp.caps?.tools,
      pdf: !!fp.caps?.pdf,
      audioInput: !!fp.caps?.audioInput,
      videoInput: !!fp.caps?.videoInput,
      search: !!fp.caps?.search,
    },
  };
}

// GET /api/model-groups - read-only view of the current model grouping (FR-010)
export async function GET() {
  try {
    const [disabled, customModels, settings] = await Promise.all([
      getDisabledModels(),
      getCustomModels(),
      getGroupingSettings(),
    ]);

    const ids = [];
    const seen = new Set();

    for (const m of AI_MODELS) {
      if (!m?.provider || !m?.model) continue;
      const alias = getProviderAlias(m.provider) || m.provider;
      const list = disabled[alias] || disabled[m.provider] || [];
      if (list.includes(m.model)) continue;
      const fullId = `${alias}/${m.model}`;
      if (seen.has(fullId)) continue;
      seen.add(fullId);
      ids.push(fullId);
    }

    for (const m of customModels || []) {
      if (!m?.id || (m.kind || m.type || "llm") !== "llm") continue;
      const alias = getProviderAlias(m.providerAlias) || m.providerAlias;
      if (!alias) continue;
      if ((disabled[alias] || disabled[m.providerAlias] || []).includes(m.id)) continue;
      const fullId = `${alias}/${m.id}`;
      if (seen.has(fullId)) continue;
      seen.add(fullId);
      ids.push(fullId);
    }

    const groups = await buildAllGroups(ids);
    const serialized = groups
      .map((g) => ({
        groupKey: g.groupKey,
        sample: serializeMember(g.sample),
        memberCount: (g.members || []).length,
        members: (g.members || []).map(serializeMember),
      }))
      .sort((a, b) => b.memberCount - a.memberCount || a.groupKey.localeCompare(b.groupKey));

    return NextResponse.json(
      { ok: true, settings, totalModels: ids.length, groups: serialized },
      { headers: HEADERS }
    );
  } catch (error) {
    console.log("Error building model groups:", error);
    return NextResponse.json({ ok: false, error: error.message || "Failed to build model groups" }, { status: 500 });
  }
}
