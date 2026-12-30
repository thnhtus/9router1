// Migration registry — append new entries when schema changes.
// Each migration: { version: number, name: string, up(db): void }
// Versions MUST be unique and monotonically increasing.
import m001 from "./001-initial.js";
import m002 from "./002-files-to-db.js";
import m003 from "./003-gemini-web-model-ids.js";
import m004 from "./004-response-cache.js";
import m005 from "./005-bounded-delegation.js";
import m006 from "./006-unified-model-agents-delegation.js";
import m007 from "./007-response-cache-v3.js";
import m008 from "./008-response-cache-v4.js";
import m009 from "./009-semantic-cache-safety.js";
import m010 from "./010-agent-workflows.js";
import m011 from "./011-chat-workflow-automation.js";
import m012 from "./012-state-persistence-to-db.js";
import m013 from "./013-chat-workflow-autoselect.js";
import m014 from "./014-mcp-call-hourly-source.js";
import m015 from "./015-agent-memory-entry-key.js";
import m016 from "./016-combo-trace-level.js";
import m017 from "./017-workflow-reliability.js";
import m018 from "./018-combo-thinking-config.js";
import m019 from "./019-storage-offload.js";
import m020 from "./020-combo-trace-repair.js";
import m022 from "./022-combo-trace-repair-v2.js";
import m023 from "./023-storage-archives.js";

export const MIGRATIONS = [m001, m002, m003, m004, m005, m006, m007, m008, m009, m010, m011, m012, m013, m014, m015, m016, m017, m018, m019, m020, m022, m023].sort((a, b) => a.version - b.version);

export function latestVersion() {
  return MIGRATIONS.length ? MIGRATIONS[MIGRATIONS.length - 1].version : 0;
}
