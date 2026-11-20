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
  Download,
  ExternalLink,
  Film,
  ImageOff,
  Maximize2,
} from "lucide-react";
import {
  getMediaSourceLabel,
  isYouTubeEmbedUrl,
  toEmbeddableVideoUrl,
  type MediaAttachment,
} from "@/types/media";

interface MediaAttachmentGalleryProps {
  media?: MediaAttachment[];
}

export function MediaAttachmentGallery({ media }: MediaAttachmentGalleryProps) {
  const [lightboxItem, setLightboxItem] = useState<MediaAttachment | null>(null);
  const [failedKeys, setFailedKeys] = useState<Record<string, boolean>>({});

  if (!media || media.length === 0) {
    return null;
  }

  const markFailed = (key: string) => {
    setFailedKeys((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  };

  return (
    <>
      <div
        data-testid="media-attachment-gallery"
        className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3"
      >
        {media.map((item, idx) => {
          const itemKey = `${idx}:${item.url}`;
          const isFailed = Boolean(failedKeys[itemKey]);
          const sourceLabel = getMediaSourceLabel(item.source);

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
                    className="w-full max-h-72 object-cover transition-transform duration-200 group-hover:scale-[1.01]"
                  />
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
                <figcaption className="flex items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--surface)] px-3 py-2">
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
                </figcaption>
              )}
            </figure>
          );
        })}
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
                  <a href={lightboxItem.url} download={lightboxItem.title || "media"}>
                    <Download className="h-3.5 w-3.5" />
                    <span>Download</span>
                  </a>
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
