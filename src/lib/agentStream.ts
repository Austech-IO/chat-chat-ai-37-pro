export type AgentType = "career" | "research" | "marketing" | "email";

export interface AgentRequestPayload {
  agent: AgentType;
  task: string;
  input: string;
}

/**
 * Constructs the canonical request payload expected by the Supabase `agent` edge function.
 * The backend reads `{ agent, task, input }`.
 */
export function buildAgentRequestPayload(
  agent: AgentType,
  task: string,
  prompt: string
): AgentRequestPayload {
  return {
    agent,
    task,
    input: prompt,
  };
}

/**
 * Reads a streaming plain-text agent response chunk-by-chunk across TCP boundaries
 * without buffering the entire response in memory before display.
 */
export async function consumePlainTextStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onChunk: (chunk: string) => void
): Promise<{ totalChars: number }> {
  const decoder = new TextDecoder();
  let totalChars = 0;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    const text = decoder.decode(value, { stream: true });
    if (text) {
      totalChars += text.length;
      onChunk(text);
    }
  }

  const trailing = decoder.decode();
  if (trailing) {
    totalChars += trailing.length;
    onChunk(trailing);
  }

  return { totalChars };
}
