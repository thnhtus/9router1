const migration = {
  version: 11,
  name: "chat-workflow-automation",
  up(db) {
    const cols = db.all(`PRAGMA table_info(agentWorkflows)`);
    const existing = new Set((cols || []).map((c) => c?.name));
    if (!existing.has("chatFilter")) {
      db.exec(`ALTER TABLE agentWorkflows ADD COLUMN chatFilter TEXT DEFAULT NULL`);
    }
  },
};

export default migration;
