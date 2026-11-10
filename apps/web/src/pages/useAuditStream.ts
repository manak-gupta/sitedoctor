import { useEffect, useState } from 'react';
import { api, type Audit, type Step } from '../lib/api.ts';

// Loads an audit, then follows its live timeline over SSE until it finishes.
// Steps are de-duplicated by seq, so a reconnect (EventSource retries automatically) or the
// server's history replay never shows a step twice.
export function useAuditStream(id: string) {
  const [audit, setAudit] = useState<Audit | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let source: EventSource | null = null;
    const merge = (incoming: Step[]) =>
      setSteps((prev) => {
        const bySeq = new Map(prev.map((s) => [s.seq, s]));
        for (const s of incoming) bySeq.set(s.seq, s);
        return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
      });
    const load = async () => {
      const data = await api.getAudit(id);
      if (cancelled) return;
      setAudit(data.audit);
      merge(data.steps);
      return data.audit;
    };

    load().then((a) => {
      if (!a || a.status === 'done' || a.status === 'failed' || cancelled) return;
      source = new EventSource(api.eventsUrl(id));
      source.addEventListener('step', (e) => merge([JSON.parse((e as MessageEvent<string>).data) as Step]));
      source.addEventListener('status', (e) => {
        const { status } = JSON.parse((e as MessageEvent<string>).data) as { status: Audit['status'] };
        setAudit((prev) => (prev ? { ...prev, status } : prev));
        if (status === 'done' || status === 'failed') {
          source?.close();
          void load(); // fetch the final report, scores and findings
        }
      });
    }).catch(() => setError('This audit could not be found.'));

    return () => {
      cancelled = true;
      source?.close();
    };
  }, [id]);

  return { audit, steps, error };
}
