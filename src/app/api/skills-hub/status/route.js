import { NextResponse } from "next/server";
import { listMcpServers } from "@/lib/db/repos/mcpServersRepo.js";
import { ensureDefaultSkillProfile, listSkillProfiles } from "@/lib/db/repos/skillProfilesRepo.js";
import { getSkillsStoreDir, reconcileStoreWithDb } from "@/lib/skillsHub/store.js";
import { inspectAllSkillHarnesses } from "@/lib/skillsHub/harnessSync.js";
import { summarizeUnimportedLocalSkills } from "@/lib/skillsHub/importer.js";
import { findDuplicateSkills } from "@/shared/utils/skillDuplicates.js";
import { skillPickStats } from "@/lib/skillPickStats.js";
import { deadSkills } from "@/lib/skillsHub/budget.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await ensureDefaultSkillProfile();
    const [skills, profiles, mcpServers, pickStats24h, unimportedLocal, dead] = await Promise.all([
      reconcileStoreWithDb(),
      listSkillProfiles(),
      listMcpServers().catch(() => []),
      skillPickStats(24).catch(() => ({ hours: 24, bySource: [], topSkills: [], flows: [], categories: [] })),
      summarizeUnimportedLocalSkills().catch(() => ({ totalItems: 0, uniqueSlugs: 0, byHarness: [], sampleSlugs: [] })),
      deadSkills().catch(() => ({ days: 0, enabledCount: 0, pickedCount: 0, dead: [] })),
    ]);

    const harnesses = inspectAllSkillHarnesses();
    const installedHarnesses = harnesses.filter((h) => h.installed);
    const syncedHarnesses = installedHarnesses.filter((h) => h.synced);

    const byCategory = {};
    const bySource = {};
    let enabled = 0;
    let totalChars = 0;
    let enabledChars = 0;

    for (const s of skills) {
      byCategory[s.category] = (byCategory[s.category] || 0) + 1;
      bySource[s.sourceType] = (bySource[s.sourceType] || 0) + 1;
      totalChars += s.charCount || 0;
      if (s.enabled) {
        enabled++;
        enabledChars += s.charCount || 0;
      }
    }

    const dup = findDuplicateSkills(
      skills.map((s) => ({ key: s.id, name: s.slug, root: "hub", description: s.description }))
    );

    const skillsMcp = (mcpServers || []).find(
      (srv) => srv.transport === "builtin" && srv.config?.builtinId === "9router-skills"
    );
    const researchMcp = (mcpServers || []).find(
      (srv) => srv.transport === "builtin" && srv.config?.builtinId === "9router-research"
    );

    return NextResponse.json({
      storeDir: getSkillsStoreDir(),
      counts: {
        total: skills.length,
        enabled,
        byCategory,
        bySource,
      },
      budget: {
        totalChars,
        enabledChars,
        estTokens: Math.round(enabledChars / 4),
      },
      profileCount: profiles.length,
      harnessSummary: {
        installed: installedHarnesses.length,
        synced: syncedHarnesses.length,
      },
      duplicatesCount: dup.closePairs.length,
      pickStats24h,
      unimportedLocal,
      deadSkills: dead,
      mcpAdapter: {
        installed: Boolean(skillsMcp),
        enabled: Boolean(skillsMcp?.enabled),
        serverId: skillsMcp?.id || null,
      },
      researchMcp: {
        installed: Boolean(researchMcp),
        enabled: Boolean(researchMcp?.enabled),
        serverId: researchMcp?.id || null,
      },
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
