export interface ModelOption {
  id: string;
  label: string;
  provider: string;
  desc: string;
  isLocal: boolean;
  discovered?: boolean;
  supportsReasoning?: boolean;
}

export interface RemoteProviderApiEntry {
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

export interface LocalOllamaApiEntry {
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
  details?: Record<string, unknown>;
}

export interface OllamaDiagnosticsResult {
  online: boolean;
  provider: "ollama";
  baseUrl: string;
  defaultModel: string;
  embedModel: string;
  timeoutSeconds: number;
  models: LocalOllamaApiEntry[];
  embeddingModels: LocalOllamaApiEntry[];
  allModels: LocalOllamaApiEntry[];
  fallbackToDefaults: boolean;
  error: string | null;
  latencyMs?: number;
  checkedAt?: string;
}

export interface ProvidersApiResponse {
  remoteProviders: RemoteProviderApiEntry[];
  localProviders?: LocalOllamaApiEntry[];
  ollama?: OllamaDiagnosticsResult;
  localOllamaSeparated: boolean;
}

export const CLOUD_AND_HYBRID_MODELS: ModelOption[] = [
  {
    id: "Auto",
    label: "✦ Auto",
    provider: "Hybrid",
    desc: "Auto-routes MCP Working Sparks + Gemini or cloud models",
    isLocal: false,
  },
  {
    id: "gemini/hybrid-mcp",
    label: "Gemini 4 Hydrogen (MCP Hybrid)",
    provider: "Gemini + MCP",
    desc: "MCP LocalFileServer working sparks + server-side Gemini",
    isLocal: false,
    supportsReasoning: true,
  },
  {
    id: "opencode/big-pickle",
    label: "Big Pickle (OpenCode)",
    provider: "opencode",
    desc: "Remote 200K reasoning model (OpenAI-compatible API)",
    isLocal: false,
    supportsReasoning: true,
  },
  {
    id: "openai/gpt-5",
    label: "GPT-5",
    provider: "OpenAI",
    desc: "Complex reasoning & code synthesis",
    isLocal: false,
  },
  {
    id: "anthropic/claude-sonnet",
    label: "Claude 3.5 Sonnet",
    provider: "OpenRouter",
    desc: "Nuanced writing, reasoning & architecture",
    isLocal: false,
  },
  {
    id: "google/gemini-3-flash-preview",
    label: "Gemini 3 Flash",
    provider: "Google",
    desc: "Low-latency multimodal reasoning",
    isLocal: false,
  },
  {
    id: "deepseek/deepseek-chat",
    label: "DeepSeek V3",
    provider: "OpenRouter",
    desc: "Cost-efficient reasoning & math",
    isLocal: false,
  },
  {
    id: "qwen-max",
    label: "Qwen Max",
    provider: "Alibaba",
    desc: "State of the art reasoning & logic",
    isLocal: false,
  },
  {
    id: "google/gemini-2.5-pro",
    label: "Gemini 2.5 Pro",
    provider: "Google",
    desc: "Deep multi-step reasoning",
    isLocal: false,
  },
  {
    id: "qwen-plus",
    label: "Qwen Plus",
    provider: "Alibaba",
    desc: "Balanced reasoning & tool calling",
    isLocal: false,
  },
];

export const DEFAULT_LOCAL_OLLAMA_MODELS: ModelOption[] = [
  {
    id: "ollama/qwen3.5:4b",
    label: "qwen3.5:4b",
    provider: "Local (Ollama)",
    desc: "Local Ollama chat model · Zero cloud credits",
    isLocal: true,
    discovered: false,
    supportsReasoning: true,
  },
  {
    id: "ollama/gemma3:4b",
    label: "gemma3:4b",
    provider: "Local (Ollama)",
    desc: "Local Ollama chat model · Zero cloud credits",
    isLocal: true,
    discovered: false,
  },
  {
    id: "ollama/qwen2.5-coder:7b",
    label: "qwen2.5-coder:7b",
    provider: "Local (Ollama)",
    desc: "Local Ollama coding model · Zero cloud credits",
    isLocal: true,
    discovered: false,
  },
  {
    id: "ollama/llama3.2:3b",
    label: "llama3.2:3b",
    provider: "Local (Ollama)",
    desc: "Local Ollama fast chat model · Zero cloud credits",
    isLocal: true,
    discovered: false,
  },
  {
    id: "ollama/glm-5.3-flash:cloud",
    label: "glm-5.3-flash:cloud",
    provider: "Local (Ollama)",
    desc: "Ollama-bridged model · Configured local catalog",
    isLocal: true,
    discovered: false,
    supportsReasoning: true,
  },
];

const EMBEDDING_ONLY_MARKERS = [
  "nomic-embed",
  "mxbai-embed",
  "all-minilm",
  "snowflake-arctic-embed",
  "embeddinggemma",
  "bge-m3",
  "bge-large",
  "bge-small",
];

export function isEmbeddingOnlyName(name: string): boolean {
  const lower = name.toLowerCase();
  return EMBEDDING_ONLY_MARKERS.some((marker) => lower.includes(marker));
}

export function mapOllamaEntriesToModelOptions(
  entries: LocalOllamaApiEntry[]
): ModelOption[] {
  return entries
    .filter((entry) => !entry.is_embedding_only && !isEmbeddingOnlyName(entry.model))
    .map((entry) => ({
      id: entry.id || `ollama/${entry.model}`,
      label: entry.model,
      provider: "Local (Ollama)",
      desc: entry.discovered
        ? "Discovered via local Ollama daemon (/api/tags)"
        : "Configured local Ollama model · Zero cloud credits",
      isLocal: true,
      discovered: entry.discovered,
      supportsReasoning: entry.supports_reasoning,
    }));
}

export function isOllamaSelection(modelId: string): boolean {
  if (!modelId) return false;
  if (modelId.toLowerCase().startsWith("ollama/")) return true;
  return DEFAULT_LOCAL_OLLAMA_MODELS.some(
    (m) => m.label.toLowerCase() === modelId.toLowerCase()
  );
}

export async function fetchProvidersCatalog(
  refresh: boolean = false
): Promise<{
  localModels: ModelOption[];
  ollamaOnline: boolean;
  ollamaError: string | null;
}> {
  try {
    const resp = await fetch(`/api/providers${refresh ? "?refresh=1" : ""}`);
    if (!resp.ok) {
      return {
        localModels: DEFAULT_LOCAL_OLLAMA_MODELS,
        ollamaOnline: false,
        ollamaError: `Provider discovery returned HTTP ${resp.status}`,
      };
    }
    const data = (await resp.json()) as ProvidersApiResponse;
    const rawLocal = data.localProviders ?? data.ollama?.models ?? [];
    const mapped = mapOllamaEntriesToModelOptions(rawLocal);
    return {
      localModels: mapped.length > 0 ? mapped : DEFAULT_LOCAL_OLLAMA_MODELS,
      ollamaOnline: Boolean(data.ollama?.online),
      ollamaError: data.ollama?.error ?? null,
    };
  } catch {
    return {
      localModels: DEFAULT_LOCAL_OLLAMA_MODELS,
      ollamaOnline: false,
      ollamaError: "Unable to query /api/providers; showing configured local Ollama defaults.",
    };
  }
}

export async function fetchOllamaDiagnostics(
  forceRefresh: boolean = true
): Promise<OllamaDiagnosticsResult> {
  const startedAt = Date.now();
  try {
    const resp = await fetch(`/api/ollama/tags${forceRefresh ? "?refresh=1" : ""}`);
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const data = (await resp.json()) as OllamaDiagnosticsResult;
    const allModels =
      data.allModels && data.allModels.length > 0
        ? data.allModels
        : [...(data.models || []), ...(data.embeddingModels || [])];

    return {
      ...data,
      allModels,
      latencyMs: data.latencyMs ?? Math.max(1, Date.now() - startedAt),
      checkedAt: data.checkedAt ?? new Date().toISOString(),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Network error";
    return {
      online: false,
      provider: "ollama",
      baseUrl: "http://localhost:11434",
      defaultModel: "qwen3.5:4b",
      embedModel: "nomic-embed-text:latest",
      timeoutSeconds: 120,
      models: [],
      embeddingModels: [],
      allModels: [],
      fallbackToDefaults: true,
      error: `Failed to reach /api/ollama/tags diagnostics endpoint (${msg}).`,
      latencyMs: Math.max(1, Date.now() - startedAt),
      checkedAt: new Date().toISOString(),
    };
  }
}
