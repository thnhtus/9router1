// Migration 020: repair legacy comboTraces schema (id NULL/text, mixed startedAt).
function parseStartedAt(v) {
  if (typeof v === "number" && Number.isFinite(v)) return Math.trunc(v);
  const s = String(v ?? "").trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Math.trunc(Number(s));
  const t = Date.parse(s);
  return Number.isNaN(t) ? Date.now() : t;
}
const migration = {
  version: 22,
  name: "combo-trace-repair-v2",
  up(db) {
    const cols = db.all("PRAGMA table_info(comboTraces)");
    if (!cols?.length) return;
    const rows = db.all("SELECT rowid AS _rid, * FROM comboTraces ORDER BY rowid ASC") || [];
    if (!rows.length) return;
    const normalized = rows.map((r, i) => ({
      id: r.id != null && String(r.id).trim() !== "" ? String(r.id) : `legacy-combo-${r._rid ?? i}`,
      combo: r.combo,
      strategy: r.strategy,
      status: r.status,
      cost: Number(r.cost) || 0,
      attempts: r.attempts || "[]",
      startedAt: parseStartedAt(r.startedAt),
      endedAt: r.endedAt == null ? null : parseStartedAt(r.endedAt),
      level: r.level ?? null,
      levelSource: r.levelSource ?? null,
    }));
    normalized.sort((a, b) => b.startedAt - a.startedAt);
    const keep = normalized.slice(0, 100);
    const needsRebuild = String(cols.find((c) => c.name === "id")?.type || "").toUpperCase() !== "TEXT";
    if (!needsRebuild) {
      const tx = () => {
        db.run("DELETE FROM comboTraces");
        for (const row of keep.reverse()) {
          db.run(
            `INSERT INTO comboTraces(id, combo, strategy, status, cost, attempts, startedAt, endedAt, level, levelSource)
             VALUES(?,?,?,?,?,?,?,?,?,?)`,
            [row.id, row.combo, row.strategy, row.status, row.cost, row.attempts, row.startedAt, row.endedAt, row.level, row.levelSource],
          );
        }
      };
      if (db.transaction) db.transaction(tx); else tx();
      return;
    }
    // Legacy TEXT id schema: use a TEXT id table shape that retention queries can prune reliably.
    db.exec("CREATE TABLE IF NOT EXISTS comboTraces_repair (id TEXT PRIMARY KEY, combo TEXT NOT NULL, strategy TEXT NOT NULL, status TEXT NOT NULL, cost REAL DEFAULT 0, attempts TEXT NOT NULL DEFAULT '[]', startedAt INTEGER NOT NULL, endedAt INTEGER, level TEXT, levelSource TEXT)");
    for (const row of keep.reverse()) {
      db.run(
        `INSERT OR REPLACE INTO comboTraces_repair(id, combo, strategy, status, cost, attempts, startedAt, endedAt, level, levelSource)
         VALUES(?,?,?,?,?,?,?,?,?,?)`,
        [row.id, row.combo, row.strategy, row.status, row.cost, row.attempts, row.startedAt, row.endedAt, row.level, row.levelSource],
      );
    }
    db.exec("DROP TABLE comboTraces");
    db.exec("ALTER TABLE comboTraces_repair RENAME TO comboTraces");
    db.exec("CREATE INDEX IF NOT EXISTS idx_ct_started ON comboTraces(startedAt DESC)");
  },
};
export default migration;
