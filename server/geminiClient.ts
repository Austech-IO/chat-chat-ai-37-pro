import { GoogleGenAI, type Content } from "@google/genai";
import {
  performLiveWebSearch,
  prependLiveDateAndRules,
  resolveSearchQueryFromContext,
  webSearchDeclaration,
  type WebSearchResult,
} from "./webSearchClient";

export const GEMINI_HYBRID_MODEL = "gemini-4-hydrogen";

export function resolveGeminiWireModel(requestedModel?: string): string {
  const trimmed = (requestedModel || "").trim();
  if (
    !trimmed ||
    trimmed === "Auto" ||
    trimmed === "gemini/hybrid-mcp" ||
    trimmed === "google/gemini-3-flash-preview"
  ) {
    return GEMINI_HYBRID_MODEL;
  }
  if (trimmed.startsWith("google/")) {
    return trimmed.slice("google/".length) || GEMINI_HYBRID_MODEL;
  }
  if (trimmed.toLowerCase().startsWith("gemini")) {
    return trimmed;
  }
  return GEMINI_HYBRID_MODEL;
}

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
  enableWebSearchTool?: boolean;
  aiClient?: GoogleGenAI;
  webSearchRunner?: typeof performLiveWebSearch;
  onWebSources?: (result: WebSearchResult) => void;
  onWebSearchError?: (info: { query: string; error: string }) => void;
  onChunk: (text: string) => void;
}): Promise<string> {
  const ai = opts.aiClient || createGeminiClient();
  const model = resolveGeminiWireModel(opts.model);
  const runWebSearch = opts.webSearchRunner ?? performLiveWebSearch;
  const webToolsEnabled = opts.enableWebSearchTool ?? true;

  const trimmedHistory = (opts.history || [])
    .filter((m) => m.content && m.content.trim().length > 0)
    .slice(-12);

  // Build contents array for multi-turn context if history exists
  const contents: Content[] =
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
      : [
          {
            role: "user" as const,
            parts: [{ text: opts.query }],
          },
        ];

  const preparedSystemInstruction = prependLiveDateAndRules(opts.systemInstruction);

  const responseStream = await ai.models.generateContentStream({
    model,
    contents,
    config: {
      systemInstruction: preparedSystemInstruction,
      ...(webToolsEnabled
        ? { tools: [{ functionDeclarations: [webSearchDeclaration] }] }
        : {}),
    },
  });

  let fullText = "";
  let pendingModelContent: Content | undefined;
  let webSearchCall:
    | { id?: string; name?: string; args?: Record<string, unknown> }
    | undefined;

  for await (const chunk of responseStream) {
    if (opts.signal?.aborted) {
      break;
    }

    const calls = chunk.functionCalls;
    if (calls && calls.length > 0 && !webSearchCall) {
      const match = calls.find((c) => c.name === "web_search");
      if (match) {
        webSearchCall = {
          id: match.id,
          name: match.name,
          args: match.args as Record<string, unknown> | undefined,
        };
        pendingModelContent = chunk.candidates?.[0]?.content;
        continue;
      }
    }

    const textPart = chunk.text;
    if (textPart) {
      fullText += textPart;
      opts.onChunk(textPart);
    }
  }

  // Execute live Cloudflare Worker web_search function call if Gemini requested it
  if (webSearchCall && !opts.signal?.aborted) {
    const searchQuery = resolveSearchQueryFromContext(
      String(webSearchCall.args?.query || opts.query),
      opts.query,
      opts.history
    );
    let functionResponsePayload: Record<string, unknown>;

    try {
      const searchResult = await runWebSearch(searchQuery, 5, 3, {
        signal: opts.signal,
      });
      opts.onWebSources?.(searchResult);
      functionResponsePayload = {
        date: searchResult.date,
        provider: searchResult.provider,
        contextBlock: searchResult.contextBlock,
        sources: searchResult.sources.map((s) => ({
          index: s.index,
          title: s.title,
          url: s.url,
          snippet: s.snippet,
        })),
      };
    } catch (err) {
      const errMessage = err instanceof Error ? err.message : "Live web search failed.";
      opts.onWebSearchError?.({ query: searchQuery, error: errMessage });
      functionResponsePayload = {
        error: errMessage,
        date: new Date().toISOString().split("T")[0],
      };
    }

    const modelTurn: Content = pendingModelContent ?? {
      role: "model",
      parts: [
        {
          functionCall: {
            id: webSearchCall.id,
            name: "web_search",
            args: { query: searchQuery },
          },
        },
      ],
    };

    const followUpContents: Content[] = [
      ...contents,
      modelTurn,
      {
        role: "user",
        parts: [
          {
            functionResponse: {
              id: webSearchCall.id,
              name: "web_search",
              response: functionResponsePayload,
            },
          },
        ],
      },
    ];

    const followUpStream = await ai.models.generateContentStream({
      model,
      contents: followUpContents,
      config: {
        systemInstruction: prependLiveDateAndRules(
          `${opts.systemInstruction}\n\nCite live web sources inline using [1], [2], etc.`,
          true
        ),
        ...(webToolsEnabled
          ? { tools: [{ functionDeclarations: [webSearchDeclaration] }] }
          : {}),
      },
    });

    for await (const chunk of followUpStream) {
      if (opts.signal?.aborted) break;
      const textPart = chunk.text;
      if (textPart) {
        fullText += textPart;
        opts.onChunk(textPart);
      }
    }
  }

  return fullText;
}
