import { useState } from "react";
import { FileText, Brain, ExternalLink, Copy, Check, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from "@/components/ui/dialog";
import type { ChatContext, CitationSource, MemoryReference } from "@/features/memory/types";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";

export function ContextChips({ context }: { context: ChatContext | null }) {
  const [activeCitation, setActiveCitation] = useState<CitationSource | null>(null);
  const [activeMemory, setActiveMemory] = useState<MemoryReference | null>(null);
  const [copied, setCopied] = useState(false);
  const navigate = useNavigate();

  if (!context || (context.citations.length === 0 && context.memories.length === 0)) return null;

  const handleCopyExcerpt = async (text: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
    toast.success("Citation excerpt copied to clipboard");
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5 pt-1">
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

        {/* Clickable Rich Document Citations */}
        {context.citations.map((c, i) => {
          const confidence = Math.round((c.score || c.similarity || 0.85) * 100);
          return (
            <button
              key={`c-${i}`}
              type="button"
              onClick={() => setActiveCitation(c)}
              className="group flex items-center gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-2.5 py-1 text-[11px] font-medium text-[var(--text)] transition-all hover:border-emerald-500 hover:bg-emerald-500/10 hover:shadow-sm"
            >
              <FileText className="h-3 w-3 text-emerald-500" />
              <span className="truncate max-w-[160px]">{c.file_name}</span>
              {c.page_number != null && (
                <span className="text-emerald-600 dark:text-emerald-400 font-mono text-[10px]">
                  p.{c.page_number}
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
                Grounded Citation Source
              </span>
            </div>
            <DialogTitle className="font-heading text-lg font-bold text-[var(--text)] truncate">
              {activeCitation?.file_name}
            </DialogTitle>
            <DialogDescription className="text-xs text-[var(--muted)]">
              Retrieved from pgvector 1536-dim document embeddings matching your prompt.
            </DialogDescription>
          </DialogHeader>

          {activeCitation && (
            <div className="space-y-3">
              {/* Metadata chips */}
              <div className="flex flex-wrap gap-2 text-xs">
                {activeCitation.page_number != null && (
                  <Badge variant="outline" className="border-[var(--border)] bg-[var(--surface2)] text-[var(--text)] text-xs">
                    Page: {activeCitation.page_number}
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
                  Verbatim Document Excerpt
                </label>
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-4 font-mono text-xs text-[var(--text)] leading-relaxed whitespace-pre-wrap max-h-60 overflow-y-auto">
                  {activeCitation.snippet || "Full passage matched in vector index."}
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
