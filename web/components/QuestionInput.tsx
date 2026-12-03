"use client";

import { useState, useRef, useEffect } from "react";

interface Props {
  onSubmit: (question: string) => void;
  isLoading: boolean;
  disabled?: boolean;
  children?: React.ReactNode;
  hideExamples?: boolean;
}

const EXAMPLE_QUESTIONS = [
  "What is the nature of the soul?",
  "How should one perform their duty?",
  "What is the purpose of human life?",
  "What should a person do when they get suicidal thoughts?",
  "How can someone be saved from addictions?",
];

export default function QuestionInput({
  onSubmit,
  isLoading,
  disabled,
  children,
  hideExamples = false,
}: Props) {
  const [question, setQuestion] = useState("");
  const [isListening, setIsListening] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [isFocused, setIsFocused] = useState(false);
  const [speechSupported, setSpeechSupported] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const recognitionRef = useRef<any>(null);
  const baseTextBeforeListenRef = useRef<string>("");

  // Detect Web Speech API on client mount (avoids SSR hydration mismatch)
  useEffect(() => {
    const supported =
      typeof window !== "undefined" &&
      ("SpeechRecognition" in window || "webkitSpeechRecognition" in window);
    setSpeechSupported(supported);
    inputRef.current?.focus();
  }, []);

  // Auto-resize textarea height cleanly as user types (1 to 5 rows)
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 150)}px`;
  }, [question, isListening]);

  useEffect(() => {
    return () => {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // ignore
        }
        recognitionRef.current = null;
      }
    };
  }, []);

  const stopListening = () => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
    }
    setIsListening(false);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isListening) stopListening();
    const q = question.trim();
    if (!q || isLoading || disabled) return;
    setMicError(null);
    onSubmit(q);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e);
    }
  };

  // Browser Web Speech API dictation is free — live interim streaming + clear error feedback
  const toggleVoiceInput = () => {
    if (isLoading || disabled) return;
    setMicError(null);

    if (isListening) {
      stopListening();
      return;
    }

    const SpeechRecognition =
      (window as any).SpeechRecognition ||
      (window as any).webkitSpeechRecognition;

    if (!SpeechRecognition) {
      setMicError("Voice dictation is not supported in this browser. Try Chrome or Safari.");
      return;
    }

    try {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // ignore
        }
      }

      const recognition = new SpeechRecognition();
      recognition.lang =
        typeof navigator !== "undefined" && navigator.language
          ? navigator.language
          : "en-US";
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;

      baseTextBeforeListenRef.current = question.trim();

      recognition.onstart = () => {
        setIsListening(true);
        setMicError(null);
      };

      recognition.onresult = (event: any) => {
        const parts: string[] = [];
        for (let i = 0; i < event.results.length; i++) {
          const t = event.results[i]?.[0]?.transcript;
          if (t) parts.push(t);
        }
        const spoken = parts.join(" ").trim();
        const base = baseTextBeforeListenRef.current;
        const combined = base ? `${base} ${spoken}` : spoken;
        setQuestion(combined.slice(0, 500));
      };

      recognition.onerror = (event: any) => {
        const code = event?.error;
        setIsListening(false);
        if (code === "not-allowed" || code === "service-not-allowed") {
          setMicError("Microphone permission denied. Allow microphone access in your browser settings.");
        } else if (code === "audio-capture") {
          setMicError("No microphone found. Please check your device microphone.");
        } else if (code === "no-speech") {
          setMicError("No speech detected. Tap Speak and ask your question clearly.");
        } else if (code && code !== "aborted") {
          setMicError("Voice dictation stopped unexpectedly. Please try again.");
        }
      };

      recognition.onend = () => {
        setIsListening(false);
        inputRef.current?.focus();
      };

      recognitionRef.current = recognition;
      recognition.start();
      setIsListening(true);
    } catch {
      setIsListening(false);
      setMicError("Could not start microphone. Please try again.");
    }
  };

  return (
    <div className="w-full max-w-3xl mx-auto">
      <form onSubmit={handleSubmit}>
        <div
          className="transition-all duration-200"
          style={{
            background: "#FFFFFF",
            border: `1.5px solid ${
              isListening
                ? "var(--vermillion)"
                : isFocused
                ? "var(--krishna-blue)"
                : "var(--glass-border)"
            }`,
            borderRadius: 20,
            boxShadow: isFocused
              ? "var(--shadow-search), 0 0 0 3px rgba(26,58,107,0.08)"
              : "var(--shadow-search)",
          }}
        >
          <textarea
            ref={inputRef}
            value={question}
            onChange={(e) => {
              setQuestion(e.target.value);
              if (micError) setMicError(null);
            }}
            onKeyDown={handleKeyDown}
            onFocus={() => setIsFocused(true)}
            onBlur={() => setIsFocused(false)}
            placeholder={
              isListening
                ? "Listening… speak your question now"
                : "Ask Srila Prabhupada a question about life, dharma, or scripture…"
            }
            rows={1}
            maxLength={500}
            disabled={isLoading || disabled}
            className="w-full resize-none bg-transparent disabled:opacity-50 font-serif text-[1.1rem] leading-relaxed px-5 pt-4 pb-2 outline-none"
            style={{
              color: "var(--text-primary)",
              minHeight: 54,
            }}
          />

          {/* Clean bottom action bar — full typing width on mobile */}
          <div className="flex items-center justify-between gap-2 px-3.5 pb-3 pt-1">
            <div className="flex items-center gap-2">
              {speechSupported && (
                <button
                  type="button"
                  onClick={toggleVoiceInput}
                  disabled={isLoading || disabled}
                  title={isListening ? "Stop listening" : "Speak your question"}
                  className="min-h-[44px] px-3.5 flex items-center gap-1.5 rounded-xl transition-all text-sm font-sans font-semibold disabled:opacity-40"
                  style={{
                    background: isListening
                      ? "var(--vermillion)"
                      : "rgba(26,58,107,0.05)",
                    border: isListening
                      ? "1px solid var(--vermillion-bright)"
                      : "1px solid var(--glass-border)",
                    color: isListening ? "#FFFFFF" : "var(--text-primary)",
                    animation: isListening ? "pulse-ring 1.5s ease-in-out infinite" : undefined,
                  }}
                  aria-label={isListening ? "Stop listening" : "Speak your question"}
                  aria-pressed={isListening}
                >
                  <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4M12 15a3 3 0 003-3V5a3 3 0 00-6 0v7a3 3 0 003 3z"
                    />
                  </svg>
                  <span>{isListening ? "Listening…" : "Speak"}</span>
                </button>
              )}

              {question.length > 0 && !isLoading && (
                <button
                  type="button"
                  onClick={() => {
                    if (isListening) stopListening();
                    setQuestion("");
                    setMicError(null);
                    inputRef.current?.focus();
                  }}
                  className="min-h-[44px] px-2.5 text-sm font-sans transition-colors rounded-lg"
                  style={{ color: "var(--text-muted)" }}
                  aria-label="Clear question"
                >
                  Clear
                </button>
              )}
            </div>

            <div className="flex items-center gap-2.5">
              {question.length > 350 && (
                <span className="text-xs font-sans" style={{ color: "var(--text-muted)" }}>
                  {question.length}/500
                </span>
              )}
              <button
                type="submit"
                disabled={isLoading || disabled || !question.trim()}
                className="flex items-center justify-center gap-2 px-5 transition-all disabled:opacity-35 disabled:cursor-not-allowed font-sans text-sm font-semibold"
                style={{
                  minHeight: 44,
                  minWidth: 48,
                  borderRadius: 14,
                  background: "linear-gradient(135deg, var(--krishna-blue), var(--krishna-blue-light))",
                  color: "var(--sanctum)",
                  boxShadow: "0 2px 10px rgba(20,47,89,0.22)",
                  border: "none",
                }}
                aria-label="Ask Prabhupada"
              >
                {isLoading ? (
                  <svg className="w-5 h-5 animate-spin" style={{ color: "var(--sanctum)" }} fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                ) : (
                  <>
                    <span>Ask</span>
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14 5l7 7m0 0l-7 7m7-7H3" />
                    </svg>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Clear inline mic feedback if browser blocks or errors */}
        {micError && (
          <p
            role="status"
            aria-live="polite"
            className="mt-2 px-2 text-sm font-sans"
            style={{ color: "var(--vermillion)" }}
          >
            {micError}
          </p>
        )}
      </form>

      {children}

      {/* Example question cards — hidden when answer is active */}
      {!hideExamples && (
        <div className="mt-7 max-w-2xl mx-auto">
          <div className="flex items-center justify-between mb-3 px-1">
            <p className="text-xs font-sans font-semibold uppercase tracking-widest" style={{ color: "var(--text-muted)" }}>
              Popular questions
            </p>
            <span className="text-xs font-sans font-medium" style={{ color: "var(--gold-dim)" }}>
              Instant · Free
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {EXAMPLE_QUESTIONS.map((eq, i) => {
              const accents = ["var(--krishna-blue)", "var(--gold)", "var(--vermillion)"];
              const isLastOdd = i === EXAMPLE_QUESTIONS.length - 1 && EXAMPLE_QUESTIONS.length % 2 === 1;
              return (
                <button
                  key={eq}
                  onClick={() => {
                    setQuestion(eq);
                    onSubmit(eq);
                  }}
                  disabled={isLoading}
                  className={`passage-card text-left font-serif text-[1.03rem] leading-snug disabled:opacity-30 ${
                    isLastOdd ? "sm:col-span-2" : ""
                  }`}
                  style={{
                    background: "var(--bg-card-gradient)",
                    border: "1px solid var(--glass-border)",
                    borderLeft: `3.5px solid ${accents[i % 3]}`,
                    borderRadius: 14,
                    padding: "16px 18px",
                    color: "var(--text-primary)",
                    minHeight: 56,
                    boxShadow: "var(--shadow-card)",
                  }}
                >
                  {eq}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
