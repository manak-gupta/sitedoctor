import { randomUUID } from 'node:crypto';
import { fetchJsonWithRetry, type RetryOptions } from './http.ts';
import type { AgentLlm, AgentMessage, AgentTurn, ToolSpec } from './agent-llm.ts';

export type Thinking = 'default' | 'off' | 'low' | 'high';

interface GeminiPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
}
interface GeminiResponse {
  candidates?: { content?: { role: string; parts?: GeminiPart[] }; finishReason?: string }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  promptFeedback?: { blockReason?: string };
}

// Gemini function calling. Two details that matter:
//  - The model's turn must be sent back VERBATIM: it carries "thought signatures" that let the
//    model continue its own reasoning across tool calls. Rebuilding it from parsed fields drops them.
//  - Tool results go back as functionResponse parts, matched to the call by id and name.
export class GeminiAgentLlm implements AgentLlm {
  readonly name = 'gemini';
  private readonly opts: { apiKey: string; model: string; thinking: Thinking; retry?: RetryOptions };

  constructor(opts: { apiKey: string; model: string; thinking: Thinking; retry?: RetryOptions }) {
    this.opts = opts;
  }

  async next({ system, messages, tools }: { system: string; messages: AgentMessage[]; tools: ToolSpec[] }): Promise<AgentTurn> {
    const { thinking } = this.opts;
    const res = await fetchJsonWithRetry<GeminiResponse>(
      `https://generativelanguage.googleapis.com/v1beta/models/${this.opts.model}:generateContent`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': this.opts.apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: messages.map(toGemini),
          tools: [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })) }],
          generationConfig: {
            maxOutputTokens: 8192,
            ...(thinking !== 'default' && { thinkingConfig: thinking === 'off' ? { thinkingBudget: 0 } : { thinkingLevel: thinking } }),
          },
        }),
      },
      { timeoutMs: 120_000, ...this.opts.retry },
    );

    if (res.promptFeedback?.blockReason) throw new Error(`Blocked by provider: ${res.promptFeedback.blockReason}`);
    const content = res.candidates?.[0]?.content;
    if (!content) throw new Error(`Empty model response (${res.candidates?.[0]?.finishReason ?? 'no candidate'})`);
    const parts = content.parts ?? [];
    return {
      calls: parts.filter((p) => p.functionCall).map((p) => ({
        id: p.functionCall!.id ?? randomUUID(), name: p.functionCall!.name, args: p.functionCall!.args ?? {},
      })),
      text: parts.filter((p) => p.text && !p.thought).map((p) => p.text).join('').trim(),
      usage: {
        inputTokens: res.usageMetadata?.promptTokenCount ?? 0,
        outputTokens: (res.usageMetadata?.candidatesTokenCount ?? 0) + (res.usageMetadata?.thoughtsTokenCount ?? 0),
      },
      raw: content,
    };
  }
}

function toGemini(m: AgentMessage) {
  if (m.role === 'user') return { role: 'user', parts: [{ text: m.text }] };
  if (m.role === 'model') return m.raw; // verbatim, including thought signatures
  return {
    role: 'user',
    parts: m.results.map((r) => ({ functionResponse: { id: r.id, name: r.name, response: { result: r.output } } })),
  };
}
