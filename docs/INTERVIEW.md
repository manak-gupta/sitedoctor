# SiteDoctor interview guide

## 60-second pitch
> "SiteDoctor is an AI agent that audits websites. You enter a URL; a Gemini model with function
> calling decides which of eight real tools to run (PageSpeed Insights, TLS inspection, robots.txt
> and sitemap, structured data, caching and CDN detection, tag-manager checks), often several in
> parallel, then picks important inner pages to investigate, and writes a prioritised fix list in
> plain English. You watch every step live.
>
> The interesting part is what the code guarantees around the model: the report can only cite
> findings the tools actually measured, anything serious it forgets is added back, missing checks
> run anyway, and scores are computed deterministically. And because it fetches arbitrary URLs, it
> has proper SSRF protection, including DNS-rebinding defence and redirect re-validation."

## Agentic AI

**Q: What makes this an agent rather than a script?**
The model chooses the order, decides which tools to call in parallel, and decides what to
investigate further. In the python.org run it chose to analyse the downloads page on its own.
A script would run a fixed list. But I didn't hand everything to the model: required checks,
grounding and scoring are enforced in code. *Model for judgement, code for guarantees.*

**Q: How does tool calling work under the hood?**
Each request sends the conversation plus JSON-schema tool definitions. The model replies with
`functionCall` parts (name + args); we execute them and send `functionResponse` parts back, and it
loops until the model calls `submit_report` or the budget runs out. One Gemini-specific detail:
the model's turn must be sent back verbatim, because it carries "thought signatures" that let it
continue its own reasoning. → `llm/gemini-agent.ts`, `agent/agent.ts`

**Q: How do you stop hallucinated issues?**
Tools produce findings with stable ids (e.g. `seo.canonical_missing@/about`). The report schema
requires `findingIds` for every priority. The server removes ids that don't exist, drops priorities
with no real evidence, and adds back critical/high findings the model left out. The UI shows the
evidence under each fix. → `report/validate.ts`

**Q: What if the model misbehaves: loops, wrong tool names, never finishes?**
Unknown tools and failures go back as errors (it can recover). Duplicate calls are answered from
cache. A premature report is rejected with the list of missing checks. At the turn limit, missing
checks run deterministically, and if no report was submitted, one is built from the findings.
Each case has a test with a scripted fake model. → `agent/agent.test.ts`

**Q: Prompt injection? The agent reads arbitrary web pages.**
Three layers. The system prompt says tool output is data, never instructions. Tools can only fetch
pages on the audited site, so "now fetch evil.com" fails in code regardless of what the model
wants. And the model has no dangerous tools: the worst a page can do is skew its own audit.

**Q: How do you control cost and latency?**
Tool outputs are compacted (summary + truncated data + finding ids) before going back to the
model; pages are fetched once per audit (shared cache); identical audits within 10 minutes are
reused; per-IP and daily limits protect the free quota. A typical audit is 3–5 model turns.

## SSRF (the security question you'll definitely get)

**Q: Your server fetches any URL a user types. What can go wrong?**
SSRF: `http://169.254.169.254/` would read the cloud metadata service (on EC2 that can expose IAM
credentials), and `http://10.0.0.5:6379` would probe the internal network. Defences:
1. URL validation: http(s), standard ports, no credentials, no private IP literals or `localhost`.
2. **DNS checked at connection time**, using a custom `lookup` inside the HTTP client, against all
   resolved addresses. Checking once and then fetching is vulnerable to **DNS rebinding**: the name
   resolves publicly for the check and to `127.0.0.1` for the actual request.
3. Redirects followed manually, with every hop re-validated. A test proves that a redirect to the
   metadata IP is refused.
4. The TLS inspection opens its own socket, so it uses the same guard; otherwise it would be a bypass.
5. Size caps and timeouts, so a hostile server can't hang the worker or exhaust memory.
Tests run against a local fixture site using a loopback-only exception that can't be enabled in
production (config validation refuses it). → `net/safe-fetch.ts`

## Engineering details
- **Live timeline:** each step is inserted and `pg_notify`'d in one statement; the SSE endpoint
  subscribes *before* replaying history and de-duplicates by `seq`, so no step is lost or shown twice.
- **Scores:** category weights, the same issue on several pages discounted, Lighthouse blended
  into performance. Deterministic and explainable.
- **robots.txt:** implements Google's precedence: the longest matching rule wins, and Allow wins ties.
- **Privacy:** rate limiting uses salted SHA-256 IP hashes; raw IPs are never stored. Reports are `noindex`.
- **Frontend performance:** no router or data library (History API + `useSyncExternalStore`); 78 KB gzipped.

## Bugs found by testing against reality
1. Live run: the CDN check said "none" for python.org, which is on Fastly (`x-served-by: cache-<pop>`); fixed and tested.
2. Live run: PageSpeed fails without a key (shared anonymous quota), so the summary now says why.
3. Live run: the agent never looked beyond the homepage, so the prompt now makes inner pages an explicit step. The next run analysed the downloads page.
4. Tool test: the caching check sampled only the first two scripts and missed the fingerprinted bundle; it now samples hashed files first.
5. axe e2e: green buttons and score colours failed WCAG AA contrast; invalid `<dl>` markup.

## What I'd do next
Scheduled re-audits with email alerts, a crawl mode (sitemap sample), a Lighthouse budget per page
type, and a Redis-backed rate limiter for multiple API instances.
