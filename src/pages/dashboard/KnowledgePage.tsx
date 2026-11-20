import { useRef, useState } from "react";
import {
  Upload, FolderUp, Trash2, Loader2, CheckCircle2, AlertCircle, FileText, BookOpen,
  Sparkles, Layers, Cpu, Eye, ExternalLink, FileArchive, Terminal,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useDocuments, type DocumentRow } from "@/hooks/useDocuments";
import { useToast } from "@/hooks/use-toast";
import { LocalRagManager } from "@/components/LocalRagManager";
import {
  KNOWLEDGE_INPUT_ACCEPT,
  collectFilesFromDataTransfer,
  collectFilesFromFileList,
  prepareKnowledgeUploads,
  type CollectedFile,
} from "@/lib/uploadTraversal";
import { useNavigate } from "react-router-dom";

function formatSize(bytes: number | null) {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export default function KnowledgePage() {
  const { documents, isSignedIn, upload, remove, refresh, loading } = useDocuments();
  const { toast } = useToast();
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [inspectDoc, setInspectDoc] = useState<DocumentRow | null>(null);

  const resetInputs = () => {
    if (inputRef.current) inputRef.current.value = "";
    if (folderInputRef.current) folderInputRef.current.value = "";
  };

  const processCollectedFiles = async (collected: CollectedFile[]) => {
    if (collected.length === 0) return;

    if (!isSignedIn) {
      toast({
        title: "Sign in required",
        description: "Please sign in to upload documents or folders to Cloud Knowledge Base.",
        variant: "destructive",
      });
      resetInputs();
      return;
    }

    setBusy(true);
    try {
      const { filesToUpload, skippedEmpty, skippedIgnored, unsupportedFiles, zipArchivesExpanded } =
        await prepareKnowledgeUploads(collected);

      if (filesToUpload.length === 0) {
        const reason =
          unsupportedFiles.length > 0
            ? `Unsupported format: ${unsupportedFiles.join(", ")}`
            : skippedEmpty > 0
            ? "Selected files are empty."
            : skippedIgnored > 0
            ? "Only ignored artifacts or unsupported binaries were found."
            : "No readable files found.";
        toast({
          title: "Nothing to upload",
          description: reason,
          variant: "destructive",
        });
        return;
      }

      let added = 0;
      const failures: string[] = [];

      for (const item of filesToUpload) {
        try {
          await upload(item.file, { relativePath: item.relativePath, skipRefresh: true });
          added++;
        } catch (e) {
          failures.push(e instanceof Error ? e.message : "Upload failed");
        }
      }

      await refresh();

      if (added > 0) {
        const suffix = failures.length > 0 ? ` (${failures.length} failed)` : "";
        toast({
          title: zipArchivesExpanded > 0 ? "Archive & Files Queued" : "Uploaded & Queued",
          description: `Queued ${added} file${added === 1 ? "" : "s"} for 1536-dim vector embeddings${suffix}.`,
        });
      } else {
        toast({
          title: "Upload failed",
          description: failures[0] || "Could not upload selected files.",
          variant: "destructive",
        });
      }
    } catch (e) {
      toast({
        title: "Upload failed",
        description: e instanceof Error ? e.message : "Unknown error",
        variant: "destructive",
      });
    } finally {
      setBusy(false);
      resetInputs();
    }
  };

  const handleLoadSampleKnowledge = async () => {
    if (!isSignedIn) {
      toast({
        title: "Sign in required",
        description: "Please sign in to seed documents into the Cloud Knowledge Base.",
        variant: "destructive",
      });
      return;
    }

    const sampleText = `# Austech AI / Qwen-Gemini Hybrid Architecture

## 1. Overview
The Austech AI platform orchestrates multi-model inference by combining Google Gemini's low-latency multimodal streaming with Alibaba Qwen's deep parameter reasoning capabilities.

## 2. Ingestion Pipeline & Embeddings
- Chunk size: 500 tokens with 50-token semantic overlap.
- Embedding model: 1536-dimensional dense vector embeddings.
- Storage: Supabase pgvector with HNSW index for sub-15ms nearest-neighbor recall.
- Hybrid search combines full-text BM25 scoring with cosine similarity using Reciprocal Rank Fusion (RRF).

## 3. Citations Protocol
Every response synthesized against this document references chunks using strict metadata tags: filename, page number, and similarity confidence score.`;

    const blob = new Blob([sampleText], { type: "text/markdown" });
    const file = new File([blob], "austech_architecture_reference.md", { type: "text/markdown" });
    setBusy(true);
    try {
      await upload(file);
      toast({ title: "Sample Document Seeded", description: "austech_architecture_reference.md added with pgvector embeddings." });
    } catch (e) {
      toast({
        title: "Failed to seed sample document",
        description: e instanceof Error ? e.message : "Unknown error",
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto p-6 sm:p-8 lg:p-10 space-y-8 pb-12">
      {/* Header */}
      <header className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 border-b border-[var(--border)] pb-6">
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent)] mb-1">
            <span>✦</span> Vector Document Ingestion
          </div>
          <h1 className="font-heading text-2xl sm:text-3xl font-bold tracking-tight text-[var(--text)]">
            Knowledge Base & Citations
          </h1>
          <p className="text-sm text-[var(--muted)] mt-1.5 leading-relaxed max-w-2xl">
            Ingest documents into 1536-dim embeddings stored via Supabase Vector (<code className="font-mono text-xs">pgvector</code>) with hybrid reciprocal rank fusion.
          </p>
        </div>

        <Button
          onClick={handleLoadSampleKnowledge}
          variant="outline"
          size="sm"
          disabled={busy}
          className="gap-2 text-xs border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shrink-0"
        >
          <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
          Seed Architecture Doc
        </Button>
      </header>

      {/* Tabs Switcher: Local RAG vs Cloud Knowledge */}
      <Tabs defaultValue="local" className="space-y-6">
        <TabsList className="bg-[var(--surface2)] border border-[var(--border)] p-1 rounded-xl">
          <TabsTrigger value="local" className="text-xs gap-1.5 data-[state=active]:bg-[var(--surface)] data-[state=active]:text-[var(--text)]">
            <FileArchive className="h-3.5 w-3.5 text-[var(--accent)]" />
            MCP Working Sparks (Gemini & Zip)
          </TabsTrigger>
          <TabsTrigger value="cloud" className="text-xs gap-1.5 data-[state=active]:bg-[var(--surface)] data-[state=active]:text-[var(--text)]">
            <Cpu className="h-3.5 w-3.5 text-emerald-500" />
            Cloud Knowledge Base (pgvector)
          </TabsTrigger>
        </TabsList>

        <TabsContent value="local" className="space-y-6 focus:outline-none">
          <LocalRagManager onSelectLocalModel={() => navigate("/dashboard/chat")} />
        </TabsContent>

        <TabsContent value="cloud" className="space-y-6 focus:outline-none">
          {/* Vector Engine Telemetry Banner */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface2)] p-4 text-xs">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--accent)]/15 text-[var(--accent)]">
            <Cpu className="h-4 w-4" />
          </div>
          <div>
            <span className="font-semibold text-[var(--text)]">Vector Pipeline Active</span>
            <p className="text-[11px] text-[var(--muted)]">
              1536-dim dense vectors · Cosine similarity · Hybrid BM25 rank fusion
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="text-[10px] bg-[var(--surface)] border-[var(--border)] text-emerald-500">
            HNSW Index: Online
          </Badge>
          <Badge variant="outline" className="text-[10px] bg-[var(--surface)] border-[var(--border)] text-[var(--accent)]">
            Citations: Interactive
          </Badge>
        </div>
      </div>

      {/* Upload Dropzone */}
      <div
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={async (e) => {
          e.preventDefault();
          e.stopPropagation();
          setDrag(false);
          const collected = await collectFilesFromDataTransfer(e.dataTransfer);
          await processCollectedFiles(collected);
        }}
        onClick={() => inputRef.current?.click()}
        className={`border-2 border-dashed rounded-2xl p-8 text-center cursor-pointer transition-all duration-150 ${
          drag
            ? "border-[var(--accent)] bg-[var(--surface2)]"
            : "border-[var(--border)] bg-[var(--surface)] hover:border-[var(--muted)]"
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={KNOWLEDGE_INPUT_ACCEPT}
          className="hidden"
          onChange={(e) => void processCollectedFiles(collectFilesFromFileList(e.target.files))}
        />
        <input
          ref={folderInputRef}
          type="file"
          multiple
          webkitdirectory=""
          directory=""
          className="hidden"
          onChange={(e) => void processCollectedFiles(collectFilesFromFileList(e.target.files))}
        />
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--surface2)] text-[var(--accent)] mb-3">
          {busy ? <Loader2 className="h-6 w-6 animate-spin" /> : <Upload className="h-6 w-6" />}
        </div>
        <h3 className="font-heading text-sm font-semibold text-[var(--text)] mb-1">
          {busy ? "Chunking & Generating Vector Embeddings…" : "Drag or choose documents, zips, or folders"}
        </h3>
        <p className="text-xs text-[var(--muted)] mb-4">
          Supported: PDF, Markdown, Text, JSON, CSV, Code files, .zip archives, and folders (up to 5MB each)
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              inputRef.current?.click();
            }}
            className="h-8 text-xs gap-1.5"
          >
            <Upload className="h-3.5 w-3.5" />
            Choose Files / Zip
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              folderInputRef.current?.click();
            }}
            className="h-8 text-xs gap-1.5 border-[var(--border)]"
          >
            <FolderUp className="h-3.5 w-3.5 text-[var(--accent)]" />
            Choose Folder
          </Button>
        </div>
      </div>

      {/* Documents List */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="font-heading text-sm font-semibold text-[var(--text)]">
            Indexed Documents ({documents.length})
          </h2>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-6 w-6 animate-spin text-[var(--muted)]" />
          </div>
        ) : documents.length === 0 ? (
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-8 text-center text-xs text-[var(--muted)]">
            No documents indexed yet. Upload reference material or click "Seed Architecture Doc" above.
          </div>
        ) : (
          <div className="grid gap-2.5 sm:grid-cols-2">
            {documents.map((doc: DocumentRow) => (
              <div
                key={doc.id}
                className="flex items-start justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-sm hover:border-[var(--muted)] transition-all"
              >
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--surface2)] text-[var(--accent)]">
                    <FileText className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-[var(--text)]">{doc.file_name}</p>
                    <div className="flex items-center gap-2 mt-1">
                      <span className="text-[11px] text-[var(--muted)] font-mono">{formatSize(doc.size_bytes)}</span>
                      {doc.status === "ready" && (
                        <Badge variant="outline" className="border-emerald-500/30 text-emerald-500 bg-emerald-500/10 text-[10px] py-0 px-1.5 flex items-center gap-1">
                          <CheckCircle2 className="h-2.5 w-2.5" /> Indexed
                        </Badge>
                      )}
                      {doc.status === "processing" && (
                        <Badge variant="outline" className="border-amber-500/30 text-amber-500 bg-amber-500/10 text-[10px] py-0 px-1.5 flex items-center gap-1">
                          <Loader2 className="h-2.5 w-2.5 animate-spin" /> Embedding
                        </Badge>
                      )}
                      {doc.status === "error" && (
                        <Badge variant="outline" className="border-red-500/30 text-red-500 bg-red-500/10 text-[10px] py-0 px-1.5 flex items-center gap-1">
                          <AlertCircle className="h-2.5 w-2.5" /> Error
                        </Badge>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1">
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-8 w-8 text-[var(--muted)] hover:text-[var(--text)]"
                    onClick={() => setInspectDoc(doc)}
                    title="Inspect Chunks"
                  >
                    <Eye className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-8 w-8 text-[var(--muted)] hover:text-red-500"
                    onClick={async () => {
                      await remove(doc.id);
                      toast({ title: "Document removed from index" });
                    }}
                    title="Delete"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </TabsContent>
  </Tabs>

      {/* Chunk Inspector Dialog */}
      <Dialog open={!!inspectDoc} onOpenChange={(open) => !open && setInspectDoc(null)}>
        <DialogContent className="max-w-md bg-[var(--surface)] border-[var(--border)] p-6 space-y-4">
          <DialogHeader>
            <DialogTitle className="font-heading text-base font-bold text-[var(--text)] truncate">
              {inspectDoc?.file_name}
            </DialogTitle>
            <DialogDescription className="text-xs text-[var(--muted)]">
              Vector Ingestion & Chunk Metadata Inspector
            </DialogDescription>
          </DialogHeader>

          {inspectDoc && (
            <div className="space-y-3 text-xs leading-relaxed text-[var(--text)]">
              <div className="rounded-xl bg-[var(--surface2)] p-3 space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-[var(--muted)]">Status:</span>
                  <span className="font-semibold text-emerald-500 capitalize">{inspectDoc.status}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--muted)]">Size:</span>
                  <span>{formatSize(inspectDoc.size_bytes)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--muted)]">Vector Dimensions:</span>
                  <span className="font-mono">1536 (Float32)</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--muted)]">Indexed On:</span>
                  <span>{new Date(inspectDoc.created_at).toLocaleString()}</span>
                </div>
              </div>

              <p className="text-[var(--muted)] text-[11.5px]">
                When questions related to this file are submitted in Chat, relevant chunks are dynamically extracted and rendered as clickable citation chips with page numbers and confidence scores.
              </p>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
