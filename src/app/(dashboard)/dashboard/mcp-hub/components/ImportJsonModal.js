"use client";

import { useState } from "react";
import { Modal, Button } from "@/shared/components";

const PLACEHOLDER = `{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"]
    },
    "context7": {
      "url": "https://mcp.context7.com/mcp"
    }
  }
}`;

export default function ImportJsonModal({ isOpen, onClose, onImported }) {
  const [raw, setRaw] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);

  const handleImport = async () => {
    setLoading(true);
    setError("");
    setResult(null);
    try {
      const parsed = JSON.parse(raw);
      const res = await fetch("/api/mcp-hub/servers/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Import failed");
      setResult(data);
      if (data.importedCount > 0) onImported?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Import mcpServers JSON"
      size="lg"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
          <Button size="sm" onClick={handleImport} loading={loading} disabled={!raw.trim()}>
            Import servers
          </Button>
        </>
      }
    >
      <div className="space-y-3.5">
        <p className="text-xs leading-relaxed text-muted-foreground">
          Paste any Claude Code, Cursor, Codex, or pi <code>mcpServers</code> JSON config.
          Environment variables and HTTP headers are encrypted at rest automatically.
        </p>

        <textarea
          value={raw}
          onChange={(e) => setRaw(e.target.value)}
          rows={11}
          placeholder={PLACEHOLDER}
          className="w-full rounded-lg border border-border bg-background p-3.5 font-mono text-xs leading-relaxed text-foreground focus:border-primary focus:outline-none"
        />

        {error && (
          <div className="rounded-lg border border-red-500/25 bg-red-500/[0.06] px-3 py-2 text-xs text-red-700 dark:text-red-400">
            {error}
          </div>
        )}

        {result && (
          <div className="space-y-1.5 rounded-lg border border-border bg-muted/30 p-3.5 text-xs">
            <div className="flex flex-wrap gap-3 font-medium tabular-nums">
              <span className="text-emerald-700 dark:text-emerald-400">Imported: {result.importedCount}</span>
              <span className="text-muted-foreground">Skipped: {result.skippedCount}</span>
              <span className={result.errorCount > 0 ? "text-red-600 dark:text-red-400" : "text-muted-foreground"}>
                Errors: {result.errorCount}
              </span>
            </div>
            {result.errors?.map((e, i) => (
              <div key={i} className="text-red-600 dark:text-red-400">{e.name}: {e.error}</div>
            ))}
            {result.skipped?.map((s, i) => (
              <div key={i} className="text-muted-foreground">{s.name}: {s.reason}</div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
