"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const SLICES = 7;
const CORNER = 12;
const EASE_OUT = "cubic-bezier(.22,1,.36,1)";
const STREAK_DUR = 1400;
const STREAK_PAUSE = 600;

/** Center layout constants (tile + label metrics). */
const CC = {
  ROW: 118,
  NODE: 136,
  GAP: 18,
  A: 176,
  D: 150,
  TC: 132,
  TOP: 14,
  BOTTOM: 24,
  PAD_X: 16,
  MAX_COLS: 4,
};

const TILE = { lead: 64, agent: 56, tool: 40 };
const LABEL_ROOM = { lead: 130, agent: 150, tool: 150 };

const STATUS_COLOR = {
  running: "#0ea5e9",
  succeeded: "#22c55e",
  failed: "#ef4444",
  queued: "#f59e0b",
  interrupted: "#f59e0b",
  stopped: "#94a3b8",
};

const ICONS = {
  lead: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M12 2 2 7l10 5 10-5-10-5z" />
      <path d="M2 17l10 5 10-5" />
      <path d="M2 12l10 5 10-5" />
    </svg>
  ),
  agent: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="3" y="3" width="18" height="18" rx="3" />
      <path d="M8 9h8M8 12h8M8 15h5" />
    </svg>
  ),
  tool: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
    </svg>
  ),
};

const STATE_LABEL = { failed: "Failed", queued: "Queued", interrupted: "Interrupted" };

const easeOut = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

function roundedPath(pts, r) {
  if (!pts || pts.length < 2) return "";
  let d = `M${pts[0].x},${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i - 1];
    const c = pts[i];
    const n = pts[i + 1];
    const d1 = Math.hypot(c.x - p.x, c.y - p.y);
    const d2 = Math.hypot(n.x - c.x, n.y - c.y);
    const rr = Math.min(r, d1 / 2, d2 / 2);
    const a = { x: c.x - ((c.x - p.x) / (d1 || 1)) * rr, y: c.y - ((c.y - p.y) / (d1 || 1)) * rr };
    const b = { x: c.x + ((n.x - c.x) / (d2 || 1)) * rr, y: c.y + ((n.y - c.y) / (d2 || 1)) * rr };
    d += ` L${a.x},${a.y} Q${c.x},${c.y} ${b.x},${b.y}`;
  }
  const last = pts[pts.length - 1];
  return `${d} L${last.x},${last.y}`;
}

function measure(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  }
  return cum;
}

function pointAt(pts, cum, d) {
  for (let i = 1; i < pts.length; i++) {
    if (d <= cum[i] || i === pts.length - 1) {
      const seg = cum[i] - cum[i - 1];
      const k = seg ? Math.max(0, Math.min(1, (d - cum[i - 1]) / seg)) : 0;
      return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * k, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * k };
    }
  }
  return pts[pts.length - 1];
}

function slicePts(pts, cum, d0, d1) {
  const total = cum[cum.length - 1];
  const a = Math.max(0, d0);
  const b = Math.min(total, d1);
  if (b - a < 0.5) return [];
  const out = [pointAt(pts, cum, a)];
  for (let i = 1; i < pts.length - 1; i++) if (cum[i] > a && cum[i] < b) out.push(pts[i]);
  out.push(pointAt(pts, cum, b));
  return out;
}

/** Left-to-right elbow: leave sideways, turn on a vertical bus, enter sideways. */
function routeH(a, b) {
  if (Math.abs(a.y - b.y) < 0.5 || Math.abs(a.x - b.x) < 1) return [a, b];
  const midX = a.x + (b.x - a.x) / 2;
  return [a, { x: midX, y: a.y }, { x: midX, y: b.y }, b];
}

function hueOf(id) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return `hsl(${Math.abs(h) % 360} 68% 52%)`;
}

const gridColumns = (n) => (n <= 3 ? 1 : n <= 8 ? 2 : 3);

/** Split weighted items into two sides, keeping order; lighter side gets the next item. */
function balanceSides(items, tolerance = 0.3) {
  const side = new Map();
  let right = 0;
  let left = 0;
  for (const it of items) {
    const s = right <= left ? 1 : -1;
    side.set(it.id, s);
    if (s === 1) right += it.weight;
    else left += it.weight;
  }
  for (let guard = 0; guard < items.length; guard++) {
    const diff = Math.abs(right - left);
    if (diff <= tolerance * Math.max(right, left)) break;
    const heavy = right >= left ? 1 : -1;
    let best = null;
    for (const it of items) {
      if (side.get(it.id) !== heavy) continue;
      const after = Math.abs(diff - 2 * it.weight);
      if (after >= diff) continue;
      const gain = diff - after;
      if (!best || gain > best.gain + 1e-9) best = { id: it.id, weight: it.weight, gain };
    }
    if (!best) break;
    side.set(best.id, heavy === 1 ? -1 : 1);
    if (heavy === 1) {
      right -= best.weight;
      left += best.weight;
    } else {
      left -= best.weight;
      right += best.weight;
    }
  }
  return side;
}

/**
 * Compact center layout: the lead sits vertically centred, its agents split left/right by subtree weight,
 * and each agent's tools pack into a grid beside it. Links into later columns run down a bus in the gap,
 * along a channel between rows, and drop into the tile, so they never cut through another tile or label.
 */
function layoutCenter(agents, avail, fixedH) {
  const blocks = agents.map((a) => {
    const n = (a.children || []).length;
    const cols = Math.min(CC.MAX_COLS, gridColumns(n));
    const rows = Math.max(1, Math.ceil(n / cols));
    return { id: a.id, n, cols, rows, height: Math.max(CC.NODE, rows * CC.ROW) };
  });

  const sides = balanceSides(blocks.map((b) => ({ id: b.id, weight: b.height + CC.GAP })));
  const onSide = (s) => blocks.filter((b) => sides.get(b.id) === s);
  const sideHeight = (list) => list.reduce((n, b) => n + b.height, 0) + Math.max(0, list.length - 1) * CC.GAP;

  const half = avail / 2;
  const reachOf = (b) => (b.n ? b.cols : 0);
  const sideWidth = (list) => {
    let w = CC.A + CC.D / 2;
    for (const b of list) {
      const k = reachOf(b);
      if (k) w = Math.max(w, CC.A + CC.D + (k - 1) * CC.TC + CC.TC / 2);
    }
    return w + CC.PAD_X;
  };
  const widthRight = sideWidth(onSide(1));
  const widthLeft = sideWidth(onSide(-1));
  const width = Math.max(avail, Math.ceil(widthLeft + widthRight));
  const leadX = width === avail && widthLeft <= half && widthRight <= half ? half : widthLeft + (width - widthLeft - widthRight) / 2;

  const bodyHeight = Math.max(sideHeight(onSide(1)), sideHeight(onSide(-1)), CC.NODE);
  const naturalHeight = Math.max(340, bodyHeight + CC.TOP + CC.BOTTOM);
  const canvasHeight = fixedH !== undefined ? Math.max(fixedH, naturalHeight) : naturalHeight;
  const bodyTop = Math.max(CC.TOP, (canvasHeight - bodyHeight) / 2);
  const leadY = Math.round(bodyTop + bodyHeight / 2);

  const pos = new Map([["9router", { x: leadX, y: leadY }]]);
  const routes = new Map();

  for (const s of [1, -1]) {
    const list = onSide(s);
    let y = leadY - sideHeight(list) / 2;
    const ax = leadX + s * CC.A;
    for (const b of list) {
      pos.set(b.id, { x: ax, y: y + b.height / 2 });
      const agent = agents.find((a) => a.id === b.id);
      const tools = agent?.children || [];
      if (tools.length) {
        const top = y + (b.height - b.rows * CC.ROW) / 2 + CC.ROW / 2;
        tools.forEach((id, i) => {
          const row = Math.floor(i / b.cols);
          const col = i % b.cols;
          pos.set(id, { x: ax + s * (CC.D + col * CC.TC), y: top + row * CC.ROW });
          if (col > 0) routes.set(id, { bus: s * (CC.D / 2), channel: -(CC.ROW / 2 - 21) });
        });
      }
      y += b.height + CC.GAP;
    }
  }

  return {
    width,
    height: Math.max(canvasHeight, ...[...pos.values()].map((p) => p.y + CC.BOTTOM)),
    pos,
    routes,
    rowGap: CC.ROW,
  };
}

/** Custom bus route for tools in later columns; null means "use the plain elbow". */
function routeFor(childId, routes, parent, child) {
  const r = routes.get(childId);
  if (!r) return null;
  const bx = parent.x + r.bus;
  const cy = child.y + r.channel;
  return [parent, { x: bx, y: parent.y }, { x: bx, y: cy }, { x: child.x, y: cy }, child];
}

/** Streaks that travel along active links. Owns its RAF so tiles never re-render per frame. */
function StreakLayer({ links, activeKeys }) {
  const [frame, setFrame] = useState(null);
  const raf = useRef(null);

  useEffect(() => {
    const active = links.filter((l) => activeKeys.includes(l.key));
    const measured = active.map((l) => {
      const cum = measure(l.pts);
      return { ...l, cum, total: cum[cum.length - 1] };
    });
    const starts = new Map();
    const loop = (now) => {
      if (!measured.length) {
        setFrame(null);
        raf.current = null;
        return;
      }
      const els = [];
      for (const link of measured) {
        if (!starts.has(link.key)) starts.set(link.key, now);
        const elapsed = (now - starts.get(link.key)) % (STREAK_DUR + STREAK_PAUSE);
        if (elapsed > STREAK_DUR) continue;
        const len = Math.min(56, link.total * 0.6);
        const head = easeOut(elapsed / STREAK_DUR) * (link.total + len);
        const glow = slicePts(link.pts, link.cum, head - len * 0.5, head);
        const segs = [];
        for (let i = 0; i < SLICES; i++) {
          const k = (i + 1) / SLICES;
          const part = slicePts(link.pts, link.cum, head - len + (i * len) / SLICES, head - len + ((i + 1) * len) / SLICES + 0.6);
          if (part.length < 2) continue;
          segs.push(
            <path
              key={`${link.key}-${i}`}
              d={`M${part.map((q) => `${q.x},${q.y}`).join(" L")}`}
              strokeWidth={0.8 + (1.6 - 0.8) * k}
              strokeOpacity={k * k * 0.75}
            />,
          );
        }
        const tip = head <= link.total ? pointAt(link.pts, link.cum, head) : null;
        els.push(
          <g key={link.key} style={{ stroke: link.hue, fill: "none", strokeLinecap: "round", strokeLinejoin: "round" }}>
            {glow.length > 1 && <path d={`M${glow.map((q) => `${q.x},${q.y}`).join(" L")}`} strokeWidth={1.6 * 2.6} strokeOpacity={0.12} />}
            {segs}
            {tip && <circle cx={tip.x} cy={tip.y} r={1.2} fill={link.hue} stroke="none" />}
          </g>,
        );
      }
      setFrame(els);
      raf.current = requestAnimationFrame(loop);
    };
    raf.current = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf.current);
  }, [links, activeKeys]);

  return <g>{frame}</g>;
}

function buildActors(runs) {
  const groups = new Map();
  for (const run of runs.slice(0, 24)) {
    const model = run.model || "unknown";
    if (!groups.has(model)) groups.set(model, []);
    groups.get(model).push(run);
  }
  const agents = [...groups.entries()].slice(0, 6).map(([model, list]) => {
    const reqItems = list.flatMap((run) => {
      const requests = Array.isArray(run.requests) && run.requests.length
        ? run.requests
        : [{ id: `run:${run.id}`, model: run.model, provider: "", status: run.status, tokens: run.tokensTotal, latencyMs: 0, error: run.error || "", at: run.updatedAt || run.createdAt, legacy: true }];
      return requests.slice(-8).map((request) => ({ run, request, nodeId: `request:${request.id}` }));
    });
    return {
      id: `model:${model}`,
      type: "agent",
      label: model.split("/").at(-1) || model,
      model,
      runs: list,
      reqItems,
      children: reqItems.slice(-8).map((x) => x.nodeId),
    };
  });
  const tools = agents.flatMap((agent) =>
    agent.reqItems.slice(-8).map(({ run, request, nodeId }) => ({
      id: nodeId,
      type: "tool",
      label: request.status === "failed" ? "failed" : request.status === "pending" ? (request.model?.split("/").at(-1) || "live request") : `${Number(request.tokens || 0).toLocaleString()} tok`,
      parent: agent.id,
      run,
      request,
    })),
  );
  return {
    actors: [{ id: "9router", type: "lead", label: "9router", model: "gateway", children: agents.map((a) => a.id) }, ...agents, ...tools],
    agents,
  };
}

export default function AgentGraph({ runs = [], onSelect }) {
  const [selected, setSelected] = useState(null);
  const [hot, setHot] = useState(null);
  const [available, setAvailable] = useState(1120);
  const [view, setView] = useState({ zoom: 1, x: 0, y: 0 });
  const stageRef = useRef(null);
  const drag = useRef(null);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const sync = () => setAvailable(Math.max(560, el.clientWidth - 24));
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const { actors, agents } = useMemo(() => buildActors(runs), [runs]);
  const layout = useMemo(() => layoutCenter(agents, available, 520), [agents, available]);
  const byId = useMemo(() => new Map(actors.map((a) => [a.id, a])), [actors]);

  const links = useMemo(() => {
    const out = [];
    for (const actor of actors) {
      for (const childId of actor.children || []) {
        const a = layout.pos.get(actor.id);
        const b = layout.pos.get(childId);
        if (!a || !b) continue;
        const pts = routeFor(childId, layout.routes, a, b) ?? routeH(a, b);
        out.push({ key: `${actor.id}->${childId}`, pts, hue: hueOf(childId) });
      }
    }
    return out;
  }, [actors, layout.pos, layout.routes]);

  const activeKeys = useMemo(() => {
    const keys = [];
    for (const actor of actors) {
      if (actor.type === "tool") {
        if (actor.request?.status === "pending") keys.push(`${actor.parent}->${actor.id}`);
        continue;
      }
      if (actor.type !== "agent") continue;
      if (actor.runs.some((r) => r.status === "running")) keys.push(`9router->${actor.id}`);
    }
    return keys;
  }, [actors]);

  const fit = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    const scale = Math.min(el.clientWidth / layout.width, el.clientHeight / layout.height) * 0.97;
    setView({ zoom: scale, x: (el.clientWidth - layout.width * scale) / 2, y: (el.clientHeight - layout.height * scale) / 2 });
  }, [layout.width, layout.height]);

  useEffect(() => {
    fit();
  }, [fit]);

  const onWheel = (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const rect = stageRef.current.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      setView((v) => {
        const zoom = Math.min(2, Math.max(0.3, v.zoom * (e.deltaY > 0 ? 0.94 : 1.06)));
        const k = zoom / v.zoom;
        return { zoom, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
      });
    } else {
      setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
    }
  };

  const onPointerDown = (e) => {
    if (e.target.closest("button")) return;
    drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e) => {
    if (!drag.current) return;
    setView((v) => ({ ...v, x: drag.current.vx + (e.clientX - drag.current.x), y: drag.current.vy + (e.clientY - drag.current.y) }));
  };
  const onPointerUp = () => {
    drag.current = null;
  };

  const focusSet = hot ? new Set([hot, ...(byId.get(hot)?.children || []), byId.get(hot)?.parent].filter(Boolean)) : null;

  const totalTokens = runs.reduce((s, r) => s + Number(r.tokensTotal || 0), 0);
  const failedCount = runs.filter((r) => r.status === "failed").length;
  const selectedActor = selected ? byId.get(selected) : null;
  const selectedPos = selected ? layout.pos.get(selected) : null;

  if (!actors.length) {
    return (
      <section className="rounded-2xl border bg-card p-6 text-center">
        <p className="text-sm font-medium">No agent activity yet</p>
        <p className="mt-1 text-xs text-muted-foreground">Start a model run to see it appear here.</p>
      </section>
    );
  }

  return (
    <section className="overflow-hidden rounded-2xl border bg-card" aria-label="Agent graph">
      <div className="flex min-h-12 items-center justify-between gap-3 border-b px-4 py-2">
        <div className="flex items-center gap-2">
          <span className="size-2 rounded-full bg-emerald-500" />
          <h2 className="text-sm font-semibold">Agent graph</h2>
          <span className="text-xs text-muted-foreground">
            {runs.length} runs · {totalTokens.toLocaleString()} tokens
          </span>
        </div>
        {failedCount > 0 && (
          <span className="rounded border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-xs font-medium text-red-600 dark:text-red-400">{failedCount} failed</span>
        )}
      </div>

      <div
        ref={stageRef}
        className="relative h-[520px] w-full cursor-grab touch-none overflow-hidden active:cursor-grabbing"
        style={{
          backgroundImage:
            "radial-gradient(circle at 1px 1px, color-mix(in srgb, var(--foreground) 12%, transparent) 1px, transparent 1.2px), linear-gradient(color-mix(in srgb, var(--foreground) 5%, transparent) 1px, transparent 1px), linear-gradient(90deg, color-mix(in srgb, var(--foreground) 5%, transparent) 1px, transparent 1px)",
          backgroundSize: "18px 18px, 90px 90px, 90px 90px",
        }}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onDoubleClick={fit}
      >
        <div className="absolute left-0 top-0 origin-top-left" style={{ transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.zoom})` }}>
          <svg className="absolute left-0 top-0 overflow-visible" style={{ width: layout.width, height: layout.height }} aria-hidden="true">
            <g>
              {links.map((l) => (
                <path key={l.key} d={roundedPath(l.pts, CORNER)} fill="none" stroke="color-mix(in srgb, var(--foreground) 11%, transparent)" strokeWidth="1.1" />
              ))}
            </g>
            <StreakLayer links={links} activeKeys={activeKeys} />
          </svg>

          {actors.map((actor) => {
            const p = layout.pos.get(actor.id);
            if (!p) return null;
            const size = TILE[actor.type];
            const hue = hueOf(actor.id);
            const run = actor.run;
            const request = actor.request;
            const status = request ? request.status : run?.status;
            const failed = status === "failed";
            const pending = status === "queued" || status === "interrupted" || status === "pending";
            const busy = actor.type === "agent" && (actor.runs.some((r) => r.status === "running") || actor.reqItems?.some((x) => x.request.status === "pending"));
            const flagged = actor.type === "agent"
              ? actor.runs.some((r) => r.delegationStatus === "flagged")
              : run?.delegationStatus === "flagged";
            const highRiskRun = actor.type === "agent"
              ? actor.runs.find((r) => r.riskMeta?.risk === "high")
              : (run?.riskMeta?.risk === "high" ? run : null);
            const isLead = actor.type === "lead";
            const dimmed = focusSet && !focusSet.has(actor.id);
            const isSelected = selected === actor.id;
            return (
              <div
                key={actor.id}
                className="absolute size-0"
                style={{ left: p.x, top: p.y, opacity: dimmed ? 0.3 : 1, transition: `opacity 160ms ${EASE_OUT}`, zIndex: isSelected ? 10 : undefined }}
              >
                <button
                  type="button"
                  aria-label={`${actor.label}, ${actor.type}${status ? `, ${status}` : ""}`}
                  aria-expanded={isSelected}
                  onClick={() => setSelected(isSelected ? null : actor.id)}
                  onMouseEnter={() => setHot(actor.id)}
                  onMouseLeave={() => setHot((h) => (h === actor.id ? null : h))}
                  onFocus={() => setHot(actor.id)}
                  onBlur={() => setHot((h) => (h === actor.id ? null : h))}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setSelected(null);
                  }}
                  className="absolute left-0 top-0 grid -translate-x-1/2 -translate-y-1/2 cursor-pointer place-items-center border bg-card"
                  style={{
                    width: size,
                    height: size,
                    borderRadius: isLead ? 16 : 14,
                    borderColor: failed || flagged
                      ? "#ef4444"
                      : pending || highRiskRun
                        ? "#f59e0b"
                        : isLead || busy
                          ? `color-mix(in srgb, ${hue} 50%, var(--border))`
                          : "color-mix(in srgb, var(--foreground) 9%, transparent)",
                    background: failed
                      ? "color-mix(in srgb, #ef4444 8%, var(--card))"
                      : pending
                        ? "color-mix(in srgb, #f59e0b 9%, var(--card))"
                        : actor.type === "agent"
                          ? `color-mix(in srgb, ${hue} 10%, var(--card))`
                          : "var(--card)",
                    boxShadow: isSelected
                      ? `0 0 0 3px var(--background), 0 0 0 5px ${hue}`
                      : isLead
                        ? `0 0 0 4px color-mix(in srgb, ${hue} 12%, transparent), 0 10px 28px -10px rgb(0 0 0 / 0.25)`
                        : "inset 0 1px 0 color-mix(in srgb, var(--foreground) 6%, transparent), 0 8px 20px -12px rgb(0 0 0 / 0.5)",
                    transition: `border-color 160ms ${EASE_OUT}, box-shadow 160ms ${EASE_OUT}`,
                  }}
                >
                  <span className="grid size-[52%] place-items-center [&>svg]:size-full" style={{ color: actor.type === "agent" || isLead ? hue : "var(--foreground)" }}>
                    {ICONS[actor.type]}
                  </span>
                  {failed && (
                    <span aria-hidden="true" className="absolute -right-1.5 -top-1.5 grid size-[18px] place-items-center rounded-full border-2 border-background bg-red-500 text-[10px] font-semibold text-red-950">
                      !
                    </span>
                  )}
                  {status === "succeeded" && !isLead && (
                    <span aria-hidden="true" className="absolute -right-1.5 -top-1.5 grid size-[18px] place-items-center rounded-full border-2 border-background bg-emerald-500 text-emerald-950">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="size-3">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    </span>
                  )}
                  {pending && (
                    <span aria-hidden="true" className="absolute -right-1.5 -top-1.5 grid size-[18px] place-items-center rounded-full border-2 border-background bg-amber-500 text-amber-950">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="size-3">
                        <circle cx="12" cy="12" r="9" />
                        <path d="M12 7v5l3 2" />
                      </svg>
                    </span>
                  )}
                  {flagged && (
                    <span
                      title="Delegation red-flag detected"
                      aria-hidden="true"
                      className="absolute -bottom-1.5 -left-1.5 grid size-[18px] place-items-center rounded-full border-2 border-background bg-red-500 text-[10px] font-bold text-white"
                    >
                      ⚑
                    </span>
                  )}
                  {highRiskRun && (
                    <span
                      title={`High-risk triage floor (L${highRiskRun.riskMeta?.level ?? "?"})`}
                      aria-hidden="true"
                      className="absolute -bottom-1.5 -right-1.5 rounded-full border-2 border-background bg-amber-500 px-1 text-[9px] font-bold leading-[14px] text-amber-950"
                    >
                      L{highRiskRun.riskMeta?.level ?? "!"}
                    </span>
                  )}
                </button>
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute left-0 flex w-max -translate-x-1/2 flex-col items-center rounded-md px-1.5 text-center"
                  style={{ top: size / 2 + 8, maxWidth: LABEL_ROOM[actor.type], background: "color-mix(in srgb, var(--background) 82%, transparent)" }}
                >
                  <div className="max-w-full truncate text-[12px] font-semibold">{actor.label}</div>
                  {failed || pending ? (
                    <div className="max-w-full truncate text-[11px] font-semibold" style={{ color: failed ? "#dc2626" : "#b45309" }}>
                      {STATE_LABEL[status]}
                    </div>
                  ) : actor.type === "agent" ? (
                    <div className="max-w-full truncate text-[11px] text-muted-foreground">
                      {actor.runs.length} {actor.runs.length === 1 ? "run" : "runs"}
                    </div>
                  ) : actor.type === "tool" && request ? (
                    <div className="max-w-full truncate text-[11px] text-muted-foreground">
                      {request.provider || request.model || "request"}
                    </div>
                  ) : run ? (
                    <div className="max-w-full truncate text-[11px] text-muted-foreground">{run.model?.split("/").at(-1)}</div>
                  ) : null}
                </div>
              </div>
            );
          })}

          {selectedActor && selectedPos && (
            <div
              role="dialog"
              aria-label={`${selectedActor.label} details`}
              className="absolute z-20 w-[360px] overflow-auto overscroll-contain rounded-2xl border bg-popover p-4 text-popover-foreground shadow-xl"
              style={{
                left: Math.max(8, Math.min(layout.width - 368, selectedPos.x - 180)),
                top: Math.max(8, Math.min(layout.height - 300, selectedPos.y + 60)),
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") setSelected(null);
              }}
            >
              <div className="mb-3 flex items-start justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold">{selectedActor.model || selectedActor.label}</p>
                  <p className="text-xs capitalize text-muted-foreground">{selectedActor.type}</p>
                </div>
                <button type="button" onClick={() => setSelected(null)} className="rounded px-1.5 text-muted-foreground hover:text-foreground" aria-label="Close details">
                  ×
                </button>
              </div>

              {selectedActor.request ? (
                <div className="grid gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="size-2 rounded-full" style={{ background: STATUS_COLOR[selectedActor.request.status] || "var(--muted-foreground)" }} />
                    <span className="capitalize">{selectedActor.request.status}</span>
                    <span className="text-muted-foreground">·</span>
                    <span>{Number(selectedActor.request.tokens || 0).toLocaleString()} tokens</span>
                    {selectedActor.request.latencyMs ? <><span className="text-muted-foreground">·</span><span>{Math.round(selectedActor.request.latencyMs)}ms</span></> : null}
                  </div>
                  <p className="break-all font-mono text-muted-foreground">
                    {[selectedActor.request.provider, selectedActor.request.model].filter(Boolean).join(" / ") || "upstream request"}
                  </p>
                  {selectedActor.request.error && <p className="text-red-600 dark:text-red-400">{selectedActor.request.error}</p>}
                  <p className="text-muted-foreground">at {selectedActor.request.at ? new Date(selectedActor.request.at).toLocaleTimeString() : "—"}</p>
                  <div className="flex justify-end gap-2 pt-1">
                    <button type="button" onClick={() => setSelected(null)} className="rounded-md border px-3 py-1.5 text-xs hover:bg-muted">
                      Done
                    </button>
                    {selectedActor.run && <button type="button" onClick={() => onSelect?.(selectedActor.run.id)} className="rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground hover:opacity-90">
                      Open run
                    </button>}
                  </div>
                </div>
              ) : selectedActor.run ? (
                <div className="grid gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="size-2 rounded-full" style={{ background: STATUS_COLOR[selectedActor.run.status] || "var(--muted-foreground)" }} />
                    <span className="capitalize">{selectedActor.run.status}</span>
                    <span className="text-muted-foreground">·</span>
                    <span>{Number(selectedActor.run.tokensTotal || 0).toLocaleString()} tokens</span>
                    {selectedActor.run.delegationStatus && (
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                          selectedActor.run.delegationStatus === "flagged"
                            ? "bg-red-500/15 text-red-600 dark:text-red-400"
                            : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                        }`}
                      >
                        {selectedActor.run.delegationStatus}
                      </span>
                    )}
                    {selectedActor.run.riskMeta?.risk === "high" && (
                      <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                        L{selectedActor.run.riskMeta.level ?? "?"} high
                      </span>
                    )}
                  </div>
                  {selectedActor.run.error && <p className="text-red-600 dark:text-red-400">{selectedActor.run.error}</p>}
                  <div>
                    <p className="mb-1 font-medium">Task</p>
                    <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-all rounded bg-muted/50 p-2 text-muted-foreground">
                      {selectedActor.run.prompt || selectedActor.run.task || ""}
                    </pre>
                  </div>
                  <div>
                    <p className="mb-1 font-medium">Output</p>
                    <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-muted/50 p-2 text-muted-foreground">{selectedActor.run.output || "—"}</pre>
                  </div>
                  <div className="flex justify-end gap-2 pt-1">
                    <button type="button" onClick={() => setSelected(null)} className="rounded-md border px-3 py-1.5 text-xs hover:bg-muted">
                      Done
                    </button>
                    <button type="button" onClick={() => onSelect?.(selectedActor.run.id)} className="rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground hover:opacity-90">
                      Open run
                    </button>
                  </div>
                </div>
              ) : (
                <div className="grid gap-1.5 text-xs">
                  <p className="text-muted-foreground">
                    {selectedActor.children?.length || 0} runs · {selectedActor.runs?.length || 0} records
                  </p>
                  {selectedActor.type === "lead" && <p className="text-muted-foreground">Every run leaves the gateway from here.</p>}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="absolute bottom-3 right-3 flex items-center gap-0.5 rounded-[10px] border bg-card/80 p-0.5" role="group" aria-label="Zoom">
          <button type="button" aria-label="Zoom out" className="rounded px-2 py-1 text-sm hover:bg-muted" onClick={() => setView((v) => ({ ...v, zoom: Math.max(0.3, v.zoom / 1.15) }))}>
            −
          </button>
          <button type="button" aria-label="Fit to frame" className="rounded px-2 py-1 text-xs hover:bg-muted" onClick={fit}>
            Fit
          </button>
          <button type="button" aria-label="Zoom in" className="rounded px-2 py-1 text-sm hover:bg-muted" onClick={() => setView((v) => ({ ...v, zoom: Math.min(2, v.zoom * 1.15) }))}>
            +
          </button>
        </div>
      </div>

      <ul className="sr-only">
        {actors.map((actor) => (
          <li key={actor.id}>
            {actor.label}, {actor.type}
            {actor.run?.status ? `, ${actor.run.status}` : ""}
            {actor.children?.length ? `. Linked to ${actor.children.map((c) => byId.get(c)?.label).filter(Boolean).join(", ")}` : ""}
          </li>
        ))}
      </ul>
    </section>
  );
}
