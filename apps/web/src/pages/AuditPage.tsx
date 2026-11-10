import { useState } from 'react';
import { AlertTriangle, Bot, Check, ChevronDown, Copy, Download, ExternalLink, RotateCcw, ShieldAlert, Sparkles, Wrench } from 'lucide-react';
import { api, type Audit, CATEGORY_LABELS, type Category, type Finding, type Step, TOOL_LABELS } from '../lib/api.ts';
import { navigate } from '../lib/router.ts';
import { Logo, Pill, ScoreRing, SeverityBadge, Spinner, scoreTone } from '../components/ui.tsx';
import { useAuditStream } from './useAuditStream.ts';

export function AuditPage({ id }: { id: string }) {
  const { audit, steps, error } = useAuditStream(id);
  const running = audit && (audit.status === 'queued' || audit.status === 'running');

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-zinc-950">
      <header className="border-b border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-5 py-4">
          <Logo />
          {audit && (
            <a href={audit.url} target="_blank" rel="noreferrer nofollow" className="flex min-w-0 items-center gap-1 text-sm text-muted hover:underline">
              <span className="truncate">{audit.url}</span> <ExternalLink className="size-3.5 shrink-0" />
            </a>
          )}
          <div className="ml-auto flex items-center gap-2">
            {audit?.status === 'done' && <ShareButton />}
            {audit?.status === 'done' && (
              <a href={api.pdfUrl(id)} className="inline-flex items-center gap-1.5 rounded-lg bg-brand-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-900">
                <Download className="size-4" /> PDF report
              </a>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto grid max-w-6xl gap-6 px-5 py-8 lg:grid-cols-[minmax(0,1fr)_340px]">
        {error && <p className="text-red-600 lg:col-span-2">{error}</p>}
        <div className="min-w-0 space-y-6">
          {!audit && !error && <div className="flex justify-center py-20"><Spinner className="size-6 text-brand-600" /></div>}
          {running && <RunningCard steps={steps} />}
          {audit?.status === 'failed' && <FailedCard audit={audit} />}
          {audit?.status === 'done' && <Results audit={audit} />}
        </div>
        <Timeline steps={steps} running={!!running} />
      </main>
    </div>
  );
}

function RunningCard({ steps }: { steps: Step[] }) {
  const tools = steps.filter((s) => s.kind === 'tool' || s.kind === 'guardrail').length;
  return (
    <section className="rounded-2xl border border-zinc-200 bg-white p-8 text-center dark:border-zinc-800 dark:bg-zinc-900" aria-live="polite">
      <Bot className="mx-auto size-10 animate-pulse text-brand-600" />
      <h1 className="mt-4 text-xl font-semibold">The agent is auditing your site…</h1>
      <p className="mt-2 text-sm text-muted">
        {tools ? `${tools} checks completed so far.` : 'Planning which checks to run.'} This usually takes under a minute. Follow along on the right.
      </p>
    </section>
  );
}

function FailedCard({ audit }: { audit: Audit }) {
  return (
    <section className="rounded-2xl border border-red-200 bg-white p-8 text-center dark:border-red-900/50 dark:bg-zinc-900">
      <AlertTriangle className="mx-auto size-10 text-red-500" />
      <h1 className="mt-4 text-xl font-semibold">The audit couldn’t finish</h1>
      <p className="mt-2 text-sm text-muted">{audit.error ?? 'Something went wrong.'}</p>
      <button type="button" onClick={() => navigate('/')} className="mt-5 inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 px-4 py-2 text-sm font-medium dark:border-zinc-700">
        <RotateCcw className="size-4" /> Try another audit
      </button>
    </section>
  );
}

function Results({ audit }: { audit: Audit }) {
  const byId = new Map(audit.findings.map((f) => [f.id, f]));
  const issues = audit.findings.filter((f) => f.severity !== 'pass');
  return (
    <>
      <section className="grid gap-6 rounded-2xl border border-zinc-200 bg-white p-6 sm:grid-cols-[auto_1fr] dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex flex-col items-center gap-2">
          <ScoreRing score={audit.score} />
          <span className="text-xs text-muted">Overall score</span>
        </div>
        <div className="min-w-0">
          <h1 className="text-xl font-semibold">Audit summary</h1>
          <p className="mt-2 leading-relaxed">{audit.report?.summary}</p>
          <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
            {(Object.keys(CATEGORY_LABELS) as Category[]).map((cat) => {
              const s = audit.scores?.[cat] ?? null;
              return (
                <div key={cat}>
                  <dt className="text-xs text-muted">{CATEGORY_LABELS[cat]}</dt>
                  <dd className={`text-lg font-semibold tabular-nums ${scoreTone(s)}`}>
                    {s ?? 'n/a'}
                    {/* The bar lives inside <dd>: a <dl> group may only contain <dt>/<dd>. */}
                    <span className="mt-1 block h-1 rounded-full bg-zinc-200 dark:bg-zinc-800" aria-hidden="true">
                      <span className={`block h-full rounded-full ${s == null ? '' : s >= 90 ? 'bg-emerald-500' : s >= 50 ? 'bg-amber-500' : 'bg-red-500'}`} style={{ width: `${s ?? 0}%` }} />
                    </span>
                  </dd>
                </div>
              );
            })}
          </dl>
        </div>
      </section>

      <section aria-labelledby="fixes">
        <h2 id="fixes" className="mb-3 flex items-center gap-2 text-lg font-semibold"><Wrench className="size-5 text-brand-600" /> What to fix first</h2>
        <ol className="space-y-3">
          {audit.report?.priorities.map((p, i) => (
            <li key={i} className="animate-rise rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900" style={{ animationDelay: `${i * 60}ms` }}>
              <div className="flex flex-wrap items-start gap-2">
                <span className="grid size-7 shrink-0 place-items-center rounded-full bg-brand-700 text-sm font-bold text-white">{i + 1}</span>
                <h3 className="min-w-0 flex-1 font-semibold leading-7">{p.title}</h3>
                <Pill tone={p.impact === 'high' ? 'red' : p.impact === 'medium' ? 'amber' : 'zinc'}>{p.impact} impact</Pill>
                <Pill>{p.effort} effort</Pill>
              </div>
              {p.why && <p className="mt-3 text-sm"><span className="font-medium">Why it matters: </span><span className="text-muted">{p.why}</span></p>}
              {p.fix && <p className="mt-2 text-sm"><span className="font-medium">How to fix: </span>{p.fix}</p>}
              <details className="group mt-3">
                <summary className="flex cursor-pointer list-none items-center gap-1 text-xs font-medium text-brand-700 dark:text-brand-100">
                  <ChevronDown className="size-3.5 transition group-open:rotate-180" /> Evidence ({p.findingIds.length})
                  {p.source === 'guardrail' && <span className="ml-2 text-muted">· added by the completeness check</span>}
                </summary>
                <ul className="mt-2 space-y-1.5">
                  {p.findingIds.map((fid) => byId.get(fid)).filter((f): f is Finding => !!f).map((f) => (
                    <li key={f.id} className="rounded-lg bg-zinc-50 px-3 py-2 text-xs dark:bg-zinc-800/60">
                      <div className="flex items-center gap-2"><SeverityBadge severity={f.severity} /><code className="text-muted">{f.id}</code></div>
                      <p className="mt-1">{f.evidence}</p>
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          ))}
        </ol>
        {!!audit.report?.rejectedReferences && (
          <p className="mt-3 flex items-center gap-1.5 text-xs text-muted">
            <ShieldAlert className="size-3.5" /> {audit.report.rejectedReferences} reference(s) the AI made to non-existent findings were removed.
          </p>
        )}
      </section>

      <section aria-labelledby="all">
        <h2 id="all" className="mb-3 text-lg font-semibold">All findings <span className="text-sm font-normal text-muted">({issues.length} issues, {audit.findings.length - issues.length} passed)</span></h2>
        <div className="divide-y divide-zinc-200 rounded-2xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
          {(Object.keys(CATEGORY_LABELS) as Category[]).map((cat) => {
            const list = audit.findings.filter((f) => f.category === cat);
            if (!list.length) return null;
            return (
              <details key={cat} className="group px-5 py-3" open={list.some((f) => f.severity === 'critical' || f.severity === 'high')}>
                <summary className="flex cursor-pointer list-none items-center gap-2 font-medium">
                  <ChevronDown className="size-4 transition group-open:rotate-180" /> {CATEGORY_LABELS[cat]}
                  <span className="ml-auto text-xs text-muted">{list.filter((f) => f.severity !== 'pass').length} issues</span>
                </summary>
                <ul className="mt-2 space-y-2 pl-6">
                  {list.map((f) => (
                    <li key={f.id} className="text-sm">
                      <div className="flex flex-wrap items-center gap-2"><SeverityBadge severity={f.severity} /> <span className="font-medium">{f.title}</span>{f.page && f.page !== '/' && <code className="text-xs text-muted">{f.page}</code>}</div>
                      <p className="mt-0.5 text-muted">{f.evidence}</p>
                    </li>
                  ))}
                </ul>
              </details>
            );
          })}
        </div>
      </section>
    </>
  );
}

const KIND_STYLE: Record<Step['kind'], string> = {
  tool: 'bg-brand-700', guardrail: 'bg-amber-500', thinking: 'bg-violet-500', report: 'bg-emerald-600', error: 'bg-red-500',
};

function Timeline({ steps, running }: { steps: Step[]; running: boolean }) {
  return (
    <aside className="lg:sticky lg:top-6 lg:self-start" aria-label="Agent activity">
      <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted">
        <Sparkles className="size-4" /> Agent activity {running && <Spinner className="size-3.5 text-brand-600" />}
      </h2>
      <ol className="space-y-0 rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900" aria-live="polite">
        {steps.length === 0 && <li className="text-sm text-muted">Waiting for the agent to start…</li>}
        {steps.map((s) => (
          <li key={s.seq} className="animate-rise relative flex gap-3 pb-4 last:pb-0">
            <span className={`mt-1.5 size-2.5 shrink-0 rounded-full ${KIND_STYLE[s.kind]}`} aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">
                {s.kind === 'thinking' ? 'Plan' : s.kind === 'report' ? 'Report' : TOOL_LABELS[s.tool ?? ''] ?? s.tool}
                {s.kind === 'guardrail' && <span className="ml-1.5 text-xs font-normal text-amber-600">(guardrail)</span>}
                {s.durationMs != null && <span className="ml-1.5 text-xs font-normal text-muted">{(s.durationMs / 1000).toFixed(1)} s</span>}
              </p>
              <p className={`text-xs ${s.kind === 'thinking' ? 'italic' : ''} ${s.kind === 'error' ? 'text-red-600 dark:text-red-400' : 'text-muted'}`}>{s.summary}</p>
            </div>
          </li>
        ))}
      </ol>
    </aside>
  );
}

function ShareButton() {
  const [copied, setCopied] = useState(false);
  return (
    <button type="button" onClick={() => { void navigator.clipboard.writeText(window.location.href); setCopied(true); setTimeout(() => setCopied(false), 2000); }}
      className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 px-3 py-1.5 text-sm font-medium dark:border-zinc-700">
      {copied ? <Check className="size-4 text-brand-600" /> : <Copy className="size-4" />} {copied ? 'Copied' : 'Share'}
    </button>
  );
}
