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

export function getMediaSourceLabel(source: MediaSource): string {
  switch (source) {
    case "mcp":
      return "Local MCP";
    case "generated":
      return "AI Generated";
    case "web":
      return "Web";
    default:
      return "Media";
  }
}

export function extractYouTubeVideoId(url: string): string | null {
  try {
    const parsed = new URL(url, "https://example.com");
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    if (host === "youtu.be") {
      const id = parsed.pathname.split("/").filter(Boolean)[0];
      return id || null;
    }
    if (host === "youtube.com" || host === "m.youtube.com" || host === "youtube-nocookie.com") {
      if (parsed.pathname.startsWith("/embed/")) {
        return parsed.pathname.split("/")[2] || null;
      }
      if (parsed.pathname.startsWith("/shorts/")) {
        return parsed.pathname.split("/")[2] || null;
      }
      const v = parsed.searchParams.get("v");
      if (v) return v;
    }
    return null;
  } catch {
    return null;
  }
}

export function isYouTubeEmbedUrl(url: string): boolean {
  return Boolean(extractYouTubeVideoId(url)) || /\/embed\//i.test(url) && /youtube|vimeo/i.test(url);
}

export function toEmbeddableVideoUrl(url: string): string {
  const ytId = extractYouTubeVideoId(url);
  if (ytId) {
    return `https://www.youtube.com/embed/${encodeURIComponent(ytId)}`;
  }
  return url;
}

export function isNativeVideoUrl(item: Pick<MediaAttachment, "url" | "mimeType">): boolean {
  if (item.mimeType && item.mimeType.toLowerCase().startsWith("video/")) {
    return !isYouTubeEmbedUrl(item.url);
  }
  if (item.url.startsWith("/api/mcp/media")) {
    return /\.(mp4|webm|mov)(&|$)/i.test(item.url);
  }
  return /\.(mp4|webm|mov|m4v)(\?.*)?$/i.test(item.url);
}
