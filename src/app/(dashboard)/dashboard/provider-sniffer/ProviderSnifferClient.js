"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { Button, Input, Badge, Modal } from "@/shared/components";
import ProviderIcon from "@/shared/components/ProviderIcon";

const STATUS_BADGE = {
  candidate: { variant: "warning", label: "Candidate" },
  verified: { variant: "success", label: "Verified" },
  registered: { variant: "info", label: "Registered" },
  ignored: { variant: "default", label: "Ignored" },
  failed: { variant: "error", label: "Failed" },
};

// A genuine (recurring) free tier, a one-time trial credit and "no free access" are three
// different things — collapsing them into yes/no hid the distinction the audit cares about.
const FREE_BADGE = {
  free: { variant: "success", label: "Free tier", icon: "check_circle" },
  trial: { variant: "warning", label: "Trial credit", icon: "hourglass_top" },
  none: { variant: "error", label: "No free tier", icon: "credit_card_off" },
  unknown: { variant: "default", label: "Not checked", icon: "help_outline" },
};

function freeKind(fc) {
  if (!fc) return "unknown";
  if (fc.freeTier === "trial") return "trial";
  if (fc.freeTier === "free" || (fc.freeTier === undefined && fc.freeUsable === "yes")) return "free";
  if (fc.freeUsable === "no") return "none";
  return "unknown";
}

const FILTERS = ["all", "candidate", "verified", "registered", "failed", "ignored"];
const FREE_FILTERS = [
  { id: "any", label: "Any free status" },
  { id: "free", label: "Free tier" },
  { id: "trial", label: "Trial credit" },
  { id: "none", label: "No free tier" },
  { id: "unknown", label: "Not checked" },
];

const TILES = [
  { id: "all", key: "total", label: "Total Scanned", tone: "text-foreground", icon: "radar" },
  { id: "candidate", key: "candidate", label: "Candidates", tone: "text-warning", icon: "troubleshoot" },
  { id: "verified", key: "verified", label: "Verified", tone: "text-success", icon: "verified" },
  { id: "registered", key: "registered", label: "In Registry", tone: "text-info", icon: "inventory_2" },
  { id: "failed", key: "failed", label: "Failed / Down", tone: "text-danger", icon: "error" },
  { id: "ignored", key: "ignored", label: "Ignored", tone: "text-muted-foreground", icon: "visibility_off" },
];

const fmtTime = (v) => (v ? new Date(v).toLocaleString() : "—");
const shortTime = (v) => {
  if (!v) return "—";
  const d = new Date(v);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString();
};
const truncate = (s, n = 44) => (!s ? "" : s.length > n ? `${s.slice(0, n - 1)}…` : s);

function modelCount(p) {
  return Array.isArray(p.models) ? p.models.length : 0;
}

function compare(a, b, key) {
  const val = (p) => {
    if (key === "name") return (p.name || p.id || "").toLowerCase();
    if (key === "status") return p.status || "";
    if (key === "free") return p.freeCheck?.freeUsable || "unknown";
    if (key === "models") return modelCount(p);
    if (key === "addedAt") return p.addedAt ? Date.parse(p.addedAt) : 0;
    if (key === "verified") return p.lastVerifiedAt ? Date.parse(p.lastVerifiedAt) : 0;
    if (key === "source") return (p.discoveredFrom || "").toLowerCase();
    return "";
  };
  const x = val(a);
  const y = val(b);
  if (typeof x === "number" && typeof y === "number") return x - y;
  return String(x).localeCompare(String(y));
}

// POST helper for the orchestrated scan job (toast-driven, no alert spam).
async function apiPostJson(body) {
  const res = await fetch("/api/provider-sniffer", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}

export default function ProviderSnifferClient() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("all");
  const [freeFilter, setFreeFilter] = useState("any");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState({ key: "addedAt", dir: -1 });
  const [detailId, setDetailId] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [testKey, setTestKey] = useState("");
  const [draftModal, setDraftModal] = useState({ open: false, code: "", filename: "", provider: null });
  const [addModal, setAddModal] = useState(false);
  const [forceBusy, setForceBusy] = useState(false);
  // Combined Scan → Logos → Check-free job; null = toast hidden, active = running.
  const [scanJob, setScanJob] = useState(null);

  // Form for manual add
  const [newProv, setNewProv] = useState({
    id: "",
    name: "",
    baseUrl: "",
    validateUrl: "",
    format: "openai",
    notice: "",
    noAuth: false,
  });

  const loadData = useCallback(async () => {
    try {
      const res = await fetch("/api/provider-sniffer");
      if (res.ok) {
        const json = await res.json();
        setData(json);
      }
    } catch {
      // silent
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadData();
  }, [loadData]);

  const handleAction = async (action, id, payload = {}) => {
    setBusyId(id || action);
    try {
      const res = await fetch("/api/provider-sniffer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id, ...payload }),
      });
      const json = await res.json();
      if (res.ok) {
        if (action === "crawlLogos") {
          alert(`Logos: ${json.fetched} fetched, ${json.skipped} already present, ${json.failed} failed.`);
          await loadData();
        } else if (action === "install") {
          alert(`Installed to open-sse/providers/registry/${json.filename} — restart the server to load it.`);
          setDraftModal({ open: false, code: "", filename: "", provider: null });
          await loadData();
        } else if (action === "generateDraft") {
          setDraftModal({
            open: true,
            code: json.draftCode,
            filename: json.filename,
            provider: id,
          });
        } else if (action === "checkFreeAll") {
          const r = json.results;
          alert(`Checked ${r.checked}, skipped ${r.skipped} (already free-usable).`);
          await loadData();
        } else if (action === "checkFree") {
          const v = json.verdict;
          if (v?.freeUsable === "yes") alert(`✅ Free usable without billing (${v.source}, confidence ${v.confidence ?? "n/a"}).`);
          else if (v?.freeUsable === "no") alert(`❌ Needs billing (${v.source}). Install blocked unless forced.`);
          else alert(`? ${v?.error ? `Jev unavailable, heuristic: ` : "Unknown — "}${v?.freeUsable} (${v?.source}).`);
          await loadData();
        } else {
          await loadData();
        }
      } else {
        alert(json.error || "Action failed");
      }
    } catch (e) {
      alert(e.message);
    } finally {
      setBusyId(null);
    }
  };

  const handleAddSubmit = async (e) => {
    e.preventDefault();
    if (!newProv.id || !newProv.baseUrl) {
      alert("ID & BaseURL are required");
      return;
    }
    await handleAction("add", null, { providerData: newProv });
    setAddModal(false);
    setNewProv({ id: "", name: "", baseUrl: "", validateUrl: "", format: "openai", notice: "", noAuth: false });
  };

  // One-click Scan Free-LLM: catalog scan → logo crawl → free-tier check. The
  // free check runs per provider (not the all-in-one batch) so the toast shows
  // real progress and every verdict is persisted immediately; the batch endpoint
  // writes once at the end and loses all verdicts on a mid-run timeout/EPIPE.
  const runScanAll = async () => {
    if (scanJob?.active) return;
    setScanJob({
      active: true, error: null,
      scanStatus: "running", scanText: "Đang tải catalog free-llm.com…",
      logosStatus: "pending", logosText: "",
      freeStatus: "pending", freeText: "",
      index: 0, total: 0, current: "",
      checked: 0, skipped: 0, yes: 0, no: 0, unknown: 0,
    });

    // 1) Catalog scan — adds new candidates + backfills date-added.
    try {
      const r = await apiPostJson({ action: "scan" });
      setScanJob((prev) => ({ ...prev, scanStatus: "done", scanText: `+${r.added ?? 0} mới · ${r.scanned ?? 0} providers trong catalog` }));
    } catch (e) {
      setScanJob((prev) => ({ ...prev, scanStatus: "error", scanText: e.message }));
    }

    // 2) Crawl logos (backend skips files already on disk).
    setScanJob((prev) => ({ ...prev, logosStatus: "running", logosText: "Đang tải favicon/logo…" }));
    try {
      const lr = await apiPostJson({ action: "crawlLogos" });
      setScanJob((prev) => ({ ...prev, logosStatus: "done", logosText: `${lr.fetched ?? 0} tải mới · ${lr.skipped ?? 0} có sẵn · ${lr.failed ?? 0} lỗi` }));
    } catch (e) {
      setScanJob((prev) => ({ ...prev, logosStatus: "error", logosText: e.message }));
    }

    // Fresh list: scan added rows and preserved freeCheck/addedAt.
    let list = [];
    try {
      const g = await fetch("/api/provider-sniffer");
      const gj = await g.json();
      list = gj.providers || [];
    } catch (e) {
      setScanJob((prev) => ({ ...prev, active: false, error: e.message, freeStatus: "error", freeText: `Không tải được danh sách provider: ${e.message}` }));
      await loadData();
      return;
    }

    // 3) Check free, sequentially, with per-provider progress + durable writes.
    const total = list.length;
    let index = 0, checked = 0, skipped = 0, yes = 0, no = 0, unknown = 0;
    // Snapshot primitives at call time so functional updates never read a
    // later-mutated value through the shared closure.
    const snap = (extra = {}) => {
      const values = { index, checked, skipped, yes, no, unknown, ...extra };
      setScanJob((prev) => ({ ...prev, ...values }));
    };
    setScanJob((prev) => ({ ...prev, freeStatus: "running", freeText: "", total, index: 0, current: "" }));

    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      const name = p.name || p.id;
      index = i + 1;

      // Match checkFreeAll batch semantics: already-confirmed free providers are skipped.
      if (p.freeCheck?.freeUsable === "yes") {
        skipped++;
        snap({ current: name });
        continue;
      }

      snap({ current: name, freeStatus: "running" });
      try {
        const jr = await apiPostJson({ action: "checkFree", id: p.id });
        const v = jr?.verdict?.freeUsable;
        checked++;
        if (v === "yes") yes++;
        else if (v === "no") no++;
        else unknown++;
      } catch {
        // One provider failing must not abort the rest of the run.
        checked++;
        unknown++;
      }
      snap({ current: name });
    }

    setScanJob((prev) => ({
      ...prev, active: false, freeStatus: "done", current: "",
      index, checked, skipped, yes, no, unknown,
      freeText: `Xong: ${yes} free · ${no} cần billing · ${unknown} chưa rõ · ${skipped} đã free (bỏ qua)`,
    }));
    await loadData();
  };

  const providers = useMemo(() => data?.providers || [], [data]);
  const stats = data?.stats || { total: 0, candidate: 0, verified: 0, registered: 0, ignored: 0, failed: 0 };

  // Three-tier install gate shared by the detail modal and the draft modal: the panel must say
  // *why* the button is blocked (a title-only tooltip reads as a broken button).
  const gateFor = useCallback(
    (pid) => {
      const fc = providers.find((p) => p.id === pid)?.freeCheck;
      const src = String(fc?.source || "");
      const judged = src.startsWith("jev:") || src.startsWith("judge:");
      const audited = src === "audit:manual" && fc?.freeTier === "free";
      const green =
        audited || (fc?.freeUsable === "yes" && judged && typeof fc.confidence === "number" && fc.confidence >= 0.6);
      const confPct = typeof fc?.confidence === "number" ? `${Math.round(fc.confidence * 100)}%` : "n/a";
      let reason = null;
      if (!green) {
        if (!fc) reason = "provider chưa được chấm lần nào, nên chưa có kết luận free-không-thẻ.";
        else if (fc.freeUsable === "no") reason = `cần thẻ/billing trước khi dùng (${src}) — không đạt điều kiện free-không-thẻ.${fc.auditReason ? ` Lý do: ${fc.auditReason}.` : ""}`;
        else if (fc.freeUsable === "unknown") reason = `evidence không đủ để kết luận (${src}).`;
        else if (src.startsWith("heuristic")) reason = `Jev và các judge dự phòng đều không trả lời (hết quota/lỗi) — chỉ còn heuristic từ khoá, không đủ tin cậy để auto-pass.${fc.error ? ` Chi tiết: ${fc.error}` : ""}`;
        else reason = `confidence ${confPct} thấp hơn ngưỡng 60% (${src}).`;
      }
      return { fc, green, reason };
    },
    [providers],
  );

  // Force install: the API accepts force:true and bypasses passesFreeGate (it returns 409 otherwise).
  const installWithGate = async (pid) => {
    const g = gateFor(pid);
    if (g.green) return handleAction("install", pid);
    setForceBusy(true);
    try {
      await handleAction("install", pid, { force: true });
    } finally {
      setForceBusy(false);
    }
  };

  const freeCounts = useMemo(() => {
    const acc = { free: 0, trial: 0, none: 0, unknown: 0 };
    for (const p of providers) acc[freeKind(p.freeCheck)] += 1;
    return acc;
  }, [providers]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const rows = providers.filter((p) => {
      if (filter !== "all" && p.status !== filter) return false;
      if (freeFilter !== "any" && freeKind(p.freeCheck) !== freeFilter) return false;
      if (!q) return true;
      return [p.name, p.id, p.baseUrl, p.validateUrl, p.discoveredFrom, p.notice]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
    return rows.sort((a, b) => compare(a, b, sort.key) * sort.dir);
  }, [providers, filter, freeFilter, search, sort]);

  const detail = detailId ? providers.find((p) => p.id === detailId) || null : null;

  const toggleSort = (key) =>
    setSort((s) => (s.key === key ? { key, dir: -s.dir } : { key, dir: 1 }));

  if (loading) {
    return (
      <div className="mx-auto flex max-w-[140rem] flex-col gap-4 p-4 md:p-6">
        <div className="h-8 w-64 animate-pulse rounded-lg bg-muted" />
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-16 animate-pulse rounded-xl border border-border bg-card" />
          ))}
        </div>
        <div className="h-72 animate-pulse rounded-xl border border-border bg-card" />
      </div>
    );
  }

  const sortIcon = (key) => (
    <span className="material-symbols-outlined ml-0.5 align-middle text-[13px]!">
      {sort.key === key ? (sort.dir === 1 ? "arrow_upward" : "arrow_downward") : "swap_vert"}
    </span>
  );

  const busyAction = (p) => busyId === p.id;

  return (
    <div className="mx-auto flex max-w-[140rem] flex-col gap-4 p-4 md:p-6">
      {/* Header */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-xl font-bold tracking-tight">
            <span className="material-symbols-outlined text-2xl! text-primary">radar</span>
            Provider Sniffer
          </h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Discover, verify & catalog free LLM API providers across reach-mcp, last30days & last30flames sources.
            {data?.settings?.lastScanAt && <span className="ml-1">Last scan: {fmtTime(data.settings.lastScanAt)}.</span>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => loadData()}>
            <span className="material-symbols-outlined text-sm">refresh</span> Refresh
          </Button>
          <Button variant="outline" size="sm" disabled={busyId === "scan" || scanJob?.active} onClick={runScanAll}>
            <span className={`material-symbols-outlined text-sm ${busyId === "scan" || scanJob?.active ? "animate-spin" : ""}`}>
              {busyId === "scan" || scanJob?.active ? "sync" : "travel_explore"}
            </span>{" "}
            Scan Free-LLM
          </Button>
          <Button variant="outline" size="sm" disabled={busyId === "crawlLogos" || scanJob?.active} onClick={() => handleAction("crawlLogos")}>
            <span className={`material-symbols-outlined text-sm ${busyId === "crawlLogos" ? "animate-spin" : ""}`}>
              {busyId === "crawlLogos" ? "sync" : "image"}
            </span>{" "}
            Crawl Logos
          </Button>
          <Button variant="outline" size="sm" disabled={busyId === "checkFreeAll" || scanJob?.active} onClick={() => handleAction("checkFreeAll")}>
            <span className={`material-symbols-outlined text-sm ${busyId === "checkFreeAll" ? "animate-spin" : ""}`}>
              {busyId === "checkFreeAll" ? "sync" : "savings"}
            </span>{" "}
            Check Free All
          </Button>
          <Button variant="primary" size="sm" onClick={() => setAddModal(true)}>
            <span className="material-symbols-outlined text-sm">add</span> Add Candidate
          </Button>
        </div>
      </div>

      {/* Stat tiles — click a tile to filter the table */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {TILES.map((t) => {
          const active = filter === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setFilter(active && t.id !== "all" ? "all" : t.id)}
              aria-pressed={active}
              className={`rounded-xl border bg-card p-3 text-left shadow-soft transition-colors hover:border-primary/40 ${
                active ? "border-primary/60 ring-1 ring-primary/30" : "border-black/[0.06] dark:border-white/[0.07]"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="text-[11px] font-medium text-muted-foreground">{t.label}</div>
                <span className={`material-symbols-outlined text-[16px] ${t.tone}`}>{t.icon}</span>
              </div>
              <div className={`mt-1 text-2xl font-bold tabular-nums ${t.tone}`}>{stats[t.key] ?? 0}</div>
            </button>
          );
        })}
      </div>

      {/* Toolbar: status filter · free filter · sort · search */}
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3 xl:flex-row xl:items-center xl:justify-between">
        <div className="flex flex-wrap items-center gap-1.5">
          {FILTERS.map((st) => (
            <button
              key={st}
              onClick={() => setFilter(st)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                filter === st ? "bg-primary text-primary-foreground font-semibold" : "bg-muted text-muted-foreground hover:text-foreground"
              }`}
            >
              {st === "all" ? "All" : STATUS_BADGE[st].label}
              <span className="ml-1 tabular-nums opacity-70">{st === "all" ? stats.total : stats[st] ?? 0}</span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-1.5 rounded-md bg-muted/60 px-1.5 py-1">
            <span className="material-symbols-outlined pl-0.5 text-[14px] text-muted-foreground">savings</span>
            {FREE_FILTERS.map((f) => (
              <button
                key={f.id}
                onClick={() => setFreeFilter(f.id)}
                className={`rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors ${
                  freeFilter === f.id ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {f.label}
                <span className="ml-1 tabular-nums opacity-60">
                  {f.id === "any"
                    ? freeCounts.free + freeCounts.trial + freeCounts.none + freeCounts.unknown
                    : freeCounts[f.id]}
                </span>
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <Input
              icon="search"
              placeholder="Search name, id, URL, notice…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full sm:w-72"
              inputClassName="h-8 text-xs"
            />
            <span className="whitespace-nowrap text-[11px] text-muted-foreground tabular-nums">
              {filtered.length} / {providers.length}
            </span>
          </div>
        </div>
      </div>

      {/* Test key bar */}
      <div className="flex items-center gap-3 rounded-lg border border-border bg-secondary/50 px-3 py-2 text-xs">
        <span className="material-symbols-outlined text-sm text-muted-foreground">key</span>
        <span className="whitespace-nowrap text-muted-foreground">Optional test key</span>
        <input
          type="password"
          placeholder="Paste API key here (optional, used by endpoint verify)…"
          value={testKey}
          onChange={(e) => setTestKey(e.target.value)}
          className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 text-xs outline-none focus:border-primary/50"
        />
      </div>

      {/* Provider table — click a row for full detail */}
      <div className="relative max-h-[calc(100vh-19rem)] min-h-[22rem] overflow-auto rounded-xl border border-border bg-card">
        <table className="w-full min-w-[64rem] table-fixed text-sm">
          <colgroup>
            <col className="w-[21%]" />
            <col className="w-[8%]" />
            <col className="w-[11%]" />
            <col className="w-[15%]" />
            <col className="w-[6%]" />
            <col className="w-[10%]" />
            <col className="w-[9%]" />
            <col className="w-[20%]" />
          </colgroup>
          <thead className="sticky top-0 z-10 bg-card">
            <tr className="border-b">
              {[
                ["name", "Provider", "text-left"],
                ["status", "Status", "text-left"],
                ["free", "Free check", "text-left"],
                ["source", "Source", "text-left"],
                ["models", "Models", "text-right"],
                ["addedAt", "Added", "text-left"],
                ["verified", "Verified", "text-left"],
              ].map(([key, label, align]) => (
                <th key={key} scope="col" className={`px-3 py-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground ${align}`}>
                  <button
                    type="button"
                    onClick={() => toggleSort(key)}
                    className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-left transition-colors hover:text-foreground ${
                      sort.key === key ? "text-foreground font-semibold" : ""
                    }`}
                  >
                    {label}
                    {sortIcon(key)}
                  </button>
                </th>
              ))}
              <th scope="col" className="px-3 py-2.5 text-right text-xs font-medium whitespace-nowrap text-muted-foreground">
                Actions
              </th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr>
                  <td colSpan={8} className="px-3 py-10 text-center text-sm text-muted-foreground">
                    <div className="flex flex-col items-center gap-2">
                      <span className="material-symbols-outlined text-3xl text-muted-foreground">search_off</span>
                      No providers match this filter.
                    </div>
                  </td>
              </tr>
            )}
            {filtered.map((p) => {
              const badge = STATUS_BADGE[p.status] || STATUS_BADGE.candidate;
              const free = FREE_BADGE[freeKind(p.freeCheck)];
              const isBusy = busyAction(p);
              return (
                <tr
                  key={p.id}
                  className="cursor-pointer border-b transition-colors last:border-0 hover:bg-secondary/60"
                  onClick={() => setDetailId(p.id)}
                >
                  <td className="px-3 py-2.5">
                    <div className="flex items-center gap-2.5">
                      <ProviderIcon
                        providerId={p.id}
                        size={26}
                        className="shrink-0 rounded-md"
                        alt={p.name}
                        fallbackText={p.textIcon || String(p.id).slice(0, 2).toUpperCase()}
                        fallbackColor="var(--primary)"
                      />
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-medium text-foreground" title={p.name}>
                          {p.name || p.id}
                        </div>
                        <div className="truncate font-mono text-[11px] text-muted-foreground" title={p.baseUrl}>
                          {truncate(p.baseUrl, 52)}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-2.5">
                    <Badge variant={badge.variant} size="sm">{badge.label}</Badge>
                  </td>
                  <td className="px-3 py-2.5">
                    <Badge variant={free.variant} size="sm" icon={free.icon}>
                      {free.label}
                    </Badge>
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="truncate text-[12px] text-muted-foreground" title={p.discoveredFrom}>
                      {p.discoveredFrom || "—"}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-right text-[12px] tabular-nums text-muted-foreground">
                    {modelCount(p) || "—"}
                  </td>
                  <td className="px-3 py-2.5 text-[12px] text-muted-foreground tabular-nums" title={fmtTime(p.addedAt)}>
                    {shortTime(p.addedAt)}
                  </td>
                  <td className="px-3 py-2.5 text-[12px] text-muted-foreground tabular-nums" title={fmtTime(p.lastVerifiedAt)}>
                    {shortTime(p.lastVerifiedAt)}
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                      <button
                        title="Check free without billing (REA evidence → Jev)"
                        disabled={isBusy}
                        onClick={() => handleAction("checkFree", p.id)}
                        className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                      >
                        <span className={`material-symbols-outlined text-base ${isBusy ? "animate-spin" : ""}`}>
                          {isBusy ? "sync" : "savings"}
                        </span>
                      </button>
                      <button
                        title="Test endpoint ping"
                        disabled={isBusy}
                        onClick={() => handleAction("verify", p.id, { apiKey: testKey })}
                        className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                      >
                        <span className={`material-symbols-outlined text-base ${isBusy ? "animate-spin" : ""}`}>
                          {isBusy ? "sync" : "play_circle"}
                        </span>
                      </button>
                      <button
                        title="Generate registry draft"
                        onClick={() => handleAction("generateDraft", p.id)}
                        className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <span className="material-symbols-outlined text-base">code</span>
                      </button>
                      <button
                        title="Open detail"
                        onClick={() => setDetailId(p.id)}
                        className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <span className="material-symbols-outlined text-base">open_in_full</span>
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Detail modal — full metadata, evidence, gate reason and actions */}
      {detail && (
        <Modal
          isOpen={!!detail}
          onClose={() => setDetailId(null)}
              title={detail.name || detail.id}
          className="sm:max-w-[110rem]"
          footer={
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busyAction(detail)}
                  onClick={() => handleAction("checkFree", detail.id)}
                >
                  <span className={`material-symbols-outlined text-sm ${busyAction(detail) ? "animate-spin" : ""}`}>
                    {busyAction(detail) ? "sync" : "savings"}
                  </span>{" "}
                  Check free
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busyAction(detail)}
                  onClick={() => handleAction("checkFree", detail.id, { forceRefresh: true })}
                >
                  <span className={`material-symbols-outlined text-sm ${busyAction(detail) ? "animate-spin" : ""}`}>
                    refresh
                  </span>{" "}
                  Re-check fresh
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busyAction(detail)}
                  onClick={() => handleAction("verify", detail.id, { apiKey: testKey })}
                >
                  <span className={`material-symbols-outlined text-sm ${busyAction(detail) ? "animate-spin" : ""}`}>
                    {busyAction(detail) ? "sync" : "play_circle"}
                  </span>{" "}
                  Test endpoint
                </Button>
                <Button variant="outline" size="sm" onClick={() => handleAction("generateDraft", detail.id)}>
                  <span className="material-symbols-outlined text-sm">code</span> Registry draft
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {detail.website && (
                  <a
                    href={detail.website}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-0.5 text-[11px] text-primary hover:underline"
                  >
                    Docs / Web <span className="material-symbols-outlined text-[12px]!">open_in_new</span>
                  </a>
                )}
                {detail.status !== "registered" && (
                  <Button variant="outline" size="sm" onClick={() => handleAction("updateStatus", detail.id, { status: "registered" })}>
                    Mark registered
                  </Button>
                )}
                {detail.status !== "ignored" && (
                  <Button variant="ghost" size="sm" onClick={() => handleAction("updateStatus", detail.id, { status: "ignored" })}>
                    Ignore
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-danger hover:text-danger"
                  onClick={async () => {
                    if (!confirm(`Delete ${detail.name || detail.id}? This removes the candidate entry.`)) return;
                    await handleAction("delete", detail.id);
                    setDetailId(null);
                  }}
                >
                  <span className="material-symbols-outlined text-sm">delete</span> Delete
                </Button>
              </div>
            </div>
          }
        >
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={(STATUS_BADGE[detail.status] || STATUS_BADGE.candidate).variant}>
                {(STATUS_BADGE[detail.status] || STATUS_BADGE.candidate).label}
              </Badge>
              {(() => {
                const f = FREE_BADGE[freeKind(detail.freeCheck)];
                return (
                  <Badge variant={f.variant} icon={f.icon}>
                    {f.label}
                  </Badge>
                );
              })()}
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">{detail.id}</code>
              {detail.format && <Badge variant="default">{detail.format}</Badge>}
              {detail.noAuth && <Badge variant="default">no auth</Badge>}
            </div>

            <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-xs md:grid-cols-4">
              {[
                ["Source", detail.discoveredFrom || "—"],
                ["Date added", fmtTime(detail.addedAt)],
                ["Latency", detail.latencyMs ? `${detail.latencyMs} ms` : "—"],
                ["Verified at", fmtTime(detail.lastVerifiedAt)],
                ["Installed at", fmtTime(detail.installedAt)],
                ["Free checked", fmtTime(detail.freeCheck?.checkedAt)],
                ["Models", String(modelCount(detail))],
                ["Free confidence", typeof detail.freeCheck?.confidence === "number" ? `${Math.round(detail.freeCheck.confidence * 100)}%` : "n/a"],
                ["Judge", detail.freeCheck?.judgeModel || detail.freeCheck?.source || "—"],
              ].map(([k, v]) => (
                <div key={k} className="min-w-0">
                  <dt className="text-[11px] text-muted-foreground">{k}</dt>
                  <dd className="truncate text-foreground" title={String(v)}>{v}</dd>
                </div>
              ))}
            </dl>

            <div className="space-y-1.5 rounded-lg bg-muted/40 p-3 text-[11px]">
              <div className="flex gap-2">
                <span className="w-20 shrink-0 text-muted-foreground">BaseURL</span>
                <span className="break-all font-mono text-foreground">{detail.baseUrl}</span>
              </div>
              {detail.validateUrl && (
                <div className="flex gap-2">
                  <span className="w-20 shrink-0 text-muted-foreground">ValidateURL</span>
                  <span className="break-all font-mono text-foreground">{detail.validateUrl}</span>
                </div>
              )}
              {detail.notice && (
                <div className="flex gap-2 pt-1">
                  <span className="material-symbols-outlined text-[14px] leading-4 text-muted-foreground">info</span>
                  <span className="text-foreground/80">{detail.notice}</span>
                </div>
              )}
              {detail.verificationNote && (
                <div className="flex gap-2 font-sans text-success">
                  <span className="material-symbols-outlined text-[14px] leading-4">check_circle</span>
                  <span>
                    {detail.verificationNote}
                    {detail.latencyMs ? ` (${detail.latencyMs} ms)` : ""}
                  </span>
                </div>
              )}
              {detail.verificationError && (
                <div className="flex gap-2 font-sans text-danger">
                  <span className="material-symbols-outlined text-[14px] leading-4">error</span>
                  <span className="break-all">{detail.verificationError}</span>
                </div>
              )}
            </div>

            {detail.freeCheck && (
              <div className="space-y-2 rounded-lg border border-border p-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-medium text-foreground">Free check</span>
                  <code className="font-mono text-[11px] text-muted-foreground">{detail.freeCheck.source || "—"}</code>
                  {detail.freeCheck.auditReason && (
                    <Badge variant="default">{detail.freeCheck.auditReason}</Badge>
                  )}
                  {typeof detail.freeCheck.confidence === "number" && (
                    <span className="text-[11px] text-muted-foreground">{Math.round(detail.freeCheck.confidence * 100)}% confidence</span>
                  )}
                  {detail.freeCheck.judgeModel && (
                    <span className="text-[11px] text-muted-foreground">via {detail.freeCheck.judgeModel}</span>
                  )}
                  {detail.freeCheck.cache && (
                    <Badge variant="default">
                      cache: {detail.freeCheck.cache.bypassed ? "bypassed" : `${detail.freeCheck.cache.hits} hit / ${detail.freeCheck.cache.misses} miss`}
                    </Badge>
                  )}
                  {busyAction(detail) && (
                    <span className="text-[11px] text-muted-foreground">Gathering evidence → judging</span>
                  )}
                </div>
                {detail.freeCheck.conflicts?.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {detail.freeCheck.conflicts.map((code) => (
                      <Badge key={code} variant="warning">conflict: {code}</Badge>
                    ))}
                  </div>
                )}
                {detail.freeCheck.facts && (
                  <div className="flex flex-wrap gap-1.5 text-[10px]">
                    {detail.freeCheck.facts.cardRequiredForApi === true && <Badge variant="danger">card required (API)</Badge>}
                    {detail.freeCheck.facts.cardRequiredForApi === false && <Badge variant="success">no card (API)</Badge>}
                    {detail.freeCheck.facts.trialRequiresCard && <Badge variant="warning">trial needs card</Badge>}
                    {detail.freeCheck.facts.cardRequiredForPlayground && <Badge variant="default">playground card only</Badge>}
                    {detail.freeCheck.facts.catalogSignals?.freeTier && (
                      <Badge variant="default">catalog: {detail.freeCheck.facts.catalogSignals.freeTier}</Badge>
                    )}
                  </div>
                )}
                {detail.freeCheck.quotes?.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Supporting quotes</div>
                    {detail.freeCheck.quotes.map((q, qi) => (
                      <div key={qi} className="rounded border border-border/70 bg-muted/40 px-2 py-1 text-[11px]">
                        <span className="mr-1.5 font-mono text-[10px] text-muted-foreground">[{q.signal}]</span>
                        <span className="text-foreground/90">{q.text}</span>
                        {q.sourceUrl && (
                          <span className="ml-1.5 break-all font-mono text-[10px] text-muted-foreground">({q.sourceUrl})</span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {detail.freeCheck.sources?.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Sources</div>
                    <div className="space-y-0.5 font-mono text-[10px] text-muted-foreground">
                      {detail.freeCheck.sources.map((s, si) => (
                        <div key={si} className="flex flex-wrap items-center gap-1.5">
                          <span className={s.status === "ok" ? "text-success" : "text-warning"}>[{s.status}]</span>
                          <span>{s.kind}</span>
                          <span>via:{s.via}</span>
                          <span>{s.chars || 0}c</span>
                          <span className="break-all text-foreground/80">{s.url}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {detail.freeCheck.evidence && (
                  <p className="whitespace-pre-wrap text-[11px] leading-relaxed text-foreground/80">{detail.freeCheck.evidence}</p>
                )}
                {detail.freeCheck.error && (
                  <p className="break-all font-mono text-[10px] text-danger">{detail.freeCheck.error}</p>
                )}
                {detail.freeCheck.attempts?.length > 0 && (
                  <p className="break-all font-mono text-[10px] text-muted-foreground">
                    judges: {detail.freeCheck.attempts.map((a) => `${a.model} → ${a.error}`).join(" | ")}
                  </p>
                )}
                {(() => {
                  const g = gateFor(detail.id);
                  return g.green ? (
                    <div className="flex items-start gap-1.5 rounded border border-border bg-muted px-2.5 py-2 text-[11px]">
                      <span className="material-symbols-outlined text-sm text-success">check_circle</span>
                      <span>Passes the free-without-billing gate — registry install needs no override.</span>
                    </div>
                  ) : (
                    <div className="flex items-start gap-1.5 rounded border border-border bg-muted px-2.5 py-2 text-[11px] leading-relaxed">
                      <span className="material-symbols-outlined text-sm text-warning">info</span>
                      <span>
                        <strong className="text-foreground">Install gated</strong> — {g.reason}{" "}
                        <span className="text-muted-foreground">
                          (the draft modal still lets you <strong className="text-foreground">Install anyway (force)</strong>)
                        </span>
                      </span>
                    </div>
                  );
                })()}
              </div>
            )}

            {modelCount(detail) > 0 && (
              <div>
                <div className="mb-1.5 text-[11px] text-muted-foreground">Models ({modelCount(detail)})</div>
                <div className="flex flex-wrap gap-1">
                  {detail.models.map((m) => (
                    <span key={m.id || m.name} className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-foreground/80">
                      {m.name || m.id}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Modal>
      )}

      {/* Add Candidate Modal */}
      {addModal && (
        <Modal isOpen={addModal} onClose={() => setAddModal(false)} title="Add Provider Candidate">
          <form onSubmit={handleAddSubmit} className="space-y-3 p-1">
            <div>
              <label className="mb-1 block text-xs font-medium">Provider ID (kebab-case)</label>
              <Input
                placeholder="e.g. cerebras-free"
                value={newProv.id}
                onChange={(e) => setNewProv({ ...newProv, id: e.target.value })}
                className="text-xs"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">Display Name</label>
              <Input
                placeholder="e.g. Cerebras Free Tier"
                value={newProv.name}
                onChange={(e) => setNewProv({ ...newProv, name: e.target.value })}
                className="text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">Base URL</label>
              <Input
                placeholder="https://api.cerebras.ai/v1/chat/completions"
                value={newProv.baseUrl}
                onChange={(e) => setNewProv({ ...newProv, baseUrl: e.target.value })}
                className="text-xs"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">Validate URL (Optional)</label>
              <Input
                placeholder="https://api.cerebras.ai/v1/models"
                value={newProv.validateUrl}
                onChange={(e) => setNewProv({ ...newProv, validateUrl: e.target.value })}
                className="text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">Notice / Description</label>
              <Input
                placeholder="e.g. 1M tokens/day limit"
                value={newProv.notice}
                onChange={(e) => setNewProv({ ...newProv, notice: e.target.value })}
                className="text-xs"
              />
            </div>
            <div className="flex items-center gap-2 pt-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setAddModal(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm">
                Save Candidate
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {/* Draft Code Modal */}
      {draftModal.open && (
        <Modal
          isOpen={draftModal.open}
          onClose={() => setDraftModal({ open: false, code: "", filename: "", provider: null })}
          title={`Registry Draft (${draftModal.filename})`}
          className="sm:max-w-[110rem]"
        >
          <div className="space-y-3 p-1">
            <p className="text-xs text-muted-foreground">
              Copy this JS file into <code>{draftModal.filename}</code> to officially wire this provider into 9router.
            </p>
            <pre className="max-h-96 overflow-auto rounded border border-border bg-muted p-3 font-mono text-[11px] whitespace-pre">
              {draftModal.code}
            </pre>

            {/* Why the button is blocked, rendered in the panel (not a title tooltip). */}
            {(() => {
              const pid = draftModal.provider;
              const g = gateFor(pid);
              const fc = g.fc;
              if (g.green) {
                return (
                  <div className="flex items-center gap-1.5 rounded border border-border bg-muted px-2.5 py-2 text-[11px]">
                    <span className="material-symbols-outlined text-sm text-success">check_circle</span>
                    <span>
                      Free usable — judge <code className="font-mono">{fc.source}</code>
                      {fc.judgeModel ? ` · ${fc.judgeModel}` : ""}
                      {typeof fc.confidence === "number" ? ` · ${Math.round(fc.confidence * 100)}%` : ""}
                    </span>
                  </div>
                );
              }
              return (
                <div className="flex items-start gap-1.5 rounded border border-border bg-muted px-2.5 py-2 text-[11px] leading-relaxed">
                  <span className="material-symbols-outlined text-sm text-warning">info</span>
                  <span className="space-y-1">
                    <span className="block">
                      <strong className="text-foreground">Chưa pass Check free</strong> — {g.reason}
                    </span>
                    <span className="block text-muted-foreground">
                      Bạn vẫn cài được: nút <strong className="text-foreground">Install anyway (force)</strong> ghi thật vào
                      <code className="font-mono"> open-sse/providers/registry/</code> và bỏ qua gate.
                    </span>
                    {fc?.attempts?.length > 0 && (
                      <span className="block break-all font-mono text-[10px] text-muted-foreground">
                        judges: {fc.attempts.map((a) => `${a.model} → ${a.error}`).join(" | ")}
                      </span>
                    )}
                    {!fc && (
                      <span className="block text-muted-foreground">
                        Bấm <strong className="text-foreground">Check free</strong> để chấm bằng Jev (nếu Jev hết quota, chain tự thử model System One dự phòng).
                      </span>
                    )}
                  </span>
                </div>
              );
            })()}
            <div className="flex items-center justify-between pt-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  navigator.clipboard.writeText(draftModal.code);
                  alert("Copied draft code to clipboard!");
                }}
              >
                Copy JS Code
              </Button>
              <div className="flex items-center gap-2">
                {(() => {
                  const pid = draftModal.provider;
                  const g = gateFor(pid);
                  return (
                    <>
                      {!g.green && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busyId === pid}
                          onClick={() => handleAction("checkFree", pid)}
                        >
                          <span className={`material-symbols-outlined text-sm ${busyId === pid ? "animate-spin" : ""}`}>
                            {busyId === pid ? "sync" : "verified_user"}
                          </span>{" "}
                          Check free
                        </Button>
                      )}
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={(g.green && busyId === pid) || forceBusy}
                        onClick={() => installWithGate(pid)}
                      >
                        <span className={`material-symbols-outlined text-sm ${busyId === pid ? "animate-spin" : ""}`}>
                          {busyId === pid ? "sync" : "add_circle"}
                        </span>{" "}
                        {g.green ? "Install to Providers" : "Install anyway (force)"}
                      </Button>
                    </>
                  );
                })()}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setDraftModal({ open: false, code: "", filename: "", provider: null })}
                >
                  Done
                </Button>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {scanJob && <ScanJobToast job={scanJob} onClose={() => setScanJob(null)} />}
    </div>
  );
}

// Fixed bottom-right progress card for the combined Scan → Logos → Free-check job.
// Driven by the flat `scanJob` state; the close button is hidden while `active`.
function ScanJobToast({ job, onClose }) {
  const stepIcon = (status) => {
    if (status === "running") {
      return <span className="material-symbols-outlined animate-spin text-[16px] leading-5 text-primary">sync</span>;
    }
    if (status === "done") {
      return <span className="material-symbols-outlined text-[16px] leading-5 text-success">check_circle</span>;
    }
    if (status === "error") {
      return <span className="material-symbols-outlined text-[16px] leading-5 text-danger">error</span>;
    }
    return <span className="material-symbols-outlined text-[16px] leading-5 text-muted-foreground/40">radio_button_unchecked</span>;
  };

  const pct = job.total > 0 ? Math.min(100, Math.round((job.index / job.total) * 100)) : 0;
  const headerWarn = !!job.error || job.freeStatus === "error";

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 right-4 z-[60] w-[23rem] max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-card p-4 shadow-xl"
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
          {job.active ? (
            <span className="material-symbols-outlined animate-spin text-[18px] text-primary">travel_explore</span>
          ) : headerWarn ? (
            <span className="material-symbols-outlined text-[18px] text-warning">warning</span>
          ) : (
            <span className="material-symbols-outlined text-[18px] text-success">task_alt</span>
          )}
          Scan Free-LLM
        </div>
        {!job.active && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng thông báo"
            className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <span className="material-symbols-outlined text-[18px]">close</span>
          </button>
        )}
      </div>

      <div className="space-y-2.5 text-xs">
        {/* Step 1 — catalog scan */}
        <div className="flex items-start gap-2">
          <span className="mt-0.5 shrink-0">{stepIcon(job.scanStatus)}</span>
          <div className="min-w-0">
            <div className="font-medium text-foreground">Scan catalog free-llm.com</div>
            {job.scanText && (
              <div className={`truncate ${job.scanStatus === "error" ? "text-danger" : "text-muted-foreground"}`} title={job.scanText}>
                {job.scanText}
              </div>
            )}
          </div>
        </div>

        {/* Step 2 — logos */}
        <div className="flex items-start gap-2">
          <span className="mt-0.5 shrink-0">{stepIcon(job.logosStatus)}</span>
          <div className="min-w-0">
            <div className="font-medium text-foreground">Crawl logos</div>
            {job.logosText && (
              <div className={`truncate ${job.logosStatus === "error" ? "text-danger" : "text-muted-foreground"}`} title={job.logosText}>
                {job.logosText}
              </div>
            )}
          </div>
        </div>

        {/* Step 3 — free check with real per-provider progress */}
        <div className="flex items-start gap-2">
          <span className="mt-0.5 shrink-0">{stepIcon(job.freeStatus)}</span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-foreground">Check free all (Jev)</span>
              {job.total > 0 && (
                <span className="shrink-0 tabular-nums text-muted-foreground">{job.index}/{job.total}</span>
              )}
            </div>

            {job.freeStatus === "pending" && (
              <div className="mt-0.5 text-muted-foreground/60">Chờ các bước trước…</div>
            )}

            {job.freeStatus === "running" && (
              <div className="mt-1">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div className="h-full rounded-full bg-primary transition-all duration-300" style={{ width: `${pct}%` }} />
                </div>
                <div className="mt-1 truncate text-muted-foreground" title={job.current}>
                  {job.current ? `Đang chấm: ${job.current}` : "Đang bắt đầu…"}
                </div>
                <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 tabular-nums text-[11px]">
                  <span className="text-success">✓ {job.yes} free</span>
                  <span className="text-danger">✗ {job.no} billing</span>
                  <span className="text-warning">? {job.unknown}</span>
                  <span className="text-muted-foreground">⏭ {job.skipped} skip</span>
                </div>
              </div>
            )}

            {(job.freeStatus === "done" || job.freeStatus === "error") && job.freeText && (
              <div className={`mt-0.5 ${job.freeStatus === "error" ? "text-danger" : "text-muted-foreground"}`}>
                {job.freeText}
              </div>
            )}
          </div>
        </div>

        {job.error && (
          <div className="rounded-md border border-border bg-muted/60 p-2 text-danger">{job.error}</div>
        )}
      </div>
    </div>
  );
}
