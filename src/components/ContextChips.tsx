import { useState } from "react";
import { FileText, Brain, ExternalLink, Copy, Check, Globe, AlertTriangle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from "@/components/ui/dialog";
import type { ChatContext, CitationSource, MemoryReference } from "@/features/memory/types";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";

function extractHostname(url?: string): string {
  if (!url) return "";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function ContextChips({ context }: { context: ChatContext | null }) {
  const [activeCitation, setActiveCitation] = useState<CitationSource | null>(null);
  const [activeMemory, setActiveMemory] = useState<MemoryReference | null>(null);
  const [copied, setCopied] = useState(false);
  const navigate = useNavigate();

  if (
    !context ||
    (context.citations.length === 0 && context.memories.length === 0 && !context.webSearch)
  ) {
    return null;
  }

  const webCitations = context.citations.filter(
    (c) => c.source_type === "web" || /^https?:\/\//i.test(c.url || "")
  );

  const handleCopyExcerpt = async (text: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
    toast.success("Citation excerpt copied to clipboard");
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5 pt-1">
        {/* Live Web Search Diagnostic / Status Pill */}
        {context.webSearch?.status === "failed" && (
          <div
            role="status"
            data-testid="web-search-failed-badge"
            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] font-medium text-amber-700 dark:text-amber-300"
          >
            <AlertTriangle className="h-3 w-3 shrink-0" />
            <span className="truncate max-w-[320px]">
              Web search failed: {context.webSearch.error || "No live sources retrieved"}
            </span>
          </div>
        )}

        {(context.webSearch?.status === "success" || webCitations.length > 0) && (
          <div
            role="status"
            data-testid="web-search-success-badge"
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-700 dark:text-sky-300"
          >
            <Globe className="h-3 w-3 shrink-0" />
            <span>
              Live Web ({context.webSearch?.resultCount ?? webCitations.length})
              {context.webSearch?.provider ? ` · ${context.webSearch.provider}` : ""}
            </span>
          </div>
        )}

        {/* Memories */}
        {context.memories.map((m, i) => (
          <button
            key={`m-${i}`}
            type="button"
            onClick={() => setActiveMemory(m)}
            className="group flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface2)] px-2.5 py-1 text-[11px] font-medium text-[var(--text)] transition-all hover:border-[var(--accent)] hover:bg-[var(--surface)] hover:shadow-sm"
          >
            <Brain className="h-3 w-3 text-[var(--accent)]" />
            <span className="truncate max-w-[140px]">{m.title}</span>
            <span className="text-[10px] text-[var(--muted)] opacity-80">
              {Math.round(m.similarity * 100)}%
            </span>
          </button>
        ))}

        {/* Clickable Rich Document & Web Citations */}
        {context.citations.map((c, i) => {
          const isWeb = c.source_type === "web" || /^https?:\/\//i.test(c.url || "");
          const host = isWeb ? extractHostname(c.url) : "";
          const confidence = Math.round((c.score || c.similarity || 0.85) * 100);
          return (
            <button
              key={`c-${i}`}
              type="button"
              title={c.url || c.file_name}
              onClick={() => setActiveCitation(c)}
              className="group flex items-center gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-2.5 py-1 text-[11px] font-medium text-[var(--text)] transition-all hover:border-emerald-500 hover:bg-emerald-500/10 hover:shadow-sm"
            >
              {isWeb ? (
                <Globe className="h-3 w-3 text-emerald-500 shrink-0" />
              ) : (
                <FileText className="h-3 w-3 text-emerald-500 shrink-0" />
              )}
              <span className="truncate max-w-[150px]">{c.file_name}</span>
              {host && (
                <span className="hidden sm:inline text-[10px] text-[var(--muted)] truncate max-w-[110px]">
                  ({host})
                </span>
              )}
              {c.page_number != null && (
                <span className="text-emerald-600 dark:text-emerald-400 font-mono text-[10px]">
                  {isWeb ? `[${c.page_number}]` : `p.${c.page_number}`}
                </span>
              )}
              <span className="rounded bg-emerald-500/10 px-1 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                {confidence}%
              </span>
            </button>
          );
        })}
      </div>

      {/* Citation Detail Modal */}
      <Dialog open={!!activeCitation} onOpenChange={(open) => !open && setActiveCitation(null)}>
        <DialogContent className="max-w-lg bg-[var(--surface)] border-[var(--border)] p-6 space-y-4">
          <DialogHeader>
            <div className="flex items-center gap-2 mb-1">
              <span className="flex h-6 w-6 items-center justify-center rounded-md bg-emerald-500/15 text-emerald-500">
                <FileText className="h-3.5 w-3.5" />
              </span>
              <span className="text-xs font-semibold uppercase tracking-wider text-emerald-500">
                {activeCitation?.source_type === "web" || /^https?:\/\//i.test(activeCitation?.url || "")
                  ? "Live Web Citation Source"
                  : "Grounded Citation Source"}
              </span>
            </div>
            <DialogTitle className="font-heading text-lg font-bold text-[var(--text)] truncate">
              {activeCitation?.file_name}
            </DialogTitle>
            <DialogDescription className="text-xs text-[var(--muted)]">
              {activeCitation?.url && /^https?:\/\//i.test(activeCitation.url)
                ? activeCitation.url
                : "Retrieved from pgvector 1536-dim document embeddings matching your prompt."}
            </DialogDescription>
          </DialogHeader>

          {activeCitation && (
            <div className="space-y-3">
              {/* Metadata chips */}
              <div className="flex flex-wrap gap-2 text-xs">
                {activeCitation.page_number != null && (
                  <Badge variant="outline" className="border-[var(--border)] bg-[var(--surface2)] text-[var(--text)] text-xs">
                    {activeCitation.source_type === "web" ? `Source #${activeCitation.page_number}` : `Page: ${activeCitation.page_number}`}
                  </Badge>
                )}
                <Badge variant="outline" className="border-[var(--border)] bg-[var(--surface2)] text-[var(--text)] text-xs">
                  Confidence: {Math.round((activeCitation.score || activeCitation.similarity) * 100)}%
                </Badge>
                <Badge variant="outline" className="border-[var(--border)] bg-[var(--surface2)] text-[var(--text)] text-xs">
                  Cosine Similarity: {Math.round(activeCitation.similarity * 100)}%
                </Badge>
              </div>

              {/* Verbatim Excerpt */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-[var(--muted)] uppercase tracking-wider">
                  Verbatim Excerpt
                </label>
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-4 font-mono text-xs text-[var(--text)] leading-relaxed whitespace-pre-wrap max-h-60 overflow-y-auto">
                  {activeCitation.snippet || "Full passage matched in index."}
                </div>
              </div>

              {/* Actions */}
              <div className="flex items-center justify-between pt-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => handleCopyExcerpt(activeCitation.snippet)}
                  className="gap-1.5 text-xs border-[var(--border)]"
                >
                  {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? "Copied" : "Copy Excerpt"}
                </Button>

                {activeCitation.url && /^https?:\/\//i.test(activeCitation.url) ? (
                  <a
                    href={activeCitation.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Open Source URL
                  </a>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setActiveCitation(null);
                      navigate("/dashboard/knowledge");
                    }}
                    className="gap-1 text-xs text-[var(--accent)] hover:underline"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    View Knowledge Base
                  </Button>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Memory Reference Modal */}
      <Dialog open={!!activeMemory} onOpenChange={(open) => !open && setActiveMemory(null)}>
        <DialogContent className="max-w-md bg-[var(--surface)] border-[var(--border)] p-6 space-y-4">
          <DialogHeader>
            <div className="flex items-center gap-2 mb-1">
              <span className="flex h-6 w-6 items-center justify-center rounded-md bg-[var(--accent)]/15 text-[var(--accent)]">
                <Brain className="h-3.5 w-3.5" />
              </span>
              <span className="text-xs font-semibold uppercase tracking-wider text-[var(--accent)]">
                Long-Term Memory Context
              </span>
            </div>
            <DialogTitle className="font-heading text-lg font-bold text-[var(--text)]">
              {activeMemory?.title}
            </DialogTitle>
          </DialogHeader>

          {activeMemory && (
            <div className="space-y-3 text-xs">
              <div className="flex gap-2">
                <Badge variant="outline" className="capitalize text-xs">
                  Category: {activeMemory.memory_type}
                </Badge>
                <Badge variant="outline" className="text-xs">
                  Relevance: {Math.round(activeMemory.similarity * 100)}%
                </Badge>
              </div>
              <p className="text-[var(--muted)] leading-relaxed">
                This persistent memory was automatically injected into the model's system prompt to maintain long-term personalized context across your sessions.
              </p>
              <div className="pt-2 text-right">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setActiveMemory(null);
                    navigate("/dashboard/memory");
                  }}
                  className="text-xs"
                >
                  Manage Memories →
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
