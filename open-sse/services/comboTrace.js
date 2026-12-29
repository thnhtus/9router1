// In-memory ring of recent combo runs for the dashboard's Fallback Chain monitor.
// Backed by SQLite (comboTraces) so the last MAX runs survive restarts.
import { AsyncLocalStorage } from "node:async_hooks";
import { appendComboTrace, listRecentComboTraces } from "../../src/lib/db/repos/comboTracesRepo.js";

const MAX = 100;
// Difficulty levels and provenance labels recorded per run (spec 036).
const LEVELS = ["L1", "L2", "L3", "L4"];
const LEVEL_SOURCES = ["router", "fast-path", "heuristic"];
const canonLevel = (v) => (LEVELS.includes(v) ? v : null);
const canonSource = (v) => (LEVEL_SOURCES.includes(v) ? v : null);
// Carries the attempt being tried so saveRequestUsage can attach its cost.
const als = (globalThis.__comboTraceAls ??= new AsyncLocalStorage());
const store = (globalThis.__comboTraces ??= { seq: 0, runs: [], hydrated: false, hydrating: null });

function persistTrace(run) {
  // Fail-open: never block or throw on the hot path.
  try {
    appendComboTrace({
      combo: run.combo,
      strategy: run.strategy,
      status: run.status,
      cost: run.cost || 0,
      attempts: run.attempts,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      level: run.level ?? null,
      levelSource: run.levelSource ?? null,
    }).catch(() => {});
  } catch {
    // ignore
  }
}

async function hydrate() {
  if (store.hydrated) return;
  if (store.hydrating) return store.hydrating;
  store.hydrating = (async () => {
    try {
      const rows = await listRecentComboTraces(MAX);
      for (const row of rows.reverse()) {
        if (store.runs.some((r) => r.id === row.id && r._persisted)) continue;
        store.runs.push({ ...row, _persisted: true });
        store.seq = Math.max(store.seq, Number(row.id) || 0);
      }
      store.runs.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
      if (store.runs.length > MAX) store.runs.length = MAX;
    } catch {
      // fail-open
    } finally {
      store.hydrated = true;
      store.hydrating = null;
    }
  })();
  return store.hydrating;
}

export function startComboTrace(combo, strategy, models, meta = null) {
  hydrate().catch(() => {});
  const run = {
    id: ++store.seq,
    combo,
    strategy,
    startedAt: Date.now(),
    endedAt: null,
    status: "trying",
    cost: null,
    level: canonLevel(meta?.level),
    levelSource: canonSource(meta?.levelSource),
    attempts: models.map((model) => ({ model, status: "waiting", code: null, reason: null, ms: null, cost: null, tokens: null, assignment: null })),
  };
  // Spec 041 US4: one traceId per request (per combo run). All attempts of the run
  // share it so usageHistory/requestDetails rows for the request's attempts can be
  // grouped under a single traceId.
  run.traceId = String(run.id);
  for (const a of run.attempts) a.traceId = run.traceId;
  // Spec 035 T005: optional additive correlation/planner metadata. Stamped onto attempt
  // objects so it survives the fixed-column comboTraces persistence via the schemaless
  // attempts JSON (appendComboTrace stringifies the whole array); existing dashboard readers
  // ignore unknown keys. Best-effort and fail-open; never affects routing.
  if (meta) {
    try {
      // Spec 036: difficulty level + provenance are top-level run fields (not attempt JSON),
      // so they survive persistence and can be aggregated per level.
      if (meta.level != null) run.level = canonLevel(meta.level);
      if (meta.levelSource != null) run.levelSource = canonSource(meta.levelSource);
      if (meta.corr) for (const a of run.attempts) a.corr = String(meta.corr).slice(0, 80);
      if (meta.entry) for (const a of run.attempts) a.entry = String(meta.entry);
      if (Number.isFinite(Number(meta.cycleCount))) for (const a of run.attempts) a.cycleCount = Number(meta.cycleCount);
      if (Number.isFinite(Number(meta.continuationHops))) for (const a of run.attempts) a.continuationHops = Number(meta.continuationHops);
      if (meta.planner && run.attempts[0]) {
        Object.assign(run.attempts[0], {
          plannerModel: meta.planner.model ?? null,
          plannerBudgetMs: meta.planner.timeoutMs ?? null,
          plannerMaxTokens: meta.planner.maxTokens ?? null,
        });
      }
    } catch { /* tracing must never break the hot path */ }
  }
  store.runs.unshift(run);
  if (store.runs.length > MAX) store.runs.length = MAX;

  let t0 = 0;
  const end = (status) => {
    if (run.endedAt) return;
    run.status = status;
    run.endedAt = Date.now();
    for (const a of run.attempts) if (a.status === "waiting") a.status = "skipped";
    persistTrace(run);
  };
  return {
    // Run fn with attempt i as the usage target (cost lands even after the stream ends).
    run(i, fn) { return als.run({ run, i }, fn); },
    // model: the attempt switched to another model (orchestrate worker failover).
    trying(i, model) { t0 = Date.now(); Object.assign(run.attempts[i], { status: "trying", at: t0 }, model ? { model } : {}); },
    // record: why this subtask went to this worker ({need,label,rankTop,tier,proposed,resolution,reason}).
    assign(i, record) { if (record) Object.assign(run.attempts[i], { assignment: record }); },
    failed(i, code, reason, errKind = null) {
      if (!run.attempts[i]) return;
      Object.assign(run.attempts[i], { status: "failed", code: code ?? null, reason: reason ? String(reason).slice(0, 200) : null, kind: errKind ?? null, ms: Date.now() - (run.attempts[i].at ?? t0) });
    },
    // Record a candidate skipped by the context-limit pre-check (observability only;
    // does not touch member health or failure penalties).
    skipped(model, code, reason) {
      try {
        const i = run.attempts.length;
        run.attempts.push({ model, status: "waiting", code: null, reason: null, ms: null, cost: null, tokens: null, assignment: null, traceId: run.traceId });
        this.failed(i, code, reason);
      } catch { /* tracing must never break the hot path */ }
    },
    // note: additive debug metadata on one attempt (spec 034 probe state, spec 035 cycles).
    // Best-effort JSON only; never affects routing or the run status.
    note(i, record) {
      try {
        if (!record) return;
        if (i == null || i < 0) Object.assign(run, record);
        else if (run.attempts[i]) Object.assign(run.attempts[i], record);
      } catch { /* tracing must never break the hot path */ }
    },
    // keepOpen: parallel attempts (orchestrate) where one answer does not end the run.
    answered(i, keepOpen) { Object.assign(run.attempts[i], { status: "answered", ms: Date.now() - (run.attempts[i].at ?? t0) }); if (!keepOpen) end("answered"); },
    // Close a run whose attempts ran in parallel (orchestrate).
    end,
    // Returned without a usable answer from i (no-fallback error / all failed).
    finish(i, code, reason) { if (i != null && run.attempts[i]?.status === "trying") this.failed(i, code, reason); end("failed"); },
  };
}

// Called from saveRequestUsage; no-op outside a combo attempt.
export function recordComboCost(cost, tokens) {
  const ctx = als.getStore();
  if (!ctx || !Number.isFinite(cost)) return;
  const a = ctx.run.attempts[ctx.i];
  a.cost = (a.cost || 0) + cost;
  a.tokens = { in: tokens?.prompt_tokens || tokens?.input_tokens || 0, out: tokens?.completion_tokens || tokens?.output_tokens || 0 };
  ctx.run.cost = (ctx.run.cost || 0) + cost;
}

export const listComboTraces = () => {
  hydrate().catch(() => {});
  return store.runs;
};

/**
 * Aggregate failed-attempt cost over traces: how many attempts failed and how much
 * wall-clock they burned. This is the number that explains combo latency (FR-014);
 * a trace attempt is failed when its status is "failed".
 */
export function summarizeAttemptWaste(runs = listComboTraces()) {
  let requests = 0, failedAttempts = 0, wastedMs = 0;
  for (const run of runs || []) {
    if (!Array.isArray(run?.attempts)) continue;
    requests++;
    for (const a of run.attempts) {
      if (a?.status !== "failed") continue;
      failedAttempts++;
      wastedMs += Number(a.ms) || 0;
    }
  }
  return { requests, failedAttempts, wastedMs };
}
export function getCurrentCombo() { const ctx = als.getStore(); return ctx?.run?.combo || null; }

/** Record the effective per-member thinking decision on the current attempt (spec 047 FR-009). */
export function recordComboThinking(decision) {
  try {
    const ctx = als.getStore();
    if (!ctx?.run) return;
    const a = ctx.run.attempts?.[ctx.i];
    if (!a) return;
    a.thinking = {
      model: decision?.model ?? a.model ?? null,
      level: decision?.level ?? null,
      source: decision?.source ?? "inherited",
    };
  } catch { /* fail-open */ }
}

/** Spec 041 US4: traceId of the combo run (request) whose ALS context is active, or null. */
export function getCurrentTraceId() { const ctx = als.getStore(); return ctx?.run?.traceId || null; }

/**
 * Per-level latency summary over recent runs (spec 036 FR-008).
 * Pure: elapsed = (endedAt ?? now) - startedAt; runs with no level bucket under "unknown".
 */
export function summarizeTraces(runs = listComboTraces(), now = Date.now()) {
  const empty = () => ({ count: 0, avgMs: null, maxMs: null });
  const byLevel = { L1: empty(), L2: empty(), L3: empty(), L4: empty(), unknown: empty() };
  const byComboLevel = {};
  // Legacy rows may store ISO timestamps instead of epoch ms; coerce both, never NaN.
  const toMs = (v) => {
    if (v == null || v === "") return NaN;
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n;
    const d = Date.parse(String(v));
    return Number.isFinite(d) ? d : NaN;
  };
  const add = (bucket, ms) => {
    bucket.count += 1;
    if (!Number.isFinite(ms)) return; // malformed timestamps: count the run, skip latency
    bucket.maxMs = bucket.maxMs == null ? ms : Math.max(bucket.maxMs, ms);
    bucket.totalMs = (bucket.totalMs || 0) + ms;
    bucket.avgMs = Math.round(bucket.totalMs / (bucket._n = (bucket._n || 0) + 1));
  };
  for (const run of runs || []) {
    if (!run) continue;
    const start = toMs(run.startedAt);
    const end = run.endedAt == null ? now : toMs(run.endedAt);
    const ms = Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : NaN;
    const level = LEVELS.includes(run.level) ? run.level : "unknown";
    add(byLevel[level], ms);
    const combo = String(run.combo ?? "unknown");
    byComboLevel[combo] ||= { L1: empty(), L2: empty(), L3: empty(), L4: empty(), unknown: empty() };
    add(byComboLevel[combo][level], ms);
  }
  for (const b of Object.values(byLevel)) { delete b.totalMs; delete b._n; }
  for (const perCombo of Object.values(byComboLevel)) for (const b of Object.values(perCombo)) { delete b.totalMs; delete b._n; }
  return { byLevel, byComboLevel };
}
