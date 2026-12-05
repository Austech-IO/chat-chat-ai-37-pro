import type { HybridConversationMessage } from "./geminiClient";
import { getOpenRouterConfig, resolveOpenRouterWireModel } from "./providerConfig";
import {
  createToolCallStreamFilter,
  dispatchMediaToolCall,
  interceptRawImageToolCall,
  normalizeMediaList,
  type MediaAttachment,
  type MediaStatusEvent,
} from "./mediaTools";
import {
  OPENAI_WEB_SEARCH_TOOL,
  interceptRawWebSearchToolCall,
  performLiveWebSearch,
  prependLiveDateAndRules,
  resolveSearchQueryFromContext,
  type WebSearchResult,
  type WebSearchSource,
} from "./webSearchClient";

export class OpenRouterProviderError extends Error {
  status: number;
  code: string;
  title: string;

  constructor(
    message: string,
    opts: { status?: number; code?: string; title?: string } = {}
  ) {
    super(message);
    this.name = "OpenRouterProviderError";
    this.status = opts.status ?? 502;
    this.code = opts.code ?? "OPENROUTER_UPSTREAM_ERROR";
    this.title = opts.title ?? "OpenRouter Cloud Model Error";
  }
}

export class OpenRouterConfigurationError extends OpenRouterProviderError {
  constructor(message: string) {
    super(message, {
      status: 503,
      code: "OPENROUTER_NOT_CONFIGURED",
      title: "OpenRouter API Key Required",
    });
    this.name = "OpenRouterConfigurationError";
  }
}

export class OpenRouterRateLimitError extends OpenRouterProviderError {
  constructor(message: string) {
    super(message, {
      status: 429,
      code: "OPENROUTER_RATE_LIMIT",
      title: "OpenRouter Rate Limit Reached",
    });
    this.name = "OpenRouterRateLimitError";
  }
}

const OPENROUTER_TOOLS = [
  OPENAI_WEB_SEARCH_TOOL,
  {
    type: "function",
    function: {
      name: "mcp_find_media",
      description:
        "Tier 1: Search local MCP workspace directories for matching images or videos.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          media_type: { type: "string", enum: ["all", "image", "video"] },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "generate_image",
      description:
        "Tier 2: Generate a new image, diagram, or visual concept via Gemini image backend.",
      parameters: {
        type: "object",
        properties: {
          prompt: { type: "string" },
          aspect_ratio: {
            type: "string",
            enum: ["1:1", "16:9", "9:16", "4:3", "3:4"],
          },
          title: { type: "string" },
        },
        required: ["prompt"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_media",
      description:
        "Tier 3: Search the web for real-world photos or video clips/tutorials.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          media_type: { type: "string", enum: ["all", "image", "video"] },
        },
        required: ["query"],
      },
    },
  },
];

function extractOpenRouterErrorMessage(raw: string, fallback: string): string {
  try {
    const parsed = JSON.parse(raw) as {
      error?: { message?: string } | string;
      message?: string;
    };
    if (typeof parsed.error === "string" && parsed.error) return parsed.error;
    if (parsed.error && typeof parsed.error === "object" && parsed.error.message) {
      return parsed.error.message;
    }
    if (parsed.message) return parsed.message;
  } catch {
    // keep raw text fallback
  }
  return raw.trim() || fallback;
}

export async function streamOpenRouterChatCompletions(opts: {
  query: string;
  history?: HybridConversationMessage[];
  systemInstruction: string;
  model?: string;
  workspaceId?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxRetries?: number;
  onChunk: (token: string) => void;
  onReasoning?: (delta: string) => void;
  onMediaStatus?: (status: MediaStatusEvent) => void;
  onWebSources?: (result: WebSearchResult) => void;
  onWebSearchError?: (info: { query: string; error: string }) => void;
  webSearchRunner?: typeof performLiveWebSearch;
  fetchImpl?: typeof fetch;
}): Promise<{
  text: string;
  reasoningContent: string | null;
  media: MediaAttachment[];
  webSources: WebSearchSource[];
  model: string;
}> {
  const cfg = getOpenRouterConfig();
  if (!cfg.configured) {
    throw new OpenRouterConfigurationError(
      "OPENROUTER_API_KEY is not configured on the server. Set OPENROUTER_API_KEY to call OpenRouter cloud models directly."
    );
  }

  const fetchFn = opts.fetchImpl ?? fetch;
  const runWebSearch = opts.webSearchRunner ?? performLiveWebSearch;
  const endpoint = `${cfg.baseUrl}/chat/completions`;
  const wireModel = resolveOpenRouterWireModel(opts.model);
  const timeoutMs = opts.timeoutMs ?? 45000;
  const maxRetries = opts.maxRetries ?? 2;

  const trimmedHistory = (opts.history || [])
    .filter((m) => m.content && m.content.trim().length > 0)
    .slice(-12);

  const preparedSystemInstruction = prependLiveDateAndRules(opts.systemInstruction);

  const baseMessages = [
    { role: "system", content: preparedSystemInstruction },
    ...(trimmedHistory.length > 0
      ? [
          ...trimmedHistory.slice(0, -1).map((m) => ({
            role: m.role,
            content: m.content,
          })),
          { role: "user", content: opts.query },
        ]
      : [{ role: "user", content: opts.query }]),
  ];

  const executeCompletionPass = async (passOpts: {
    messages: Array<{ role: string; content: string }>;
    includeTools: boolean;
  }) => {
    const payload = {
      model: wireModel,
      messages: passOpts.messages,
      ...(passOpts.includeTools ? { tools: OPENROUTER_TOOLS, tool_choice: "auto" } : {}),
      stream: true,
    };

    let resp: Response | null = null;
    let lastErr: Error | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const attemptController = new AbortController();
      const timer = setTimeout(() => attemptController.abort(), timeoutMs);
      const onParentAbort = () => attemptController.abort();
      opts.signal?.addEventListener("abort", onParentAbort, { once: true });

      try {
        resp = await fetchFn(endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${cfg.apiKey}`,
            "Content-Type": "application/json",
            "HTTP-Referer": process.env.VITE_APP_URL || "https://austech.ai",
            "X-Title": "Austech AI Workspace",
          },
          body: JSON.stringify(payload),
          signal: attemptController.signal,
        });

        if (resp.ok) {
          lastErr = null;
          break;
        }

        const rawErr = await resp.text().catch(() => "");
        if (resp.status === 429) {
          lastErr = new OpenRouterRateLimitError(
            extractOpenRouterErrorMessage(rawErr, `${wireModel} rate limit exceeded (429).`)
          );
        } else if (resp.status >= 500) {
          lastErr = new OpenRouterProviderError(
            extractOpenRouterErrorMessage(
              rawErr,
              `OpenRouter returned upstream error (${resp.status}) for ${wireModel}.`
            ),
            { status: resp.status }
          );
        } else {
          throw new OpenRouterProviderError(
            extractOpenRouterErrorMessage(
              rawErr,
              `OpenRouter request failed (${resp.status}) for ${wireModel}.`
            ),
            { status: resp.status }
          );
        }
      } catch (err) {
        if (err instanceof OpenRouterProviderError && err.status < 500 && err.status !== 429) {
          throw err;
        }
        if (opts.signal?.aborted) {
          throw err;
        }
        lastErr =
          err instanceof OpenRouterProviderError
            ? err
            : new OpenRouterProviderError(
                err instanceof Error ? err.message : `Network error calling OpenRouter (${wireModel})`,
                { status: 504 }
              );
      } finally {
        clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onParentAbort);
      }

      if (attempt < maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, 150 * Math.pow(2, attempt)));
      }
    }

    if (lastErr || !resp || !resp.ok) {
      throw (
        lastErr ??
        new OpenRouterProviderError(`Unable to reach OpenRouter endpoint for ${wireModel}.`)
      );
    }

    let rawFullText = "";
    let streamedSafeText = "";
    let passReasoning = "";
    const toolCalls: Array<{ name: string; arguments: string }> = [];
    const streamFilter = createToolCallStreamFilter(
      (safeChunk) => {
        streamedSafeText += safeChunk;
        opts.onChunk(safeChunk);
      },
      [
        (candidate) => {
          const webRes = interceptRawWebSearchToolCall(candidate);
          return {
            cleanedText: webRes.cleanedText,
            matched: webRes.toolCalls.length > 0,
          };
        },
      ]
    );

    const contentType = resp.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      const json = (await resp.json()) as {
        choices?: Array<{
          message?: {
            content?: string;
            reasoning_content?: string;
            reasoning?: string;
            tool_calls?: Array<{
              function?: { name?: string; arguments?: string };
            }>;
          };
        }>;
      };
      const msg = json.choices?.[0]?.message;
      const reasoning = msg?.reasoning_content || msg?.reasoning || "";
      if (reasoning) {
        passReasoning = reasoning;
        opts.onReasoning?.(reasoning);
      }
      if (msg?.content) {
        rawFullText = msg.content;
        streamFilter.push(msg.content);
      }
      for (const tc of msg?.tool_calls || []) {
        if (tc.function?.name) {
          toolCalls.push({
            name: tc.function.name,
            arguments:
              typeof tc.function.arguments === "string"
                ? tc.function.arguments
                : JSON.stringify(tc.function.arguments || {}),
          });
        }
      }
    } else if (resp.body) {
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      const handleLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) return;
        const jsonStr = line.slice(5).trim();
        if (!jsonStr || jsonStr === "[DONE]") return;

        try {
          const parsed = JSON.parse(jsonStr) as {
            choices?: Array<{
              delta?: {
                content?: string;
                reasoning_content?: string;
                reasoning?: string;
                tool_calls?: Array<{
                  index?: number;
                  function?: { name?: string; arguments?: string };
                }>;
              };
            }>;
          };
          const delta = parsed.choices?.[0]?.delta;
          if (!delta) return;

          const rDelta = delta.reasoning_content || delta.reasoning;
          if (rDelta) {
            passReasoning += rDelta;
            opts.onReasoning?.(rDelta);
          }
          if (delta.content) {
            rawFullText += delta.content;
            streamFilter.push(delta.content);
          }
          for (const tc of delta.tool_calls || []) {
            const idx = tc.index ?? toolCalls.length;
            while (toolCalls.length <= idx) {
              toolCalls.push({ name: "", arguments: "" });
            }
            if (tc.function?.name) toolCalls[idx].name = tc.function.name;
            if (tc.function?.arguments) toolCalls[idx].arguments += tc.function.arguments;
          }
        } catch {
          // Ignore split/incomplete chunk lines
        }
      };

      while (!opts.signal?.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf("\n")) !== -1) {
          handleLine(buffer.slice(0, nl));
          buffer = buffer.slice(nl + 1);
        }
      }
      if (buffer.trim()) {
        for (const trailing of buffer.split("\n")) {
          if (trailing.trim()) handleLine(trailing);
        }
      }
    }

    streamFilter.flush();

    return {
      rawFullText,
      streamedSafeText,
      reasoning: passReasoning,
      toolCalls,
    };
  };

  const pass1 = await executeCompletionPass({
    messages: baseMessages,
    includeTools: true,
  });

  const interceptedImg = interceptRawImageToolCall(pass1.rawFullText);
  const interceptedWeb = interceptRawWebSearchToolCall(interceptedImg.cleanedText);
  const parsedToolCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  for (const tc of pass1.toolCalls) {
    if (!tc.name) continue;
    let parsedArgs: Record<string, unknown> = {};
    try {
      parsedArgs = tc.arguments ? (JSON.parse(tc.arguments) as Record<string, unknown>) : {};
    } catch {
      parsedArgs = {};
    }
    parsedToolCalls.push({ name: tc.name, args: parsedArgs });
  }
  for (const rawTc of interceptedImg.toolCalls) {
    parsedToolCalls.push({
      name: "generate_image",
      args: {
        prompt: rawTc.prompt,
        aspect_ratio: rawTc.aspect_ratio,
        title: rawTc.title,
      },
    });
  }
  for (const rawWebTc of interceptedWeb.toolCalls) {
    parsedToolCalls.push({
      name: "web_search",
      args: {
        query: rawWebTc.query,
      },
    });
  }

  const webSearchCalls = parsedToolCalls.filter(
    (tc) => tc.name.toLowerCase() === "web_search"
  );
  const mediaToolCalls = parsedToolCalls.filter(
    (tc) => tc.name.toLowerCase() !== "web_search"
  );

  const collectedWebSources: WebSearchSource[] = [];
  const webContextBlocks: string[] = [];
  for (const tc of webSearchCalls.slice(0, 2)) {
    const searchQuery = resolveSearchQueryFromContext(
      String(tc.args.query || opts.query),
      opts.query,
      opts.history
    );
    if (!searchQuery) continue;
    try {
      const searchResult = await runWebSearch(searchQuery, 5, 3, {
        signal: opts.signal,
      });
      collectedWebSources.push(...searchResult.sources);
      webContextBlocks.push(searchResult.contextBlock);
      opts.onWebSources?.(searchResult);
    } catch (wsErr) {
      const errMsg = wsErr instanceof Error ? wsErr.message : "Unavailable";
      opts.onWebSearchError?.({ query: searchQuery, error: errMsg });
      webContextBlocks.push(`Web search for "${searchQuery}" failed: ${errMsg}`);
    }
  }

  let finalText =
    interceptedImg.toolCalls.length > 0 || interceptedWeb.toolCalls.length > 0
      ? interceptedWeb.cleanedText
      : pass1.streamedSafeText;
  let combinedReasoning = pass1.reasoning;

  if (webContextBlocks.length > 0 && !opts.signal?.aborted) {
    const groundedSystemInstruction = prependLiveDateAndRules(
      `${opts.systemInstruction}

${webContextBlocks.join("\n\n")}

Answer the user's question directly using the live web context above and cite sources inline as [1], [2], etc.`,
      true
    );

    const groundedMessages = [
      { role: "system", content: groundedSystemInstruction },
      ...baseMessages.slice(1),
    ];
    if (finalText.trim()) {
      opts.onChunk("\n\n");
    }
    const pass2 = await executeCompletionPass({
      messages: groundedMessages,
      includeTools: false,
    });
    finalText = finalText.trim()
      ? `${finalText.trim()}\n\n${pass2.streamedSafeText.trim()}`
      : pass2.streamedSafeText;
    if (pass2.reasoning) {
      combinedReasoning = [combinedReasoning, pass2.reasoning].filter(Boolean).join("\n");
    }
  }

  const collectedMedia: MediaAttachment[] = [];
  let toolFailureMessage: string | null = null;
  for (const tc of mediaToolCalls) {
    try {
      const result = await dispatchMediaToolCall({
        name: tc.name,
        args: tc.args,
        workspaceId: opts.workspaceId || "default",
        onStatus: opts.onMediaStatus,
      });
      collectedMedia.push(...result);
    } catch (toolErr) {
      toolFailureMessage =
        toolErr instanceof Error ? toolErr.message : "Image generation failed.";
    }
  }

  const normalizedMedia = normalizeMediaList(
    collectedMedia as unknown as Array<Record<string, unknown>>
  );

  if (!finalText.trim() && normalizedMedia.length > 0) {
    const firstImage = normalizedMedia.find((m) => m.type === "image");
    finalText = firstImage
      ? `Generated image for: "${firstImage.prompt || firstImage.title}".`
      : "Attached workspace media.";
    opts.onChunk(finalText);
  } else if (!finalText.trim() && toolFailureMessage) {
    finalText = `Unable to generate image: ${toolFailureMessage}`;
    opts.onChunk(finalText);
  }

  return {
    text: finalText,
    reasoningContent: combinedReasoning.trim() || null,
    media: normalizedMedia,
    webSources: collectedWebSources,
    model: wireModel,
  };
}
