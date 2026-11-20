import type { HybridConversationMessage } from "./geminiClient";
import { getBigPickleConfig, resolveBigPickleWireModel } from "./providerConfig";
import {
  dispatchMediaToolCall,
  normalizeMediaList,
  type MediaAttachment,
} from "./mediaTools";

export class BigPickleProviderError extends Error {
  status: number;
  code: string;
  title: string;

  constructor(
    message: string,
    opts: { status?: number; code?: string; title?: string } = {}
  ) {
    super(message);
    this.name = "BigPickleProviderError";
    this.status = opts.status ?? 502;
    this.code = opts.code ?? "BIG_PICKLE_UPSTREAM_ERROR";
    this.title = opts.title ?? "OpenCode Big Pickle Error";
  }
}

export class BigPickleConfigurationError extends BigPickleProviderError {
  constructor(message: string) {
    super(message, {
      status: 503,
      code: "BIG_PICKLE_NOT_CONFIGURED",
      title: "Big Pickle API Key Required",
    });
    this.name = "BigPickleConfigurationError";
  }
}

export class BigPickleRateLimitError extends BigPickleProviderError {
  constructor(message: string) {
    super(message, {
      status: 429,
      code: "BIG_PICKLE_RATE_LIMIT",
      title: "Big Pickle Rate Limit Reached",
    });
    this.name = "BigPickleRateLimitError";
  }
}

const OPENAI_MEDIA_TOOLS = [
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
          title: { type: "string" },
          aspectRatio: { type: "string" },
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

function extractOpenAiErrorMessage(raw: string, fallback: string): string {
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

export async function streamBigPickleChatCompletions(opts: {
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
  fetchImpl?: typeof fetch;
}): Promise<{
  text: string;
  reasoningContent: string | null;
  media: MediaAttachment[];
  model: string;
}> {
  const cfg = getBigPickleConfig();
  if (!cfg.configured) {
    throw new BigPickleConfigurationError(
      "BIG_PICKLE_API_KEY is not configured on the server. Set BIG_PICKLE_API_KEY to use opencode/big-pickle."
    );
  }

  const fetchFn = opts.fetchImpl ?? fetch;
  const endpoint = `${cfg.baseUrl}/chat/completions`;
  const wireModel = resolveBigPickleWireModel(opts.model);
  const timeoutMs = opts.timeoutMs ?? 45000;
  const maxRetries = opts.maxRetries ?? 2;

  const trimmedHistory = (opts.history || [])
    .filter((m) => m.content && m.content.trim().length > 0)
    .slice(-12);

  const messages = [
    { role: "system", content: opts.systemInstruction },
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

  const payload = {
    model: wireModel,
    messages,
    tools: OPENAI_MEDIA_TOOLS,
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
        lastErr = new BigPickleRateLimitError(
          extractOpenAiErrorMessage(rawErr, "opencode/big-pickle rate limit exceeded (429).")
        );
      } else if (resp.status >= 500) {
        lastErr = new BigPickleProviderError(
          extractOpenAiErrorMessage(
            rawErr,
            `opencode/big-pickle returned upstream error (${resp.status}).`
          ),
          { status: resp.status }
        );
      } else {
        throw new BigPickleProviderError(
          extractOpenAiErrorMessage(rawErr, `opencode/big-pickle request failed (${resp.status}).`),
          { status: resp.status }
        );
      }
    } catch (err) {
      if (err instanceof BigPickleProviderError && err.status < 500 && err.status !== 429) {
        throw err;
      }
      if (opts.signal?.aborted) {
        throw err;
      }
      lastErr =
        err instanceof BigPickleProviderError
          ? err
          : new BigPickleProviderError(
              err instanceof Error ? err.message : "Network error calling opencode/big-pickle",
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
      new BigPickleProviderError("Unable to reach opencode/big-pickle endpoint.")
    );
  }

  let fullText = "";
  let fullReasoning = "";
  const toolCalls: Array<{ name: string; arguments: string }> = [];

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
      fullReasoning = reasoning;
      opts.onReasoning?.(reasoning);
    }
    if (msg?.content) {
      fullText = msg.content;
      opts.onChunk(msg.content);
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
          fullReasoning += rDelta;
          opts.onReasoning?.(rDelta);
        }
        if (delta.content) {
          fullText += delta.content;
          opts.onChunk(delta.content);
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

  const collectedMedia: MediaAttachment[] = [];
  for (const tc of toolCalls) {
    if (!tc.name) continue;
    let parsedArgs: Record<string, unknown> = {};
    try {
      parsedArgs = tc.arguments ? (JSON.parse(tc.arguments) as Record<string, unknown>) : {};
    } catch {
      parsedArgs = {};
    }
    try {
      const result = await dispatchMediaToolCall({
        name: tc.name,
        args: parsedArgs,
        workspaceId: opts.workspaceId || "default",
      });
      collectedMedia.push(...result);
    } catch {
      // Skip non-fatal tool errors cleanly
    }
  }

  return {
    text: fullText,
    reasoningContent: fullReasoning.trim() || null,
    media: normalizeMediaList(
      collectedMedia as unknown as Array<Record<string, unknown>>
    ),
    model: wireModel,
  };
}
