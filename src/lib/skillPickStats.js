import { getAdapter } from "@/lib/db/driver.js";
import { isPostgresEnabled, pgQuery } from "@/lib/db/postgres.js";
import { supabaseEnabled } from "@/lib/db/supabaseRest.js";
import { getSkillCatalog } from "@/lib/piSkills.js";
import { isBackendBackedOff, markBackendError, markBackendSuccess } from "@/lib/db/storage/resolver.js";
import { enqueueOutbox, registerOutboxHandler } from "@/lib/db/storage/outbox.js";
import { counterRemoteAvailable, counterRemoteEnv } from "@/lib/db/storage/hourlyCounter.js";
import { supaGet, supaRpc } from "@/lib/db/storage/remote.js";

const hourOf = (ms = Date.now()) => new Date(Math.floor(ms / 3600000) * 3600000).toISOString();
const ENTITY = "skillPickHourly";

async function sendRemoteInc({ hour, source, skill, picks, requests, withSkill }) {
  if (isPostgresEnabled() && !isBackendBackedOff(ENTITY, "postgres")) {
    try {
      const res = await pgQuery(
        `INSERT INTO "skillPickHourly"(hour, source, skill, picks, requests, "withSkill") VALUES($1,$2,$3,$4,$5,$6)
         ON CONFLICT(hour, source, skill) DO UPDATE SET
           picks = "skillPickHourly".picks + EXCLUDED.picks,
           requests = "skillPickHourly".requests + EXCLUDED.requests,
           "withSkill" = "skillPickHourly"."withSkill" + EXCLUDED."withSkill"`,
        [hour, source, skill, picks, requests, withSkill],
      );
      if (!res) throw new Error("postgres skillPickHourly write failed");
      markBackendSuccess(ENTITY, "postgres");
      return;
    } catch (err) {
      markBackendError(ENTITY, "postgres", err);
      if (!supabaseEnabled()) throw err;
    }
  }
  if (supabaseEnabled()) {
    await supaRpc(ENTITY, "skill_pick_hourly_inc", {
      p_hour: hour, p_source: source, p_skill: skill, p_picks: picks, p_requests: requests, p_with_skill: withSkill,
    });
    return;
  }
  throw new Error("no remote backend configured");
}

registerOutboxHandler(ENTITY, async (payload) => { await sendRemoteInc(payload); });

function writeSqliteInc(rows) {
  return getAdapter().then((a) => {
    a.transaction(() => {
      for (const r of rows) {
        a.run(
          `INSERT INTO skillPickHourly(hour, source, skill, picks, requests, withSkill) VALUES(?,?,?,?,?,?)
           ON CONFLICT(hour, source, skill) DO UPDATE SET
             picks = picks + excluded.picks, requests = requests + excluded.requests, withSkill = withSkill + excluded.withSkill`,
          [r.hour, r.source, r.skill, r.picks, r.requests, r.withSkill],
        );
      }
    });
  }).catch(() => {});
}

/** Record one pick attempt. skills = names actually injected (possibly empty). */
export async function recordSkillPick({ source, skills = [] }) {
  try {
    const hour = hourOf();
    const src = source || "unknown";
    const withSkill = skills.length ? 1 : 0;
    const names = [...new Set(skills.filter(Boolean))];
    const rows = [{ hour, source: src, skill: "", picks: 0, requests: 1, withSkill }];
    for (const name of names) rows.push({ hour, source: src, skill: name, picks: 1, requests: 0, withSkill: 0 });
    if (counterRemoteEnv()) {
      const queueFallback = async (err) => {
        if (err) markBackendError(ENTITY, isPostgresEnabled() ? "postgres" : "supabase", err);
        await writeSqliteInc(rows);
        for (const payload of rows) {
          enqueueOutbox({ entity: ENTITY, op: "inc", rowKey: `${hour}|${src}|${payload.skill}|${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, payload }).catch(() => {});
        }
      };
      if (!counterRemoteAvailable(ENTITY)) { await queueFallback(null); return; }
      try {
        for (const row of rows) await sendRemoteInc(row);
      } catch (err) {
        await queueFallback(err);
      }
      return;
    }
    await writeSqliteInc(rows);
  } catch {
    /* stats must never break routing */
  }
}

/** Aggregates for the last `hours` whole-hour buckets (current included). */
export async function skillPickStats(hours = 24) {
  const h = Math.min(Math.max(Number(hours) || 24, 1), 24 * 90);
  const since = hourOf(Date.now() - (h - 1) * 3600000);
  let rows = null;
  if (isPostgresEnabled()) {
    try {
      const res = await pgQuery(
        `SELECT source, skill, SUM(picks) AS picks, SUM(requests) AS requests, SUM("withSkill") AS "withSkill"
         FROM "skillPickHourly" WHERE hour >= $1 GROUP BY source, skill`, [since]);
      if (res?.rows) rows = res.rows;
    } catch { rows = null; }
  }
  if (!rows) {
    try {
      if (counterRemoteAvailable(ENTITY)) {
        const raw = await supaGet("skillPickHourly", `select=source,skill,picks,requests,with_skill&hour=gte.${encodeURIComponent(since)}`);
        if (Array.isArray(raw)) {
          const map = new Map();
          for (const r of raw) {
            const key = `${r.source}\n${r.skill}`;
            const cur = map.get(key) || { source: r.source, skill: r.skill, picks: 0, requests: 0, withSkill: 0 };
            cur.picks += Number(r.picks || 0); cur.requests += Number(r.requests || 0);
            cur.withSkill += Number(r.withSkill ?? r.with_skill ?? 0);
            map.set(key, cur);
          }
          rows = [...map.values()];
        }
      }
    } catch { rows = null; }
  }
  if (!rows) {
    const a = await getAdapter();
    rows = a.all(
      `SELECT source, skill, SUM(picks) AS picks, SUM(requests) AS requests, SUM(withSkill) AS withSkill
       FROM skillPickHourly WHERE hour >= ? GROUP BY source, skill`, [since]);
  }
  const bySource = [];
  const skillMap = new Map();
  const flows = [];
  for (const r of rows) {
    if (!r.skill) {
      bySource.push({ source: r.source, requests: r.requests || 0, withSkill: r.withSkill ?? r.with_skill ?? 0 });
    } else {
      skillMap.set(r.skill, (skillMap.get(r.skill) || 0) + (r.picks || 0));
      flows.push({ source: r.source, target: r.skill, n: r.picks || 0 });
    }
  }
  bySource.sort((a, b) => b.requests - a.requests);
  const topSkills = [...skillMap.entries()].map(([skill, picks]) => ({ skill, picks })).sort((a, b) => b.picks - a.picks).slice(0, 12);
  flows.sort((a, b) => b.n - a.n);
  let catalog = [];
  try { catalog = (await getSkillCatalog()).skills; } catch { catalog = []; }
  const catOf = new Map(catalog.map((s) => [s.name, s.category]));
  for (const f of flows) f.category = catOf.get(f.target) || "Other";
  const catMap = new Map();
  for (const f of flows) {
    const c = catMap.get(f.category) || { category: f.category, picks: 0, skills: 0 };
    c.picks += f.n; c.skills += 1; catMap.set(f.category, c);
  }
  const categories = [...catMap.values()].sort((a, b) => b.picks - a.picks);
  return { hours: h, bySource, topSkills, flows, categories };
}
