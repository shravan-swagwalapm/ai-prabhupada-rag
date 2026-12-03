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
  const [isFocused, setIsFocused] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const recognitionRef = useRef<any>(null);

  const speechSupported =
    typeof window !== "undefined" &&
    ("SpeechRecognition" in window || "webkitSpeechRecognition" in window);

  useEffect(() => {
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
        recognitionRef.current.abort();
        recognitionRef.current = null;
      }
    };
  }, []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = question.trim();
    if (!q || isLoading || disabled) return;
    onSubmit(q);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e);
    }
  };

  // Browser Web Speech API dictation is free — never couple to ElevenLabs voice quota
  const toggleVoiceInput = () => {
    if (isLoading || disabled) return;
    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
      return;
    }

    const SpeechRecognition =
      (window as any).SpeechRecognition ||
      (window as any).webkitSpeechRecognition;

    if (!SpeechRecognition) return;

    const recognition = new SpeechRecognition();
    recognition.lang = "en-US";
    recognition.continuous = false;
    recognition.interimResults = false;

    recognition.onresult = (event: any) => {
      const transcript = event.results[0][0].transcript;
      setQuestion(transcript);
      setIsListening(false);
    };

    recognition.onerror = () => setIsListening(false);
    recognition.onend = () => setIsListening(false);

    recognitionRef.current = recognition;
    recognition.start();
    setIsListening(true);
  };

  return (
    <div className="w-full max-w-3xl mx-auto">
      <form onSubmit={handleSubmit}>
        <div
          className="transition-all duration-200"
          style={{
            background: "#FFFFFF",
            border: `1.5px solid ${isFocused ? "var(--krishna-blue)" : "var(--glass-border)"}`,
            borderRadius: 20,
            boxShadow: isFocused
              ? "var(--shadow-search), 0 0 0 3px rgba(26,58,107,0.08)"
              : "var(--shadow-search)",
          }}
        >
          <textarea
            ref={inputRef}
            value={isListening ? "Listening…" : question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={handleKeyDown}
            onFocus={() => setIsFocused(true)}
            onBlur={() => setIsFocused(false)}
            placeholder="Ask Srila Prabhupada a question about life, dharma, or scripture…"
            rows={1}
            maxLength={500}
            disabled={isLoading || disabled || isListening}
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
                  className="min-h-[44px] px-3 flex items-center gap-1.5 rounded-xl transition-all text-sm font-sans font-medium disabled:opacity-40"
                  style={{
                    background: isListening
                      ? "var(--vermillion)"
                      : "rgba(26,58,107,0.05)",
                    border: isListening
                      ? "1px solid var(--vermillion-bright)"
                      : "1px solid var(--glass-border)",
                    color: isListening ? "#FFFFFF" : "var(--text-secondary)",
                    animation: isListening ? "pulse-ring 1.5s ease-in-out infinite" : undefined,
                  }}
                  aria-label={isListening ? "Stop listening" : "Speak your question"}
                >
                  <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4M12 15a3 3 0 003-3V5a3 3 0 00-6 0v7a3 3 0 003 3z"
                    />
                  </svg>
                  <span className="hidden sm:inline">{isListening ? "Listening…" : "Speak"}</span>
                </button>
              )}

              {question.length > 0 && !isLoading && (
                <button
                  type="button"
                  onClick={() => {
                    setQuestion("");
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
