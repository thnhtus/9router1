// Migration 013: add autoSelect flag for chat-message automations.
const migration = {
  version: 13,
  name: "chat-workflow-autoselect",
  up(db) {
    const cols = db.all("PRAGMA table_info(agentWorkflows)");
    const existing = new Set(cols?.map((c) => c?.name) || []);
    if (!existing.has("autoSelect")) {
      db.exec("ALTER TABLE agentWorkflows ADD COLUMN autoSelect INTEGER NOT NULL DEFAULT 0");
    }
  },
};

export default migration;
