"use client";

import type { Passage } from "@/lib/api";
import { getScriptureName, getScriptureIcon, getRelevanceColor } from "@/lib/scriptures";

interface SourceDetailProps {
  passage: Passage | null;
  onClose: () => void;
}

export default function SourceDetail({ passage, onClose }: SourceDetailProps) {
  if (!passage) return null;

  const fullName = getScriptureName(passage.scripture, passage.chunk_id);
  const icon = getScriptureIcon(passage.scripture);
  const matchPct = (passage.similarity || 0.5) * 100;
  const relevanceColor = getRelevanceColor(matchPct);

  return (
    <div
      className="w-full mt-4 rounded-2xl overflow-hidden"
      style={{
        border: "1px solid var(--glass-border)",
        background: "var(--card)",
        boxShadow: "var(--shadow-strong)",
      }}
    >
      <div className="max-h-[460px] overflow-y-auto" style={{ scrollbarWidth: "thin" }}>
        {/* Sticky header */}
        <div
          className="flex items-center justify-between px-5 py-4 sticky top-0 z-10"
          style={{
            borderBottom: "1px solid var(--glass-border)",
            background: "var(--card)",
          }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <span className="text-lg shrink-0">{icon}</span>
            <div className="min-w-0">
              <p className="text-[1rem] font-serif font-bold truncate" style={{ color: "var(--text-primary)" }}>
                {fullName.split(",")[0]}
              </p>
              {fullName.includes(",") && (
                <p className="text-sm font-sans truncate" style={{ color: "var(--text-muted)" }}>
                  {fullName.substring(fullName.indexOf(",") + 2)}
                </p>
              )}
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-11 h-11 min-w-[44px] flex items-center justify-center rounded-xl transition-colors"
            style={{ border: "1px solid var(--glass-border)", color: "var(--text-secondary)" }}
            aria-label="Close source detail"
          >
            ✕
          </button>
        </div>

        {/* Relevance bar */}
        <div className="flex items-center gap-2.5 px-5 py-2.5">
          <div className="w-20 h-1.5 rounded-full overflow-hidden" style={{ background: "rgba(201,168,76,0.16)" }}>
            <div
              className="h-full rounded-full"
              style={{
                width: `${Math.min(100, matchPct)}%`,
                background: `linear-gradient(to right, var(--gold), ${relevanceColor})`,
              }}
            />
          </div>
          <span className="text-sm font-sans font-semibold" style={{ color: relevanceColor }}>
            {matchPct.toFixed(0)}% match
          </span>
        </div>

        {/* Full passage text — rem scaling for FontSizeToggle */}
        <div className="px-5 pb-6">
          <p className="font-serif text-[1.03rem] leading-[1.8] whitespace-pre-line" style={{ color: "var(--text-body)" }}>
            {passage.text}
          </p>
        </div>
      </div>
    </div>
  );
}
