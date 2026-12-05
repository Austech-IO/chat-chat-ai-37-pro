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

export type ImageAspectRatio = "1:1" | "16:9" | "9:16" | "4:3" | "3:4";

export const SUPPORTED_IMAGE_ASPECT_RATIOS: readonly ImageAspectRatio[] = [
  "1:1",
  "16:9",
  "9:16",
  "4:3",
  "3:4",
] as const;

export interface MediaAttachment {
  type: MediaType;
  url: string;
  title: string;
  source: MediaSource;
  thumbnailUrl?: string;
  mimeType?: string;
  prompt?: string;
  revisedPrompt?: string;
  aspectRatio?: ImageAspectRatio;
}

export const GEMINI_IMAGE_MODEL = "gemini-3.1-flash-lite-image";
export const MEDIA_DEFAULT_RETRY_ATTEMPTS = 2;
export const MEDIA_DEFAULT_BASE_DELAY_MS = 200;

export function getMediaFallbackModel(): string | undefined {
  const configured = (process.env.MEDIA_FALLBACK_MODEL || "").trim();
  return configured.length > 0 ? configured : undefined;
}

export type MediaRetryPhase =
  | "generating"
  | "retrying"
  | "fallback"
  | "recovered"
  | "degraded";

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

export function isDailyQuotaExhaustedError(err: unknown): boolean {
  const msg =
    err instanceof Error
      ? err.message
      : typeof err === "string"
      ? err
      : JSON.stringify(err || "");
  if (!msg) return false;
  if (
    /GenerateRequestsPerDay|PerDayPerProject|free_tier_requests|limit exceeded on Free Tier|per day limit/i.test(
      msg
    )
  ) {
    return true;
  }
  const delayMatch = /"retryDelay"\s*:\s*"(\d+)s"/i.exec(msg);
  if (delayMatch && Number(delayMatch[1]) >= 60) {
    return true;
  }
  return false;
}

export function isRetryableGeminiMediaError(err: unknown): boolean {
  if (isDailyQuotaExhaustedError(err)) {
    return false;
  }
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

const DAILY_QUOTA_COOLDOWN_MS = 5 * 60 * 1000;
const dailyQuotaCooldownUntil = new Map<string, number>();

export function clearMediaQuotaCooldown(): void {
  dailyQuotaCooldownUntil.clear();
}

export function clearGeneratedMediaCache(): void {
  generatedMediaCache.clear();
  dailyQuotaCooldownUntil.clear();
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

  if (typeof raw.prompt === "string" && raw.prompt.trim()) {
    normalized.prompt = raw.prompt.trim();
  }

  const revised = raw.revisedPrompt ?? raw.revised_prompt;
  if (typeof revised === "string" && revised.trim()) {
    normalized.revisedPrompt = revised.trim();
  }

  const ratio = raw.aspectRatio ?? raw.aspect_ratio;
  if (typeof ratio === "string" && isValidImageAspectRatio(ratio.trim())) {
    normalized.aspectRatio = ratio.trim() as ImageAspectRatio;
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

export function isValidImageAspectRatio(value: string): value is ImageAspectRatio {
  return (SUPPORTED_IMAGE_ASPECT_RATIOS as readonly string[]).includes(value);
}

export function normalizeImageAspectRatio(raw?: unknown): ImageAspectRatio {
  if (typeof raw !== "string") return "1:1";
  const trimmed = raw.trim();
  if (isValidImageAspectRatio(trimmed)) return trimmed;

  // Map OpenAI/DALL-E style size strings if emitted by text-only models
  if (trimmed === "1792x1024" || trimmed === "1344x768") return "16:9";
  if (trimmed === "1024x1792" || trimmed === "768x1344") return "9:16";
  if (trimmed === "1152x896") return "4:3";
  if (trimmed === "896x1152") return "3:4";
  return "1:1";
}

export interface DetectedImageIntent {
  isImageIntent: boolean;
  prompt: string;
  aspectRatio?: ImageAspectRatio;
}

const IMAGE_VERB_REGEX =
  /\b(?:generate|create|draw|paint|sketch|render|design|illustrate|make|produce|visualize)\b/i;
const IMAGE_NOUN_REGEX =
  /\b(?:image|images|picture|pictures|pic|pics|photo|photograph|illustration|drawing|painting|artwork|art|logo|icon|wallpaper|banner|avatar|portrait|poster|sticker|thumbnail|concept art|diagram)\b/i;
const CODE_EXCLUSION_REGEX =
  /\b(?:unit test|tests|component|function|class|api|endpoint|sql|schema|migration|script|json|yaml|markdown table|mermaid|ascii)\b/i;

export function detectImageGenerationIntent(query: string): DetectedImageIntent {
  const trimmed = query.trim();
  if (!trimmed) {
    return { isImageIntent: false, prompt: "" };
  }

  const lower = trimmed.toLowerCase();
  const explicitPhrase =
    /\b(?:generate|create|draw|paint|sketch|render|design|illustrate|make)\s+(?:me\s+)?(?:an?\s+|the\s+)?(?:[a-z0-9-]+\s+){0,3}(?:image|picture|photo|photograph|illustration|drawing|painting|artwork|logo|icon|wallpaper|banner|avatar|portrait|poster|sticker|thumbnail|concept art)\b/i.test(
      trimmed
    ) || /^(?:draw|paint|sketch)\s+(?:me\s+)?(?:an?|the)\s+/i.test(trimmed);

  const hasVerbAndNoun = IMAGE_VERB_REGEX.test(trimmed) && IMAGE_NOUN_REGEX.test(trimmed);
  const looksLikeCodeOnly = CODE_EXCLUSION_REGEX.test(lower) && !explicitPhrase;

  if ((!explicitPhrase && !hasVerbAndNoun) || looksLikeCodeOnly) {
    return { isImageIntent: false, prompt: "" };
  }

  let aspectRatio: ImageAspectRatio | undefined;
  const ratioMatch = /\b(1:1|16:9|9:16|4:3|3:4)\b/.exec(trimmed);
  if (ratioMatch && isValidImageAspectRatio(ratioMatch[1])) {
    aspectRatio = ratioMatch[1];
  } else if (/\b(?:widescreen|landscape|wide shot|cinematic|banner)\b/i.test(lower)) {
    aspectRatio = "16:9";
  } else if (/\b(?:portrait|vertical|mobile wallpaper|story)\b/i.test(lower)) {
    aspectRatio = "9:16";
  } else if (/\b(?:square|avatar|icon|logo)\b/i.test(lower)) {
    aspectRatio = "1:1";
  }

  return {
    isImageIntent: true,
    prompt: trimmed,
    aspectRatio,
  };
}

const MEDIA_ROUTING_HINT_REGEX =
  /\b(?:image|images|picture|pictures|pic|pics|photo|photos|photograph|photographs|illustration|drawing|painting|artwork|logo|icon|wallpaper|banner|avatar|portrait|poster|sticker|thumbnail|diagram|flowchart|wireframe|mockup|screenshot|screenshots|video|videos|clip|clips|youtube|youtu\.be|mp4|webm|mov|png|jpg|jpeg|webp|gif|svg|attach\s+media|show\s+me\s+(?:a|an|the)|visualize|illustrate|draw|sketch|paint|render)\b/i;

/**
 * Returns true only when the user query plausibly needs visual media attachment
 * or matches existing local MCP media files, avoiding unnecessary Gemini media-router
 * API calls on plain text, coding, or web-search turns.
 */
export function shouldAttemptMediaRouting(
  query: string,
  workspaceId = "default"
): boolean {
  const trimmed = query.trim();
  if (!trimmed) return false;

  if (detectImageGenerationIntent(trimmed).isImageIntent) {
    return true;
  }

  if (MEDIA_ROUTING_HINT_REGEX.test(trimmed)) {
    return true;
  }

  const localMatches = mcpFindMediaFromWorkspace({
    query: trimmed,
    limit: 1,
    workspaceId,
  });
  return localMatches.length > 0;
}

export interface InterceptedImageToolCall {
  name: string;
  prompt: string;
  aspect_ratio?: ImageAspectRatio;
  title?: string;
}

const IMAGE_TOOL_NAMES = new Set([
  "generate_image",
  "generateimage",
  "dalle.text2im",
  "dalle_text2im",
  "text2im",
  "image_gen",
  "create_image",
  "functions.generate_image",
  "functions.dalle.text2im",
]);

function extractImageToolCallFromObject(obj: unknown): InterceptedImageToolCall | null {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const record = obj as Record<string, unknown>;

  const rawName = String(
    record.name ||
      record.tool ||
      record.tool_name ||
      record.recipient_name ||
      (record.function && typeof record.function === "object"
        ? (record.function as Record<string, unknown>).name || ""
        : "") ||
      ""
  )
    .trim()
    .toLowerCase();

  let argsObj: Record<string, unknown> = record;
  const candidateArgs =
    record.arguments ??
    record.parameters ??
    record.args ??
    record.input ??
    (record.function && typeof record.function === "object"
      ? (record.function as Record<string, unknown>).arguments
      : undefined);

  if (typeof candidateArgs === "string") {
    try {
      const parsed = JSON.parse(candidateArgs) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        argsObj = parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  } else if (candidateArgs && typeof candidateArgs === "object" && !Array.isArray(candidateArgs)) {
    argsObj = candidateArgs as Record<string, unknown>;
  }

  const promptCandidate = String(
    argsObj.prompt || argsObj.description || argsObj.image_prompt || argsObj.query || ""
  ).trim();

  const looksLikeNamedImageTool = rawName ? IMAGE_TOOL_NAMES.has(rawName) : false;
  const looksLikeDirectImagePayload =
    !rawName &&
    typeof argsObj.prompt === "string" &&
    promptCandidate.length > 0 &&
    ("aspect_ratio" in argsObj ||
      "aspectRatio" in argsObj ||
      "size" in argsObj ||
      "n" in argsObj ||
      "style" in argsObj ||
      Object.keys(argsObj).length <= 3);

  if (!looksLikeNamedImageTool && !looksLikeDirectImagePayload) {
    return null;
  }

  if (!promptCandidate) {
    return null;
  }

  const rawRatio = argsObj.aspect_ratio ?? argsObj.aspectRatio ?? argsObj.size;
  const aspect_ratio = rawRatio ? normalizeImageAspectRatio(rawRatio) : undefined;
  const title =
    typeof argsObj.title === "string" && argsObj.title.trim()
      ? argsObj.title.trim()
      : undefined;

  return {
    name: rawName || "generate_image",
    prompt: promptCandidate,
    aspect_ratio,
    title,
  };
}

function findBalancedJsonObjects(input: string): Array<{ start: number; end: number; raw: string }> {
  const spans: Array<{ start: number; end: number; raw: string }> = [];
  let i = 0;
  while (i < input.length) {
    if (input[i] !== "{") {
      i++;
      continue;
    }
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let j = i; j < input.length; j++) {
      const ch = input[j];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === "{") {
        depth++;
      } else if (ch === "}") {
        depth--;
        if (depth === 0) {
          end = j + 1;
          break;
        }
      }
    }
    if (end !== -1) {
      spans.push({ start: i, end, raw: input.slice(i, end) });
      i = end;
    } else {
      i++;
    }
  }
  return spans;
}

/**
 * Parses and removes raw image tool-call JSON payloads emitted inside assistant text
 * (e.g. Ollama/qwen2.5-coder outputting dalle.text2im, generate_image, fenced ```json, or <tool_call> blocks).
 */
export function interceptRawImageToolCall(text: string): {
  cleanedText: string;
  toolCall: InterceptedImageToolCall | null;
  toolCalls: InterceptedImageToolCall[];
} {
  if (!text || !text.trim()) {
    return { cleanedText: text, toolCall: null, toolCalls: [] };
  }

  let working = text;
  const found: InterceptedImageToolCall[] = [];

  // 1. <tool_call>...</tool_call> XML wrappers
  working = working.replace(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi, (full, inner) => {
    try {
      const parsed = JSON.parse(String(inner).trim()) as unknown;
      const extracted = extractImageToolCallFromObject(parsed);
      if (extracted) {
        found.push(extracted);
        return "";
      }
    } catch {
      // Check balanced JSON inside wrapper
      for (const span of findBalancedJsonObjects(String(inner))) {
        try {
          const parsed = JSON.parse(span.raw) as unknown;
          const extracted = extractImageToolCallFromObject(parsed);
          if (extracted) {
            found.push(extracted);
            return "";
          }
        } catch {
          // ignore
        }
      }
    }
    return full;
  });

  // 2. Fenced ```json or plain ``` code blocks containing tool-call JSON
  working = working.replace(/```(?:json)?\s*\n?([\s\S]*?)\n?```/gi, (full, inner) => {
    const trimmedInner = String(inner).trim();
    if (!trimmedInner.startsWith("{")) return full;
    try {
      const parsed = JSON.parse(trimmedInner) as unknown;
      const extracted = extractImageToolCallFromObject(parsed);
      if (extracted) {
        found.push(extracted);
        return "";
      }
    } catch {
      // ignore non-JSON or malformed blocks
    }
    return full;
  });

  // 3. Bare JSON objects in text
  const spans = findBalancedJsonObjects(working);
  if (spans.length > 0) {
    let offset = 0;
    let rebuilt = "";
    for (const span of spans) {
      let extracted: InterceptedImageToolCall | null = null;
      try {
        const parsed = JSON.parse(span.raw) as unknown;
        extracted = extractImageToolCallFromObject(parsed);
      } catch {
        extracted = null;
      }
      if (extracted) {
        found.push(extracted);
        rebuilt += working.slice(offset, span.start);
        offset = span.end;
      }
    }
    if (offset > 0) {
      rebuilt += working.slice(offset);
      working = rebuilt;
    }
  }

  const cleanedText = working.replace(/\n{3,}/g, "\n\n").trim();
  return {
    cleanedText,
    toolCall: found[0] ?? null,
    toolCalls: found,
  };
}

/**
 * Buffers suspected JSON/XML tool-call blocks during token streaming so raw tool JSON
 * does not leak into the chat stream before interception. Normal prose and typed code
 * blocks pass through immediately.
 */
export type StreamToolInterceptor = (text: string) => {
  cleanedText: string;
  matched: boolean;
};

export function createToolCallStreamFilter(
  onSafeChunk: (chunk: string) => void,
  extraInterceptors: StreamToolInterceptor[] = []
): {
  push: (token: string) => void;
  flush: () => void;
} {
  let pending = "";
  let inSuspiciousBlock = false;

  const runInterceptors = (
    input: string
  ): { matched: boolean; cleanedText: string } => {
    let working = input;
    let matchedAny = false;

    const imgRes = interceptRawImageToolCall(working);
    if (imgRes.toolCalls.length > 0) {
      matchedAny = true;
      working = imgRes.cleanedText;
    }

    for (const interceptor of extraInterceptors) {
      const extraRes = interceptor(working);
      if (extraRes.matched) {
        matchedAny = true;
        working = extraRes.cleanedText;
      }
    }

    return { matched: matchedAny, cleanedText: working };
  };

  const isToolJsonKeywordHint = (buf: string): boolean =>
    /^\s*(?:```(?:json)?\s*)?(?:<tool_call>|\{\s*"(?:name|tool|tool_name|recipient_name|function|prompt|query|arguments|parameters)")/i.test(
      buf
    );

  return {
    push(token: string) {
      if (!token) return;
      pending += token;

      if (!inSuspiciousBlock) {
        const triggerIdx = pending.search(/(?:<tool_call|```(?:json)?\s*(?:\n|\{|$)|\{)/i);
        if (triggerIdx === -1) {
          // Keep tiny tail only if ending with partial '<' or '`'
          const partialMatch = /(<tool_c?a?l?l?|``?)$/.exec(pending);
          if (partialMatch) {
            const safePrefix = pending.slice(0, pending.length - partialMatch[0].length);
            if (safePrefix) onSafeChunk(safePrefix);
            pending = partialMatch[0];
          } else {
            onSafeChunk(pending);
            pending = "";
          }
          return;
        }

        const safeBefore = pending.slice(0, triggerIdx);
        if (safeBefore) {
          onSafeChunk(safeBefore);
        }
        pending = pending.slice(triggerIdx);
        inSuspiciousBlock = true;
      }

      // Inside suspicious block: release quickly if clearly non-tool markdown (e.g. ```ts, ```python)
      if (pending.startsWith("```") && /^```[a-zA-Z0-9_+-]+/.test(pending)) {
        const langMatch = /^```([a-zA-Z0-9_+-]+)/.exec(pending);
        const lang = langMatch?.[1]?.toLowerCase() || "";
        if (lang && lang !== "json" && pending.length > 10) {
          onSafeChunk(pending);
          pending = "";
          inSuspiciousBlock = false;
          return;
        }
      }

      // Wait until block closes or exceeds safety cap without looking like a tool call
      const hasClosingTag =
        /<\/tool_call>/i.test(pending) ||
        (pending.startsWith("```") && pending.indexOf("```", 3) !== -1) ||
        (pending.trimStart().startsWith("{") && findBalancedJsonObjects(pending).length > 0);

      if (hasClosingTag) {
        const res = runInterceptors(pending);
        if (res.matched) {
          if (res.cleanedText) onSafeChunk(res.cleanedText);
          pending = "";
          inSuspiciousBlock = false;
          return;
        }
        // Not an intercepted tool call -> flush safely
        onSafeChunk(pending);
        pending = "";
        inSuspiciousBlock = false;
        return;
      }

      if (pending.length > 256 && !isToolJsonKeywordHint(pending) && !pending.trimStart().startsWith("<tool_call")) {
        onSafeChunk(pending);
        pending = "";
        inSuspiciousBlock = false;
      }
    },
    flush() {
      if (!pending) return;
      const res = runInterceptors(pending);
      if (res.matched) {
        if (res.cleanedText) onSafeChunk(res.cleanedText);
      } else {
        onSafeChunk(pending);
      }
      pending = "";
      inSuspiciousBlock = false;
    },
  };
}

export class ImageGenerationApiError extends Error {
  status: number;
  code: string;
  title: string;

  constructor(
    message: string,
    opts: { status?: number; code?: string; title?: string } = {}
  ) {
    super(message);
    this.name = "ImageGenerationApiError";
    this.status = opts.status ?? 500;
    this.code = opts.code ?? "IMAGE_GENERATION_FAILED";
    this.title = opts.title ?? "Image Generation Error";
  }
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
      aspect_ratio: {
        type: Type.STRING,
        enum: ["1:1", "16:9", "9:16", "4:3", "3:4"],
        description: "Optional aspect ratio: '1:1', '16:9', '9:16', '4:3', or '3:4'.",
      },
      title: {
        type: Type.STRING,
        description: "Short descriptive caption for the generated image.",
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

export interface GeneratedImagePayload {
  imageUrl: string;
  mimeType: string;
  revisedPrompt: string;
  media: MediaAttachment;
}

export async function generateImageAsset(opts: {
  prompt: string;
  title?: string;
  aspectRatio?: string;
  aspect_ratio?: string;
  aiClient?: GoogleGenAI;
  retryOptions?: GeminiRetryOptions;
  onStatus?: (event: MediaStatusEvent) => void;
}): Promise<GeneratedImagePayload> {
  const cleanPrompt = opts.prompt.trim();
  if (!cleanPrompt) {
    throw new ImageGenerationApiError("Image generation 'prompt' must be a non-empty string.", {
      status: 400,
      code: "IMAGE_PROMPT_REQUIRED",
      title: "Prompt Required",
    });
  }

  let ai: GoogleGenAI;
  try {
    ai = opts.aiClient || createGeminiClient();
  } catch (err) {
    throw new ImageGenerationApiError(
      err instanceof Error
        ? err.message
        : "GEMINI_API_KEY is not configured on the server.",
      {
        status: 503,
        code: "GEMINI_NOT_CONFIGURED",
        title: "Gemini API Key Required",
      }
    );
  }

  const aspectRatio = normalizeImageAspectRatio(opts.aspect_ratio ?? opts.aspectRatio);

  opts.onStatus?.({
    phase: "generating",
    stage: "generate_image",
    model: GEMINI_IMAGE_MODEL,
    message: "Generating image…",
  });

  let hadRetry = false;
  let response;
  try {
    response = await withGeminiRetry(
      () =>
        ai.models.generateContent({
          model: GEMINI_IMAGE_MODEL,
          contents: {
            parts: [{ text: cleanPrompt }],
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
  } catch (err) {
    const status = extractGeminiErrorStatus(err);
    const rawMsg = err instanceof Error ? err.message : String(err || "Image generation failed");
    const lower = rawMsg.toLowerCase();

    if (status === 429 || lower.includes("resource_exhausted") || lower.includes("rate limit")) {
      throw new ImageGenerationApiError(
        "Image generation rate limit reached. Please wait a moment and try again.",
        {
          status: 429,
          code: "GEMINI_RATE_LIMIT",
          title: "Image Rate Limit Reached",
        }
      );
    }
    if (status === 401 || status === 403 || lower.includes("api_key_invalid")) {
      throw new ImageGenerationApiError(
        "The server GEMINI_API_KEY was rejected or lacks permission for image generation.",
        {
          status: 401,
          code: "GEMINI_AUTH_ERROR",
          title: "Gemini Authentication Failed",
        }
      );
    }
    if (lower.includes("safety") || lower.includes("blocked") || lower.includes("prohibited")) {
      throw new ImageGenerationApiError(
        "This image prompt was blocked by content safety policies. Please adjust the prompt and retry.",
        {
          status: 422,
          code: "IMAGE_SAFETY_BLOCKED",
          title: "Safety Filter Triggered",
        }
      );
    }
    if (status === 503) {
      throw new ImageGenerationApiError(
        "The image generation model is temporarily busy (503). Please retry shortly.",
        {
          status: 503,
          code: "GEMINI_IMAGE_UNAVAILABLE",
          title: "Image Service Temporarily Busy",
        }
      );
    }
    throw new ImageGenerationApiError(rawMsg, {
      status: 500,
      code: "IMAGE_GENERATION_FAILED",
      title: "Image Generation Error",
    });
  }

  if (hadRetry) {
    opts.onStatus?.({
      phase: "recovered",
      stage: "generate_image",
      model: GEMINI_IMAGE_MODEL,
      statusCode: 503,
      message: `Image generation succeeded on retry with ${GEMINI_IMAGE_MODEL}.`,
    });
  }

  const candidate = response.candidates?.[0];
  const finishReason = String(candidate?.finishReason || "").toUpperCase();
  const blockReason = String(response.promptFeedback?.blockReason || "").toUpperCase();

  if (
    blockReason ||
    finishReason === "SAFETY" ||
    finishReason === "IMAGE_SAFETY" ||
    finishReason === "PROHIBITED_CONTENT"
  ) {
    throw new ImageGenerationApiError(
      "The image request was blocked by safety filters. Please rephrase your prompt and try again.",
      {
        status: 422,
        code: "IMAGE_SAFETY_BLOCKED",
        title: "Safety Filter Triggered",
      }
    );
  }

  const parts = candidate?.content?.parts ?? [];
  const textNotes: string[] = [];
  let imageAttachment: MediaAttachment | null = null;

  for (const part of parts) {
    if (typeof part.text === "string" && part.text.trim()) {
      textNotes.push(part.text.trim());
    }
    if (!imageAttachment && part.inlineData?.data) {
      const mimeType = part.inlineData.mimeType || "image/png";
      const buffer = Buffer.from(part.inlineData.data, "base64");
      const title = opts.title?.trim() || cleanPrompt.slice(0, 72);
      const id = storeGeneratedMedia({ buffer, mimeType, title });
      const url = process.env.VERCEL
        ? `data:${mimeType};base64,${part.inlineData.data}`
        : `/api/media/generated/${id}`;
      imageAttachment = {
        type: "image",
        url,
        title,
        source: "generated",
        mimeType,
        prompt: cleanPrompt,
        aspectRatio,
      };
    }
  }

  if (!imageAttachment) {
    throw new ImageGenerationApiError(
      "The image model did not return any image data. Please try a more descriptive visual prompt.",
      {
        status: 422,
        code: "IMAGE_EMPTY_RESPONSE",
        title: "No Image Generated",
      }
    );
  }

  const revisedPrompt = textNotes.join(" ").trim() || cleanPrompt;
  imageAttachment.revisedPrompt = revisedPrompt;

  const normalized = normalizeMediaList(
    [imageAttachment] as unknown as Array<Record<string, unknown>>,
    "generated"
  )[0];

  return {
    imageUrl: normalized.url,
    mimeType: normalized.mimeType || "image/png",
    revisedPrompt,
    media: normalized,
  };
}

export async function executeGenerateImageTool(opts: {
  prompt: string;
  title?: string;
  aspectRatio?: string;
  aspect_ratio?: string;
  aiClient?: GoogleGenAI;
  retryOptions?: GeminiRetryOptions;
  onStatus?: (event: MediaStatusEvent) => void;
}): Promise<MediaAttachment[]> {
  const result = await generateImageAsset(opts);
  return [result.media];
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

  if (
    name === "generate_image" ||
    name === "dalle.text2im" ||
    name === "text2im" ||
    name === "image_gen" ||
    name === "create_image"
  ) {
    const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
    if (!prompt) return [];
    const aspectRatio =
      typeof args.aspect_ratio === "string"
        ? args.aspect_ratio
        : typeof args.aspectRatio === "string"
        ? args.aspectRatio
        : typeof args.size === "string"
        ? args.size
        : undefined;
    return executeGenerateImageTool({
      prompt,
      title: typeof args.title === "string" ? args.title : undefined,
      aspectRatio,
      aspect_ratio: aspectRatio,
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
    const primaryOnCooldown =
      !opts.aiClient &&
      (dailyQuotaCooldownUntil.get(GEMINI_HYBRID_MODEL) ?? 0) > Date.now();

    if (primaryOnCooldown) {
      if (fallbackModel && fallbackModel !== GEMINI_HYBRID_MODEL && !opts.signal?.aborted) {
        usedFallbackModel = fallbackModel;
        response = await invokeRouterWithModel(fallbackModel);
      } else {
        const preserved = findMatchingTier1Media();
        opts.onStatus?.({
          phase: "degraded",
          stage: "router",
          model: GEMINI_HYBRID_MODEL,
          statusCode: 429,
          preservedTier1Count: preserved.length,
          message:
            preserved.length > 0
              ? `Gemini daily quota reached; preserved ${preserved.length} local MCP media item(s).`
              : "Gemini media router skipped (daily quota limit active); text response unaffected.",
        });
        return preserved;
      }
    } else {
      try {
        response = await invokeRouterWithModel(GEMINI_HYBRID_MODEL);
      } catch (primaryErr) {
        const dailyExhausted = isDailyQuotaExhaustedError(primaryErr);
        if (dailyExhausted && !opts.aiClient) {
          dailyQuotaCooldownUntil.set(
            GEMINI_HYBRID_MODEL,
            Date.now() + DAILY_QUOTA_COOLDOWN_MS
          );
        }

        if (
          fallbackModel &&
          fallbackModel !== GEMINI_HYBRID_MODEL &&
          (isGeminiUnavailable503(primaryErr) || dailyExhausted) &&
          !opts.signal?.aborted
        ) {
          const reasonStatus = dailyExhausted ? 429 : 503;
          usedFallbackModel = fallbackModel;
          opts.onStatus?.({
            phase: "fallback",
            stage: "router",
            model: GEMINI_HYBRID_MODEL,
            fallbackModel,
            statusCode: reasonStatus,
            message: `Primary media model (${GEMINI_HYBRID_MODEL}) returned ${reasonStatus} — falling back to ${fallbackModel}…`,
          });
          response = await invokeRouterWithModel(fallbackModel);
        } else {
          throw primaryErr;
        }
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
    if (opts.signal?.aborted) return [];
    const preserved = findMatchingTier1Media();
    const statusCode = extractGeminiErrorStatus(err);
    const dailyExhausted = isDailyQuotaExhaustedError(err);
    if (dailyExhausted && !opts.aiClient) {
      dailyQuotaCooldownUntil.set(
        GEMINI_HYBRID_MODEL,
        Date.now() + DAILY_QUOTA_COOLDOWN_MS
      );
    }
    if (statusCode !== 429 && statusCode !== 503) {
      const shortMsg = err instanceof Error ? err.message : String(err);
      console.info(`[mediaTools] Tiered media routing skipped cleanly: ${shortMsg}`);
    }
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
          : dailyExhausted
          ? "Gemini free-tier daily media quota reached; text response unaffected."
          : `Media attachments skipped (${statusCode ?? "unavailable"}); text response unaffected.`,
    });
    return preserved;
  }
}
