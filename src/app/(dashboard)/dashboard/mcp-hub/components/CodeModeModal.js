"use client";

import { useMemo, useState } from "react";
import { Modal, Button, Input, Toggle } from "@/shared/components";

const DEFAULTS = {
  enabled: false,
  expose: "both",
  sandbox: "quickjs",
  timeoutMs: 30000,
  maxOutputChars: 50000,
  maxCallsPerRun: 64,
};

const EXPOSE_OPTIONS = [
  { value: "both", label: "Both — real tools + Code Mode tools" },
  { value: "code_only", label: "Code Mode only — hide individual tools" },
];

const SANDBOX_OPTIONS = [
  { value: "quickjs", label: "QuickJS WASM — isolated child process (recommended, cross-platform)" },
  { value: "isolated-vm", label: "isolated-vm — in-process V8 isolate (optional native addon)" },
  { value: "vm", label: "worker_threads + vm (localhost only, not a security boundary)" },
];

function Field({ label, hint, children }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-foreground">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-muted-foreground">{hint}</span>}
    </label>
  );
}

const selectClass =
  "h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary";

export default function CodeModeModal({ isOpen, onClose, profile, onSaved }) {
  const initial = useMemo(() => ({ ...DEFAULTS, ...(profile?.codeMode || {}) }), [profile]);
  const [cfg, setCfg] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const [apiText, setApiText] = useState("");
  const [apiMeta, setApiMeta] = useState(null);
  const [apiFormat, setApiFormat] = useState("ts");
  const [apiLoading, setApiLoading] = useState(false);

  const [testCode, setTestCode] = useState("return 'hello from the sandbox';");
  const [testOut, setTestOut] = useState("");
  const [testError, setTestError] = useState(false);
  const [testing, setTesting] = useState(false);

  const patch = (key, value) => setCfg((prev) => ({ ...prev, [key]: value }));

  const handleSave = async () => {
    setSaving(true);
    setError("");
    try {
      const res = await fetch(`/api/mcp-hub/profiles/${profile.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ codeMode: cfg }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save Code Mode config");
      onSaved?.(data.profile);
      onClose?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const loadApi = async (format = apiFormat) => {
    setApiLoading(true);
    setApiText("");
    setApiMeta(null);
    setError("");
    try {
      const res = await fetch(`/api/mcp-hub/profiles/${profile.id}/code-mode/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ format }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to build API");
      setApiText(data.text || "");
      setApiMeta(data);
      setApiFormat(format);
    } catch (err) {
      setError(err.message);
    } finally {
      setApiLoading(false);
    }
  };

  const runTest = async () => {
    setTesting(true);
    setTestOut("");
    setTestError(false);
    try {
      const res = await fetch(`/api/mcp-hub/profiles/${profile.id}/code-mode/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: testCode }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Test run failed");
      setTestOut(data.text || "");
      setTestError(!!data.isError);
    } catch (err) {
      setTestOut(err.message);
      setTestError(true);
    } finally {
      setTesting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Code Mode — ${profile?.name || profile?.slug || "profile"}`}
      size="full"
      className="sm:max-w-[80rem]"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={handleSave} loading={saving}>Save</Button>
        </>
      }
    >
      <div className="space-y-5">
        {error && (
          <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400">
            {error}
          </div>
        )}

        <section className="grid gap-3 sm:grid-cols-2">
          <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 px-3 py-2 sm:col-span-2">
            <div>
              <div className="text-sm font-medium text-foreground">Enable Code Mode</div>
              <div className="text-[11px] text-muted-foreground">
                Exposes <code className="font-mono">9router__get_code_api</code> and{" "}
                <code className="font-mono">9router__run_code</code>; code runs in a sandbox and calls
                upstream tools through the hub.
              </div>
            </div>
            <Toggle checked={cfg.enabled} onChange={(v) => patch("enabled", v)} />
          </div>

          <Field label="Expose" hint="Both keeps the existing tool list working; Code Mode only reduces tool-call context.">
            <select className={selectClass} value={cfg.expose} onChange={(e) => patch("expose", e.target.value)}>
              {EXPOSE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </Field>

          <Field label="Sandbox backend" hint="QuickJS runs in a separate OS process with no native build requirement; vm is localhost fallback only.">
            <select className={selectClass} value={cfg.sandbox} onChange={(e) => patch("sandbox", e.target.value)}>
              {SANDBOX_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </Field>

          <Field label="Timeout (ms)" hint="1000 – 300000">
            <Input type="number" min={1000} max={300000} step={1000}
              value={cfg.timeoutMs}
              onChange={(e) => patch("timeoutMs", Number(e.target.value))} />
          </Field>

          <Field label="Max output (chars)" hint="2000 – 500000">
            <Input type="number" min={2000} max={500000} step={1000}
              value={cfg.maxOutputChars}
              onChange={(e) => patch("maxOutputChars", Number(e.target.value))} />
          </Field>

          <Field label="Max tool calls per run" hint="1 – 500">
            <Input type="number" min={1} max={500}
              value={cfg.maxCallsPerRun}
              onChange={(e) => patch("maxCallsPerRun", Number(e.target.value))} />
          </Field>
        </section>

        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-sm font-medium text-foreground">API surface</div>
              <div className="text-[11px] text-muted-foreground">
                TypeScript the model sees inside <code className="font-mono">run_code</code>.
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <Button size="sm" variant={apiFormat === "json" ? "default" : "outline"} onClick={() => loadApi("json")} disabled={apiLoading}>JSON</Button>
              <Button size="sm" variant={apiFormat === "ts" ? "default" : "outline"} onClick={() => loadApi("ts")} disabled={apiLoading}>TypeScript</Button>
            </div>
          </div>

          {apiMeta && (
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground tabular-nums">
              <span>{apiMeta.toolCount} tools</span>
              <span>{apiMeta.charCount} chars</span>
              <span>hash {apiMeta.hash}</span>
              {apiMeta.truncated && <span className="text-amber-600 dark:text-amber-400">truncated ({apiMeta.truncated})</span>}
            </div>
          )}

          <pre className="custom-scrollbar max-h-72 overflow-auto rounded-lg border border-border bg-background p-3 font-mono text-[11px] leading-relaxed text-foreground whitespace-pre-wrap break-all">
            {apiLoading ? "Building…" : apiText || "Click TypeScript or JSON to render the API for this profile."}
          </pre>
        </section>

        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-sm font-medium text-foreground">Test run</div>
              <div className="text-[11px] text-muted-foreground">
                Runs the same handler the MCP tool uses, with Code Mode forced on for this attempt.
              </div>
            </div>
            <Button size="sm" onClick={runTest} loading={testing}>Run</Button>
          </div>

          <textarea
            value={testCode}
            onChange={(e) => setTestCode(e.target.value)}
            spellCheck={false}
            className="custom-scrollbar h-28 w-full resize-y rounded-lg border border-border bg-background p-3 font-mono text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
          />

          <pre className={`custom-scrollbar max-h-56 overflow-auto rounded-lg border p-3 font-mono text-[11px] whitespace-pre-wrap break-all ${
            testError ? "border-red-500/40 bg-red-500/5 text-red-600 dark:text-red-400" : "border-border bg-background text-foreground"
          }`}>
            {testOut || "Output appears here."}
          </pre>
        </section>

        {!cfg.enabled && (
          <p className="text-[11px] text-muted-foreground">
            Toggle is off: clients keep seeing the normal tool list and the two Code Mode tools are not advertised.
          </p>
        )}
      </div>
    </Modal>
  );
}
