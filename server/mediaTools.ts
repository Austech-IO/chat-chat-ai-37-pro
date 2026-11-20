import crypto from "node:crypto";
import { FunctionDeclaration, Type, type GoogleGenAI } from "@google/genai";
import {
  GEMINI_HYBRID_MODEL,
  createGeminiClient,
  isGeminiConfigured,
} from "./geminiClient";
import { mcpFindMediaFromWorkspace } from "./mcpFileStore";

export type MediaType = "image" | "video";
export type MediaSource = "mcp" | "generated" | "web";

export interface MediaAttachment {
  type: MediaType;
  url: string;
  title: string;
  source: MediaSource;
  thumbnailUrl?: string;
  mimeType?: string;
}

export const GEMINI_IMAGE_MODEL = "gemini-3.1-flash-lite-image";
export const MEDIA_DEFAULT_RETRY_ATTEMPTS = 2;
export const MEDIA_DEFAULT_BASE_DELAY_MS = 200;

export function getMediaFallbackModel(): string | undefined {
  const configured = (process.env.MEDIA_FALLBACK_MODEL || "").trim();
  return configured.length > 0 ? configured : undefined;
}

export type MediaRetryPhase = "retrying" | "fallback" | "recovered" | "degraded";

export interface MediaStatusEvent {
  phase: MediaRetryPhase;
  stage: "router" | "generate_image" | "search_media";
  model: string;
  fallbackModel?: string;
  attempt?: number;
  maxRetries?: number;
  delayMs?: number;
  statusCode?: number;
  preservedTier1Count?: number;
  message: string;
}

export interface GeminiRetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  signal?: AbortSignal;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  onRetry?: (info: {
    attempt: number;
    maxRetries: number;
    delayMs: number;
    statusCode?: number;
    error: unknown;
  }) => void;
}

export function extractGeminiErrorStatus(err: unknown): number | undefined {
  if (!err || typeof err !== "object") {
    const msg = String(err || "");
    if (/\b503\b/i.test(msg) || /UNAVAILABLE|high demand/i.test(msg)) return 503;
    if (/\b429\b/i.test(msg) || /RESOURCE_EXHAUSTED|rate limit/i.test(msg)) return 429;
    return undefined;
  }

  const e = err as Record<string, unknown>;
  if (typeof e.status === "number") return e.status;
  if (typeof e.statusCode === "number") return e.statusCode;
  if (typeof e.code === "number") return e.code;

  if (e.error && typeof e.error === "object") {
    const nested = e.error as Record<string, unknown>;
    if (typeof nested.code === "number") return nested.code;
    if (typeof nested.status === "number") return nested.status;
  }

  const msg = err instanceof Error ? err.message : String(err);
  if (/\b503\b/i.test(msg) || /UNAVAILABLE|high demand/i.test(msg)) return 503;
  if (/\b429\b/i.test(msg) || /RESOURCE_EXHAUSTED|rate limit/i.test(msg)) return 429;
  return undefined;
}

export function isRetryableGeminiMediaError(err: unknown): boolean {
  const status = extractGeminiErrorStatus(err);
  return status === 503 || status === 429;
}

export function isGeminiUnavailable503(err: unknown): boolean {
  const status = extractGeminiErrorStatus(err);
  if (status === 503) return true;
  const msg = err instanceof Error ? err.message : String(err || "");
  return /UNAVAILABLE|high demand/i.test(msg);
}

export async function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  if (signal?.aborted) {
    throw new Error("Aborted");
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function withGeminiRetry<T>(
  fn: () => Promise<T>,
  opts: GeminiRetryOptions = {}
): Promise<T> {
  const maxRetries = Math.max(0, Math.min(opts.maxRetries ?? MEDIA_DEFAULT_RETRY_ATTEMPTS, 4));
  const baseDelayMs = Math.max(0, opts.baseDelayMs ?? MEDIA_DEFAULT_BASE_DELAY_MS);
  const sleepFn = opts.sleep ?? abortableSleep;
  const randomFn = opts.random ?? Math.random;

  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (opts.signal?.aborted) {
      throw lastErr ?? new Error("Aborted");
    }
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt >= maxRetries || !isRetryableGeminiMediaError(err) || opts.signal?.aborted) {
        throw err;
      }
      const expDelay = baseDelayMs * 2 ** attempt;
      const jitter = Math.floor(randomFn() * Math.max(1, Math.round(expDelay * 0.5)));
      const delayMs = expDelay + jitter;
      opts.onRetry?.({
        attempt: attempt + 1,
        maxRetries,
        delayMs,
        statusCode: extractGeminiErrorStatus(err),
        error: err,
      });
      await sleepFn(delayMs, opts.signal);
    }
  }
  throw lastErr;
}

interface GeneratedMediaEntry {
  id: string;
  buffer: Buffer;
  mimeType: string;
  title: string;
  createdAt: number;
}

const MAX_GENERATED_CACHE_ITEMS = 50;
const generatedMediaCache = new Map<string, GeneratedMediaEntry>();

export function storeGeneratedMedia(opts: {
  buffer: Buffer;
  mimeType: string;
  title: string;
}): string {
  if (generatedMediaCache.size >= MAX_GENERATED_CACHE_ITEMS) {
    const oldestKey = generatedMediaCache.keys().next().value;
    if (oldestKey) {
      generatedMediaCache.delete(oldestKey);
    }
  }

  const id = crypto.randomUUID();
  generatedMediaCache.set(id, {
    id,
    buffer: opts.buffer,
    mimeType: opts.mimeType || "image/png",
    title: opts.title || "Generated Image",
    createdAt: Date.now(),
  });
  return id;
}

export function getGeneratedMedia(id: string): GeneratedMediaEntry | null {
  return generatedMediaCache.get(id) || null;
}

export function clearGeneratedMediaCache(): void {
  generatedMediaCache.clear();
}

export function extractYouTubeVideoId(url: string): string | null {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    if (host === "youtu.be") {
      const id = parsed.pathname.split("/").filter(Boolean)[0];
      return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null;
    }
    if (host === "youtube.com" || host === "m.youtube.com" || host === "youtube-nocookie.com") {
      if (parsed.pathname.startsWith("/embed/")) {
        const id = parsed.pathname.split("/")[2];
        return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null;
      }
      if (parsed.pathname.startsWith("/shorts/")) {
        const id = parsed.pathname.split("/")[2];
        return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null;
      }
      const v = parsed.searchParams.get("v");
      return v && /^[A-Za-z0-9_-]{6,20}$/.test(v) ? v : null;
    }
    return null;
  } catch {
    return null;
  }
}

export function toEmbeddableVideoUrl(url: string): string {
  const ytId = extractYouTubeVideoId(url);
  if (ytId) {
    return `https://www.youtube.com/embed/${encodeURIComponent(ytId)}`;
  }
  return url;
}

export function normalizeMediaItem(
  raw: Record<string, unknown>,
  defaultSource: MediaSource = "web"
): MediaAttachment | null {
  const rawType = String(raw.type || "").trim().toLowerCase();
  if (rawType !== "image" && rawType !== "video") {
    return null;
  }

  let url = String(raw.url || "").trim();
  if (!url) return null;

  // Reject unsafe schemes
  const lowerUrl = url.toLowerCase();
  if (
    !url.startsWith("/") &&
    !lowerUrl.startsWith("https://") &&
    !lowerUrl.startsWith("http://") &&
    !lowerUrl.startsWith("data:image/")
  ) {
    return null;
  }

  const rawSource = String(raw.source || defaultSource).trim().toLowerCase();
  const source: MediaSource =
    rawSource === "mcp" || rawSource === "generated" || rawSource === "web"
      ? rawSource
      : defaultSource;

  if (rawType === "video" && source === "web") {
    url = toEmbeddableVideoUrl(url);
  }

  const title = String(raw.title || "").trim() || "Media Attachment";
  const normalized: MediaAttachment = {
    type: rawType,
    url,
    title,
    source,
  };

  const thumb = raw.thumbnailUrl ?? raw.thumbnail_url;
  if (typeof thumb === "string" && thumb.trim()) {
    normalized.thumbnailUrl = thumb.trim();
  }

  const mime = raw.mimeType ?? raw.mime_type;
  if (typeof mime === "string" && mime.trim()) {
    normalized.mimeType = mime.trim();
  }

  return normalized;
}

export function normalizeMediaList(
  items: Array<Record<string, unknown>>,
  defaultSource: MediaSource = "web"
): MediaAttachment[] {
  const seen = new Set<string>();
  const normalized: MediaAttachment[] = [];
  for (const item of items) {
    const clean = normalizeMediaItem(item, defaultSource);
    if (!clean) continue;
    if (seen.has(clean.url)) continue;
    seen.add(clean.url);
    normalized.push(clean);
  }
  return normalized;
}

export const mcpFindMediaDeclaration: FunctionDeclaration = {
  name: "mcp_find_media",
  description:
    "Tier 1 (Highest Priority): Search local MCP workspace directories for matching images (.png,.jpg,.jpeg,.webp,.gif,.svg) or videos (.mp4,.webm,.mov) referenced by the user.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      query: {
        type: Type.STRING,
        description: "Keywords describing the workspace image or video file to locate.",
      },
      media_type: {
        type: Type.STRING,
        description: "Filter by 'all', 'image', or 'video'.",
      },
    },
    required: ["query"],
  },
};

export const generateImageDeclaration: FunctionDeclaration = {
  name: "generate_image",
  description:
    "Tier 2: Generate a brand-new image, diagram, UI concept, or illustration when the user explicitly asks to create, design, draw, diagram, or visualize something new.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      prompt: {
        type: Type.STRING,
        description: "Detailed visual generation prompt.",
      },
      title: {
        type: Type.STRING,
        description: "Short descriptive caption for the generated image.",
      },
      aspectRatio: {
        type: Type.STRING,
        description: "Optional aspect ratio: '1:1', '16:9', '4:3', '3:4', or '9:16'.",
      },
    },
    required: ["prompt"],
  },
};

export const searchMediaDeclaration: FunctionDeclaration = {
  name: "search_media",
  description:
    "Tier 3: Search the web for real-world photos, reference images, or video tutorials/clips when local files do not exist and AI generation is not requested.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      query: {
        type: Type.STRING,
        description: "Search query for real-world photos or video clips/tutorials.",
      },
      media_type: {
        type: Type.STRING,
        description: "Requested type: 'all', 'image', or 'video'.",
      },
    },
    required: ["query"],
  },
};

export const MEDIA_TOOL_DECLARATIONS: FunctionDeclaration[] = [
  mcpFindMediaDeclaration,
  generateImageDeclaration,
  searchMediaDeclaration,
];

export async function executeGenerateImageTool(opts: {
  prompt: string;
  title?: string;
  aspectRatio?: string;
  aiClient?: GoogleGenAI;
  retryOptions?: GeminiRetryOptions;
  onStatus?: (event: MediaStatusEvent) => void;
}): Promise<MediaAttachment[]> {
  const ai = opts.aiClient || createGeminiClient();
  const allowedRatios = new Set(["1:1", "3:4", "4:3", "9:16", "16:9"]);
  const aspectRatio =
    opts.aspectRatio && allowedRatios.has(opts.aspectRatio) ? opts.aspectRatio : "1:1";

  let hadRetry = false;
  const response = await withGeminiRetry(
    () =>
      ai.models.generateContent({
        model: GEMINI_IMAGE_MODEL,
        contents: {
          parts: [{ text: opts.prompt }],
        },
        config: {
          imageConfig: {
            aspectRatio,
          },
        },
      }),
    {
      ...opts.retryOptions,
      onRetry: (info) => {
        hadRetry = true;
        opts.retryOptions?.onRetry?.(info);
        opts.onStatus?.({
          phase: "retrying",
          stage: "generate_image",
          model: GEMINI_IMAGE_MODEL,
          attempt: info.attempt,
          maxRetries: info.maxRetries,
          delayMs: info.delayMs,
          statusCode: info.statusCode,
          message:
            info.statusCode === 503
              ? `Image generation received 503 (high demand) — retrying (${info.attempt}/${info.maxRetries})…`
              : `Image generation throttled (${info.statusCode ?? "transient"}) — retrying (${info.attempt}/${info.maxRetries})…`,
        });
      },
    }
  );

  if (hadRetry) {
    opts.onStatus?.({
      phase: "recovered",
      stage: "generate_image",
      model: GEMINI_IMAGE_MODEL,
      statusCode: 503,
      message: `Image generation succeeded on retry with ${GEMINI_IMAGE_MODEL}.`,
    });
  }

  const generated: MediaAttachment[] = [];
  const parts = response.candidates?.[0]?.content?.parts ?? [];
  for (const part of parts) {
    if (part.inlineData?.data) {
      const mimeType = part.inlineData.mimeType || "image/png";
      const buffer = Buffer.from(part.inlineData.data, "base64");
      const title = opts.title?.trim() || opts.prompt.slice(0, 72);
      const id = storeGeneratedMedia({ buffer, mimeType, title });
      generated.push({
        type: "image",
        url: `/api/media/generated/${id}`,
        title,
        source: "generated",
        mimeType,
      });
    }
  }

  return normalizeMediaList(
    generated as unknown as Array<Record<string, unknown>>,
    "generated"
  );
}

export async function executeSearchMediaTool(opts: {
  query: string;
  mediaType?: string;
  aiClient?: GoogleGenAI;
  fallbackModel?: string;
  retryOptions?: GeminiRetryOptions;
  onStatus?: (event: MediaStatusEvent) => void;
}): Promise<MediaAttachment[]> {
  const ai = opts.aiClient || createGeminiClient();
  const requestedType = (opts.mediaType || "all").toLowerCase();

  const prompt = `Find up to 3 authoritative, directly embeddable web media URLs for: "${opts.query}".
Requested media type: ${requestedType}.
Return a JSON array of objects with fields: type ("image" or "video"), url (direct HTTPS image URL ending in .jpg/.png/.webp or YouTube watch/embed URL or direct .mp4 URL), title (concise caption).
Only include real URLs verified in search results. Do not invent URLs.`;

  let hadRetry = false;
  const runSearch = (model: string) =>
    withGeminiRetry(
      () =>
        ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            tools: [{ googleSearch: {} }],
          },
        }),
      {
        ...opts.retryOptions,
        onRetry: (info) => {
          hadRetry = true;
          opts.retryOptions?.onRetry?.(info);
          opts.onStatus?.({
            phase: "retrying",
            stage: "search_media",
            model,
            attempt: info.attempt,
            maxRetries: info.maxRetries,
            delayMs: info.delayMs,
            statusCode: info.statusCode,
            message:
              info.statusCode === 503
                ? `Media web search received 503 (high demand) — retrying (${info.attempt}/${info.maxRetries})…`
                : `Media web search throttled (${info.statusCode ?? "transient"}) — retrying (${info.attempt}/${info.maxRetries})…`,
          });
        },
      }
    );

  let response;
  let usedFallbackModel: string | undefined;
  try {
    response = await runSearch(GEMINI_HYBRID_MODEL);
  } catch (err) {
    const fallbackModel = (opts.fallbackModel ?? getMediaFallbackModel())?.trim();
    if (
      fallbackModel &&
      fallbackModel !== GEMINI_HYBRID_MODEL &&
      isGeminiUnavailable503(err) &&
      !opts.retryOptions?.signal?.aborted
    ) {
      usedFallbackModel = fallbackModel;
      opts.onStatus?.({
        phase: "fallback",
        stage: "search_media",
        model: GEMINI_HYBRID_MODEL,
        fallbackModel,
        statusCode: 503,
        message: `Primary media search (${GEMINI_HYBRID_MODEL}) returned 503 — falling back to ${fallbackModel}…`,
      });
      response = await runSearch(fallbackModel);
    } else {
      throw err;
    }
  }

  if (hadRetry || usedFallbackModel) {
    opts.onStatus?.({
      phase: "recovered",
      stage: "search_media",
      model: usedFallbackModel || GEMINI_HYBRID_MODEL,
      fallbackModel: usedFallbackModel,
      statusCode: 503,
      message: usedFallbackModel
        ? `Media search recovered using fallback model ${usedFallbackModel}.`
        : `Media search succeeded on retry.`,
    });
  }

  const collected: Array<Record<string, unknown>> = [];

  // 1. Parse structured JSON URLs returned in text if valid
  const rawText = (response.text || "").trim();
  const jsonMatch = rawText.match(/\[[\s\S]*\]/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]) as Array<Record<string, unknown>>;
      if (Array.isArray(parsed)) {
        for (const row of parsed) {
          collected.push({ ...row, source: "web" });
        }
      }
    } catch {
      // Ignore malformed JSON snippet; inspect grounding chunks below
    }
  }

  // 2. Extract URLs from groundingChunks
  const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  for (const chunk of chunks) {
    const uri = chunk.web?.uri;
    const title = chunk.web?.title || opts.query;
    if (!uri) continue;

    const ytId = extractYouTubeVideoId(uri);
    if (ytId && (requestedType === "all" || requestedType === "video")) {
      collected.push({
        type: "video",
        url: `https://www.youtube.com/embed/${ytId}`,
        title,
        source: "web",
        thumbnailUrl: `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
      });
      continue;
    }

    if (/\.(png|jpe?g|webp|gif|svg)(\?.*)?$/i.test(uri) && (requestedType === "all" || requestedType === "image")) {
      collected.push({
        type: "image",
        url: uri,
        title,
        source: "web",
      });
      continue;
    }

    if (/\.(mp4|webm|mov)(\?.*)?$/i.test(uri) && (requestedType === "all" || requestedType === "video")) {
      collected.push({
        type: "video",
        url: uri,
        title,
        source: "web",
      });
    }
  }

  return normalizeMediaList(collected, "web").slice(0, 4);
}

export async function dispatchMediaToolCall(opts: {
  name: string;
  args: Record<string, unknown>;
  workspaceId: string;
  aiClient?: GoogleGenAI;
  fallbackModel?: string;
  retryOptions?: GeminiRetryOptions;
  onStatus?: (event: MediaStatusEvent) => void;
}): Promise<MediaAttachment[]> {
  const { name, args, workspaceId, aiClient, fallbackModel, retryOptions, onStatus } = opts;

  if (name === "mcp_find_media") {
    const found = mcpFindMediaFromWorkspace({
      query: typeof args.query === "string" ? args.query : "",
      mediaType:
        args.media_type === "image" || args.media_type === "video"
          ? args.media_type
          : "all",
      workspaceId,
    });
    return normalizeMediaList(
      found as unknown as Array<Record<string, unknown>>,
      "mcp"
    );
  }

  if (name === "generate_image") {
    const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
    if (!prompt) return [];
    return executeGenerateImageTool({
      prompt,
      title: typeof args.title === "string" ? args.title : undefined,
      aspectRatio: typeof args.aspectRatio === "string" ? args.aspectRatio : undefined,
      aiClient,
      retryOptions,
      onStatus,
    });
  }

  if (name === "search_media") {
    const query = typeof args.query === "string" ? args.query.trim() : "";
    if (!query) return [];
    return executeSearchMediaTool({
      query,
      mediaType: typeof args.media_type === "string" ? args.media_type : "all",
      aiClient,
      fallbackModel,
      retryOptions,
      onStatus,
    });
  }

  return [];
}

/**
 * Resolves tiered media tool calls asynchronously using Gemini Function Calling
 * following strict Tier 1 (MCP) -> Tier 2 (AI Generated) -> Tier 3 (Web) priority.
 */
export async function resolveTieredMediaForQuery(opts: {
  query: string;
  workspaceId?: string;
  signal?: AbortSignal;
  aiClient?: GoogleGenAI;
  fallbackModel?: string;
  retryOptions?: GeminiRetryOptions;
  onStatus?: (event: MediaStatusEvent) => void;
}): Promise<MediaAttachment[]> {
  if (opts.signal?.aborted) return [];
  if (!opts.aiClient && !isGeminiConfigured()) return [];

  const workspaceId = opts.workspaceId || "default";
  const ai = opts.aiClient || createGeminiClient();
  const retryOptions: GeminiRetryOptions = {
    ...opts.retryOptions,
    signal: opts.retryOptions?.signal ?? opts.signal,
  };
  const fallbackModel = (opts.fallbackModel ?? getMediaFallbackModel())?.trim();

  const availableLocalMedia = mcpFindMediaFromWorkspace({
    query: "",
    limit: 12,
    workspaceId,
  });

  const findMatchingTier1Media = (): MediaAttachment[] => {
    const trimmed = opts.query.trim();
    if (!trimmed) return [];
    const matched = mcpFindMediaFromWorkspace({
      query: trimmed,
      limit: 6,
      workspaceId,
    });
    return normalizeMediaList(
      matched as unknown as Array<Record<string, unknown>>,
      "mcp"
    );
  };

  const localHint =
    availableLocalMedia.length > 0
      ? `Local MCP media files available in workspace: ${availableLocalMedia
          .map((m) => m.relativePath)
          .join(", ")}.`
      : "No local MCP image or video files are currently indexed in the workspace.";

  const routerPrompt = `Analyze whether the user query calls for attaching visual media (images or videos).
Follow this strict priority order:
1. Tier 1 — mcp_find_media: Call this first when looking for screenshots, local assets, diagrams, videos, or media that may exist in the workspace. (${localHint})
2. Tier 2 — generate_image: Call this ONLY when the user asks to create, design, draw, diagram, illustrate, or visualize something new.
3. Tier 3 — search_media: Call this when the user asks for real-world photographs, external references, or video clips/tutorials.

If this is a purely textual, code-only, or conversational request that does not benefit from attaching images or videos, do NOT call any media tool and simply respond "NONE".

User query: ${opts.query}`;

  let routerHadRetry = false;
  const invokeRouterWithModel = (model: string) =>
    withGeminiRetry(
      () =>
        ai.models.generateContent({
          model,
          contents: routerPrompt,
          config: {
            tools: [{ functionDeclarations: MEDIA_TOOL_DECLARATIONS }],
          },
        }),
      {
        ...retryOptions,
        onRetry: (info) => {
          routerHadRetry = true;
          retryOptions.onRetry?.(info);
          opts.onStatus?.({
            phase: "retrying",
            stage: "router",
            model,
            attempt: info.attempt,
            maxRetries: info.maxRetries,
            delayMs: info.delayMs,
            statusCode: info.statusCode,
            message:
              info.statusCode === 503
                ? `Media model (${model}) returned 503 — retrying (${info.attempt}/${info.maxRetries})…`
                : `Media model (${model}) rate-limited (${info.statusCode ?? "transient"}) — retrying (${info.attempt}/${info.maxRetries})…`,
          });
        },
      }
    );

  try {
    let response;
    let usedFallbackModel: string | undefined;
    try {
      response = await invokeRouterWithModel(GEMINI_HYBRID_MODEL);
    } catch (primaryErr) {
      if (
        fallbackModel &&
        fallbackModel !== GEMINI_HYBRID_MODEL &&
        isGeminiUnavailable503(primaryErr) &&
        !opts.signal?.aborted
      ) {
        console.warn(
          `[mediaTools] Primary media model '${GEMINI_HYBRID_MODEL}' unavailable (503); falling back to '${fallbackModel}'.`
        );
        usedFallbackModel = fallbackModel;
        opts.onStatus?.({
          phase: "fallback",
          stage: "router",
          model: GEMINI_HYBRID_MODEL,
          fallbackModel,
          statusCode: 503,
          message: `Primary media model (${GEMINI_HYBRID_MODEL}) remained 503 — falling back to ${fallbackModel}…`,
        });
        response = await invokeRouterWithModel(fallbackModel);
      } else {
        throw primaryErr;
      }
    }

    if (routerHadRetry || usedFallbackModel) {
      opts.onStatus?.({
        phase: "recovered",
        stage: "router",
        model: usedFallbackModel || GEMINI_HYBRID_MODEL,
        fallbackModel: usedFallbackModel,
        statusCode: 503,
        message: usedFallbackModel
          ? `Media routing recovered via fallback model ${usedFallbackModel}.`
          : `Media routing recovered on retry.`,
      });
    }

    if (opts.signal?.aborted) return [];

    const functionCalls = response.functionCalls ?? [];
    if (functionCalls.length === 0) {
      return [];
    }

    const collected: MediaAttachment[] = [];
    let toolErrored = false;
    let lastToolErr: unknown;

    for (const fc of functionCalls) {
      if (opts.signal?.aborted) break;
      const name = fc.name || "";
      const args = (fc.args || {}) as Record<string, unknown>;
      try {
        const resultItems = await dispatchMediaToolCall({
          name,
          args,
          workspaceId,
          aiClient: ai,
          fallbackModel,
          retryOptions,
          onStatus: opts.onStatus,
        });
        collected.push(...resultItems);
      } catch (toolErr) {
        toolErrored = true;
        lastToolErr = toolErr;
        console.warn(`[mediaTools] Tool '${name}' failed cleanly:`, toolErr);
      }
    }

    if (collected.length === 0 && toolErrored && !opts.signal?.aborted) {
      collected.push(...findMatchingTier1Media());
    }

    const normalized = normalizeMediaList(
      collected as unknown as Array<Record<string, unknown>>
    );

    if (toolErrored && !opts.signal?.aborted) {
      const statusCode = extractGeminiErrorStatus(lastToolErr);
      opts.onStatus?.({
        phase: "degraded",
        stage: "generate_image",
        model: GEMINI_IMAGE_MODEL,
        statusCode,
        preservedTier1Count: normalized.length,
        message:
          normalized.length > 0
            ? `Media generation hit ${statusCode ?? "an error"}; preserved ${normalized.length} local MCP media item(s).`
            : `Media generation unavailable (${statusCode ?? "error"}); text response completed normally.`,
      });
    }

    return normalized;
  } catch (err) {
    console.warn("[mediaTools] Tiered media routing skipped after non-fatal error:", err);
    if (opts.signal?.aborted) return [];
    const preserved = findMatchingTier1Media();
    const statusCode = extractGeminiErrorStatus(err);
    opts.onStatus?.({
      phase: "degraded",
      stage: "router",
      model: GEMINI_HYBRID_MODEL,
      fallbackModel,
      statusCode,
      preservedTier1Count: preserved.length,
      message:
        preserved.length > 0
          ? `Media routing unavailable (${statusCode ?? "error"}); preserved ${preserved.length} local MCP media item(s).`
          : `Media attachments skipped (${statusCode ?? "unavailable"}); text response unaffected.`,
    });
    return preserved;
  }
}
