import { GEMINI_HYBRID_MODEL, isGeminiConfigured } from "./geminiClient";

export const DEFAULT_BIG_PICKLE_BASE_URL = "https://opencode.ai/zen/v1";
export const DEFAULT_BIG_PICKLE_MODEL = "big-pickle";
export const BIG_PICKLE_ALIASES = new Set(["big-pickle", "opencode/big-pickle"]);
export const DEFAULT_OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

const THIRD_PARTY_BARE_CLOUD_MODELS = new Set([
  "qwen-max",
  "qwen-plus",
  "qwen-turbo",
]);

export const DEFAULT_OLLAMA_BASE_URL = "http://localhost:11434";
export const DEFAULT_OLLAMA_CHAT_MODEL = "qwen3.5:4b";
export const DEFAULT_OLLAMA_EMBED_MODEL = "nomic-embed-text:latest";
export const DEFAULT_OLLAMA_TIMEOUT_SECONDS = 120;

export const OLLAMA_KNOWN_CHAT_MODELS = [
  "qwen3.5:4b",
  "gemma3:4b",
  "qwen2.5-coder:7b",
  "llama3.2:3b",
  "glm-5.3-flash:cloud",
] as const;

export const OLLAMA_EMBEDDING_ONLY_MODELS = new Set([
  "nomic-embed-text:latest",
  "nomic-embed-text",
  "mxbai-embed-large:latest",
  "mxbai-embed-large",
  "all-minilm:latest",
  "all-minilm",
  "snowflake-arctic-embed:latest",
  "bge-m3:latest",
  "bge-large:latest",
  "embeddinggemma:latest",
]);

const EMBEDDING_NAME_MARKERS = [
  "nomic-embed",
  "mxbai-embed",
  "all-minilm",
  "snowflake-arctic-embed",
  "embeddinggemma",
  "bge-m3",
  "bge-large",
  "bge-small",
  "-embed",
  "embed-",
];

export interface RemoteProviderDescriptor {
  id: string;
  model: string;
  provider: string;
  baseUrl: string;
  is_local: false;
  is_ollama: false;
  supports_reasoning: boolean;
  supports_tools: boolean;
  context_window: number;
  configured: boolean;
}

export interface LocalOllamaModelDescriptor {
  id: string;
  model: string;
  provider: "ollama";
  baseUrl: string;
  is_local: true;
  is_ollama: true;
  is_embedding_only: boolean;
  capability: "chat" | "embedding";
  supports_chat: boolean;
  supports_embeddings: boolean;
  supports_tools: boolean;
  supports_reasoning: boolean;
  context_window: number;
  discovered: boolean;
  configured: boolean;
  size?: number;
  modified_at?: string;
}

export function getBigPickleConfig(): {
  apiKey: string;
  baseUrl: string;
  model: string;
  configured: boolean;
} {
  const apiKey = (process.env.BIG_PICKLE_API_KEY || "").trim();
  const baseUrl = (
    process.env.BIG_PICKLE_BASE_URL || DEFAULT_BIG_PICKLE_BASE_URL
  )
    .trim()
    .replace(/\/+$/, "");
  const model = (
    process.env.BIG_PICKLE_MODEL || DEFAULT_BIG_PICKLE_MODEL
  ).trim();

  return {
    apiKey,
    baseUrl: baseUrl || DEFAULT_BIG_PICKLE_BASE_URL,
    model: model || DEFAULT_BIG_PICKLE_MODEL,
    configured: apiKey.length > 0 && !apiKey.includes("placeholder"),
  };
}

export function isBigPickleModel(modelName?: string | null): boolean {
  if (!modelName || typeof modelName !== "string") return false;
  const normalized = modelName.trim().toLowerCase();
  const cfg = getBigPickleConfig();
  return (
    BIG_PICKLE_ALIASES.has(normalized) ||
    normalized === cfg.model.toLowerCase()
  );
}

export function resolveBigPickleWireModel(modelName?: string | null): string {
  const cfg = getBigPickleConfig();
  if (!modelName || !modelName.trim()) return cfg.model;
  const trimmed = modelName.trim();
  const lower = trimmed.toLowerCase();
  if (BIG_PICKLE_ALIASES.has(lower)) return cfg.model;
  if (lower.startsWith("opencode/")) return trimmed.slice("opencode/".length);
  return trimmed;
}

export function getOpenRouterConfig(): {
  apiKey: string;
  baseUrl: string;
  configured: boolean;
} {
  const apiKey = (process.env.OPENROUTER_API_KEY || "").trim();
  const baseUrl = (
    process.env.OPENROUTER_BASE_URL || DEFAULT_OPENROUTER_BASE_URL
  )
    .trim()
    .replace(/\/+$/, "");

  return {
    apiKey,
    baseUrl: baseUrl || DEFAULT_OPENROUTER_BASE_URL,
    configured: apiKey.length > 0 && !apiKey.includes("placeholder"),
  };
}

export function isOpenRouterCloudModel(modelName?: string | null): boolean {
  if (!modelName || typeof modelName !== "string") return false;
  const trimmed = modelName.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();

  if (
    lower === "auto" ||
    lower === "gemini/hybrid-mcp" ||
    lower.startsWith("google/") ||
    lower.startsWith("gemini") ||
    lower === "ollama" ||
    lower.startsWith("ollama/") ||
    isBigPickleModel(trimmed) ||
    isOllamaModel(trimmed)
  ) {
    return false;
  }

  if (lower.startsWith("or:") || THIRD_PARTY_BARE_CLOUD_MODELS.has(lower)) {
    return true;
  }

  return (
    lower.startsWith("deepseek/") ||
    lower.startsWith("anthropic/") ||
    lower.startsWith("openai/") ||
    lower.startsWith("x-ai/") ||
    lower.startsWith("qwen/") ||
    lower.startsWith("meta-llama/") ||
    lower.startsWith("mistralai/") ||
    trimmed.includes("/")
  );
}

export function resolveOpenRouterWireModel(modelName?: string | null): string {
  const trimmed = (modelName || "").trim();
  if (!trimmed) return "deepseek/deepseek-chat";
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("or:")) {
    return trimmed.slice(3).trim() || "deepseek/deepseek-chat";
  }
  if (lower === "qwen-max" || lower === "qwen-plus" || lower === "qwen-turbo") {
    return `qwen/${lower}`;
  }
  return trimmed;
}

export function getOllamaConfig(): {
  baseUrl: string;
  defaultModel: string;
  embedModel: string;
  timeoutSeconds: number;
  timeoutMs: number;
  chatModels: string[];
  embeddingModels: string[];
} {
  const explicitBase = (process.env.OLLAMA_BASE_URL || "").trim();
  const wslBridgeHost = (
    process.env.OLLAMA_WSL_HOST ||
    process.env.WSL_HOST_IP ||
    ""
  ).trim();

  const baseUrl = explicitBase
    ? explicitBase.replace(/\/+$/, "")
    : wslBridgeHost
    ? `http://${wslBridgeHost}:11434`
    : DEFAULT_OLLAMA_BASE_URL;

  const defaultModel =
    (process.env.OLLAMA_DEFAULT_MODEL || DEFAULT_OLLAMA_CHAT_MODEL).trim() ||
    DEFAULT_OLLAMA_CHAT_MODEL;
  const embedModel =
    (process.env.OLLAMA_EMBED_MODEL || DEFAULT_OLLAMA_EMBED_MODEL).trim() ||
    DEFAULT_OLLAMA_EMBED_MODEL;

  const parsedTimeout = Number(process.env.OLLAMA_TIMEOUT || "");
  const timeoutSeconds =
    Number.isFinite(parsedTimeout) && parsedTimeout > 0
      ? parsedTimeout
      : DEFAULT_OLLAMA_TIMEOUT_SECONDS;

  const chatModels: string[] = [];
  for (const m of [defaultModel, ...OLLAMA_KNOWN_CHAT_MODELS]) {
    if (m && !chatModels.includes(m) && !isOllamaEmbeddingModel(m)) {
      chatModels.push(m);
    }
  }

  return {
    baseUrl,
    defaultModel,
    embedModel,
    timeoutSeconds,
    timeoutMs: Math.round(timeoutSeconds * 1000),
    chatModels,
    embeddingModels: [embedModel],
  };
}

export function stripOllamaPrefix(modelName?: string | null): string {
  if (!modelName || typeof modelName !== "string") return "";
  const trimmed = modelName.trim();
  if (trimmed.toLowerCase().startsWith("ollama/")) {
    return trimmed.slice("ollama/".length).trim();
  }
  return trimmed;
}

export function isOllamaEmbeddingModel(
  modelName?: string | null,
  details?: Record<string, unknown> | null
): boolean {
  if (!modelName || typeof modelName !== "string") return false;
  const bare = stripOllamaPrefix(modelName).toLowerCase();
  if (!bare) return false;

  const configuredEmbed = (
    process.env.OLLAMA_EMBED_MODEL || DEFAULT_OLLAMA_EMBED_MODEL
  )
    .trim()
    .toLowerCase();
  if (bare === configuredEmbed || bare === stripOllamaPrefix(configuredEmbed)) {
    return true;
  }

  if (OLLAMA_EMBEDDING_ONLY_MODELS.has(bare)) return true;
  if (EMBEDDING_NAME_MARKERS.some((marker) => bare.includes(marker))) {
    return true;
  }

  if (details) {
    const family = String(details.family || "").toLowerCase();
    const families = Array.isArray(details.families)
      ? details.families.map((f) => String(f).toLowerCase())
      : [];
    if (family.includes("bert") || families.some((f) => f.includes("bert"))) {
      return true;
    }
  }

  return false;
}

export function isOllamaModel(
  modelName?: string | null,
  discoveredModels?: string[]
): boolean {
  if (!modelName || typeof modelName !== "string") return false;
  const lower = modelName.trim().toLowerCase();
  if (!lower) return false;
  if (lower === "ollama" || lower.startsWith("ollama/")) return true;

  const cfg = getOllamaConfig();
  const known = new Set<string>([
    cfg.defaultModel.toLowerCase(),
    cfg.embedModel.toLowerCase(),
    ...OLLAMA_KNOWN_CHAT_MODELS.map((m) => m.toLowerCase()),
    ...OLLAMA_EMBEDDING_ONLY_MODELS,
  ]);
  if (discoveredModels) {
    for (const m of discoveredModels) {
      if (m) known.add(stripOllamaPrefix(m).toLowerCase());
    }
  }
  return known.has(lower);
}

export function resolveOllamaWireModel(modelName?: string | null): string {
  const cfg = getOllamaConfig();
  const bare = stripOllamaPrefix(modelName);
  if (!bare || bare.toLowerCase() === "ollama") {
    return cfg.defaultModel;
  }
  return bare;
}

export function buildOllamaModelDescriptor(
  modelName: string,
  opts: {
    discovered?: boolean;
    size?: number;
    modified_at?: string;
    details?: Record<string, unknown> | null;
  } = {}
): LocalOllamaModelDescriptor {
  const cfg = getOllamaConfig();
  const wireModel = stripOllamaPrefix(modelName);
  const embeddingOnly = isOllamaEmbeddingModel(wireModel, opts.details);
  const lower = wireModel.toLowerCase();

  return {
    id: `ollama/${wireModel}`,
    model: wireModel,
    provider: "ollama",
    baseUrl: cfg.baseUrl,
    is_local: true,
    is_ollama: true,
    is_embedding_only: embeddingOnly,
    capability: embeddingOnly ? "embedding" : "chat",
    supports_chat: !embeddingOnly,
    supports_embeddings: embeddingOnly,
    supports_tools: !embeddingOnly,
    supports_reasoning:
      lower.includes("qwen3") ||
      lower.includes("deepseek-r1") ||
      lower.includes("qwq") ||
      lower.includes("glm-5"),
    context_window: embeddingOnly ? 8192 : 32768,
    discovered: Boolean(opts.discovered),
    configured: true,
    ...(opts.size !== undefined ? { size: opts.size } : {}),
    ...(opts.modified_at ? { modified_at: opts.modified_at } : {}),
  };
}

export function getLocalOllamaDefaults(): LocalOllamaModelDescriptor[] {
  const cfg = getOllamaConfig();
  return [
    ...cfg.chatModels.map((m) => buildOllamaModelDescriptor(m, { discovered: false })),
    ...cfg.embeddingModels.map((m) =>
      buildOllamaModelDescriptor(m, { discovered: false })
    ),
  ];
}

export function getRemoteProviders(): RemoteProviderDescriptor[] {
  const bp = getBigPickleConfig();
  const orCfg = getOpenRouterConfig();
  return [
    {
      id: "gemini/hybrid-mcp",
      model: GEMINI_HYBRID_MODEL,
      provider: "google",
      baseUrl: "https://generativelanguage.googleapis.com",
      is_local: false,
      is_ollama: false,
      supports_reasoning: true,
      supports_tools: true,
      context_window: 1000000,
      configured: isGeminiConfigured(),
    },
    {
      id: "opencode/big-pickle",
      model: bp.model,
      provider: "opencode",
      baseUrl: bp.baseUrl,
      is_local: false,
      is_ollama: false,
      supports_reasoning: true,
      supports_tools: true,
      context_window: 200000,
      configured: bp.configured,
    },
    {
      id: "deepseek/deepseek-chat",
      model: "deepseek/deepseek-chat",
      provider: "openrouter",
      baseUrl: orCfg.baseUrl,
      is_local: false,
      is_ollama: false,
      supports_reasoning: true,
      supports_tools: true,
      context_window: 128000,
      configured: orCfg.configured,
    },
  ];
}
