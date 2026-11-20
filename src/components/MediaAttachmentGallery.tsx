import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Film,
  ImageOff,
  Maximize2,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import {
  getMediaSourceLabel,
  isYouTubeEmbedUrl,
  toEmbeddableVideoUrl,
  type MediaAttachment,
} from "@/types/media";

interface MediaAttachmentGalleryProps {
  media?: MediaAttachment[];
  isGeneratingImage?: boolean;
  generatingPrompt?: string;
  regeneratingIndex?: number | null;
  onRegenerate?: (item: MediaAttachment, index: number) => void;
}

export function ImageGenerationSkeleton({ prompt }: { prompt?: string }) {
  return (
    <div
      data-testid="image-generation-skeleton"
      role="status"
      aria-live="polite"
      className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-sm"
    >
      <div className="relative flex h-56 w-full flex-col items-center justify-center gap-3 overflow-hidden bg-[var(--surface2)] px-4 text-center">
        <div
          aria-hidden="true"
          className="absolute inset-0 animate-pulse bg-gradient-to-r from-transparent via-[var(--surface)]/60 to-transparent"
        />
        <div className="relative flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--accent)] shadow-sm">
          <Sparkles className="h-5 w-5 animate-pulse" />
        </div>
        <div className="relative space-y-1 max-w-xs">
          <p className="text-xs font-semibold text-[var(--text)]">
            Generating image...
          </p>
          {prompt && (
            <p className="truncate text-[11px] text-[var(--muted)]" title={prompt}>
              {prompt}
            </p>
          )}
        </div>
      </div>
      <div className="flex items-center justify-between border-t border-[var(--border)] bg-[var(--surface)] px-3 py-2">
        <div className="h-3.5 w-24 animate-pulse rounded bg-[var(--surface2)]" />
        <div className="h-3.5 w-16 animate-pulse rounded bg-[var(--surface2)]" />
      </div>
    </div>
  );
}

function sanitizeDownloadFilename(title: string, mimeType?: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const extFromMime = mimeType?.split("/")[1]?.split(";")[0]?.replace("jpeg", "jpg") || "png";
  if (base && /\.(png|jpe?g|webp|gif|svg)$/i.test(base)) {
    return base;
  }
  return `${base || "generated-image"}.${extFromMime}`;
}

export function MediaAttachmentGallery({
  media,
  isGeneratingImage = false,
  generatingPrompt,
  regeneratingIndex = null,
  onRegenerate,
}: MediaAttachmentGalleryProps) {
  const [lightboxItem, setLightboxItem] = useState<MediaAttachment | null>(null);
  const [failedKeys, setFailedKeys] = useState<Record<string, boolean>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const items = media ?? [];
  if (items.length === 0 && !isGeneratingImage) {
    return null;
  }

  const markFailed = (key: string) => {
    setFailedKeys((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  };

  const handleDownloadImage = (item: MediaAttachment) => {
    const link = document.createElement("a");
    link.href = item.url;
    link.download = sanitizeDownloadFilename(item.title, item.mimeType);
    link.rel = "noopener noreferrer";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleCopyPrompt = async (item: MediaAttachment, key: string) => {
    const promptText = item.prompt || item.revisedPrompt || item.title;
    try {
      await navigator.clipboard?.writeText(promptText);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1500);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  return (
    <>
      <div
        data-testid="media-attachment-gallery"
        className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3"
      >
        {items.map((item, idx) => {
          const itemKey = `${idx}:${item.url}`;
          const isFailed = Boolean(failedKeys[itemKey]);
          const sourceLabel = getMediaSourceLabel(item.source);
          const isCardRegenerating = regeneratingIndex === idx;
          const isCopied = copiedKey === itemKey;
          const showImageActions = item.type === "image";

          return (
            <figure
              key={itemKey}
              data-testid={`media-item-${item.type}`}
              className="group overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-sm transition-colors hover:border-[var(--muted)]"
            >
              {isFailed ? (
                <div
                  data-testid="media-fallback-card"
                  className="flex flex-col items-start justify-between gap-3 p-4 bg-[var(--surface2)] min-h-[132px]"
                >
                  <div className="flex items-start gap-2.5">
                    <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--muted)]">
                      {item.type === "video" ? (
                        <Film className="h-4 w-4" />
                      ) : (
                        <ImageOff className="h-4 w-4" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[var(--text)] break-words">
                        {item.title}
                      </p>
                      <p className="text-[11px] text-[var(--muted)] mt-0.5">
                        Preview unavailable. Open directly to view.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center justify-between w-full gap-2 pt-1">
                    <Badge
                      variant="secondary"
                      className="text-[10px] px-1.5 py-0 font-medium"
                    >
                      {sourceLabel}
                    </Badge>
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text)] hover:bg-[var(--border)] transition-colors"
                    >
                      <span>Open link</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </div>
              ) : item.type === "image" ? (
                <button
                  type="button"
                  onClick={() => setLightboxItem(item)}
                  aria-label={`Open ${item.title} in lightbox`}
                  className="relative block w-full overflow-hidden bg-[var(--surface2)] text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] cursor-zoom-in"
                >
                  <img
                    src={item.url}
                    alt={item.title}
                    loading="lazy"
                    onError={() => markFailed(itemKey)}
                    className={`w-full max-h-72 object-cover transition-transform duration-200 group-hover:scale-[1.01] ${
                      isCardRegenerating ? "opacity-40 blur-[1px]" : ""
                    }`}
                  />
                  {isCardRegenerating && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-[var(--surface)]/65 backdrop-blur-[2px]">
                      <RefreshCw className="h-5 w-5 animate-spin text-[var(--accent)]" />
                      <span className="text-xs font-medium text-[var(--text)]">
                        Generating image...
                      </span>
                    </div>
                  )}
                  <span className="pointer-events-none absolute top-2 right-2 flex h-7 w-7 items-center justify-center rounded-lg bg-black/55 text-white opacity-0 backdrop-blur-sm transition-opacity group-hover:opacity-100">
                    <Maximize2 className="h-3.5 w-3.5" />
                  </span>
                </button>
              ) : isYouTubeEmbedUrl(item.url) ? (
                <div className="relative aspect-video w-full bg-black">
                  <iframe
                    src={toEmbeddableVideoUrl(item.url)}
                    title={item.title}
                    sandbox="allow-scripts allow-same-origin allow-presentation"
                    referrerPolicy="strict-origin-when-cross-origin"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    allowFullScreen
                    onError={() => markFailed(itemKey)}
                    className="h-full w-full border-0"
                  />
                </div>
              ) : (
                <div className="bg-black">
                  <video
                    src={item.url}
                    controls
                    preload="metadata"
                    playsInline
                    poster={item.thumbnailUrl}
                    aria-label={item.title}
                    onError={() => markFailed(itemKey)}
                    className="w-full max-h-72"
                  />
                </div>
              )}

              {!isFailed && (
                <figcaption className="border-t border-[var(--border)] bg-[var(--surface)] px-3 py-2 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Badge
                        variant="secondary"
                        className="shrink-0 text-[10px] px-1.5 py-0 font-medium"
                      >
                        {sourceLabel}
                      </Badge>
                      <span
                        className="truncate text-xs font-medium text-[var(--text)]"
                        title={item.title}
                      >
                        {item.title}
                      </span>
                    </div>
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="Open in new tab"
                      aria-label={`Open ${item.title} in new tab`}
                      className="shrink-0 rounded p-1 text-[var(--muted)] hover:bg-[var(--surface2)] hover:text-[var(--text)] transition-colors"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </div>

                  {showImageActions && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      <button
                        type="button"
                        onClick={() => handleDownloadImage(item)}
                        aria-label={`Download ${item.title}`}
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface2)] px-2 py-1 text-[11px] font-medium text-[var(--text)] hover:bg-[var(--border)] transition-colors cursor-pointer"
                      >
                        <Download className="h-3 w-3" />
                        <span>Download</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleCopyPrompt(item, itemKey)}
                        aria-label={`Copy prompt for ${item.title}`}
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface2)] px-2 py-1 text-[11px] font-medium text-[var(--text)] hover:bg-[var(--border)] transition-colors cursor-pointer"
                      >
                        {isCopied ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-500" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            <span>Copy Prompt</span>
                          </>
                        )}
                      </button>

                      {onRegenerate && (
                        <button
                          type="button"
                          disabled={isCardRegenerating}
                          onClick={() => onRegenerate(item, idx)}
                          aria-label={`Regenerate ${item.title}`}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface2)] px-2 py-1 text-[11px] font-medium text-[var(--text)] hover:bg-[var(--border)] disabled:opacity-50 transition-colors cursor-pointer"
                        >
                          <RefreshCw
                            className={`h-3 w-3 ${isCardRegenerating ? "animate-spin" : ""}`}
                          />
                          <span>{isCardRegenerating ? "Regenerating..." : "Regenerate"}</span>
                        </button>
                      )}
                    </div>
                  )}
                </figcaption>
              )}
            </figure>
          );
        })}

        {isGeneratingImage && items.length === 0 && (
          <ImageGenerationSkeleton prompt={generatingPrompt} />
        )}
      </div>

      {/* Image Lightbox Modal */}
      <Dialog
        open={Boolean(lightboxItem)}
        onOpenChange={(open) => {
          if (!open) setLightboxItem(null);
        }}
      >
        <DialogContent className="max-w-4xl max-h-[90vh] flex flex-col p-0 overflow-hidden bg-[var(--surface)] border-[var(--border)]">
          <DialogHeader className="px-5 py-3.5 border-b border-[var(--border)] flex flex-row items-center justify-between gap-3 space-y-0">
            <div className="min-w-0">
              <DialogTitle className="font-heading text-sm sm:text-base font-semibold text-[var(--text)] truncate">
                {lightboxItem?.title || "Image Preview"}
              </DialogTitle>
              <DialogDescription asChild>
                <div className="flex items-center gap-2 mt-1 text-xs text-[var(--muted)]">
                  {lightboxItem && (
                    <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                      {getMediaSourceLabel(lightboxItem.source)}
                    </Badge>
                  )}
                  {lightboxItem?.mimeType && (
                    <span className="font-mono text-[11px]">{lightboxItem.mimeType}</span>
                  )}
                </div>
              </DialogDescription>
            </div>
            {lightboxItem && (
              <div className="flex items-center gap-2 pr-6 shrink-0">
                <Button asChild size="sm" variant="outline" className="h-8 gap-1.5 text-xs">
                  <a
                    href={lightboxItem.url}
                    download={sanitizeDownloadFilename(
                      lightboxItem.title || "media",
                      lightboxItem.mimeType
                    )}
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Download</span>
                  </a>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 gap-1.5 text-xs"
                  onClick={() => void handleCopyPrompt(lightboxItem, `lightbox:${lightboxItem.url}`)}
                >
                  {copiedKey === `lightbox:${lightboxItem.url}` ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy Prompt</span>
                    </>
                  )}
                </Button>
                <Button asChild size="sm" variant="outline" className="h-8 gap-1.5 text-xs">
                  <a href={lightboxItem.url} target="_blank" rel="noopener noreferrer">
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Open tab</span>
                  </a>
                </Button>
              </div>
            )}
          </DialogHeader>

          {lightboxItem && (
            <div className="flex-1 overflow-auto bg-[var(--bg)] p-4 flex items-center justify-center">
              <img
                src={lightboxItem.url}
                alt={lightboxItem.title}
                className="max-h-[72vh] w-auto max-w-full rounded-lg object-contain shadow-sm"
              />
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
