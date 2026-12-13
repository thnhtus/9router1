"use client";

import { useState } from "react";
import { Modal, Button, Badge } from "@/shared/components";

const formatBytes = (n) => {
  if (!n) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v < 10 && i > 0 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
};

function SkillColumn({ item, chosen, onChoose }) {
  return (
    <div
      className={`rounded-xl border px-3 py-2.5 ${chosen ? "border-primary/60 bg-primary/5" : "border-border bg-muted/20"}`}
    >
      <div className="flex items-center gap-1.5">
        <code className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-foreground">{item.slug}</code>
        {chosen && (
          <Badge variant="primary" size="sm">
            keep
          </Badge>
        )}
        {!item.exists && (
          <Badge variant="error" size="sm">
            missing on disk
          </Badge>
        )}
      </div>
      <p className="mt-1 line-clamp-2 text-[11px] text-muted-foreground">{item.description || "(no description)"}</p>
      <div className="mt-1.5 text-[11px] tabular-nums text-muted-foreground">
        {formatBytes(item.bytes)} · {item.files} file{item.files === 1 ? "" : "s"} · {item.category}
      </div>
      <Button size="sm" variant={chosen ? "primary" : "outline"} className="mt-2" onClick={onChoose}>
        {chosen ? "Keeping this one" : "Keep this one"}
      </Button>
    </div>
  );
}

export default function MergeDuplicateModal({ pair, onClose, onMerged }) {
  const [keep, setKeep] = useState("a"); // "a" | "b"
  const [merging, setMerging] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);

  const keepItem = keep === "a" ? pair?.a : pair?.b;
  const dropItem = keep === "a" ? pair?.b : pair?.a;
  const resourceDecisions = {};
  const dropResources = pair?.resources?.[dropItem?.slug] || [];

  const merge = async () => {
    if (!pair) return;
    setMerging(true);
    setError("");
    try {
      const res = await fetch("/api/skills-hub/duplicates/merge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          keepSlug: keepItem.slug,
          dropSlug: dropItem.slug,
          resourceDecisions,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Merge failed");
      setResult(data);
      onMerged?.(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setMerging(false);
    }
  };

  return (
    <Modal
      isOpen={Boolean(pair)}
      onClose={onClose}
      title="Merge duplicate skills"
      size="lg"
      footer={
        result ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose} disabled={merging}>
              Cancel
            </Button>
            <Button variant="danger" onClick={merge} loading={merging} disabled={!keepItem?.exists}>
              Merge &amp; delete &quot;{dropItem?.slug}&quot;
            </Button>
          </>
        )
      }
    >
      {!pair ? null : result ? (
        <div className="space-y-2 text-xs">
          <p className="font-medium text-foreground">Merged successfully.</p>
          <ul className="space-y-1 text-muted-foreground">
            <li>
              Kept <code className="text-foreground">{result.keep?.slug}</code>, deleted{" "}
              <code className="text-foreground">{result.dropped?.slug}</code>
            </li>
            <li>Profiles updated: {result.profilesUpdated}</li>
            <li>Harnesses pruned: {result.prunedHarnesses?.length || 0}</li>
            <li>Remaining duplicate pairs: {result.remainingPairs}</li>
          </ul>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">{pair.note}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <SkillColumn item={pair.a} chosen={keep === "a"} onChoose={() => setKeep("a")} />
            <SkillColumn item={pair.b} chosen={keep === "b"} onChoose={() => setKeep("b")} />
          </div>
          <div className="rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-[11px] text-muted-foreground">
            Profile references of <code className="text-foreground">{dropItem?.slug}</code> move to{" "}
            <code className="text-foreground">{keepItem?.slug}</code>; a skill stays enabled per profile if either copy was
            enabled. Resources unique to the dropped copy are not copied automatically.
          </div>
          {dropResources.length > 0 && (
            <p className="text-[11px] text-amber-700 dark:text-amber-400">
              {dropResources.length} resource(s) exist only in the dropped copy.
            </p>
          )}
          {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
        </div>
      )}
    </Modal>
  );
}
