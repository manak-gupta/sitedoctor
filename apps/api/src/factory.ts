import type { Config } from './config.ts';
import type { AgentLlm } from './llm/agent-llm.ts';
import { FakeAgentLlm } from './llm/fake-agent.ts';
import { GeminiAgentLlm } from './llm/gemini-agent.ts';
import { createPagespeedClient } from './tools/pagespeed.ts';

// The one place that maps configuration to implementations.
export function createAgentLlm(config: Config): AgentLlm {
  return config.LLM_PROVIDER === 'gemini'
    ? new GeminiAgentLlm({ apiKey: config.GEMINI_API_KEY!, model: config.LLM_MODEL, thinking: config.LLM_THINKING })
    : new FakeAgentLlm();
}

// In offline/demo mode PageSpeed returns a canned, plausible result instead of calling Google.
export function createPagespeed(config: Config) {
  if (config.LLM_PROVIDER === 'fake') {
    return async () => ({
      lighthouseResult: {
        categories: { performance: { score: 0.71 }, seo: { score: 0.92 }, accessibility: { score: 0.88 }, 'best-practices': { score: 0.96 } },
        audits: {
          'largest-contentful-paint': { numericValue: 3400 }, 'cumulative-layout-shift': { numericValue: 0.04 },
          'total-blocking-time': { numericValue: 260 }, 'first-contentful-paint': { numericValue: 1800 },
          'render-blocking-resources': { title: 'Eliminate render-blocking resources', details: { type: 'opportunity', overallSavingsMs: 900 } },
        },
      },
    });
  }
  return createPagespeedClient(config.PAGESPEED_API_KEY);
}
