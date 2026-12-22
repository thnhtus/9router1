import { listWorkflows, updateWorkflow, getWorkflow } from "../db/repos/agentWorkflowsRepo.js";
import { startWorkflowRun } from "./workflowRunner.js";
import { createTriggerEvent } from "../db/repos/agentWorkflowEventsRepo.js";
import { WORKFLOW_TRIGGER_OUTCOMES } from "./workflowConfig.js";

let schedulerStarted = false;
let timer = null;

function parseField(field, min, max, names = null) {
  const out = new Set();
  const parts = String(field).trim().split(",");
  for (const part of parts) {
    if (!part) return null;
    const [base, stepStr] = part.split("/");
    const step = stepStr == null ? 1 : Number(stepStr);
    if (!Number.isInteger(step) || step <= 0) return null;
    let start = min;
    let end = max;
    const norm = (v) => {
      if (names && names[v.toLowerCase()] != null) return names[v.toLowerCase()];
      const n = Number(v);
      return Number.isInteger(n) ? n : NaN;
    };
    if (base === "*") {
      // full range
    } else if (base.includes("-")) {
      const [a, b] = base.split("-");
      start = norm(a);
      end = norm(b);
    } else {
      start = norm(base);
      end = stepStr == null ? start : max;
    }
    if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
    if (start < min || end > max || start > end) return null;
    for (let v = start; v <= end; v += step) out.add(v);
  }
  return out;
}

const DOW = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

export function parseCron5(expr) {
  const parts = String(expr || "").trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [minF, hourF, domF, monF, dowF] = parts;
  const minute = parseField(minF, 0, 59);
  const hour = parseField(hourF, 0, 23);
  const dayOfMonth = parseField(domF, 1, 31);
  const month = parseField(monF, 1, 12, MON);
  const dayOfWeek = parseField(dowF, 0, 7, DOW);
  if (!minute || !hour || !dayOfMonth || !month || !dayOfWeek) return null;
  // cron allows 7 as Sunday
  if (dayOfWeek.has(7)) { dayOfWeek.delete(7); dayOfWeek.add(0); }
  return { minute, hour, dayOfMonth, month, dayOfWeek, raw: parts.join(" ") };
}

export function isValidCron5(expr) {
  return !!parseCron5(expr);
}

function matchesCron(cron, date) {
  return cron.minute.has(date.getMinutes())
    && cron.hour.has(date.getHours())
    && cron.dayOfMonth.has(date.getDate())
    && cron.month.has(date.getMonth() + 1)
    && cron.dayOfWeek.has(date.getDay());
}

export function getNextCronRunAt(expr, fromDate = new Date()) {
  const cron = parseCron5(expr);
  if (!cron) return null;
  const d = new Date(fromDate.getTime());
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  // scan up to 366 days minute-by-minute ceiling (cheap enough for 1-min cron)
  const limit = 366 * 24 * 60;
  for (let i = 0; i < limit; i++) {
    if (matchesCron(cron, d)) return d.toISOString();
    d.setMinutes(d.getMinutes() + 1);
  }
  return null;
}

export async function runDueSchedules({ now = new Date(), deps = {} } = {}) {
  const list = deps.listWorkflows || listWorkflows;
  const start = deps.startWorkflowRun || startWorkflowRun;
  const save = deps.updateWorkflow || updateWorkflow;
  const recordEvent = deps.createTriggerEvent || createTriggerEvent;
  const workflows = await list();
  const due = [];
  for (const wf of workflows) {
    if (!wf?.enabled || wf.triggerType !== "schedule" || !wf.scheduleCron) continue;
    const cron = parseCron5(wf.scheduleCron);
    if (!cron) continue;
    const nextRunAt = wf.nextRunAt ? new Date(wf.nextRunAt) : null;
    const nowMs = now.getTime();
    const shouldRun = nextRunAt ? nextRunAt.getTime() <= nowMs : matchesCron(cron, now);
    if (!shouldRun) continue;
    due.push({ wf, cron });
  }

  const results = [];
  for (const { wf, cron } of due) {
    const next = getNextCronRunAt(wf.scheduleCron, now);
    try {
      const run = await start(wf.id, {
        input: { scheduledAt: now.toISOString(), cron: wf.scheduleCron },
        triggerType: "schedule",
      });
      await save(wf.id, { nextRunAt: next, lastFiredAt: now.toISOString(), lastRunStatus: run?.status || "queued" });
      await recordEvent({
        workflowId: wf.id,
        workflowName: wf.name,
        triggerType: "schedule",
        outcome: run?.status === "skipped" ? (run.skipReason || WORKFLOW_TRIGGER_OUTCOMES.SKIPPED_ALREADY_RUNNING) : WORKFLOW_TRIGGER_OUTCOMES.FIRED,
        reason: run?.status === "skipped" ? (run.skipReason || "skipped") : "scheduled run started",
        runId: run?.id || null,
        inputSummary: `cron=${wf.scheduleCron}`,
        meta: { nextRunAt: next },
      }).catch(() => {});
      results.push({ workflowId: wf.id, fired: run?.status !== "skipped", runId: run?.id || null, nextRunAt: next });
    } catch (err) {
      await save(wf.id, { nextRunAt: next }).catch(() => {});
      await recordEvent({
        workflowId: wf.id,
        workflowName: wf.name,
        triggerType: "schedule",
        outcome: WORKFLOW_TRIGGER_OUTCOMES.FAILED,
        reason: err?.message || String(err),
        inputSummary: `cron=${wf.scheduleCron}`,
        meta: { nextRunAt: next },
      }).catch(() => {});
      results.push({ workflowId: wf.id, fired: false, reason: err?.message || String(err) });
    }
  }
  return results;
}

export function startWorkflowScheduler({ intervalMs = 30000 } = {}) {
  if (schedulerStarted) return;
  schedulerStarted = true;
  const tick = async () => {
    try { await runDueSchedules(); } catch { /* fail-open */ }
  };
  timer = setInterval(tick, intervalMs);
  timer.unref?.();
  // initial delayed tick
  setTimeout(tick, 5000).unref?.();
}

export function stopWorkflowScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
  schedulerStarted = false;
}
