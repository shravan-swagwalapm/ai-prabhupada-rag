"use client";

interface Props {
  voiceEnabled: boolean;
  onToggle: (enabled: boolean) => void;
  disabled?: boolean;
  textQuota: number;
  voiceQuota: number;
  voiceQuotaExhausted?: boolean;
}

export default function VoiceModeToggle({
  voiceEnabled,
  onToggle,
  disabled = false,
  textQuota,
  voiceQuota,
  voiceQuotaExhausted = false,
}: Props) {
  return (
    <div
      className="w-full max-w-3xl mx-auto mt-5 flex flex-col items-center gap-2"
      style={{
        opacity: disabled ? 0.55 : 1,
        transition: "opacity 0.2s ease",
      }}
    >
      {/* Segmented control */}
      <div
        role="radiogroup"
        aria-label="Answer mode"
        className="inline-flex gap-1 p-1"
        style={{
          border: "1px solid var(--glass-border)",
          borderRadius: 14,
          background: "var(--temple-dark)",
        }}
      >
        <button
          type="button"
          onClick={() => onToggle(false)}
          role="radio"
          aria-checked={!voiceEnabled}
          disabled={disabled}
          className="flex items-center gap-2 px-4 sm:px-5 py-2 text-sm font-sans font-semibold transition-all duration-200"
          style={{
            background: !voiceEnabled ? "#FFFFFF" : "transparent",
            color: !voiceEnabled ? "var(--text-primary)" : "var(--text-secondary)",
            boxShadow: !voiceEnabled ? "0 1px 4px rgba(20,47,89,0.1)" : "none",
            borderRadius: 10,
            minHeight: 44,
          }}
        >
          <span>Text</span>
          <span
            className="px-2 py-0.5 rounded-full text-xs font-semibold"
            style={{
              background: !voiceEnabled ? "rgba(26,58,107,0.08)" : "rgba(26,58,107,0.05)",
              color: "var(--text-secondary)",
            }}
          >
            {textQuota}
          </span>
        </button>

        <button
          type="button"
          onClick={() => onToggle(true)}
          role="radio"
          aria-checked={voiceEnabled}
          disabled={disabled}
          className="flex items-center gap-2 px-4 sm:px-5 py-2 text-sm font-sans font-semibold transition-all duration-200"
          style={{
            background: voiceEnabled ? "#FFFFFF" : "transparent",
            color: voiceEnabled ? "var(--text-primary)" : "var(--text-secondary)",
            boxShadow: voiceEnabled ? "0 1px 4px rgba(20,47,89,0.1)" : "none",
            borderRadius: 10,
            minHeight: 44,
            opacity: voiceQuotaExhausted ? 0.55 : 1,
          }}
        >
          <svg className="w-4 h-4 shrink-0" style={{ color: voiceEnabled ? "var(--gold-dim)" : "currentColor" }} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5L6 9H2v6h4l5 4V5z" />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.54 8.46a5 5 0 010 7.07" />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19.07 4.93a10 10 0 010 14.14" />
          </svg>
          <span>Voice</span>
          <span
            className="px-2 py-0.5 rounded-full text-xs font-semibold"
            style={{
              background: voiceEnabled ? "rgba(201,168,76,0.2)" : "rgba(26,58,107,0.05)",
              color: voiceEnabled ? "var(--gold-dim)" : "var(--text-secondary)",
            }}
          >
            {voiceQuota}
          </span>
        </button>
      </div>

      {voiceEnabled && (
        <span
          className="text-sm font-serif italic"
          style={{ color: "var(--gold-dim)" }}
        >
          Hear Srila Prabhupada answer in his own voice
        </span>
      )}
    </div>
  );
}
