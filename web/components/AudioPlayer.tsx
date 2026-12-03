"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { checkAudioStatus, getAudioUrl } from "@/lib/api";

interface Props {
  audioId: string | null;
  /** Pre-created Audio element from user gesture (for mobile auto-play). */
  gestureAudio?: HTMLAudioElement | null;
  /** Auto-play once streaming/ready (disable on /history so tapping past items stays quiet). */
  autoPlay?: boolean;
  /** Show a warm preparing banner while voice mode is generating its first spoken sentences. */
  isPreparing?: boolean;
  /** Show graceful unavailable banner when voice circuit breaker is open. */
  unavailable?: boolean;
}

type AudioState = "idle" | "generating" | "ready" | "playing" | "paused" | "error";
type BackendStatus = "pending" | "streaming" | "ready" | "error" | "unknown";

const POLL_TIMEOUT_MS = 5 * 60 * 1000;
const POLL_FAST_INTERVAL_MS = 350;    // Fast handshake while pending → streaming
const POLL_STREAM_INTERVAL_MS = 2000; // Relaxed poll while streaming to detect ready
const POLL_MAX_INTERVAL_MS = 5000;
const PROGRESS_THROTTLE_MS = 200;     // 5fps React updates instead of 60fps
const SPEED_OPTIONS = [1, 1.25, 1.5, 0.75] as const;

const WAVEFORM_BARS = Array.from({ length: 28 }, (_, i) =>
  Math.round(28 + Math.abs(Math.sin(i * 0.65 + 0.4)) * 66)
);

/** Shared drag-to-scrub logic with unmount listener cleanup */
function useScrub(
  audioRef: React.MutableRefObject<HTMLAudioElement | null>,
  duration: number,
  setProgress: (p: number) => void,
  scrubDisabled: boolean
) {
  const isDragging = useRef(false);
  const dragProgress = useRef(0);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const getPositionFromEvent = useCallback(
    (e: MouseEvent | TouchEvent) => {
      const container = containerRef.current;
      if (!container || duration <= 0) return null;
      const rect = container.getBoundingClientRect();
      const clientX =
        "touches" in e
          ? (e.touches[0]?.clientX ?? e.changedTouches?.[0]?.clientX ?? 0)
          : e.clientX;
      const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return pct * duration;
    },
    [duration]
  );

  const onMove = useCallback(
    (e: MouseEvent | TouchEvent) => {
      if (!isDragging.current) return;
      const pos = getPositionFromEvent(e);
      if (pos !== null) {
        dragProgress.current = pos;
        setProgress(pos);
      }
    },
    [getPositionFromEvent, setProgress]
  );

  const onEnd = useCallback(() => {
    if (!isDragging.current) return;
    isDragging.current = false;
    const audio = audioRef.current;
    if (audio && isFinite(dragProgress.current) && dragProgress.current >= 0) {
      audio.currentTime = dragProgress.current;
    }
    document.removeEventListener("mousemove", onMove);
    document.removeEventListener("mouseup", onEnd);
    document.removeEventListener("touchmove", onMove);
    document.removeEventListener("touchend", onEnd);
  }, [audioRef, onMove]);

  // Clean up listeners if component unmounts mid-drag
  useEffect(() => {
    return () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onEnd);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
    };
  }, [onMove, onEnd]);

  const onStart = useCallback(
    (e: React.MouseEvent | React.TouchEvent) => {
      if (scrubDisabled || duration <= 0) return;
      isDragging.current = true;
      const pos = getPositionFromEvent(e.nativeEvent as MouseEvent | TouchEvent);
      if (pos !== null) {
        dragProgress.current = pos;
        setProgress(pos);
      }
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onEnd);
      document.addEventListener("touchmove", onMove);
      document.addEventListener("touchend", onEnd);
    },
    [scrubDisabled, duration, getPositionFromEvent, onMove, onEnd, setProgress]
  );

  return { containerRef, onStart, isDragging };
}

export default function AudioPlayer({
  audioId,
  gestureAudio,
  autoPlay = true,
  isPreparing = false,
  unavailable = false,
}: Props) {
  const [state, setState] = useState<AudioState>("idle");
  const [backendStatus, setBackendStatus] = useState<BackendStatus>("unknown");
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speedIndex, setSpeedIndex] = useState(0);
  const [hoveringBar, setHoveringBar] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollStartRef = useRef<number>(0);
  const animFrameRef = useRef<number>(0);
  const lastProgressUpdateRef = useRef<number>(0);
  const updateProgressLoopRef = useRef<() => void>(() => {});
  const autoPlayFiredRef = useRef<string | null>(null);
  const backendStatusRef = useRef<BackendStatus>("unknown");

  const currentSpeed = SPEED_OPTIONS[speedIndex];
  const speedRef = useRef<number>(currentSpeed);
  speedRef.current = currentSpeed;
  backendStatusRef.current = backendStatus;

  const scrubDisabled = backendStatus === "streaming";
  const progressBar = useScrub(audioRef, duration, setProgress, scrubDisabled);
  const waveformBar = useScrub(audioRef, duration, setProgress, scrubDisabled);
  const mobileWaveformBar = useScrub(audioRef, duration, setProgress, scrubDisabled);

  const stopPolling = () => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  };

  const startStreaming = useCallback(
    (id: string) => {
      if (autoPlayFiredRef.current === id) return;
      autoPlayFiredRef.current = id;

      const audio = gestureAudio || new Audio();
      audio.src = getAudioUrl(id);
      audio.playbackRate = speedRef.current;

      audio.onended = () => {
        setState("ready");
        setProgress(0);
      };
      audio.onerror = () => {
        setState("error");
      };
      audio.onstalled = () => {
        if (backendStatusRef.current === "error") {
          setState("error");
        }
      };
      audio.onloadedmetadata = () => {
        if (isFinite(audio.duration) && audio.duration > 0) {
          setDuration(audio.duration);
        }
      };
      audio.ondurationchange = () => {
        if (isFinite(audio.duration) && audio.duration > 0) {
          setDuration(audio.duration);
        }
      };

      audioRef.current = audio;
      audio
        .play()
        .then(() => {
          setState("playing");
          lastProgressUpdateRef.current = 0;
          animFrameRef.current = requestAnimationFrame(() => updateProgressLoopRef.current());
        })
        .catch(() => {
          setState("ready");
        });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gestureAudio]
  );

  useEffect(() => {
    if (!audioId) {
      setState("idle");
      setBackendStatus("unknown");
      setProgress(0);
      setDuration(0);
      stopPolling();
      return;
    }

    setState("generating");
    setBackendStatus("pending");
    pollStartRef.current = Date.now();
    autoPlayFiredRef.current = null;
    let currentInterval = POLL_FAST_INTERVAL_MS;
    let cancelled = false;

    const handleStatus = (status: Awaited<ReturnType<typeof checkAudioStatus>>) => {
      if (cancelled) return false;
      if (status === null) return true; // retry

      if (status.status === "streaming") {
        setBackendStatus("streaming");
        if (autoPlay) {
          startStreaming(audioId);
        } else {
          setState((prev) => (prev === "generating" ? "ready" : prev));
        }
        currentInterval = POLL_STREAM_INTERVAL_MS;
        return true; // keep polling to catch ready
      }

      if (status.status === "ready") {
        setBackendStatus("ready");
        if (autoPlay && autoPlayFiredRef.current !== audioId) {
          startStreaming(audioId);
        } else {
          setState((prev) => (prev === "generating" ? "ready" : prev));
        }
        return false; // stop polling
      }

      if (status.status === "error" || status.status === "not_found" || status.status === "unavailable") {
        setBackendStatus("error");
        setState("error");
        return false;
      }

      // pending — keep polling fast up to 2s, then back off gently
      currentInterval = Math.min(Math.round(currentInterval * 1.35), POLL_MAX_INTERVAL_MS);
      return true;
    };

    const schedulePoll = () => {
      if (cancelled) return;
      timeoutRef.current = setTimeout(async () => {
        if (cancelled) return;
        if (Date.now() - pollStartRef.current > POLL_TIMEOUT_MS) {
          setState("error");
          setBackendStatus("error");
          return;
        }
        const status = await checkAudioStatus(audioId);
        if (handleStatus(status)) {
          schedulePoll();
        }
      }, currentInterval);
    };

    (async () => {
      const status = await checkAudioStatus(audioId);
      if (handleStatus(status)) {
        schedulePoll();
      }
    })();

    return () => {
      cancelled = true;
      stopPolling();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioId, autoPlay]);

  useEffect(() => {
    return () => {
      const audio = audioRef.current;
      if (audio) {
        // Clear handlers before resetting src so old element never fires spurious onerror
        audio.onended = null;
        audio.onerror = null;
        audio.onstalled = null;
        audio.onloadedmetadata = null;
        audio.ondurationchange = null;
        audio.pause();
        audio.src = "";
        audioRef.current = null;
      }
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    };
  }, [audioId]);

  // Throttled rAF loop (~5fps) cuts React re-renders by ~90% vs 60fps
  const updateProgressLoop = () => {
    const audio = audioRef.current;
    const now = performance.now();
    if (
      audio &&
      !progressBar.isDragging.current &&
      !waveformBar.isDragging.current &&
      !mobileWaveformBar.isDragging.current &&
      now - lastProgressUpdateRef.current >= PROGRESS_THROTTLE_MS
    ) {
      lastProgressUpdateRef.current = now;
      setProgress(audio.currentTime);
      if (isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
      }
    }
    if (audio && !audio.paused && !audio.ended) {
      animFrameRef.current = requestAnimationFrame(() => updateProgressLoopRef.current());
    }
  };
  updateProgressLoopRef.current = updateProgressLoop;

  const togglePlay = () => {
    if (!audioId || state === "generating" || state === "error") return;

    if (!audioRef.current) {
      const audio = new Audio(getAudioUrl(audioId));
      audio.playbackRate = currentSpeed;
      audio.onended = () => {
        setState("ready");
        setProgress(0);
      };
      audio.onerror = () => setState("error");
      audio.onloadedmetadata = () => {
        if (isFinite(audio.duration) && audio.duration > 0) setDuration(audio.duration);
      };
      audio.ondurationchange = () => {
        if (isFinite(audio.duration) && audio.duration > 0) setDuration(audio.duration);
      };
      audioRef.current = audio;
    }

    if (state === "playing") {
      audioRef.current.pause();
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
      setState("paused");
    } else {
      audioRef.current.playbackRate = speedRef.current;
      audioRef.current
        .play()
        .then(() => {
          setState("playing");
          lastProgressUpdateRef.current = 0;
          animFrameRef.current = requestAnimationFrame(() => updateProgressLoopRef.current());
        })
        .catch((err: unknown) => {
          const name = (err as { name?: string })?.name;
          if (name === "AbortError" || name === "NotAllowedError") {
            setState("ready");
          } else {
            setState("error");
          }
        });
    }
  };

  const cycleSpeed = () => {
    const nextIndex = (speedIndex + 1) % SPEED_OPTIONS.length;
    setSpeedIndex(nextIndex);
    if (audioRef.current) {
      audioRef.current.playbackRate = SPEED_OPTIONS[nextIndex];
    }
  };

  const formatTime = (s: number) => {
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${m}:${sec.toString().padStart(2, "0")}`;
  };

  // Graceful unavailable banner when ElevenLabs circuit breaker is open
  if (unavailable) {
    return (
      <div className="w-full max-w-3xl mx-auto mt-4">
        <div
          className="overflow-hidden px-5 py-4 rounded-2xl"
          role="alert"
          style={{
            background: "linear-gradient(135deg, var(--krishna-blue), var(--krishna-blue-dark))",
          }}
        >
          <p className="font-sans text-sm text-center" style={{ color: "rgba(250,246,239,0.88)" }}>
            Voice temporarily unavailable &mdash; read the complete answer below
          </p>
        </div>
      </div>
    );
  }

  // Show an immediate preparing bar in Voice mode before audioId arrives
  if (!audioId && isPreparing) {
    return (
      <div className="w-full max-w-3xl mx-auto mt-4">
        <div
          className="overflow-hidden rounded-2xl"
          style={{
            background: "linear-gradient(135deg, var(--krishna-blue), var(--krishna-blue-dark))",
            boxShadow: "0 8px 24px rgba(17, 39, 74, 0.22)",
          }}
        >
          <div className="h-[3px] audio-shimmer" />
          <div className="flex items-center gap-3.5 px-4 py-3.5 sm:px-5 sm:py-4">
            <div
              className="w-11 h-11 rounded-full flex items-center justify-center shrink-0"
              style={{ background: "rgba(201,168,76,0.18)" }}
            >
              <svg className="w-5 h-5 animate-spin" style={{ color: "#E0C068" }} fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
            </div>
            <div className="min-w-0">
              <p className="font-sans text-[0.95rem] font-semibold truncate" style={{ color: "#FAF6EF" }}>
                Preparing Prabhupada&rsquo;s voice&hellip;
              </p>
              <p className="font-sans text-[0.8rem] truncate" style={{ color: "rgba(250,246,239,0.75)" }}>
                Audio will begin automatically as the first sentences arrive
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!audioId || state === "idle") return null;

  if (state === "error") {
    return (
      <div className="w-full max-w-3xl mx-auto mt-4">
        <div
          className="overflow-hidden px-5 py-4 rounded-2xl"
          role="alert"
          style={{
            background: "linear-gradient(135deg, var(--krishna-blue), var(--krishna-blue-dark))",
          }}
        >
          <p className="font-sans text-sm text-center" style={{ color: "rgba(250,246,239,0.85)" }}>
            Voice unavailable &mdash; read the complete answer below
          </p>
        </div>
      </div>
    );
  }

  const isStreaming = backendStatus === "streaming";
  const hasDuration = isFinite(duration) && duration > 0;
  const rawPct = hasDuration ? (progress / duration) * 100 : 0;
  const progressPct = isFinite(rawPct) ? Math.max(0, Math.min(100, rawPct)) : 0;
  const scrubCursor = scrubDisabled ? "default" : hasDuration ? "pointer" : "default";
  const isBackendDone = backendStatus === "ready";

  const statusLabel = (() => {
    if (state === "generating") return "Preparing Prabhupada\u2019s voice\u2026";
    if (state === "playing" && !isBackendDone) return "Prabhupada is speaking \u00B7 live";
    if (state === "playing") return "Prabhupada is speaking\u2026";
    if (state === "paused" && !isBackendDone) return "Paused \u00B7 streaming\u2026";
    if (state === "paused") return "Paused";
    if (state === "ready" && isBackendDone) return "Tap to listen to Prabhupada";
    if (state === "ready") return "Listen to Prabhupada";
    return "";
  })();

  const timeDisplay =
    state === "playing" || state === "paused"
      ? `${formatTime(progress)}${hasDuration && !isStreaming ? ` / ${formatTime(duration)}` : ""}`
      : state === "ready" && hasDuration
      ? formatTime(duration)
      : "";

  return (
    <div className="w-full max-w-3xl mx-auto mt-4">
      <div
        className="overflow-hidden rounded-2xl"
        style={{
          background: "linear-gradient(135deg, var(--krishna-blue), var(--krishna-blue-dark))",
          boxShadow: "0 8px 24px rgba(17, 39, 74, 0.22)",
        }}
      >
        {/* Top progress bar */}
        <div
          ref={progressBar.containerRef}
          onMouseDown={progressBar.onStart}
          onTouchStart={progressBar.onStart}
          onMouseEnter={() => setHoveringBar(true)}
          onMouseLeave={() => {
            if (!progressBar.isDragging.current) setHoveringBar(false);
          }}
          style={{
            height: hoveringBar || progressBar.isDragging.current ? 8 : 4,
            background: "rgba(250,246,239,0.12)",
            cursor: scrubCursor,
            transition: "height 0.15s ease",
            position: "relative",
          }}
        >
          {state === "playing" && isStreaming ? (
            <div className="h-full audio-shimmer" style={{ width: "100%" }} />
          ) : (
            <div
              className="h-full audio-progress"
              style={{
                width: `${progressPct}%`,
                background: "linear-gradient(to right, #C9A84C, #E6C873)",
                transition: progressBar.isDragging.current ? "none" : undefined,
              }}
            />
          )}
          {!scrubDisabled && (hoveringBar || progressBar.isDragging.current) && hasDuration && (
            <div
              style={{
                position: "absolute",
                top: "50%",
                left: `${progressPct}%`,
                transform: "translate(-50%, -50%)",
                width: 14,
                height: 14,
                borderRadius: "50%",
                background: "#E6C873",
                boxShadow: "0 2px 6px rgba(0,0,0,0.35)",
                pointerEvents: "none",
              }}
            />
          )}
        </div>

        {/* Responsive controls: clean 2-row stack on mobile (375px), single row on sm+ */}
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-x-3.5 gap-y-2.5 px-4 py-3.5 sm:px-5 sm:py-4">
          {/* Play / Pause circle */}
          <button
            onClick={togglePlay}
            disabled={state === "generating"}
            className="flex items-center justify-center rounded-full transition-all disabled:cursor-not-allowed shrink-0"
            style={{
              width: 48,
              height: 48,
              background:
                state === "generating"
                  ? "rgba(201,168,76,0.18)"
                  : "linear-gradient(135deg, #D4B255, #E6C873)",
              boxShadow: state === "playing" ? "0 4px 14px rgba(201,168,76,0.35)" : "none",
            }}
            aria-label={state === "playing" ? "Pause" : "Listen to Prabhupada"}
          >
            {state === "generating" ? (
              <svg className="w-5 h-5 animate-spin" style={{ color: "#E6C873" }} fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
            ) : state === "playing" ? (
              <svg className="w-5 h-5" style={{ color: "var(--krishna-blue-dark)" }} fill="currentColor" viewBox="0 0 24 24">
                <rect x="6" y="4" width="4" height="16" rx="1" />
                <rect x="14" y="4" width="4" height="16" rx="1" />
              </svg>
            ) : (
              <svg className="w-5 h-5 ml-0.5" style={{ color: "var(--krishna-blue-dark)" }} fill="currentColor" viewBox="0 0 24 24">
                <path d="M8 5v14l11-7z" />
              </svg>
            )}
          </button>

          {/* Status + Desktop waveform */}
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <p className="font-sans text-[0.95rem] font-semibold truncate" style={{ color: "#FAF6EF" }}>
                {statusLabel}
              </p>
              {/* Mobile timestamp right-aligned on row 1 */}
              {timeDisplay && (
                <span
                  className="sm:hidden text-[0.8rem] font-mono shrink-0"
                  style={{ color: "rgba(250,246,239,0.82)", fontVariantNumeric: "tabular-nums" }}
                >
                  {timeDisplay}
                </span>
              )}
            </div>

            {/* Waveform bars (desktop inline; mobile full-width below via order) */}
            <div
              ref={waveformBar.containerRef}
              onMouseDown={waveformBar.onStart}
              onTouchStart={waveformBar.onStart}
              className="hidden sm:flex items-end gap-[3px] mt-2 h-4"
              style={{ cursor: scrubCursor }}
            >
              {WAVEFORM_BARS.map((heightPct, i) => {
                const played = hasDuration ? i / WAVEFORM_BARS.length < progress / duration : false;
                const streamingActive = state === "playing" && isStreaming;
                return (
                  <div
                    key={i}
                    style={{
                      width: 3,
                      height: `${heightPct}%`,
                      borderRadius: 2,
                      background: streamingActive
                        ? "rgba(230,200,115,0.5)"
                        : played
                        ? "#E6C873"
                        : "rgba(250,246,239,0.22)",
                    }}
                  />
                );
              })}
            </div>
          </div>

          {/* Desktop speed + time */}
          <div className="hidden sm:flex items-center gap-3 shrink-0">
            <button
              onClick={cycleSpeed}
              className="rounded-lg transition-colors"
              style={{
                minWidth: 46,
                minHeight: 44,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: currentSpeed === 1 ? "rgba(250,246,239,0.82)" : "#E6C873",
                fontSize: "0.875rem",
                fontWeight: 700,
                fontFamily: "monospace",
                background: currentSpeed === 1 ? "rgba(250,246,239,0.06)" : "rgba(201,168,76,0.18)",
                border:
                  currentSpeed === 1
                    ? "1px solid rgba(250,246,239,0.2)"
                    : "1px solid rgba(230,200,115,0.45)",
              }}
              aria-label={`Playback speed: ${currentSpeed}x. Tap to change.`}
            >
              {currentSpeed}x
            </button>
            {timeDisplay && (
              <span
                className="text-[0.875rem] font-mono shrink-0"
                style={{ color: "rgba(250,246,239,0.82)", fontVariantNumeric: "tabular-nums" }}
              >
                {timeDisplay}
              </span>
            )}
          </div>

          {/* Mobile row 2: draggable 44px-tall waveform hit area + 44px speed toggle */}
          <div className="flex sm:hidden items-center justify-between gap-3 w-full pt-0.5">
            <div
              ref={mobileWaveformBar.containerRef}
              onMouseDown={mobileWaveformBar.onStart}
              onTouchStart={mobileWaveformBar.onStart}
              className="flex-1 flex items-end gap-[2.5px] h-11 py-3"
              style={{ cursor: scrubCursor }}
            >
              {WAVEFORM_BARS.map((heightPct, i) => {
                const played = hasDuration ? i / WAVEFORM_BARS.length < progress / duration : false;
                const streamingActive = state === "playing" && isStreaming;
                return (
                  <div
                    key={i}
                    className="flex-1"
                    style={{
                      maxWidth: 4,
                      height: `${heightPct}%`,
                      borderRadius: 2,
                      background: streamingActive
                        ? "rgba(230,200,115,0.5)"
                        : played
                        ? "#E6C873"
                        : "rgba(250,246,239,0.22)",
                    }}
                  />
                );
              })}
            </div>
            <button
              onClick={cycleSpeed}
              className="shrink-0 rounded-lg px-2.5"
              style={{
                minWidth: 44,
                minHeight: 44,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: currentSpeed === 1 ? "rgba(250,246,239,0.88)" : "#E6C873",
                fontSize: "0.85rem",
                fontWeight: 700,
                fontFamily: "monospace",
                background: currentSpeed === 1 ? "rgba(250,246,239,0.08)" : "rgba(201,168,76,0.2)",
                border:
                  currentSpeed === 1
                    ? "1px solid rgba(250,246,239,0.22)"
                    : "1px solid rgba(230,200,115,0.45)",
              }}
              aria-label={`Playback speed: ${currentSpeed}x. Tap to change.`}
            >
              {currentSpeed}x
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
