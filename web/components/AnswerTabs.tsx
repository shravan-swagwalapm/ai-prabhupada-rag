"use client";

import { useState, useEffect } from "react";
import AIAnswer from "@/components/AIAnswer";
import SourceGraph from "@/components/SourceGraph";
import SourceDetail from "@/components/SourceDetail";
import SourceDrawer from "@/components/SourceDrawer";
import type { Passage } from "@/lib/api";
import { getScriptureShort, getScriptureIcon, getScriptureSVGColor, getRelevanceColor } from "@/lib/scriptures";

interface Props {
  passages: Passage[];
  answer: string;
  isStreaming: boolean;
  isSearching: boolean;
  question: string;
  voiceEnabled?: boolean;
}

type Tab = "answer" | "sources";
type SourceView = "cards" | "graph";

export default function AnswerTabs({
  passages,
  answer,
  isStreaming,
  isSearching,
  question,
  voiceEnabled = false,
}: Props) {
  const [activeTab, setActiveTab] = useState<Tab>("answer");
  const [sourceView, setSourceView] = useState<SourceView>("cards");
  const [selectedPassageIndex, setSelectedPassageIndex] = useState<number | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Reset state on new query; default to Answer tab
  useEffect(() => {
    setSelectedPassageIndex(null);
    setDrawerOpen(false);
    setActiveTab("answer");
  }, [passages]);

  const hasContent = passages.length > 0 || answer || isStreaming || isSearching;
  if (!hasContent) return null;

  return (
    <div className="w-full max-w-3xl mx-auto mt-7">
      {/* Tab bar — flex-wrap prevents overflow at 375px with 130% font scale */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 mb-5"
        style={{ borderBottom: "1px solid var(--glass-border)" }}
      >
        <div className="flex gap-1">
          <button
            onClick={() => setActiveTab("answer")}
            className="relative px-4 sm:px-5 py-2.5 text-[1rem] font-serif font-semibold transition-colors"
            style={{
              color: activeTab === "answer" ? "var(--text-primary)" : "var(--text-muted)",
              minHeight: 44,
            }}
          >
            Answer
            {activeTab === "answer" && (
              <span
                className="absolute bottom-0 left-0 right-0 rounded-full"
                style={{ background: "var(--krishna-blue)", height: "2.5px" }}
              />
            )}
          </button>
          <button
            onClick={() => setActiveTab("sources")}
            className="relative px-4 sm:px-5 py-2.5 text-[1rem] font-serif font-semibold transition-colors"
            style={{
              color: activeTab === "sources" ? "var(--text-primary)" : "var(--text-muted)",
              minHeight: 44,
            }}
          >
            Sources{passages.length > 0 ? ` (${passages.length})` : ""}
            {activeTab === "sources" && (
              <span
                className="absolute bottom-0 left-0 right-0 rounded-full"
                style={{ background: "var(--krishna-blue)", height: "2.5px" }}
              />
            )}
          </button>
        </div>

        {/* View switcher inside Sources tab (44px touch targets for 60-75yo users) */}
        {activeTab === "sources" && passages.length > 0 && (
          <div className="flex items-center gap-1.5 pb-1">
            <button
              onClick={() => setSourceView("cards")}
              className="px-3.5 py-2 rounded-lg text-xs font-sans font-semibold transition-colors"
              style={{
                minHeight: 44,
                background: sourceView === "cards" ? "var(--krishna-blue)" : "transparent",
                color: sourceView === "cards" ? "var(--sanctum)" : "var(--text-secondary)",
              }}
            >
              Cards
            </button>
            <button
              onClick={() => setSourceView("graph")}
              className="px-3.5 py-2 rounded-lg text-xs font-sans font-semibold transition-colors"
              style={{
                minHeight: 44,
                background: sourceView === "graph" ? "var(--krishna-blue)" : "transparent",
                color: sourceView === "graph" ? "var(--sanctum)" : "var(--text-secondary)",
              }}
            >
              Map
            </button>
          </div>
        )}
      </div>

      {/* Tab content */}
      {activeTab === "answer" ? (
        <div className="space-y-4">
          <AIAnswer answer={answer} isStreaming={isStreaming} mode={voiceEnabled ? "voice" : "text"} />
        </div>
      ) : (
        <div>
          {isSearching ? (
            <div className="flex items-center gap-3 py-8" style={{ color: "var(--text-secondary)" }}>
              <div className="relative w-5 h-5">
                <span className="absolute inset-0 rounded-full animate-ping" style={{ background: "rgba(201,168,76,0.3)" }} />
                <span className="relative block w-5 h-5 rounded-full" style={{ background: "rgba(201,168,76,0.65)" }} />
              </div>
              <span className="font-serif italic">Searching 14 sacred texts…</span>
            </div>
          ) : sourceView === "cards" ? (
            /* Mobile-first readable Scripture Cards (legible at 375px & desktop) */
            <div className="space-y-3">
              {passages.map((p, i) => {
                const svgColor = getScriptureSVGColor(p.scripture);
                const shortName = getScriptureShort(p.scripture);
                const icon = getScriptureIcon(p.scripture);
                const matchPct = (p.similarity || 0.5) * 100;
                const relevanceColor = getRelevanceColor(matchPct);
                const isSelected = selectedPassageIndex === i;

                return (
                  <div
                    key={`${p.scripture}-${p.chunk_id || i}`}
                    className="rounded-2xl overflow-hidden transition-all"
                    style={{
                      background: "var(--card)",
                      border: `1.5px solid ${isSelected ? "var(--krishna-blue)" : "var(--glass-border)"}`,
                      boxShadow: "var(--shadow-card)",
                    }}
                  >
                    <button
                      onClick={() => setSelectedPassageIndex(isSelected ? null : i)}
                      aria-expanded={isSelected}
                      className="w-full text-left p-4 sm:p-5 flex flex-col gap-2"
                    >
                      <div className="flex items-center justify-between gap-2 w-full">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-base shrink-0">{icon}</span>
                          <span
                            className="px-2.5 py-0.5 rounded-md text-xs font-sans font-bold uppercase tracking-wider shrink-0"
                            style={{
                              background: svgColor.fill,
                              color: svgColor.text,
                              border: `1px solid ${svgColor.stroke}`,
                            }}
                          >
                            {p.scripture.toUpperCase()}
                          </span>
                          <span className="font-serif font-semibold text-[1rem] truncate" style={{ color: "var(--text-primary)" }}>
                            {shortName}
                          </span>
                        </div>
                        <span className="text-sm font-sans font-bold shrink-0" style={{ color: relevanceColor }}>
                          {matchPct.toFixed(0)}%
                        </span>
                      </div>

                      <p
                        className={`font-serif text-[0.98rem] leading-relaxed ${isSelected ? "whitespace-pre-line" : "line-clamp-2"}`}
                        style={{ color: "var(--text-body)" }}
                      >
                        {p.text}
                      </p>

                      <span className="text-xs font-sans font-semibold" style={{ color: "var(--gold-dim)" }}>
                        {isSelected ? "Show less ▲" : "Read full passage ▼"}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <>
              <div
                className="rounded-2xl p-4 sm:p-6"
                style={{
                  background: "var(--card)",
                  border: "1px solid var(--glass-border)",
                  boxShadow: "var(--shadow-card)",
                }}
              >
                <SourceGraph
                  passages={passages}
                  question={question}
                  selectedIndex={selectedPassageIndex}
                  onCardTap={(i) => setSelectedPassageIndex(selectedPassageIndex === i ? null : i)}
                  onCenterTap={() => setDrawerOpen(true)}
                />
              </div>
              <SourceDetail
                passage={selectedPassageIndex !== null ? passages[selectedPassageIndex] : null}
                onClose={() => setSelectedPassageIndex(null)}
              />
              <SourceDrawer
                passages={passages}
                isOpen={drawerOpen}
                onClose={() => setDrawerOpen(false)}
              />
            </>
          )}
        </div>
      )}
    </div>
  );
}
