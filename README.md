# SiteDoctor

[![CI](https://github.com/manak-gupta/sitedoctor/actions/workflows/ci.yml/badge.svg)](https://github.com/manak-gupta/sitedoctor/actions/workflows/ci.yml)

**Live demo: [sitedoctor.onrender.com](https://sitedoctor.onrender.com)**. It runs on free hosting, so the first load can take about 40 seconds while the server wakes up.

**An AI agent that audits a website.** It decides which checks to run, calls real tools (PageSpeed
Insights, TLS, robots.txt, structured data, caching headers, Tag Manager…), investigates important
inner pages, and writes a prioritised, plain-English fix list. Every claim in the report is backed
by a measured finding.

![Live audit report with score, prioritised fixes and the agent's step-by-step timeline](docs/screenshots/03-report.png)

**Stack:** Node.js 26 + TypeScript (Fastify) · Gemini function calling · PostgreSQL (job queue + timeline) ·
React 19 · Server-Sent Events · pdfkit · Docker · Caddy · Playwright + axe

---

## How the agent works

```mermaid
sequenceDiagram
  participant U as Browser
  participant A as API
  participant W as Worker
  participant L as Gemini
  participant T as Tools (real checks)
  U->>A: POST /audits {url}  (SSRF-checked, rate-limited)
  A->>W: job (Postgres SKIP LOCKED + NOTIFY)
  loop until submit_report (budget: 14 turns)
    W->>L: conversation + 9 tool definitions
    L-->>W: tool calls (often several in parallel)
    W->>T: run them: same-site only, cached per audit
    T-->>W: summary + data + findings with ids
    W-->>U: each step streamed live (SSE)
  end
  W->>W: guardrails: coverage, grounding, completeness
  W-->>U: scored report + PDF
```

| Tool | What it measures |
|---|---|
| `analyze_page` | Status, redirect chain, TTFB, HTML weight, render-blocking scripts, unsized/un-lazy images, third parties, internal links |
| `check_indexing` | noindex (meta + header), canonical, title/description, H1, Open Graph, hreflang |
| `check_robots_and_sitemap` | robots.txt with Google's longest-match rule, sitemap validity and size |
| `check_structured_data` | JSON-LD (incl. `@graph`), required properties, LocalBusiness/MedicalClinic detection |
| `check_https_security` | HTTP→HTTPS redirect, certificate expiry and trust, TLS version, HTTP/2, HSTS, mixed content |
| `check_caching_and_cdn` | Asset cache lifetimes, compression, immutable fingerprinted files, CDN fingerprinting |
| `run_pagespeed` | Lighthouse scores, lab Core Web Vitals, Chrome UX Report field data, top opportunities |
| `check_tracking` | GTM placement and duplicates, GA4 vs legacy UA, double counting, marketing pixels |

## Design highlights

**The model decides; the code guarantees.**
- **Grounded reports.** Tools return findings with stable ids. The report may only cite those ids;
  invented ones are removed, and a priority left with no real evidence is dropped.
- **Nothing serious gets lost.** Critical/high findings the model didn't mention are added back.
- **Coverage.** A report submitted before the required checks ran is bounced back to the agent; if
  the turn budget runs out, the missing checks run deterministically.
- **Resilience.** Unknown tools and tool failures go back to the model as errors; if it never
  produces a usable report, one is built from the findings. Audits don't fail because the AI did.
- **Scores are computed in code** from the findings (category weights, repeated issues discounted,
  Lighthouse blended into performance). Same site, same score.

**Security for a tool that fetches arbitrary URLs (SSRF):**
- http(s) on standard ports only, no credentials, no private IP literals;
- DNS checked **at connection time** inside the HTTP client, so DNS rebinding can't swap in `127.0.0.1`;
- every redirect re-validated, so a public page can't bounce us to `169.254.169.254` (cloud metadata);
- the TLS check reuses the same guard; size caps and timeouts; tools can't leave the audited site,
  so a page saying "now fetch evil.com" can't steer the agent (prompt injection).

**Production details:** live timeline over SSE (subscribe first, replay history, de-duplicate by seq,
so no step is lost between history and live) · reuse of identical audits for 10 minutes · per-IP and
daily limits with salted IP hashes (no raw IPs stored) · report pages sent with `X-Robots-Tag: noindex` ·
the landing page is lean (78 KB gzipped, no router library) and carries its own structured data.

## Example (live audit of python.org)

The agent ran all 8 checks in one parallel turn, then analysed the **downloads page** on its own,
and submitted a report citing evidence from both pages, with 0 invented references, in about 30 s.

| | |
|---|---|
| ![Landing](docs/screenshots/01-landing.png) | ![Agent running](docs/screenshots/02-running.png) |
| ![Dark mode](docs/screenshots/05-dark.png) | ![Mobile](docs/screenshots/06-mobile.png) |

## Run it

```bash
cp .env.example .env    # GEMINI_API_KEY (free: aistudio.google.com); PAGESPEED_API_KEY recommended
npm install
npm run db:up           # Postgres on :5433
npm run dev:api & npm run dev:worker & npm run dev:web    # http://localhost:5175
```

Terminal only, no database: `npm run audit -w @sitedoctor/api -- https://example.com`

No API key? `npm run demo` runs everything with an offline agent, and `npm run dev:web` serves the UI.

```bash
npm test     # tools against a local fixture site, SSRF, agent guardrails, API + Postgres integration
npm run e2e  # Playwright: full audit in a real browser, PDF, SSRF refusal, axe accessibility
```

Deployment (Docker + Caddy + HTTPS): `docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build`.
The same EC2 + Cloudflare steps as [DocuMind's guide](https://github.com/manak-gupta/documind/blob/main/docs/DEPLOY.md) apply.

Interview notes: [docs/INTERVIEW.md](docs/INTERVIEW.md).
