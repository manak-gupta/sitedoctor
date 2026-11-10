import { type FormEvent, useState } from 'react';
import { BarChart3, Bot, Code2, Gauge, ListChecks, Lock, Search, ShieldCheck, Tags, Zap } from 'lucide-react';
import { api, ApiError } from '../lib/api.ts';
import { navigate } from '../lib/router.ts';
import { Logo, Spinner } from '../components/ui.tsx';

const CHECKS = [
  { icon: Gauge, title: 'Core Web Vitals', text: 'Google PageSpeed lab + real-user data: LCP, INP, CLS and the biggest savings.' },
  { icon: Zap, title: 'Front-end speed', text: 'Server response time, render-blocking scripts, unsized images, third parties.' },
  { icon: Search, title: 'Indexing', text: 'noindex traps, canonicals, titles, descriptions, headings, social previews.' },
  { icon: ListChecks, title: 'robots.txt & sitemap', text: 'Crawl rules with Google’s matching logic, sitemap validity and size.' },
  { icon: Code2, title: 'Structured data', text: 'JSON-LD validation and required fields: LocalBusiness, MedicalClinic, FAQ…' },
  { icon: Lock, title: 'HTTPS & security', text: 'Certificate expiry, TLS version, HTTP/2, HSTS, mixed content, redirects.' },
  { icon: BarChart3, title: 'Caching & CDN', text: 'Cache lifetimes, compression, immutable assets, which CDN serves you.' },
  { icon: Tags, title: 'Analytics & tags', text: 'Tag Manager placement, duplicate containers, double-counted GA4.' },
];

export function Landing() {
  const [url, setUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { audit } = await api.createAudit(url);
      navigate(`/a/${audit.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not start the audit. Please try again.');
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-5 py-5">
        <Logo />
        <a href="https://github.com/manak-gupta/sitedoctor" className="text-sm text-muted hover:text-zinc-900 dark:hover:text-white">GitHub</a>
      </header>

      <main>
        <section className="relative overflow-hidden">
          <div className="pointer-events-none absolute inset-x-0 -top-40 h-96 bg-gradient-to-b from-brand-100/70 to-transparent blur-2xl dark:from-brand-900/30" />
          <div className="relative mx-auto max-w-3xl px-5 pb-16 pt-14 text-center sm:pt-20">
            <p className="mb-4 inline-flex items-center gap-1.5 rounded-full border border-brand-500/30 bg-white/70 px-3 py-1 text-xs font-medium text-brand-700 dark:bg-zinc-900/70 dark:text-brand-100">
              <Bot className="size-3.5" /> An AI agent that runs real checks, not guesses
            </p>
            <h1 className="text-4xl font-bold tracking-tight sm:text-5xl">
              Find out what’s slowing your website down, and what to fix first.
            </h1>
            <p className="mx-auto mt-5 max-w-2xl text-lg text-muted">
              SiteDoctor audits speed, SEO, security and analytics, then writes a prioritised fix list in plain English.
              Free, no sign-up, about a minute.
            </p>

            <form onSubmit={submit} className="mx-auto mt-9 flex max-w-xl flex-col gap-2 sm:flex-row">
              <label htmlFor="url" className="sr-only">Website address</label>
              <input id="url" type="text" inputMode="url" autoComplete="url" required value={url} onChange={(e) => setUrl(e.target.value)}
                placeholder="yourclinic.com"
                className="h-12 flex-1 rounded-xl border border-zinc-300 bg-white px-4 text-base shadow-sm outline-none transition focus:border-brand-500 focus:ring-4 focus:ring-brand-500/15 dark:border-zinc-700 dark:bg-zinc-900" />
              <button type="submit" disabled={busy}
                className="inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-brand-700 px-6 font-semibold text-white shadow-sm transition hover:bg-brand-900 disabled:opacity-70">
                {busy ? <Spinner /> : <ShieldCheck className="size-4" />} Audit my site
              </button>
            </form>
            {error && <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">{error}</p>}
          </div>
        </section>

        <section className="mx-auto max-w-6xl px-5 pb-16" aria-labelledby="checks">
          <h2 id="checks" className="mb-6 text-center text-sm font-semibold uppercase tracking-wider text-muted">Eight checks, chosen and combined by the agent</h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {CHECKS.map(({ icon: Icon, title, text }) => (
              <div key={title} className="rounded-2xl border border-zinc-200 p-5 dark:border-zinc-800">
                <Icon className="size-5 text-brand-600" aria-hidden="true" />
                <h3 className="mt-3 font-semibold">{title}</h3>
                <p className="mt-1 text-sm text-muted">{text}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="border-y border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900/40" aria-labelledby="how">
          <div className="mx-auto grid max-w-6xl gap-8 px-5 py-14 md:grid-cols-3">
            <h2 id="how" className="sr-only">How it works</h2>
            {[
              ['1. The agent plans', 'It reads your homepage, decides which checks matter, and digs into important inner pages like services or booking.'],
              ['2. Real tools gather evidence', 'Every finding comes from an actual measurement (headers, HTML, certificates, Google PageSpeed), never from the AI’s imagination.'],
              ['3. A grounded fix list', 'The report may only cite measured findings; anything serious it forgets is added back automatically. Download it as a PDF.'],
            ].map(([t, d]) => (
              <div key={t}>
                <h3 className="font-semibold">{t}</h3>
                <p className="mt-2 text-sm text-muted">{d}</p>
              </div>
            ))}
          </div>
        </section>
      </main>

      <footer className="mx-auto max-w-6xl px-5 py-8 text-sm text-muted">
        Built by Manak Gupta · React, Node.js, PostgreSQL, Gemini · <a className="underline" href="https://github.com/manak-gupta/sitedoctor">Source on GitHub</a>
      </footer>
    </div>
  );
}
