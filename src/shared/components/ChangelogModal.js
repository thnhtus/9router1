"use client";

import { useEffect, useState, useRef } from "react";
import { createPortal } from "react-dom";
import PropTypes from "prop-types";
import { t } from "@/i18n/runtime";

const ENTRY_FILE = "CHANGES.md";
const SOURCE_LABEL = {
  "CHANGES.md": "9router1 (English)",
  "CHANGELOG.md": "9Router upstream",
};

function sourceLabel(file) {
  if (SOURCE_LABEL[file]) return SOURCE_LABEL[file];
  return file.replace(/^i18n\/CHANGES\./, "").replace(/\.md$/, "");
}

export default function ChangelogModal({ isOpen, onClose }) {
  const [files, setFiles] = useState(null);
  const [active, setActive] = useState(ENTRY_FILE);
  // Per-file HTML cache so switching language back and forth doesn't refetch.
  const [rendered, setRendered] = useState({});
  const [errors, setErrors] = useState({});
  const modalRef = useRef(null);

  const html = rendered[active];
  const error = errors[active];
  const loading = Boolean(files) && !html && !error;

  // Discover which changelog files exist (English + available translations).
  useEffect(() => {
    if (!isOpen || files) return;
    let cancelled = false;
    fetch("/api/changelog")
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((json) => {
        if (cancelled) return;
        setFiles([
          { file: json.default, label: sourceLabel(json.default) },
          ...(json.translations || []).map((item) => ({
            file: `i18n/CHANGES.${item.locale}.md`,
            label: `${item.name} (${item.locale})`,
          })),
          { file: json.upstream, label: sourceLabel(json.upstream) },
        ]);
      })
      .catch((err) => {
        if (!cancelled) setErrors((prev) => ({ ...prev, [ENTRY_FILE]: err.message || "Failed to load" }));
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, files]);

  // Fetch + render the selected file once, then reuse the cached HTML.
  useEffect(() => {
    if (!isOpen || rendered[active] || errors[active]) return;
    let cancelled = false;
    Promise.all([
      fetch(`/api/changelog?file=${encodeURIComponent(active)}`).then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      }),
      import("marked"),
    ])
      .then(([json, { marked }]) => {
        if (cancelled) return;
        marked.setOptions({ gfm: true, breaks: true });
        setRendered((prev) => ({ ...prev, [json.file]: marked.parse(json.content) }));
      })
      .catch((err) => {
        if (!cancelled) setErrors((prev) => ({ ...prev, [active]: err.message || "Failed to load" }));
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, active, rendered, errors]);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (modalRef.current && !modalRef.current.contains(e.target)) {
        onClose();
      }
    };
    if (isOpen) {
      document.addEventListener("mousedown", handleClickOutside);
      return () => document.removeEventListener("mousedown", handleClickOutside);
    }
  }, [isOpen, onClose]);

  if (!isOpen || typeof document === "undefined") return null;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Overlay */}
      <div
        className="absolute inset-0 bg-black/30 backdrop-blur-sm"
        onClick={onClose}
      />

      {/* Modal content */}
      <div
        ref={modalRef}
        className="relative w-full bg-card border border-black/10 dark:border-white/10 rounded-xl shadow-2xl animate-in fade-in zoom-in-95 duration-200 max-w-3xl flex flex-col max-h-[85vh]"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 p-3 border-b border-black/5 dark:border-white/5">
          <h2 className="text-lg font-semibold text-foreground">{t("Change Log")}</h2>
          <div className="flex items-center gap-2">
            {files && (
              <select
                value={active}
                onChange={(e) => setActive(e.target.value)}
                className="h-8 max-w-52 rounded-md border border-black/10 bg-transparent px-2 text-sm text-foreground focus-visible:outline-none dark:border-white/10"
                aria-label={t("Language")}
              >
                {files.map((item) => (
                  <option key={item.file} value={item.file}>
                    {item.label}
                  </option>
                ))}
              </select>
            )}
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-muted-foreground hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
              aria-label={t("Close")}
            >
              <span className="material-symbols-outlined text-[20px]">close</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto flex-1">
          {loading && (
            <div className="flex items-center justify-center py-10 text-muted-foreground">
              <span className="material-symbols-outlined animate-spin mr-2">progress_activity</span>
              {t("Loading...")}
            </div>
          )}
          {error && (
            <div className="text-red-500 py-4">{t("Failed to load changelog")}: {error}</div>
          )}
          {!error && html && (
            <div
              className="changelog-body text-foreground"
              dangerouslySetInnerHTML={{ __html: html }}
            />
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}

ChangelogModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
};
