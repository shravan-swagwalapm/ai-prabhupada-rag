"use client";

import { useEffect, useState, useMemo } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/components/AuthProvider";
import { fetchHistory, parsePassages, type HistoryEntry } from "@/lib/api";
import RichAnswer from "@/components/RichAnswer";
import AudioPlayer from "@/components/AudioPlayer";
import FontSizeToggle from "@/components/FontSizeToggle";
import ShareBar from "@/components/ShareBar";
import SourceGraph from "@/components/SourceGraph";
import SourceDetail from "@/components/SourceDetail";
import SourceDrawer from "@/components/SourceDrawer";

const PAGE_SIZE = 25;

export default function HistoryPage() {
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const router = useRouter();

  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [selectedHistoryPassage, setSelectedHistoryPassage] = useState<number | null>(null);
  const [historyDrawerOpen, setHistoryDrawerOpen] = useState(false);

  useEffect(() => {
    setSelectedHistoryPassage(null);
    setHistoryDrawerOpen(false);
  }, [expandedId]);

  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      router.replace("/auth/");
    }
  }, [isAuthenticated, authLoading, router]);

  useEffect(() => {
    if (!isAuthenticated) return;

    (async () => {
      setFetchError(null);
      try {
        const data = await fetchHistory(PAGE_SIZE, 0);
        setEntries(data.entries);
        setTotal(data.total);
      } catch {
        setFetchError("Could not load your past questions. Please refresh and try again.");
      } finally {
        setIsLoading(false);
      }
    })();
  }, [isAuthenticated]);

  const handleLoadMore = async () => {
    if (isLoadingMore || entries.length >= total) return;
    setIsLoadingMore(true);
    try {
      const data = await fetchHistory(PAGE_SIZE, entries.length);
      setEntries((prev) => [...prev, ...data.entries]);
      setTotal(data.total);
    } catch {
      setFetchError("Failed to load older questions.");
    } finally {
      setIsLoadingMore(false);
    }
  };

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (e) =>
        e.question.toLowerCase().includes(q) ||
        e.answer_text.toLowerCase().includes(q)
    );
  }, [entries, searchQuery]);

  if (authLoading) {
    return (
      <main className="relative z-10 min-h-screen flex items-center justify-center">
        <div
          className="animate-spin w-8 h-8 border-2 border-t-transparent rounded-full"
          style={{ borderColor: "var(--gold)", borderTopColor: "transparent" }}
        />
      </main>
    );
  }

  return (
    <div className="relative z-10 min-h-screen flex flex-col">
      {/* Full-bleed sticky frosted header */}
      <header
        className="sticky top-0 z-50 w-full"
        style={{
          background: "rgba(250,246,239,0.88)",
          borderBottom: "1px solid var(--glass-border)",
          backdropFilter: "blur(20px)",
          WebkitBackdropFilter: "blur(20px)",
        }}
      >
        <div className="max-w-3xl mx-auto flex items-center gap-3 px-4 sm:px-6 py-2.5">
          <button
            onClick={() => router.push("/")}
            className="rounded-xl transition-colors flex items-center justify-center shrink-0"
            style={{
              minHeight: 44,
              minWidth: 44,
              background: "rgba(255,255,255,0.75)",
              border: "1px solid var(--glass-border)",
              color: "var(--text-primary)",
            }}
            aria-label="Back to Prabhupada AI"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
            </svg>
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="text-xl sm:text-2xl font-serif font-bold truncate" style={{ color: "var(--text-primary)" }}>
              Your Questions
            </h1>
          </div>
          <span className="text-sm font-sans font-medium shrink-0" style={{ color: "var(--text-muted)" }}>
            {total} total
          </span>
          <FontSizeToggle />
        </div>
      </header>

      <main className="flex-1 px-4 sm:px-6 py-6 sm:py-8">
        <div className="max-w-3xl mx-auto">
          {/* Search filter */}
          {entries.length > 0 && (
            <div className="mb-5">
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search your past questions…"
                className="w-full px-4 py-3 rounded-xl font-sans text-base outline-none"
                style={{
                  background: "var(--card)",
                  border: "1px solid var(--glass-border)",
                  color: "var(--text-primary)",
                  boxShadow: "var(--shadow-card)",
                  minHeight: 48,
                }}
              />
            </div>
          )}

          {/* Error banner */}
          {fetchError && (
            <div
              className="mb-5 px-4 py-3 rounded-xl text-sm font-sans"
              role="alert"
              style={{
                background: "rgba(184,68,34,0.09)",
                border: "1px solid rgba(184,68,34,0.3)",
                color: "var(--text-primary)",
              }}
            >
              {fetchError}
            </div>
          )}

          {isLoading ? (
            <div className="flex items-center gap-3 py-10" style={{ color: "var(--text-secondary)" }}>
              <svg className="w-5 h-5 animate-spin" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
              <span className="font-serif italic">Loading your history…</span>
            </div>
          ) : entries.length === 0 && !fetchError ? (
            <div className="text-center py-20">
              <p className="font-sans text-base" style={{ color: "var(--text-secondary)" }}>
                You haven&rsquo;t asked any questions yet.
              </p>
              <button
                onClick={() => router.push("/")}
                className="mt-5 px-6 py-2.5 rounded-full text-white font-sans font-semibold text-sm transition-opacity hover:opacity-95"
                style={{ backgroundColor: "var(--krishna-blue)", minHeight: 48 }}
              >
                Ask your first question
              </button>
            </div>
          ) : filteredEntries.length === 0 ? (
            <p className="text-center py-12 font-sans" style={{ color: "var(--text-muted)" }}>
              No questions match &ldquo;{searchQuery}&rdquo;.
            </p>
          ) : (
            <div className="space-y-3.5">
              {filteredEntries.map((entry) => {
                const isExpanded = expandedId === entry.id;
                const date = new Date(entry.created_at).toLocaleDateString("en-US", {
                  month: "short",
                  day: "numeric",
                  hour: "numeric",
                  minute: "2-digit",
                });

                return (
                  <div
                    key={entry.id}
                    className="overflow-hidden rounded-2xl"
                    style={{
                      border: `1px solid ${isExpanded ? "var(--glass-border-hover)" : "var(--glass-border)"}`,
                      background: "var(--card)",
                      boxShadow: "var(--shadow-card)",
                    }}
                  >
                    <button
                      onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                      aria-expanded={isExpanded}
                      aria-label={`${isExpanded ? "Collapse" : "Expand"} answer for: ${entry.question}`}
                      className="w-full text-left px-4 sm:px-5 py-4 sm:py-5 flex items-start gap-3"
                    >
                      <div className="flex-1 min-w-0">
                        <p className="font-serif font-semibold text-[1.08rem] leading-snug line-clamp-2" style={{ color: "var(--text-primary)" }}>
                          {entry.question}
                        </p>
                        <div className="flex items-center gap-2 mt-2">
                          <span className="text-sm font-sans" style={{ color: "var(--text-muted)" }}>
                            {date}
                          </span>
                          <span
                            className="px-2 py-0.5 rounded-full text-xs font-sans font-semibold uppercase tracking-wide"
                            style={{
                              background:
                                entry.answer_mode === "voice"
                                  ? "rgba(201,168,76,0.18)"
                                  : "rgba(26,58,107,0.07)",
                              color:
                                entry.answer_mode === "voice"
                                  ? "var(--gold-dim)"
                                  : "var(--text-secondary)",
                            }}
                          >
                            {entry.answer_mode}
                          </span>
                        </div>
                      </div>
                      <svg
                        className={`w-5 h-5 shrink-0 mt-1 transition-transform ${
                          isExpanded ? "rotate-180" : ""
                        }`}
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                      </svg>
                    </button>

                    {isExpanded && (
                      <div className="px-4 sm:px-6 pb-5" style={{ borderTop: "1px solid var(--glass-border)" }}>
                        {/* Audio player (manual play on History so it never blasts unexpectedly) */}
                        {entry.audio_id && (
                          <div className="mb-4">
                            <AudioPlayer audioId={entry.audio_id} autoPlay={false} />
                          </div>
                        )}

                        <div className="pt-4">
                          <RichAnswer
                            text={entry.answer_text}
                            mode={entry.answer_mode === "voice" ? "voice" : "text"}
                          />
                        </div>

                        <div
                          className="mt-5 rounded-xl overflow-hidden"
                          style={{ border: "1px solid var(--glass-border)" }}
                        >
                          <ShareBar answerText={entry.answer_text} question={entry.question} />
                        </div>

                        {(() => {
                          const historyPassages = parsePassages(entry.passages_json);
                          if (historyPassages.length === 0) return null;
                          return (
                            <div className="mt-5">
                              <SourceGraph
                                passages={historyPassages}
                                question={entry.question}
                                selectedIndex={selectedHistoryPassage}
                                onCardTap={(i) =>
                                  setSelectedHistoryPassage(selectedHistoryPassage === i ? null : i)
                                }
                                onCenterTap={() => setHistoryDrawerOpen(true)}
                                compact
                                instanceId={`history-${entry.id}`}
                              />
                              <SourceDetail
                                passage={
                                  selectedHistoryPassage !== null
                                    ? historyPassages[selectedHistoryPassage]
                                    : null
                                }
                                onClose={() => setSelectedHistoryPassage(null)}
                              />
                              <SourceDrawer
                                passages={historyPassages}
                                isOpen={historyDrawerOpen}
                                onClose={() => setHistoryDrawerOpen(false)}
                              />
                            </div>
                          );
                        })()}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Load more pagination */}
              {entries.length < total && !searchQuery.trim() && (
                <div className="flex justify-center pt-4">
                  <button
                    onClick={handleLoadMore}
                    disabled={isLoadingMore}
                    className="px-6 py-2.5 rounded-full font-sans font-semibold text-sm transition-colors disabled:opacity-50"
                    style={{
                      minHeight: 44,
                      background: "var(--card)",
                      border: "1px solid var(--glass-border-hover)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {isLoadingMore ? "Loading…" : `Load more (${total - entries.length} remaining)`}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
