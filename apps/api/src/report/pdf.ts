import PDFDocument from 'pdfkit';
import type { Category, Finding } from '../tools/types.ts';
import { CATEGORY_LABELS } from './score.ts';
import type { Report } from './validate.ts';

export interface AuditForPdf {
  url: string;
  score: number | null;
  scores: Record<Category, number | null> | null;
  findings: Finding[];
  report: Report | null;
  finishedAt: Date | null;
}

// The built-in PDF fonts only cover Latin-1. Map common typographic characters and drop the rest,
// so a stray emoji or arrow from a website never prints as garbage.
const latin1 = (s: string) => s
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...')
  .replace(/≤/g, '<=').replace(/≥/g, '>=').replace(/→/g, '->').replace(/•/g, '-')
  .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '');

const scoreColor = (s: number | null) => (s == null ? '#9ca3af' : s >= 90 ? '#16a34a' : s >= 50 ? '#d97706' : '#dc2626');
const SEV_COLOR: Record<string, string> = { critical: '#b91c1c', high: '#dc2626', medium: '#d97706', low: '#6b7280', pass: '#16a34a' };

// A clean, printable report: score, category bars, prioritised fixes with evidence, then
// every finding as an appendix. Streams straight into the HTTP response.
export function renderAuditPdf(audit: AuditForPdf): PDFKit.PDFDocument {
  const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: `Website audit: ${audit.url}`, Author: 'SiteDoctor' } });
  const width = doc.page.width - 100;
  const byId = new Map(audit.findings.map((f) => [f.id, f]));

  doc.fillColor('#4338ca').fontSize(10).text('SITEDOCTOR · WEBSITE AUDIT');
  doc.moveDown(0.3).fillColor('#111827').fontSize(20).text(latin1(audit.url));
  doc.fillColor('#6b7280').fontSize(9).text(audit.finishedAt ? `Audited ${audit.finishedAt.toUTCString()}` : '');
  doc.moveDown();

  // Overall score + category bars.
  const top = doc.y;
  doc.circle(95, top + 40, 38).lineWidth(6).strokeColor(scoreColor(audit.score)).stroke();
  doc.fillColor('#111827').fontSize(26).text(audit.score == null ? '-' : String(audit.score), 57, top + 28, { width: 76, align: 'center' });
  let y = top;
  for (const [cat, label] of Object.entries(CATEGORY_LABELS) as [Category, string][]) {
    const s = audit.scores?.[cat] ?? null;
    doc.fillColor('#374151').fontSize(9).text(label, 160, y + 2, { width: 120 });
    doc.rect(285, y + 3, 200, 7).fillColor('#e5e7eb').fill();
    if (s != null) doc.rect(285, y + 3, 2 * s, 7).fillColor(scoreColor(s)).fill();
    doc.fillColor('#111827').text(s == null ? 'n/a' : String(s), 495, y + 2);
    y += 14;
  }
  doc.y = Math.max(y, top + 90) + 10;
  doc.x = 50;

  if (audit.report) {
    doc.fillColor('#111827').fontSize(13).text('Summary');
    doc.moveDown(0.3).fontSize(10).fillColor('#374151').text(latin1(audit.report.summary), { width });
    doc.moveDown();
    doc.fillColor('#111827').fontSize(13).text('What to fix first');
    audit.report.priorities.forEach((p, i) => {
      if (doc.y > doc.page.height - 160) doc.addPage();
      doc.moveDown(0.6).fillColor('#111827').fontSize(11).text(`${i + 1}. ${latin1(p.title)}`, { width });
      doc.fillColor('#6b7280').fontSize(8).text(`Impact: ${p.impact} · Effort: ${p.effort}`.replace(/·/g, '|'));
      if (p.why) doc.moveDown(0.2).fillColor('#374151').fontSize(9).text(latin1(`Why it matters: ${p.why}`), { width });
      if (p.fix) doc.moveDown(0.2).text(latin1(`How to fix: ${p.fix}`), { width });
      for (const id of p.findingIds) {
        const f = byId.get(id);
        if (f) doc.moveDown(0.15).fillColor('#6b7280').fontSize(8).text(latin1(`Evidence (${f.id}): ${f.evidence}`), { width });
      }
    });
  }

  doc.addPage().fillColor('#111827').fontSize(13).text('All findings');
  for (const [cat, label] of Object.entries(CATEGORY_LABELS) as [Category, string][]) {
    const list = audit.findings.filter((f) => f.category === cat);
    if (!list.length) continue;
    if (doc.y > doc.page.height - 120) doc.addPage();
    doc.moveDown(0.7).fillColor('#4338ca').fontSize(10).text(label.toUpperCase());
    for (const f of list) {
      if (doc.y > doc.page.height - 80) doc.addPage();
      doc.moveDown(0.25).fillColor(SEV_COLOR[f.severity] ?? '#111827').fontSize(8).text(f.severity.toUpperCase(), { continued: true })
        .fillColor('#111827').text(`  ${latin1(f.title)}`);
      doc.fillColor('#6b7280').fontSize(8).text(latin1(f.evidence), { width });
    }
  }
  doc.end();
  return doc;
}
