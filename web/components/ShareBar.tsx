'use client';
import { useState } from 'react';

interface ShareBarProps {
  answerText: string;
  question: string;
}

function cleanMarkdown(answer: string): string {
  return answer
    .replace(/#{1,3}\s/g, '')
    .replace(/\*\*/g, '')
    .replace(/^\s*>\s*/gm, '')
    .replace(/^\s*[-•]\s/gm, '• ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function formatFullShare(question: string, answer: string): string {
  return `Q: ${question}\n\n${cleanMarkdown(answer)}\n\n— Prabhupada AI`;
}

export default function ShareBar({ answerText, question }: ShareBarProps) {
  const [copied, setCopied] = useState(false);
  const fullFormatted = formatFullShare(question, answerText);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(fullFormatted);
      setCopied(true);
      setTimeout(() => setCopied(false), 2200);
    } catch {
      // Clipboard API unavailable
    }
  };

  const handleWhatsApp = () => {
    // WhatsApp supports long URL-encoded text nicely; keep comfortably under URL limits
    const waText = fullFormatted.length > 2400
      ? `${fullFormatted.slice(0, 2380)}…\n\n— Prabhupada AI`
      : fullFormatted;
    window.open(`https://wa.me/?text=${encodeURIComponent(waText)}`, '_blank', 'noopener,noreferrer');
  };

  const handleShare = async () => {
    try {
      if (navigator.share) {
        await navigator.share({ title: `Prabhupada AI — ${question}`, text: fullFormatted });
      } else {
        await handleCopy();
      }
    } catch {
      // User cancelled share dialog
    }
  };

  const handleTweet = () => {
    const clean = cleanMarkdown(answerText);
    const tweetText = `Q: ${question}\n\n${clean.slice(0, 200)}…\n— Prabhupada AI`;
    window.open(`https://x.com/intent/tweet?text=${encodeURIComponent(tweetText)}`, '_blank', 'noopener,noreferrer');
  };

  return (
    <div
      className="flex flex-wrap items-center gap-2.5 py-3 px-4 border-t"
      style={{
        borderColor: 'var(--glass-border)',
        background: 'var(--glass)',
        backdropFilter: 'blur(12px)',
      }}
    >
      <button
        onClick={handleCopy}
        className="font-sans text-sm font-medium px-4 py-2 min-h-[44px] rounded-full border transition-colors"
        style={{
          borderColor: copied ? 'var(--tulsi)' : 'var(--glass-border-hover)',
          color: copied ? 'var(--tulsi)' : 'var(--text-primary)',
          background: copied ? 'rgba(47,111,40,0.06)' : 'rgba(255,255,255,0.7)',
        }}
      >
        {copied ? 'Copied full answer ✓' : 'Copy'}
      </button>

      <button
        onClick={handleWhatsApp}
        className="font-sans text-sm font-medium px-4 py-2 min-h-[44px] rounded-full border transition-colors"
        style={{
          borderColor: 'rgba(47,111,40,0.35)',
          color: 'var(--tulsi)',
          background: 'rgba(47,111,40,0.06)',
        }}
      >
        WhatsApp
      </button>

      <button
        onClick={handleShare}
        className="font-sans text-sm font-medium px-4 py-2 min-h-[44px] rounded-full border transition-colors"
        style={{
          borderColor: 'var(--glass-border-hover)',
          color: 'var(--text-secondary)',
          background: 'rgba(255,255,255,0.7)',
        }}
      >
        Share
      </button>

      <button
        onClick={handleTweet}
        className="font-sans text-sm font-medium px-4 py-2 min-h-[44px] rounded-full border transition-colors"
        style={{
          borderColor: 'var(--glass-border-hover)',
          color: 'var(--text-secondary)',
          background: 'rgba(255,255,255,0.7)',
        }}
      >
        Post on X
      </button>
    </div>
  );
}
