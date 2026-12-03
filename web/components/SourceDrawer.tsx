"use client";

import { useState, useEffect } from "react";
import type { Passage } from "@/lib/api";
import { getScriptureName, getScriptureShort, getScriptureIcon, getScriptureSVGColor, getRelevanceColor } from "@/lib/scriptures";

interface SourceDrawerProps {
  passages: Passage[];
  isOpen: boolean;
  onClose: () => void;
}

export default function SourceDrawer({ passages, isOpen, onClose }: SourceDrawerProps) {
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);

  useEffect(() => {
    if (!isOpen) setExpandedIndex(null);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  const toggleAccordion = (idx: number) => {
    setExpandedIndex(expandedIndex === idx ? null : idx);
  };

  const uniqueScriptures = new Set(passages.map((p) => p.scripture)).size;

  return (
    <>
      <div
        className="fixed inset-0 z-[100] transition-opacity duration-300"
        style={{
          background: "rgba(17,39,74,0.55)",
          opacity: isOpen ? 1 : 0,
          pointerEvents: isOpen ? "auto" : "none",
        }}
        aria-hidden={!isOpen}
        onClick={onClose}
      />

      <div
        role="dialog"
        aria-modal={isOpen}
        aria-label="All sources"
        aria-hidden={!isOpen}
        className="fixed right-0 top-0 bottom-0 z-[101] overflow-y-auto transition-transform duration-300 ease-out"
        style={{
          width: "min(440px, 92vw)",
          background: "var(--sanctum)",
          borderLeft: "1px solid var(--glass-border)",
          transform: isOpen ? "translateX(0)" : "translateX(100%)",
          padding: "24px 20px",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          onClick={onClose}
          className="absolute top-5 right-5 w-11 h-11 flex items-center justify-center rounded-xl transition-colors"
          style={{ border: "1px solid var(--glass-border)", color: "var(--text-secondary)", background: "var(--card)" }}
          aria-label="Close sources drawer"
        >
          ✕
        </button>

        <p className="text-lg font-serif font-bold" style={{ color: "var(--text-primary)" }}>
          All Scripture Sources
        </p>
        <p className="text-sm font-sans mb-5" style={{ color: "var(--text-muted)" }}>
          {passages.length} passages from {uniqueScriptures} sacred text{uniqueScriptures !== 1 ? "s" : ""}
        </p>

        <div className="space-y-3">
          {passages.map((p, i) => {
            const isExpanded = expandedIndex === i;
            const shortName = getScriptureShort(p.scripture);
            const fullName = getScriptureName(p.scripture, p.chunk_id);
            const icon = getScriptureIcon(p.scripture);
            const svgColor = getScriptureSVGColor(p.scripture);
            const matchPct = (p.similarity || 0.5) * 100;
            const relevanceColor = getRelevanceColor(matchPct);

            return (
              <div
                key={`${p.scripture}-${p.chunk_id || i}`}
                className="rounded-xl overflow-hidden transition-colors"
                style={{
                  border: `1px solid ${isExpanded ? "var(--glass-border-hover)" : "var(--glass-border)"}`,
                  background: "var(--card)",
                  boxShadow: "var(--shadow-card)",
                }}
              >
                <button
                  onClick={() => toggleAccordion(i)}
                  className="w-full text-left px-4 py-3.5 flex items-center justify-between gap-2"
                  style={{ minHeight: 54 }}
                  aria-expanded={isExpanded}
                  aria-controls={`drawer-passage-${i}`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="text-base shrink-0">{icon}</span>
                    <div className="min-w-0">
                      <span
                        className="inline-block px-2.5 py-0.5 rounded-md text-sm font-sans font-semibold"
                        style={{
                          color: svgColor.text,
                          background: svgColor.fill,
                          border: `1px solid ${svgColor.stroke}`,
                        }}
                      >
                        {shortName}
                      </span>
                      {fullName !== shortName && fullName.includes(",") && (
                        <p className="text-xs font-sans mt-1 truncate" style={{ color: "var(--text-muted)" }}>
                          {fullName.substring(fullName.indexOf(",") + 2)}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-sm font-sans font-semibold" style={{ color: "var(--gold-dim)" }}>
                      {matchPct.toFixed(0)}%
                    </span>
                    <span
                      className="text-xs transition-transform duration-200"
                      style={{
                        color: "var(--text-secondary)",
                        transform: isExpanded ? "rotate(180deg)" : "rotate(0deg)",
                      }}
                    >
                      ▼
                    </span>
                  </div>
                </button>

                {isExpanded && (
                  <div
                    id={`drawer-passage-${i}`}
                    className="px-4 pb-4 max-h-[420px] overflow-y-auto"
                    style={{ borderTop: "1px solid var(--glass-border)" }}
                  >
                    <div className="flex items-center gap-2 py-2.5">
                      <div className="w-16 h-1.5 rounded-full overflow-hidden" style={{ background: "rgba(201,168,76,0.16)" }}>
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${Math.min(100, matchPct)}%`,
                            background: `linear-gradient(to right, var(--gold), ${relevanceColor})`,
                          }}
                        />
                      </div>
                      <span className="text-sm font-sans font-semibold" style={{ color: relevanceColor }}>
                        {matchPct.toFixed(0)}% relevance
                      </span>
                    </div>

                    <p className="font-serif text-[1rem] leading-[1.78] whitespace-pre-line" style={{ color: "var(--text-body)" }}>
                      {p.text}
                    </p>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
