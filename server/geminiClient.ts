import { GoogleGenAI } from "@google/genai";

export const GEMINI_HYBRID_MODEL = "gemini-4-hydrogen";

export interface GeminiErrorInfo {
  status: number;
  code: string;
  title: string;
  message: string;
}

export interface HybridConversationMessage {
  role: "user" | "assistant";
  content: string;
}

export function getGeminiApiKey(): string {
  return (process.env.GEMINI_API_KEY || "").trim();
}

export function isGeminiConfigured(): boolean {
  const key = getGeminiApiKey();
  return key.length > 0 && !key.includes("placeholder");
}

export function createGeminiClient(): GoogleGenAI {
  const apiKey = getGeminiApiKey();
  if (!apiKey || apiKey.includes("placeholder")) {
    throw new GeminiConfigurationError(
      "GEMINI_API_KEY is not configured on the server. Set GEMINI_API_KEY in your server environment to enable Gemini + MCP hybrid inference."
    );
  }

  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

export class GeminiConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GeminiConfigurationError";
  }
}

export function classifyGeminiError(err: unknown): GeminiErrorInfo {
  if (err instanceof GeminiConfigurationError) {
    return {
      status: 503,
      code: "GEMINI_NOT_CONFIGURED",
      title: "Gemini API Key Required",
      message: err.message,
    };
  }

  const rawMsg = err instanceof Error ? err.message : String(err || "Unknown Gemini API error");
  const lower = rawMsg.toLowerCase();

  if (
    lower.includes("429") ||
    lower.includes("resource_exhausted") ||
    lower.includes("quota") ||
    lower.includes("rate limit")
  ) {
    return {
      status: 429,
      code: "GEMINI_RATE_LIMIT",
      title: "Gemini Rate Limit Reached",
      message: "Gemini API quota or rate limit was exceeded. Please wait a moment and retry.",
    };
  }

  if (
    lower.includes("401") ||
    lower.includes("403") ||
    lower.includes("api_key_invalid") ||
    lower.includes("invalid api key") ||
    lower.includes("permission_denied")
  ) {
    return {
      status: 401,
      code: "GEMINI_AUTH_ERROR",
      title: "Gemini Authentication Failed",
      message: "The server GEMINI_API_KEY was rejected by Google AI. Verify your key in the server environment.",
    };
  }

  return {
    status: 500,
    code: "GEMINI_UPSTREAM_ERROR",
    title: "Gemini Inference Error",
    message: rawMsg,
  };
}

export async function streamGeminiHybridResponse(opts: {
  query: string;
  history?: HybridConversationMessage[];
  systemInstruction: string;
  model?: string;
  signal?: AbortSignal;
  onChunk: (text: string) => void;
}): Promise<string> {
  const ai = createGeminiClient();
  const model = opts.model || GEMINI_HYBRID_MODEL;

  const trimmedHistory = (opts.history || [])
    .filter((m) => m.content && m.content.trim().length > 0)
    .slice(-12);

  // Build contents array for multi-turn context if history exists
  const contents =
    trimmedHistory.length > 0
      ? [
          ...trimmedHistory.slice(0, -1).map((m) => ({
            role: m.role === "assistant" ? ("model" as const) : ("user" as const),
            parts: [{ text: m.content }],
          })),
          {
            role: "user" as const,
            parts: [{ text: opts.query }],
          },
        ]
      : opts.query;

  const responseStream = await ai.models.generateContentStream({
    model,
    contents,
    config: {
      systemInstruction: opts.systemInstruction,
    },
  });

  let fullText = "";
  for await (const chunk of responseStream) {
    if (opts.signal?.aborted) {
      break;
    }
    const textPart = chunk.text;
    if (textPart) {
      fullText += textPart;
      opts.onChunk(textPart);
    }
  }

  return fullText;
}
