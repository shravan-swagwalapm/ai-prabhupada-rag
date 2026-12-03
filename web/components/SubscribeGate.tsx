'use client';
import { useState, useEffect, useRef } from 'react';
import { submitWaitlist } from '@/lib/api';
import AratiDivider from './AratiDivider';

interface SubscribeGateProps {
  quotaType: 'text' | 'voice';
  userEmail: string;
  textRemaining: number;
  voiceRemaining: number;
  onSubmit: (email: string) => void;
  onDismiss: () => void;
}

export default function SubscribeGate({
  quotaType,
  userEmail,
  textRemaining,
  voiceRemaining,
  onSubmit,
  onDismiss,
}: SubscribeGateProps) {
  const [email, setEmail] = useState(userEmail);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss();
    };
    document.addEventListener('keydown', handleKeyDown);
    dialogRef.current?.focus();
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onDismiss]);

  const handleSubmit = async () => {
    if (!email || !email.includes('@')) {
      setError('Please enter a valid email');
      return;
    }
    try {
      await submitWaitlist(email);
      setSubmitted(true);
      onSubmit(email);
    } catch {
      setError('Something went wrong. Please try again.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center p-4"
      style={{ background: 'rgba(17,39,74,0.68)', backdropFilter: 'blur(6px)' }}
      onClick={onDismiss}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Quota exhausted"
        tabIndex={-1}
        className="relative max-w-md w-full rounded-2xl p-6 sm:p-8 text-center outline-none"
        style={{
          background: 'var(--card)',
          border: '1px solid var(--glass-border)',
          boxShadow: '0 20px 60px rgba(17,39,74,0.28)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          onClick={onDismiss}
          className="absolute top-4 right-4 w-11 h-11 flex items-center justify-center rounded-xl transition-colors"
          style={{ border: '1px solid var(--glass-border)', color: 'var(--text-secondary)' }}
          aria-label="Close"
        >
          ✕
        </button>

        <AratiDivider />
        <h2 className="font-serif text-2xl font-bold mt-3" style={{ color: 'var(--text-primary)' }}>
          You&rsquo;ve tasted the nectar
        </h2>
        <p className="mt-2.5 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          Your free {quotaType === 'voice' ? 'voice' : 'text'} quota is used up
          {quotaType === 'voice' && textRemaining > 0
            ? ` — you still have ${textRemaining} free text question${textRemaining !== 1 ? 's' : ''} remaining!`
            : quotaType === 'text' && voiceRemaining > 0
            ? ` — you still have ${voiceRemaining} free voice question${voiceRemaining !== 1 ? 's' : ''} remaining!`
            : '.'}
        </p>
        <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
          Join the waitlist for unlimited access to Srila Prabhupada&rsquo;s wisdom.
        </p>

        {submitted ? (
          <p className="mt-6 text-sm font-medium" style={{ color: 'var(--tulsi)' }}>
            We&rsquo;ll notify you as soon as unlimited access opens.
          </p>
        ) : (
          <div className="mt-6 space-y-3">
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="your@email.com"
              className="w-full px-4 py-3 rounded-xl text-base bg-transparent border outline-none"
              style={{ borderColor: 'var(--glass-border-hover)', color: 'var(--text-primary)' }}
            />
            {error && <p className="text-sm font-medium" style={{ color: 'var(--vermillion)' }}>{error}</p>}
            <button
              onClick={handleSubmit}
              className="w-full py-3 rounded-xl font-sans font-semibold text-sm tracking-wide transition-opacity hover:opacity-95"
              style={{
                background: 'linear-gradient(135deg, var(--krishna-blue), var(--krishna-blue-light))',
                color: 'var(--sanctum)',
                minHeight: 48,
              }}
            >
              Join Waitlist ✦
            </button>
          </div>
        )}

        <button
          onClick={onDismiss}
          className="mt-4 text-sm font-medium px-4 transition-colors"
          style={{ color: 'var(--text-secondary)', minHeight: 44 }}
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}
