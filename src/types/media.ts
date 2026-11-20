export type MediaType = "image" | "video";
export type MediaSource = "mcp" | "generated" | "web";

export type ImageAspectRatio = "1:1" | "16:9" | "9:16" | "4:3" | "3:4";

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

export function isExplicitImageGenerationPrompt(query: string): boolean {
  const trimmed = query.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  const explicitPhrase =
    /\b(?:generate|create|draw|paint|sketch|render|design|illustrate|make)\s+(?:me\s+)?(?:an?\s+|the\s+)?(?:[a-z0-9-]+\s+){0,3}(?:image|picture|photo|photograph|illustration|drawing|painting|artwork|logo|icon|wallpaper|banner|avatar|portrait|poster|sticker|thumbnail|concept art)\b/i.test(
      trimmed
    ) || /^(?:draw|paint|sketch)\s+(?:me\s+)?(?:an?|the)\s+/i.test(trimmed);
  const hasVerbAndNoun =
    /\b(?:generate|create|draw|paint|sketch|render|design|illustrate|make|produce|visualize)\b/i.test(
      trimmed
    ) &&
    /\b(?:image|images|picture|pictures|pic|pics|photo|photograph|illustration|drawing|painting|artwork|art|logo|icon|wallpaper|banner|avatar|portrait|poster|sticker|thumbnail|concept art|diagram)\b/i.test(
      trimmed
    );
  const looksLikeCodeOnly =
    /\b(?:unit test|tests|component|function|class|api|endpoint|sql|schema|migration|script|json|yaml|markdown table|mermaid|ascii)\b/i.test(
      lower
    ) && !explicitPhrase;

  return (explicitPhrase || hasVerbAndNoun) && !looksLikeCodeOnly;
}

export function extractMarkdownImages(markdown: string): MediaAttachment[] {
  if (!markdown) return [];
  const results: MediaAttachment[] = [];
  const seen = new Set<string>();
  const regex = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(markdown)) !== null) {
    const rawAlt = (match[1] || "").trim();
    const rawUrl = (match[2] || "").trim();
    const lowerUrl = rawUrl.toLowerCase();
    if (
      !rawUrl.startsWith("/") &&
      !lowerUrl.startsWith("https://") &&
      !lowerUrl.startsWith("http://") &&
      !lowerUrl.startsWith("data:image/")
    ) {
      continue;
    }
    if (seen.has(rawUrl)) continue;
    seen.add(rawUrl);

    results.push({
      type: "image",
      url: rawUrl,
      title: rawAlt || "Generated Image",
      source: rawUrl.startsWith("/api/mcp/")
        ? "mcp"
        : rawUrl.startsWith("/api/media/generated/") || lowerUrl.startsWith("data:image/")
        ? "generated"
        : "web",
      prompt: rawAlt || undefined,
    });
  }

  return results;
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
