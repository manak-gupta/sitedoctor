// Provider-agnostic interface for a tool-calling model. The agent loop only knows this;
// Gemini is one implementation, and tests use a scripted fake.

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema
}

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface AgentTurn {
  calls: ToolCall[];     // tools the model wants to run now (possibly several, in parallel)
  text: string;          // any visible text alongside (a short plan/note)
  usage: Usage;
  raw: unknown;          // provider-native model message, echoed back verbatim next turn
}

export type AgentMessage =
  | { role: 'user'; text: string }
  | { role: 'model'; raw: unknown }
  | { role: 'tool'; results: { id: string; name: string; output: unknown }[] };

export interface AgentLlm {
  readonly name: string;
  next(req: { system: string; messages: AgentMessage[]; tools: ToolSpec[] }): Promise<AgentTurn>;
}
