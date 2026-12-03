"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/components/AuthProvider";
import QuestionInput from "@/components/QuestionInput";
import AnswerTabs from "@/components/AnswerTabs";
import AudioPlayer from "@/components/AudioPlayer";
import VoiceModeToggle from "@/components/VoiceModeToggle";
import FontSizeToggle from "@/components/FontSizeToggle";
import SubscribeGate from "@/components/SubscribeGate";
import ShareBar from "@/components/ShareBar";
import LotusWatermark from "@/components/LotusWatermark";
import WarmSkeleton from "@/components/WarmSkeleton";
import { queryStream, type Passage } from "@/lib/api";

export default function Home() {
  const { user, isAuthenticated, isLoading: authLoading, refreshUser, logout } = useAuth();
  const router = useRouter();

  const [isLoading, setIsLoading] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);

  const [passages, setPassages] = useState<Passage[]>([]);
  const [answer, setAnswer] = useState("");
  const [audioId, setAudioId] = useState<string | null>(null);
  const [audioUnavailable, setAudioUnavailable] = useState(false);
  const [currentQuestion, setCurrentQuestion] = useState("");

  // Subscribe gate state
  const [showQuotaWall, setShowQuotaWall] = useState(false);
  const [quotaWallType, setQuotaWallType] = useState<"text" | "voice">("text");

  const cleanupStreamRef = useRef<(() => void) | null>(null);
  const gestureAudioRef = useRef<HTMLAudioElement | null>(null);

  // Batch SSE answer chunks per animation frame to cut mobile React re-renders ~70%
  const pendingChunkRef = useRef<string>("");
  const chunkRafRef = useRef<number>(0);

  const flushPendingChunks = useCallback(() => {
    chunkRafRef.current = 0;
    const buffered = pendingChunkRef.current;
    if (buffered) {
      pendingChunkRef.current = "";
      setAnswer((prev) => prev + buffered);
    }
  }, []);

  // Auth guard
  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      router.replace("/auth/");
    }
  }, [isAuthenticated, authLoading, router]);

  // Clean up rAF + active stream on unmount
  useEffect(() => {
    return () => {
      if (chunkRafRef.current) cancelAnimationFrame(chunkRafRef.current);
      if (cleanupStreamRef.current) cleanupStreamRef.current();
    };
  }, []);

  const resetView = useCallback(() => {
    if (cleanupStreamRef.current) {
      cleanupStreamRef.current();
      cleanupStreamRef.current = null;
    }
    if (chunkRafRef.current) {
      cancelAnimationFrame(chunkRafRef.current);
      chunkRafRef.current = 0;
    }
    pendingChunkRef.current = "";
    setIsLoading(false);
    setIsSearching(false);
    setIsStreaming(false);
    setAnswer("");
    setPassages([]);
    setAudioId(null);
    setAudioUnavailable(false);
    setStreamError(null);
    setCurrentQuestion("");
  }, []);

  const handleSubmit = useCallback(
    (question: string) => {
      if (cleanupStreamRef.current) {
        cleanupStreamRef.current();
        cleanupStreamRef.current = null;
      }
      if (chunkRafRef.current) {
        cancelAnimationFrame(chunkRafRef.current);
        chunkRafRef.current = 0;
      }
      pendingChunkRef.current = "";

      setIsLoading(true);
      setIsSearching(true);
      setIsStreaming(false);
      setStreamError(null);
      setPassages([]);
      setAnswer("");
      setAudioId(null);
      setAudioUnavailable(false);
      setCurrentQuestion(question);

      if (gestureAudioRef.current) {
        gestureAudioRef.current.onended = null;
        gestureAudioRef.current.onerror = null;
        gestureAudioRef.current.onstalled = null;
        gestureAudioRef.current.onloadedmetadata = null;
        gestureAudioRef.current.ondurationchange = null;
        gestureAudioRef.current.pause();
        gestureAudioRef.current.src = "";
      }
      // Unlock HTMLAudioElement synchronously inside user click gesture for iOS Safari autoplay.
      // Guard pause() with src.startsWith("data:") so a fast cached audioId swap is NEVER paused!
      if (voiceEnabled) {
        const silentAudio = new Audio(
          "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA"
        );
        silentAudio.play().then(() => {
          if (silentAudio.src.startsWith("data:")) {
            silentAudio.pause();
            silentAudio.currentTime = 0;
          }
        }).catch(() => {
          // Non-fatal; AudioPlayer falls back to manual play button
        });
        gestureAudioRef.current = silentAudio;
      } else {
        gestureAudioRef.current = null;
      }

      const cleanup = queryStream(
        question,
        {
          onPassages: (p) => {
            setPassages(p);
            setIsSearching(false);
            setIsStreaming(true);
          },
          onAnswerChunk: (chunk) => {
            pendingChunkRef.current += chunk;
            if (!chunkRafRef.current) {
              chunkRafRef.current = requestAnimationFrame(flushPendingChunks);
            }
          },
          onAudioId: (id) => {
            setAudioUnavailable(false);
            setAudioId(id);
          },
          onAudioStatus: (status) => {
            if (status === "unavailable") {
              setAudioUnavailable(true);
            }
          },
          onDone: () => {
            if (chunkRafRef.current) {
              cancelAnimationFrame(chunkRafRef.current);
              chunkRafRef.current = 0;
            }
            flushPendingChunks();
            setIsLoading(false);
            setIsStreaming(false);
            cleanupStreamRef.current = null;
            refreshUser();
          },
          onError: (err) => {
            flushPendingChunks();
            setStreamError(err);
            setIsLoading(false);
            setIsSearching(false);
            setIsStreaming(false);
            cleanupStreamRef.current = null;
          },
          onQuotaExhausted: (quotaType) => {
            setIsLoading(false);
            setIsSearching(false);
            setQuotaWallType((quotaType === "voice" ? "voice" : "text") as "text" | "voice");
            setShowQuotaWall(true);
          },
          onNoMatch: (message: string) => {
            setAnswer(message);
            setPassages([]);
            setIsLoading(false);
            setIsSearching(false);
            setIsStreaming(false);
          },
        },
        { includeVoice: voiceEnabled }
      );

      cleanupStreamRef.current = cleanup;
    },
    [voiceEnabled, refreshUser, flushPendingChunks]
  );

  if (authLoading) {
    return (
      <main
        className="relative z-10 min-h-screen flex items-center justify-center"
        style={{ background: "var(--sanctum)" }}
      >
        <div
          className="animate-spin w-8 h-8 rounded-full border-2 border-t-transparent"
          style={{ borderColor: "var(--gold)", borderTopColor: "transparent" }}
        />
      </main>
    );
  }

  const textQuota = user?.text_quota ?? 0;
  const voiceQuota = user?.voice_quota ?? 0;
  const textExhausted = textQuota <= 0;
  const voiceExhausted = voiceQuota <= 0;
  const currentModeExhausted = voiceEnabled ? voiceExhausted : textExhausted;
  const hasActiveResult = !!answer || isStreaming || isSearching;

  return (
    <div className="relative z-10 min-h-screen flex flex-col">
      {/* Full-bleed sticky frosted glass header (zero mobile side/top gap) */}
      <header
        className="sticky top-0 z-50 w-full"
        style={{
          background: "rgba(250,246,239,0.88)",
          borderBottom: "1px solid var(--glass-border)",
          backdropFilter: "blur(20px)",
          WebkitBackdropFilter: "blur(20px)",
        }}
      >
        <div className="max-w-3xl mx-auto flex items-center justify-between px-4 sm:px-6 py-2.5">
          <button
            type="button"
            onClick={resetView}
            className="flex items-center gap-2.5 text-left"
            aria-label="Prabhupada AI home"
          >
            <picture>
              <source srcSet="/prabhupada-walking.webp" type="image/webp" />
              <img
                src="/prabhupada-walking.png"
                alt="Prabhupada AI"
                className="shrink-0"
                width={24}
                height={38}
                style={{ height: 36, width: "auto", objectFit: "contain" }}
              />
            </picture>
            <span
              className="text-lg sm:text-xl font-bold font-serif"
              style={{ color: "var(--text-primary)", letterSpacing: "-0.02em" }}
            >
              Prabhupada AI
            </span>
          </button>

          <div className="flex items-center gap-2">
            <FontSizeToggle />
            <a
              href="/history/"
              className="flex items-center justify-center transition-all"
              style={{
                background: "rgba(255,255,255,0.75)",
                border: "1px solid var(--glass-border)",
                borderRadius: 10,
                minHeight: 44,
                minWidth: 44,
                color: "var(--text-secondary)",
              }}
              aria-label="History"
              title="Your past questions"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={1.6}
                  d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
                />
              </svg>
            </a>
            <button
              onClick={logout}
              className="rounded-full cursor-pointer transition-opacity hover:opacity-80 flex items-center justify-center"
              style={{ minHeight: 44, minWidth: 44 }}
              aria-label="Sign out"
              title="Sign out"
            >
              {user?.photo_url ? (
                <img
                  src={user.photo_url}
                  alt={user.name}
                  className="w-9 h-9 rounded-full shadow-sm"
                  style={{ border: "2px solid var(--glass-border-hover)" }}
                />
              ) : (
                <div
                  className="w-9 h-9 rounded-full flex items-center justify-center"
                  style={{
                    background: "linear-gradient(135deg, var(--krishna-blue), var(--krishna-blue-light))",
                    border: "2px solid var(--glass-border-hover)",
                  }}
                >
                  <span className="text-sm font-sans font-semibold" style={{ color: "var(--sanctum)" }}>
                    {user?.name?.charAt(0)?.toUpperCase() || "?"}
                  </span>
                </div>
              )}
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 flex flex-col items-center px-4 sm:px-6 pt-6 sm:pt-10 pb-8 w-full">
        {/* Greeting — compact when answer is active so reading stays above fold on mobile */}
        {!hasActiveResult && (
          <div className="relative text-center mb-7 sm:mb-9 w-full max-w-2xl">
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background:
                  "radial-gradient(ellipse 65% 45% at 50% 50%, rgba(201,168,76,0.12) 0%, transparent 72%)",
              }}
            />
            <LotusWatermark />
            <h1
              className="relative text-3xl sm:text-4xl font-serif font-bold leading-tight"
              style={{ color: "var(--text-primary)", letterSpacing: "-0.02em" }}
            >
              Hare Kṛṣṇa
              {user?.name
                ? `, ${user.name.split(" ")[0].charAt(0).toUpperCase()}${user.name.split(" ")[0].slice(1)}`
                : ""}
              .
            </h1>
            <p
              className="relative mt-2.5 text-[1.05rem] sm:text-lg font-serif max-w-md mx-auto"
              style={{ color: "var(--text-secondary)", lineHeight: 1.65 }}
            >
              What would you like to ask Srila Prabhupada?
            </p>
          </div>
        )}

        {/* Search input + voice toggle */}
        <QuestionInput
          onSubmit={handleSubmit}
          isLoading={isLoading}
          disabled={currentModeExhausted}
          hideExamples={hasActiveResult}
        >
          <VoiceModeToggle
            voiceEnabled={voiceEnabled}
            onToggle={(v) => {
              setVoiceEnabled(v);
              resetView();
            }}
            disabled={isLoading}
            textQuota={textQuota}
            voiceQuota={voiceQuota}
            voiceQuotaExhausted={voiceExhausted}
          />
        </QuestionInput>

        {/* Error banner */}
        {streamError && (
          <div
            className="w-full max-w-3xl mx-auto mt-4 px-4 py-3 rounded-xl text-sm font-sans flex items-center justify-between gap-3"
            style={{
              background: "rgba(184,68,34,0.09)",
              border: "1px solid rgba(184,68,34,0.3)",
              color: "var(--text-primary)",
            }}
          >
            <span>{streamError}</span>
            <button
              onClick={() => setStreamError(null)}
              className="shrink-0 w-8 h-8 flex items-center justify-center rounded-full"
              style={{ color: "var(--text-secondary)" }}
              aria-label="Dismiss error"
            >
              ✕
            </button>
          </div>
        )}

        {/* Searching skeleton */}
        {isSearching && (
          <div className="w-full max-w-3xl mx-auto mt-7">
            <div className="flex items-center gap-3 mb-4">
              <div className="relative w-4 h-4">
                <span
                  className="absolute inset-0 rounded-full animate-ping"
                  style={{ background: "rgba(26,58,107,0.22)" }}
                />
                <span
                  className="relative block w-4 h-4 rounded-full"
                  style={{ background: "rgba(26,58,107,0.5)" }}
                />
              </div>
              <span className="text-sm font-sans font-medium" style={{ color: "var(--text-secondary)" }}>
                Searching 14 sacred texts…
              </span>
            </div>
            <WarmSkeleton />
          </div>
        )}

        {/* Audio player — shows immediately in Voice mode once query starts */}
        {voiceEnabled && (
          <AudioPlayer
            audioId={audioId}
            gestureAudio={gestureAudioRef.current}
            isPreparing={isSearching || isStreaming}
            unavailable={audioUnavailable}
          />
        )}

        {/* Results with tabs */}
        <AnswerTabs
          passages={passages}
          answer={answer}
          isStreaming={isStreaming}
          isSearching={isSearching}
          question={currentQuestion}
          voiceEnabled={voiceEnabled}
        />

        {/* ShareBar + New Question action */}
        {answer && !isStreaming && (
          <div className="w-full max-w-3xl mx-auto mt-3 space-y-4">
            <div
              className="rounded-xl overflow-hidden"
              style={{
                border: "1px solid var(--glass-border)",
                boxShadow: "var(--shadow-card)",
              }}
            >
              <ShareBar answerText={answer} question={currentQuestion} />
            </div>
            <div className="flex justify-center">
              <button
                type="button"
                onClick={resetView}
                className="px-5 py-2.5 rounded-full font-sans text-sm font-semibold transition-colors"
                style={{
                  minHeight: 44,
                  color: "var(--text-primary)",
                  background: "rgba(255,255,255,0.75)",
                  border: "1px solid var(--glass-border-hover)",
                }}
              >
                Ask another question
              </button>
            </div>
          </div>
        )}

        {/* Subscribe Gate Modal */}
        {showQuotaWall && (
          <SubscribeGate
            quotaType={quotaWallType}
            userEmail={user?.email ?? ""}
            textRemaining={textQuota}
            voiceRemaining={voiceQuota}
            onSubmit={() => setShowQuotaWall(false)}
            onDismiss={() => setShowQuotaWall(false)}
          />
        )}

        {/* Footer */}
        <footer
          className="mt-auto pt-14 pb-4 text-center font-sans"
          style={{ color: "var(--text-muted)", fontSize: "0.875rem", letterSpacing: "0.03em" }}
        >
          Powered by FAISS + Claude + ElevenLabs
        </footer>
      </main>
    </div>
  );
}
