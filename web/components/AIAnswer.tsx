"use client";

import RichAnswer from "@/components/RichAnswer";

interface Props {
  answer: string;
  isStreaming: boolean;
  mode?: "text" | "voice";
}

export default function AIAnswer({ answer, isStreaming, mode = "text" }: Props) {
  if (!answer && !isStreaming) return null;

  return (
    <div className="w-full max-w-3xl mx-auto">
      <div
        className="p-5 sm:p-8 rounded-2xl relative overflow-hidden"
        style={{
          border: "1px solid var(--glass-border)",
          background: "var(--card)",
          boxShadow: "var(--shadow-strong)",
        }}
      >
        {/* Subtle gold ornamental top hairline */}
        <div
          className="absolute top-0 left-0 right-0 h-[3px]"
          style={{
            background: "linear-gradient(90deg, transparent, var(--gold), var(--krishna-blue), var(--gold), transparent)",
            opacity: 0.65,
          }}
        />
        {!answer && isStreaming ? (
          <div className="flex items-center gap-3 py-2" style={{ color: "var(--text-secondary)" }}>
            <div className="relative w-5 h-5 shrink-0">
              <span
                className="absolute inset-0 rounded-full animate-ping"
                style={{ background: "rgba(201,168,76,0.35)" }}
              />
              <span
                className="relative block w-5 h-5 rounded-full"
                style={{ background: "rgba(201,168,76,0.75)" }}
              />
            </div>
            <span className="font-serif italic text-[1.05rem]">Srila Prabhupada is contemplating…</span>
          </div>
        ) : (
          <RichAnswer text={answer} mode={mode} isStreaming={isStreaming} />
        )}
      </div>
    </div>
  );
}
