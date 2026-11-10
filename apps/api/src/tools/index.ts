import { checkCaching } from './caching.ts';
import { checkHttps } from './https.ts';
import { checkIndexing } from './indexing.ts';
import { analyzePage } from './page.ts';
import { runPagespeed } from './pagespeed.ts';
import { checkRobotsSitemap } from './robots.ts';
import { checkStructuredData } from './structured-data.ts';
import { checkTracking } from './tracking.ts';
import type { Tool } from './types.ts';

// The agent's toolbox. Order here is only for display; the agent decides what to call.
export const TOOLS: Tool<never>[] = [
  analyzePage, checkIndexing, checkRobotsSitemap, checkStructuredData,
  checkHttps, checkCaching, runPagespeed, checkTracking,
] as Tool<never>[];

export const toolByName = new Map(TOOLS.map((t) => [t.name, t]));

// Checks every audit must include. The agent chooses the order and what else to investigate;
// if it forgets one of these, a guardrail runs it before the report (see agent/agent.ts).
export const CORE_TOOLS = ['analyze_page', 'check_indexing', 'check_robots_and_sitemap', 'check_structured_data',
  'check_https_security', 'check_caching_and_cdn', 'run_pagespeed', 'check_tracking'];
