import type { ReactNode } from 'react';
import type { Severity } from '../lib/api.ts';

export function Logo({ className = '' }: { className?: string }) {
  return (
    <a href="/" className={`flex items-center gap-2 font-semibold tracking-tight ${className}`} aria-label="SiteDoctor home">
      <svg viewBox="0 0 32 32" className="size-7" aria-hidden="true">
        <rect width="32" height="32" rx="8" className="fill-brand-600" />
        <path d="M6 17h5l2.5-6 4 12 2.5-6H26" fill="none" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="text-lg">SiteDoctor</span>
    </a>
  );
}

export const scoreTone = (s: number | null) =>
  // -700 shades: the -600s are below WCAG AA contrast on white (found by the axe e2e check).
  s == null ? 'text-muted' : s >= 90 ? 'text-emerald-700 dark:text-emerald-400' : s >= 50 ? 'text-amber-700 dark:text-amber-400' : 'text-red-700 dark:text-red-400';

const ringColor = (s: number | null) => (s == null ? '#a1a1aa' : s >= 90 ? '#10b981' : s >= 50 ? '#f59e0b' : '#ef4444');

// Lighthouse-style score ring, pure SVG.
export function ScoreRing({ score, size = 132 }: { score: number | null; size?: number }) {
  const r = 52;
  const circumference = 2 * Math.PI * r;
  const offset = circumference * (1 - (score ?? 0) / 100);
  return (
    <div className="relative" style={{ width: size, height: size }} role="img" aria-label={`Overall score ${score ?? 'not available'} out of 100`}>
      <svg viewBox="0 0 120 120" className="size-full -rotate-90">
        <circle cx="60" cy="60" r={r} fill="none" strokeWidth="10" className="stroke-zinc-200 dark:stroke-zinc-800" />
        <circle cx="60" cy="60" r={r} fill="none" strokeWidth="10" strokeLinecap="round" stroke={ringColor(score)}
          strokeDasharray={circumference} strokeDashoffset={offset} style={{ transition: 'stroke-dashoffset 1s ease-out' }} />
      </svg>
      <span className={`absolute inset-0 grid place-items-center text-4xl font-bold tabular-nums ${scoreTone(score)}`}>{score ?? '–'}</span>
    </div>
  );
}

const SEVERITY_STYLE: Record<Severity, string> = {
  critical: 'bg-red-600 text-white',
  high: 'bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-300',
  medium: 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300',
  low: 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
  pass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300',
};

export function SeverityBadge({ severity }: { severity: Severity }) {
  return <span className={`inline-flex rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${SEVERITY_STYLE[severity]}`}>{severity}</span>;
}

export function Pill({ children, tone = 'zinc' }: { children: ReactNode; tone?: 'zinc' | 'brand' | 'amber' | 'red' }) {
  const tones = {
    zinc: 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
    brand: 'bg-brand-100 text-brand-900 dark:bg-brand-500/15 dark:text-brand-100',
    amber: 'bg-amber-100 text-amber-900 dark:bg-amber-500/15 dark:text-amber-200',
    red: 'bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-300',
  };
  return <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>;
}

export function Spinner({ className = 'size-4' }: { className?: string }) {
  return (
    <svg className={`animate-spin ${className}`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" className="opacity-25" />
      <path d="M22 12a10 10 0 0 0-10-10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}
