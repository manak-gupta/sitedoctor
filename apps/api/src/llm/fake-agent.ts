import { CORE_TOOLS } from '../tools/index.ts';
import type { AgentLlm, AgentMessage, AgentTurn, ToolSpec } from './agent-llm.ts';

type Script = (req: { messages: AgentMessage[]; tools: ToolSpec[] }, turn: number) => Omit<AgentTurn, 'usage' | 'raw'>;

const SEVERITY = ['critical', 'high', 'medium', 'low'];

// Default behaviour of the offline agent (tests, demo mode, e2e): run every core check in one
// parallel turn, then submit a report that cites the most severe findings it saw.
export const sensibleAgent: Script = ({ messages }, turn) => {
  const toolMessages = messages.filter((m): m is Extract<AgentMessage, { role: 'tool' }> => m.role === 'tool');
  if (turn === 0) {
    return {
      text: 'Plan: run all core checks on the homepage in parallel, then prioritise.',
      calls: CORE_TOOLS.map((name, i) => ({ id: `c${i}`, name, args: name === 'check_robots_and_sitemap' || name === 'check_https_security' || name === 'run_pagespeed' ? {} : { url: '/' } })),
    };
  }
  const seen = toolMessages.flatMap((m) => m.results.flatMap((r) =>
    ((r.output as { findings?: { id: string; severity: string; title: string; evidence: string }[] }).findings ?? [])));
  const issues = seen.filter((f) => f.severity !== 'pass').sort((a, b) => SEVERITY.indexOf(a.severity) - SEVERITY.indexOf(b.severity));
  return {
    text: '',
    calls: [{
      id: 'submit',
      name: 'submit_report',
      args: {
        summary: `Found ${issues.length} issues. Fix the most serious ones first.`,
        priorities: issues.slice(0, 6).map((f) => ({
          title: f.title, impact: f.severity === 'critical' || f.severity === 'high' ? 'high' : 'medium', effort: 'low',
          why: f.evidence, fix: `Resolve: ${f.title.toLowerCase()}.`, findingIds: [f.id],
        })),
      },
    }],
  };
};

// Scripted, offline tool-calling model. Records every request for assertions.
export class FakeAgentLlm implements AgentLlm {
  readonly name = 'fake';
  readonly requests: { messages: AgentMessage[] }[] = [];
  private readonly script: Script;

  constructor(script: Script = sensibleAgent) {
    this.script = script;
  }

  async next(req: { system: string; messages: AgentMessage[]; tools: ToolSpec[] }): Promise<AgentTurn> {
    this.requests.push({ messages: [...req.messages] });
    // Turn number comes from the conversation itself, so one instance can serve many audits.
    const out = this.script(req, req.messages.filter((m) => m.role === 'model').length);
    return { ...out, usage: { inputTokens: 1000, outputTokens: 200 }, raw: { role: 'model', out } };
  }
}
