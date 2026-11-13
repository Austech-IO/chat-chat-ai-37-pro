import React, { useRef, useState } from "react";
import {
  FileArchive,
  Upload,
  Cpu,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Trash2,
  Eye,
  Terminal,
  Copy,
  Check,
  FileCode,
  Layers,
  Sparkles,
  ExternalLink,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useLocalRag, type RagPhase } from "@/hooks/useLocalRag";
import { toast } from "sonner";

interface LocalRagManagerProps {
  compact?: boolean;
  onSelectLocalModel?: () => void;
}

export function LocalRagManager({ compact = false, onSelectLocalModel }: LocalRagManagerProps) {
  const {
    index,
    phase,
    isBusy,
    statusMessage,
    progressPercent,
    ollamaStatus,
    checkingOllama,
    checkHealth,
    ingestFile,
    clearIndex,
  } = useLocalRag();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [inspectOpen, setInspectOpen] = useState(false);
  const [ollamaHelpOpen, setOllamaHelpOpen] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const handleCopy = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCmd(id);
      setTimeout(() => setCopiedCmd(null), 2000);
      toast.success("Command copied to clipboard");
    } catch {
      toast.error("Failed to copy");
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await ingestFile(file);
    } catch {
      // error handled in hook
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    try {
      await ingestFile(file);
    } catch {
      // error handled in hook
    }
  };

  if (compact) {
    return (
      <div className="flex items-center gap-2">
        <input
          ref={fileInputRef}
          type="file"
          accept=".zip,.txt,.md,.js,.ts,.json,.pdf,application/zip"
          className="hidden"
          onChange={handleFileChange}
        />

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => fileInputRef.current?.click()}
          disabled={isBusy}
          className="h-8 gap-1.5 rounded-lg border-[var(--border)] bg-[var(--surface2)] px-2.5 text-xs font-medium hover:bg-[var(--surface)] hover:text-[var(--text)] transition-colors"
          title="Upload .zip codebase or documents for local Ollama RAG"
        >
          <FileArchive className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>{index ? "Codebase Loaded" : "Upload Zip / Code"}</span>
          {index && (
            <Badge variant="secondary" className="ml-1 px-1.5 py-0 text-[10px] font-mono">
              {index.totalChunks}
            </Badge>
          )}
        </Button>

        {index && (
          <button
            type="button"
            onClick={() => setInspectOpen(true)}
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--muted)] hover:bg-[var(--surface2)] hover:text-[var(--text)] transition-colors"
            title="Inspect indexed chunks"
          >
            <Eye className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Hidden File Input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".zip,.txt,.md,.js,.ts,.json,.pdf,application/zip"
        className="hidden"
        onChange={handleFileChange}
      />

      {/* Header & Status Card */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 shadow-[var(--shadow)] space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3 border-b border-[var(--border)]">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent)]/10 text-[var(--accent)]">
              <Cpu className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-heading text-sm font-semibold text-[var(--text)]">
                  Local RAG Pipeline (Ollama)
                </h3>
                <span className="rounded-full bg-blue-500/10 px-2 py-0.5 text-[10px] font-semibold text-blue-500">
                  Client-Side
                </span>
              </div>
              <p className="text-xs text-[var(--muted)]">
                Local vector embeddings via <code className="font-mono text-[11px] text-[var(--text)]">nomic-embed-text:latest</code> & code generation with <code className="font-mono text-[11px] text-[var(--text)]">qwen2.5-coder:7b</code>.
              </p>
            </div>
          </div>

          {/* Ollama Health Pill */}
          <div className="flex items-center gap-2 self-start sm:self-auto">
            {ollamaStatus?.online ? (
              <Badge variant="outline" className="gap-1 border-emerald-500/30 bg-emerald-500/10 text-emerald-500 text-[11px]">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                Ollama 11434 Online
              </Badge>
            ) : (
              <button
                type="button"
                onClick={() => setOllamaHelpOpen(true)}
                className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-medium text-amber-500 hover:bg-amber-500/20 transition-colors cursor-pointer"
              >
                <AlertTriangle className="h-3 w-3" />
                Ollama Offline (Fix)
              </button>
            )}

            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-[var(--muted)] hover:text-[var(--text)]"
              onClick={() => checkHealth()}
              disabled={checkingOllama}
              title="Refresh Ollama status"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${checkingOllama ? "animate-spin" : ""}`} />
            </Button>
          </div>
        </div>

        {/* Dropzone Container */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
          className={`relative rounded-xl border-2 border-dashed p-6 text-center transition-all ${
            dragOver
              ? "border-[var(--accent)] bg-[var(--accent)]/5 shadow-inner"
              : "border-[var(--border)] bg-[var(--surface2)]/50 hover:bg-[var(--surface2)]"
          }`}
        >
          <div className="flex flex-col items-center justify-center space-y-2">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--surface)] border border-[var(--border)] text-[var(--accent)] shadow-sm">
              <FileArchive className="h-6 w-6" />
            </div>

            <div className="space-y-0.5">
              <p className="text-sm font-semibold text-[var(--text)]">
                Drop your repository zip or codebase files
              </p>
              <p className="text-xs text-[var(--muted)] max-w-md mx-auto">
                Accepts <code className="font-mono text-[11px]">.zip</code>, <code className="font-mono text-[11px]">.txt</code>, <code className="font-mono text-[11px]">.md</code>, <code className="font-mono text-[11px]">.ts</code>, <code className="font-mono text-[11px]">.js</code>, <code className="font-mono text-[11px]">.json</code>, <code className="font-mono text-[11px]">.pdf</code>. Automatically cleans <code className="font-mono text-[11px]">node_modules</code> and locks.
              </p>
            </div>

            <div className="pt-2 flex flex-wrap gap-2 justify-center">
              <Button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isBusy}
                className="h-8 text-xs gap-1.5 bg-[var(--accent)] text-white hover:opacity-90 shadow-sm"
              >
                <Upload className="h-3.5 w-3.5" />
                Select File or Zip
              </Button>
            </div>
          </div>
        </div>

        {/* Ingestion Progress Bar */}
        {isBusy && (
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-3.5 space-y-2 animate-in fade-in">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-[var(--text)] flex items-center gap-1.5">
                <RefreshCw className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                {statusMessage}
              </span>
              <span className="font-mono text-[var(--muted)]">{progressPercent}%</span>
            </div>
            <Progress value={progressPercent} className="h-1.5 bg-[var(--border)]" />
          </div>
        )}

        {/* Active Index Details */}
        {index && !isBusy && (
          <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/[0.03] p-3.5 space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                <div>
                  <div className="text-xs font-semibold text-[var(--text)] flex items-center gap-1.5">
                    <span>{index.sourceName}</span>
                    <Badge variant="secondary" className="text-[10px] px-1.5 font-mono">
                      {index.files.length} files
                    </Badge>
                    <Badge variant="secondary" className="text-[10px] px-1.5 font-mono">
                      {index.totalChunks} chunks
                    </Badge>
                  </div>
                  <p className="text-[11px] text-[var(--muted)]">
                    Indexed with {index.embeddingModel} · Ready for {index.llmModel}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                {onSelectLocalModel && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={onSelectLocalModel}
                    className="h-7 text-[11px] gap-1 border-[var(--border)]"
                  >
                    <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                    Use Local Qwen
                  </Button>
                )}

                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setInspectOpen(true)}
                  className="h-7 text-[11px] gap-1 border-[var(--border)]"
                >
                  <Eye className="h-3 w-3" />
                  Inspect Chunks
                </Button>

                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={clearIndex}
                  className="h-7 text-[11px] text-red-500 hover:text-red-600 hover:bg-red-500/10"
                >
                  <Trash2 className="h-3 w-3" />
                  Clear
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Chunk Inspector Dialog */}
      <Dialog open={inspectOpen} onOpenChange={setInspectOpen}>
        <DialogContent className="max-w-2xl max-h-[85vh] flex flex-col p-0 bg-[var(--surface)] border-[var(--border)]">
          <DialogHeader className="p-5 pb-3 border-b border-[var(--border)]">
            <DialogTitle className="font-heading text-base font-bold text-[var(--text)] flex items-center gap-2">
              <Layers className="h-4 w-4 text-[var(--accent)]" />
              Indexed Codebase Chunks ({index?.totalChunks || 0})
            </DialogTitle>
            <DialogDescription className="text-xs text-[var(--muted)]">
              Source: <span className="font-mono text-[var(--text)]">{index?.sourceName}</span> · Chunk Size: ~700 chars with 120-char context overlap.
            </DialogDescription>
          </DialogHeader>

          <ScrollArea className="flex-1 p-5 space-y-3">
            <div className="space-y-3">
              {index?.chunks.map((chk, i) => (
                <div
                  key={chk.id || i}
                  className="rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-3 space-y-1.5 text-xs"
                >
                  <div className="flex items-center justify-between text-[11px] text-[var(--muted)]">
                    <span className="font-mono font-medium text-[var(--text)] flex items-center gap-1.5">
                      <FileCode className="h-3.5 w-3.5 text-[var(--accent)]" />
                      {chk.fileName}
                    </span>
                    <span className="font-mono">
                      Part {chk.chunkIndex} / {chk.totalChunks} ({chk.charCount} chars)
                    </span>
                  </div>
                  <pre className="font-mono text-[11px] bg-[var(--bg)] p-2.5 rounded-lg overflow-x-auto whitespace-pre-wrap text-[var(--text)] leading-relaxed border border-[var(--border)]">
                    {chk.text}
                  </pre>
                </div>
              ))}
            </div>
          </ScrollArea>
        </DialogContent>
      </Dialog>

      {/* Ollama Setup Instructions Modal */}
      <Dialog open={ollamaHelpOpen} onOpenChange={setOllamaHelpOpen}>
        <DialogContent className="max-w-lg bg-[var(--surface)] border-[var(--border)] p-6 space-y-4">
          <DialogHeader>
            <DialogTitle className="font-heading text-base font-bold text-[var(--text)] flex items-center gap-2">
              <Terminal className="h-4 w-4 text-amber-500" />
              Connect Local Ollama Instance
            </DialogTitle>
            <DialogDescription className="text-xs text-[var(--muted)]">
              Follow these three quick commands in your terminal to enable local RAG and local model generation.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 text-xs">
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--text)]">1. Launch Ollama with CORS enabled:</span>
                <button
                  type="button"
                  onClick={() => handleCopy('OLLAMA_ORIGINS="*" ollama serve', "serve")}
                  className="text-[11px] text-[var(--accent)] hover:underline flex items-center gap-1"
                >
                  {copiedCmd === "serve" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  Copy
                </button>
              </div>
              <pre className="bg-[var(--surface2)] border border-[var(--border)] p-2 rounded-lg font-mono text-[11.5px] text-[var(--text)]">
                OLLAMA_ORIGINS="*" ollama serve
              </pre>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--text)]">2. Pull embedding model:</span>
                <button
                  type="button"
                  onClick={() => handleCopy("ollama pull nomic-embed-text:latest", "embed")}
                  className="text-[11px] text-[var(--accent)] hover:underline flex items-center gap-1"
                >
                  {copiedCmd === "embed" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  Copy
                </button>
              </div>
              <pre className="bg-[var(--surface2)] border border-[var(--border)] p-2 rounded-lg font-mono text-[11.5px] text-[var(--text)]">
                ollama pull nomic-embed-text:latest
              </pre>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--text)]">3. Pull code generation model:</span>
                <button
                  type="button"
                  onClick={() => handleCopy("ollama pull qwen2.5-coder:7b", "coder")}
                  className="text-[11px] text-[var(--accent)] hover:underline flex items-center gap-1"
                >
                  {copiedCmd === "coder" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  Copy
                </button>
              </div>
              <pre className="bg-[var(--surface2)] border border-[var(--border)] p-2 rounded-lg font-mono text-[11.5px] text-[var(--text)]">
                ollama pull qwen2.5-coder:7b
              </pre>
            </div>
          </div>

          <div className="pt-2 flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setOllamaHelpOpen(false)}
              className="text-xs border-[var(--border)]"
            >
              Close
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={async () => {
                const res = await checkHealth();
                if (res.online) {
                  setOllamaHelpOpen(false);
                  toast.success("Ollama connected successfully!");
                } else {
                  toast.error("Ollama still not detected at http://localhost:11434");
                }
              }}
              className="text-xs bg-[var(--accent)] text-white hover:opacity-90"
            >
              Verify Connection
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
