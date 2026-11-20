import type { GoogleGenAI } from "@google/genai";
import type { HybridConversationMessage } from "./geminiClient";
import {
  buildOllamaModelDescriptor,
  getLocalOllamaDefaults,
  getOllamaConfig,
  isOllamaEmbeddingModel,
  resolveOllamaWireModel,
  stripOllamaPrefix,
  type LocalOllamaModelDescriptor,
} from "./providerConfig";
import {
  createToolCallStreamFilter,
  dispatchMediaToolCall,
  interceptRawImageToolCall,
  normalizeMediaList,
  type MediaAttachment,
  type MediaStatusEvent,
} from "./mediaTools";

export class OllamaProviderError extends Error {
  status: number;
  code: string;
  title: string;

  constructor(
    message: string,
    opts: { status?: number; code?: string; title?: string } = {}
  ) {
    super(message);
    this.name = "OllamaProviderError";
    this.status = opts.status ?? 502;
    this.code = opts.code ?? "OLLAMA_ERROR";
    this.title = opts.title ?? "Local Ollama Error";
  }
}

export class OllamaValidationError extends OllamaProviderError {
  constructor(message: string) {
    super(message, {
      status: 400,
      code: "OLLAMA_EMBEDDING_MODEL_UNSUPPORTED",
      title: "Embedding-Only Model Selected",
    });
    this.name = "OllamaValidationError";
  }
}

export class OllamaUnavailableError extends OllamaProviderError {
  constructor(message: string) {
    super(message, {
      status: 503,
      code: "OLLAMA_UNREACHABLE",
      title: "Local Ollama Daemon Offline",
    });
    this.name = "OllamaUnavailableError";
  }
}

export interface OllamaDiscoveryResult {
  online: boolean;
  provider: "ollama";
  baseUrl: string;
  defaultModel: string;
  embedModel: string;
  timeoutSeconds: number;
  models: LocalOllamaModelDescriptor[];
  embeddingModels: LocalOllamaModelDescriptor[];
  allModels: LocalOllamaModelDescriptor[];
  fallbackToDefaults: boolean;
  error: string | null;
  latencyMs?: number;
  checkedAt?: string;
}

const tagsCache = new Map<
  string,
  { timestamp: number; result: OllamaDiscoveryResult }
>();

export function clearOllamaDiscoveryCache(): void {
  tagsCache.clear();
}

export function getCachedDiscoveredOllamaModelNames(): string[] {
  const cfg = getOllamaConfig();
  const cached = tagsCache.get(cfg.baseUrl);
  if (!cached) return [];
  return cached.result.allModels.map((m) => m.model);
}

const OLLAMA_MEDIA_TOOLS = [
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

export async function listOllamaModels(
  opts: {
    forceRefresh?: boolean;
    cacheTtlMs?: number;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<OllamaDiscoveryResult> {
  const cfg = getOllamaConfig();
  const cacheTtlMs = opts.cacheTtlMs ?? 15000;
  const now = Date.now();

  if (!opts.forceRefresh && !opts.fetchImpl) {
    const cached = tagsCache.get(cfg.baseUrl);
    if (cached && now - cached.timestamp < cacheTtlMs) {
      return cached.result;
    }
  }

  const fetchFn = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 2500);

  try {
    const resp = await fetchFn(`${cfg.baseUrl}/api/tags`, {
      method: "GET",
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const json = (await resp.json()) as {
      models?: Array<{
        name?: string;
        model?: string;
        size?: number;
        modified_at?: string;
        details?: Record<string, unknown>;
      }>;
    };

    const seen = new Set<string>();
    const allModels: LocalOllamaModelDescriptor[] = [];
    for (const entry of json.models || []) {
      const name = (entry.name || entry.model || "").trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      allModels.push(
        buildOllamaModelDescriptor(name, {
          discovered: true,
          size: entry.size,
          modified_at: entry.modified_at,
          details: entry.details,
        })
      );
    }

    const result: OllamaDiscoveryResult = {
      online: true,
      provider: "ollama",
      baseUrl: cfg.baseUrl,
      defaultModel: cfg.defaultModel,
      embedModel: cfg.embedModel,
      timeoutSeconds: cfg.timeoutSeconds,
      models: allModels.filter((m) => !m.is_embedding_only),
      embeddingModels: allModels.filter((m) => m.is_embedding_only),
      allModels,
      fallbackToDefaults: false,
      error: null,
      latencyMs: Math.max(1, Date.now() - now),
      checkedAt: new Date().toISOString(),
    };

    if (!opts.fetchImpl) {
      tagsCache.set(cfg.baseUrl, { timestamp: now, result });
    }
    return result;
  } catch (err) {
    const defaults = getLocalOllamaDefaults();
    const message = err instanceof Error ? err.message : String(err);
    return {
      online: false,
      provider: "ollama",
      baseUrl: cfg.baseUrl,
      defaultModel: cfg.defaultModel,
      embedModel: cfg.embedModel,
      timeoutSeconds: cfg.timeoutSeconds,
      models: defaults.filter((m) => !m.is_embedding_only),
      embeddingModels: defaults.filter((m) => m.is_embedding_only),
      allModels: defaults,
      fallbackToDefaults: true,
      error: `Ollama daemon unreachable at ${cfg.baseUrl}. Start it with \`ollama serve\` or configure OLLAMA_BASE_URL. (${message})`,
      latencyMs: Math.max(1, Date.now() - now),
      checkedAt: new Date().toISOString(),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function generateOllamaEmbedding(opts: {
  input: string | string[];
  model?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<{
  provider: "ollama";
  model: string;
  is_local: true;
  embeddings: number[][];
}> {
  const cfg = getOllamaConfig();
  const wireModel =
    opts.model && stripOllamaPrefix(opts.model)
      ? stripOllamaPrefix(opts.model)
      : cfg.embedModel;
  const fetchFn = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? cfg.timeoutMs);

  try {
    let resp = await fetchFn(`${cfg.baseUrl}/api/embed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: wireModel, input: opts.input }),
      signal: controller.signal,
    });

    if (resp.status === 404) {
      const prompt = Array.isArray(opts.input) ? opts.input.join("\n") : opts.input;
      resp = await fetchFn(`${cfg.baseUrl}/api/embeddings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: wireModel, prompt }),
        signal: controller.signal,
      });
      if (!resp.ok) {
        const errBody = await resp.text().catch(() => "");
        throw new OllamaProviderError(
          errBody || `Ollama embeddings failed (${resp.status})`,
          { status: resp.status }
        );
      }
      const legacyJson = (await resp.json()) as { embedding?: number[] };
      return {
        provider: "ollama",
        model: wireModel,
        is_local: true,
        embeddings: legacyJson.embedding ? [legacyJson.embedding] : [],
      };
    }

    if (!resp.ok) {
      const errBody = await resp.text().catch(() => "");
      throw new OllamaProviderError(
        errBody || `Ollama /api/embed failed (${resp.status})`,
        { status: resp.status }
      );
    }

    const json = (await resp.json()) as {
      embeddings?: number[][];
      embedding?: number[];
    };
    const embeddings =
      json.embeddings ?? (json.embedding ? [json.embedding] : []);
    return {
      provider: "ollama",
      model: wireModel,
      is_local: true,
      embeddings,
    };
  } catch (err) {
    if (err instanceof OllamaProviderError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new OllamaUnavailableError(
      `Ollama daemon unreachable at ${cfg.baseUrl}. Run \`ollama serve\` to generate local embeddings. (${msg})`
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function streamOllamaChat(opts: {
  query: string;
  history?: HybridConversationMessage[];
  systemInstruction: string;
  model?: string;
  workspaceId?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  onChunk: (token: string) => void;
  onReasoning?: (delta: string) => void;
  onMediaStatus?: (status: MediaStatusEvent) => void;
  aiClient?: GoogleGenAI;
  fetchImpl?: typeof fetch;
}): Promise<{
  text: string;
  reasoningContent: string | null;
  media: MediaAttachment[];
  model: string;
}> {
  const cfg = getOllamaConfig();
  const wireModel = resolveOllamaWireModel(opts.model);

  if (isOllamaEmbeddingModel(wireModel)) {
    throw new OllamaValidationError(
      `Model '${wireModel}' is an embedding-only model and cannot be used for chat completions. Select a local chat/code model (e.g. ${cfg.defaultModel}) or use /api/ollama/embeddings.`
    );
  }

  const fetchFn = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? cfg.timeoutMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  opts.signal?.addEventListener("abort", onParentAbort, { once: true });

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

  try {
    const resp = await fetchFn(`${cfg.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: wireModel,
        messages,
        tools: OLLAMA_MEDIA_TOOLS,
        stream: true,
      }),
      signal: controller.signal,
    });

    if (!resp.ok) {
      const rawErr = await resp.text().catch(() => "");
      let msg = `Ollama /api/chat failed (${resp.status})`;
      try {
        const parsed = JSON.parse(rawErr) as { error?: string };
        if (parsed.error) msg = parsed.error;
      } catch {
        if (rawErr.trim()) msg = rawErr.trim();
      }
      throw new OllamaProviderError(msg, { status: resp.status });
    }

    let rawFullText = "";
    let streamedSafeText = "";
    let fullReasoning = "";
    const toolCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
    const streamFilter = createToolCallStreamFilter((safeChunk) => {
      streamedSafeText += safeChunk;
      opts.onChunk(safeChunk);
    });

    const handleChunkObj = (parsed: {
      error?: string;
      message?: {
        content?: string;
        thinking?: string;
        reasoning_content?: string;
        tool_calls?: Array<{
          function?: { name?: string; arguments?: Record<string, unknown> | string };
        }>;
      };
    }) => {
      if (parsed.error) {
        throw new OllamaProviderError(parsed.error, { status: 502 });
      }
      const msg = parsed.message;
      if (!msg) return;

      const rDelta = msg.thinking || msg.reasoning_content;
      if (rDelta) {
        fullReasoning += rDelta;
        opts.onReasoning?.(rDelta);
      }
      if (msg.content) {
        rawFullText += msg.content;
        streamFilter.push(msg.content);
      }
      for (const tc of msg.tool_calls || []) {
        const fnName = tc.function?.name?.trim();
        if (!fnName) continue;
        let argsObj: Record<string, unknown> = {};
        if (typeof tc.function?.arguments === "string") {
          try {
            argsObj = JSON.parse(tc.function.arguments) as Record<string, unknown>;
          } catch {
            argsObj = {};
          }
        } else if (tc.function?.arguments && typeof tc.function.arguments === "object") {
          argsObj = tc.function.arguments;
        }
        toolCalls.push({ name: fnName, arguments: argsObj });
      }
    };

    const contentType = resp.headers.get("content-type") || "";
    if (contentType.includes("application/json") && !resp.body) {
      const json = (await resp.json()) as Parameters<typeof handleChunkObj>[0];
      handleChunkObj(json);
    } else if (resp.body) {
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (!opts.signal?.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          try {
            handleChunkObj(JSON.parse(line) as Parameters<typeof handleChunkObj>[0]);
          } catch (err) {
            if (err instanceof OllamaProviderError) throw err;
          }
        }
      }
      if (buffer.trim()) {
        for (const trailing of buffer.split("\n")) {
          const clean = trailing.trim();
          if (!clean) continue;
          try {
            handleChunkObj(JSON.parse(clean) as Parameters<typeof handleChunkObj>[0]);
          } catch (err) {
            if (err instanceof OllamaProviderError) throw err;
          }
        }
      }
    } else {
      const json = (await resp.json()) as Parameters<typeof handleChunkObj>[0];
      handleChunkObj(json);
    }

    streamFilter.flush();

    const intercepted = interceptRawImageToolCall(rawFullText);
    const allToolCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [
      ...toolCalls,
      ...intercepted.toolCalls.map((tc) => ({
        name: "generate_image",
        arguments: {
          prompt: tc.prompt,
          aspect_ratio: tc.aspect_ratio,
          title: tc.title,
        },
      })),
    ];

    const collectedMedia: MediaAttachment[] = [];
    let toolFailureMessage: string | null = null;
    for (const tc of allToolCalls) {
      try {
        const items = await dispatchMediaToolCall({
          name: tc.name,
          args: tc.arguments,
          workspaceId: opts.workspaceId || "default",
          aiClient: opts.aiClient,
          onStatus: opts.onMediaStatus,
        });
        collectedMedia.push(...items);
      } catch (toolErr) {
        toolFailureMessage =
          toolErr instanceof Error ? toolErr.message : "Image generation failed.";
      }
    }

    const normalizedMedia = normalizeMediaList(
      collectedMedia as unknown as Array<Record<string, unknown>>
    );

    let finalText = intercepted.toolCalls.length > 0 ? intercepted.cleanedText : streamedSafeText;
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
      reasoningContent: fullReasoning.trim() || null,
      media: normalizedMedia,
      model: wireModel,
    };
  } catch (err) {
    if (err instanceof OllamaProviderError) throw err;
    if (opts.signal?.aborted) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new OllamaUnavailableError(
      `Local Ollama daemon unreachable at ${cfg.baseUrl}. Run \`ollama serve\` and ensure '${wireModel}' is pulled. (${msg})`
    );
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onParentAbort);
  }
}
