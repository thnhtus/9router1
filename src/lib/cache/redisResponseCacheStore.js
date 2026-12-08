import net from "node:net";
import tls from "node:tls";
import { createResponseCacheStoreAdapter } from "../db/repos/responseCacheRepo.js";

const KEY_PREFIX = "9router:rc:v4:";
const INDEX_KEY = `${KEY_PREFIX}index`;
const TELEMETRY_PREFIX = `${KEY_PREFIX}tel:`;

function parseRedisUrl(rawUrl) {
  const u = new URL(rawUrl);
  const isTls = u.protocol === "rediss:";
  const host = u.hostname || "127.0.0.1";
  const port = Number(u.port) || 6379;
  const password = u.password ? decodeURIComponent(u.password) : "";
  const username = u.username ? decodeURIComponent(u.username) : "";
  const db = u.pathname && u.pathname.length > 1 ? Number(u.pathname.slice(1)) || 0 : 0;
  return { isTls, host, port, username, password, db };
}

function encodeResp(args) {
  let out = `*${args.length}\r\n`;
  for (const arg of args) {
    const str = String(arg);
    const bufLen = Buffer.byteLength(str, "utf8");
    out += `$${bufLen}\r\n${str}\r\n`;
  }
  return out;
}

function parseRespReply(buf, offset = 0) {
  if (offset >= buf.length) return null;
  const prefix = String.fromCharCode(buf[offset]);
  const lineEnd = buf.indexOf("\r\n", offset);
  if (lineEnd === -1) return null;
  const line = buf.slice(offset + 1, lineEnd).toString("utf8");

  if (prefix === "+") return { value: line, next: lineEnd + 2 };
  if (prefix === "-") return { error: new Error(line), next: lineEnd + 2 };
  if (prefix === ":") return { value: Number(line), next: lineEnd + 2 };
  if (prefix === "$") {
    const len = Number(line);
    if (len === -1) return { value: null, next: lineEnd + 2 };
    const start = lineEnd + 2;
    const end = start + len;
    if (buf.length < end + 2) return null;
    return { value: buf.slice(start, end).toString("utf8"), next: end + 2 };
  }
  if (prefix === "*") {
    const count = Number(line);
    if (count === -1) return { value: null, next: lineEnd + 2 };
    const arr = [];
    let cur = lineEnd + 2;
    for (let i = 0; i < count; i++) {
      const item = parseRespReply(buf, cur);
      if (!item) return null;
      if (item.error) return item;
      arr.push(item.value);
      cur = item.next;
    }
    return { value: arr, next: cur };
  }
  return { error: new Error(`Unexpected RESP prefix: ${prefix}`), next: buf.length };
}

async function execRedisCommands(redisUrl, commands, timeoutMs = 1500) {
  const cfg = parseRedisUrl(redisUrl);
  const preamble = [];
  if (cfg.password) {
    preamble.push(cfg.username ? ["AUTH", cfg.username, cfg.password] : ["AUTH", cfg.password]);
  }
  if (cfg.db > 0) preamble.push(["SELECT", cfg.db]);
  const allCmds = [...preamble, ...commands];

  return new Promise((resolve, reject) => {
    const sock = cfg.isTls
      ? tls.connect({ host: cfg.host, port: cfg.port, rejectUnauthorized: false })
      : net.connect({ host: cfg.host, port: cfg.port });

    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error("Redis command timeout"));
    }, timeoutMs);

    let buffer = Buffer.alloc(0);
    const results = [];
    let settled = false;

    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.end();
      if (err) reject(err);
      else resolve(val);
    };

    sock.on("error", (err) => finish(err));
    sock.on("connect", () => {
      const payload = allCmds.map(encodeResp).join("");
      sock.write(payload);
    });
    sock.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (results.length < allCmds.length) {
        const parsed = parseRespReply(buffer, 0);
        if (!parsed) break;
        buffer = buffer.slice(parsed.next);
        if (parsed.error) return finish(parsed.error);
        results.push(parsed.value);
      }
      if (results.length >= allCmds.length) {
        finish(null, results.slice(preamble.length));
      }
    });
  });
}

function toHourKey(ts = Date.now()) {
  return new Date(ts).toISOString().slice(0, 13);
}

/**
 * Distributed Redis/Valkey L2 store adapter (zero external deps, fail-open).
 * Falls back to SQLite adapter if Redis is unreachable or unconfigured.
 */
export function createRedisResponseCacheStoreAdapter(redisUrl) {
  const fallback = createResponseCacheStoreAdapter();

  return {
    async get(key) {
      if (!redisUrl || !key) return fallback.get(key);
      try {
        const [raw] = await execRedisCommands(redisUrl, [["GET", `${KEY_PREFIX}item:${key}`]]);
        if (!raw) return null;
        const entry = JSON.parse(raw);
        if (!entry || entry.expiresAt <= Date.now()) {
          execRedisCommands(redisUrl, [["DEL", `${KEY_PREFIX}item:${key}`], ["SREM", INDEX_KEY, key]]).catch(() => {});
          return null;
        }
        entry.hitCount = (Number(entry.hitCount) || 0) + 1;
        entry.lastAccessedAt = Date.now();
        entry.layer = "l2";
        const ttlSec = Math.max(1, Math.ceil((entry.expiresAt - Date.now()) / 1000));
        execRedisCommands(redisUrl, [["SETEX", `${KEY_PREFIX}item:${key}`, ttlSec, JSON.stringify(entry)]]).catch(() => {});
        return entry;
      } catch {
        return fallback.get(key);
      }
    },

    async set(key, entry) {
      if (!redisUrl || !key || !entry) return fallback.set(key, entry);
      try {
        const ttlSec = Math.max(1, Math.ceil(((entry.expiresAt || Date.now() + 300000) - Date.now()) / 1000));
        const payload = JSON.stringify({ ...entry, layer: "l2" });
        await execRedisCommands(redisUrl, [
          ["SETEX", `${KEY_PREFIX}item:${key}`, ttlSec, payload],
          ["SADD", INDEX_KEY, key],
        ]);
        return true;
      } catch {
        return fallback.set(key, entry);
      }
    },

    async del(key) {
      if (!redisUrl || !key) return fallback.del(key);
      try {
        await execRedisCommands(redisUrl, [["DEL", `${KEY_PREFIX}item:${key}`], ["SREM", INDEX_KEY, key]]);
        return true;
      } catch {
        return fallback.del(key);
      }
    },

    async deleteByFilter({ key, provider, model } = {}) {
      if (!redisUrl) return fallback.deleteByFilter({ key, provider, model });
      try {
        if (key && !provider && !model) {
          const [deleted] = await execRedisCommands(redisUrl, [
            ["DEL", `${KEY_PREFIX}item:${key}`],
            ["SREM", INDEX_KEY, key],
          ]);
          return Number(deleted) || 0;
        }
        const { entries } = await this.listEntries({ provider, model, limit: 200, offset: 0 });
        if (!entries.length) return 0;
        const cmds = [];
        for (const e of entries) {
          cmds.push(["DEL", `${KEY_PREFIX}item:${e.key}`], ["SREM", INDEX_KEY, e.key]);
        }
        await execRedisCommands(redisUrl, cmds);
        return entries.length;
      } catch {
        return fallback.deleteByFilter({ key, provider, model });
      }
    },

    async listEntries({ q = "", provider = "", model = "", limit = 50, offset = 0 } = {}) {
      if (!redisUrl) return fallback.listEntries({ q, provider, model, limit, offset });
      try {
        const [keys] = await execRedisCommands(redisUrl, [["SMEMBERS", INDEX_KEY]]);
        if (!Array.isArray(keys) || keys.length === 0) return { entries: [], total: 0 };
        const gets = keys.slice(0, 200).map((k) => ["GET", `${KEY_PREFIX}item:${k}`]);
        const raws = await execRedisCommands(redisUrl, gets);
        const t = Date.now();
        const needle = String(q || "").trim().toLowerCase();
        const out = [];
        for (let i = 0; i < raws.length; i++) {
          const raw = raws[i];
          if (!raw) continue;
          const e = JSON.parse(raw);
          if (!e || e.expiresAt <= t) continue;
          if (provider && e.provider !== provider) continue;
          if (model && e.model !== model) continue;
          const k = keys[i];
          if (needle && !`${k} ${e.provider || ""} ${e.model || ""}`.toLowerCase().includes(needle)) continue;
          out.push({
            key: k,
            provider: e.provider || "",
            model: e.model || "",
            sourceFormat: e.sourceFormat || "",
            layer: "l2",
            bodyEncoding: "none",
            bytes: Number(e.bytes) || 0,
            rawBytes: Number(e.rawBytes) || Number(e.bytes) || 0,
            hitCount: Number(e.hitCount) || 0,
            createdAt: Number(e.createdAt) || 0,
            expiresAt: Number(e.expiresAt) || 0,
            lastAccessedAt: Number(e.lastAccessedAt) || 0,
          });
        }
        out.sort((a, b) => b.lastAccessedAt - a.lastAccessedAt);
        return { entries: out.slice(offset, offset + limit), total: out.length };
      } catch {
        return fallback.listEntries({ q, provider, model, limit, offset });
      }
    },

    async listSemanticCandidates({ sourceFormat = "", limit = 100 } = {}) {
      if (!redisUrl) return fallback.listSemanticCandidates({ sourceFormat, limit });
      try {
        const [keys] = await execRedisCommands(redisUrl, [["SMEMBERS", INDEX_KEY]]);
        if (!Array.isArray(keys) || keys.length === 0) return [];
        const gets = keys.slice(0, limit).map((k) => ["GET", `${KEY_PREFIX}item:${k}`]);
        const raws = await execRedisCommands(redisUrl, gets);
        const t = Date.now();
        const out = [];
        for (let i = 0; i < raws.length; i++) {
          if (!raws[i]) continue;
          const e = JSON.parse(raws[i]);
          if (!e || e.expiresAt <= t || !Array.isArray(e.embedding)) continue;
          if (sourceFormat && e.sourceFormat !== sourceFormat) continue;
          out.push({
            key: keys[i],
            tenantId: e.tenantId || "anon",
            provider: e.provider || "",
            model: e.model || "",
            sourceFormat: e.sourceFormat || "",
            expiresAt: Number(e.expiresAt) || 0,
            embedding: e.embedding,
          });
        }
        return out;
      } catch {
        return fallback.listSemanticCandidates({ sourceFormat, limit });
      }
    },

    async clear() {
      if (!redisUrl) return fallback.clear();
      try {
        const [keys] = await execRedisCommands(redisUrl, [["SMEMBERS", INDEX_KEY]]);
        if (Array.isArray(keys) && keys.length > 0) {
          const cmds = keys.map((k) => ["DEL", `${KEY_PREFIX}item:${k}`]);
          cmds.push(["DEL", INDEX_KEY]);
          await execRedisCommands(redisUrl, cmds);
        }
        return true;
      } catch {
        return fallback.clear();
      }
    },

    async stats() {
      if (!redisUrl) return fallback.stats();
      try {
        const { entries } = await this.listEntries({ limit: 200, offset: 0 });
        const totalBytes = entries.reduce((s, e) => s + (e.bytes || 0), 0);
        const rawBytes = entries.reduce((s, e) => s + (e.rawBytes || e.bytes || 0), 0);
        return { size: entries.length, totalBytes, rawBytes };
      } catch {
        return fallback.stats();
      }
    },

    async recordTelemetry(delta = {}) {
      if (!redisUrl) return fallback.recordTelemetry(delta);
      try {
        const hk = `${TELEMETRY_PREFIX}${toHourKey()}`;
        const cmds = [];
        for (const field of ["hits", "l1Hits", "l2Hits", "misses", "bypasses", "singleflightJoined", "savedPromptTokens", "savedCompletionTokens"]) {
          const val = Number(delta[field]) || 0;
          if (val !== 0) cmds.push(["HINCRBY", hk, field, val]);
        }
        if (Number(delta.savedCost)) {
          cmds.push(["HINCRBYFLOAT", hk, "savedCost", Number(delta.savedCost)]);
        }
        if (cmds.length > 0) await execRedisCommands(redisUrl, cmds);
        return true;
      } catch {
        return fallback.recordTelemetry(delta);
      }
    },

    async getTelemetry(period = "all") {
      return fallback.getTelemetry(period);
    },
  };
}
