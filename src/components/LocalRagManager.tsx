import React, { useRef, useState } from "react";
import {
  FileArchive,
  Upload,
  FolderUp,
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
  FolderSearch,
  FolderTree,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useLocalRag } from "@/hooks/useLocalRag";
import {
  LOCAL_RAG_INPUT_ACCEPT,
  collectFilesFromDataTransfer,
  collectFilesFromFileList,
} from "@/lib/uploadTraversal";
import { toast } from "sonner";

interface LocalRagManagerProps {
  compact?: boolean;
  onSelectLocalModel?: () => void;
}

export function LocalRagManager({ compact = false, onSelectLocalModel }: LocalRagManagerProps) {
  const {
    index,
    isBusy,
    statusMessage,
    progressPercent,
    hybridStatus,
    checkingBackend,
    checkHealth,
    ingestFiles,
    ingestFolderPath,
    clearIndex,
  } = useLocalRag();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const [inspectOpen, setInspectOpen] = useState(false);
  const [archHelpOpen, setArchHelpOpen] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [folderPathInput, setFolderPathInput] = useState("src");

  const handleCopy = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCmd(id);
      setTimeout(() => setCopiedCmd(null), 2000);
      toast.success("Copied to clipboard");
    } catch {
      toast.error("Failed to copy");
    }
  };

  const resetInputs = () => {
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (folderInputRef.current) folderInputRef.current.value = "";
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const collected = collectFilesFromFileList(e.target.files);
    if (collected.length === 0) return;
    try {
      await ingestFiles(collected);
    } catch {
      // handled in hook
    } finally {
      resetInputs();
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    const collected = await collectFilesFromDataTransfer(e.dataTransfer);
    if (collected.length === 0) {
      toast.error("No files or folders detected in drop");
      return;
    }
    try {
      await ingestFiles(collected);
    } catch {
      // handled in hook
    }
  };

  const handleScanFolderPath = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderPathInput.trim() || isBusy) return;
    try {
      await ingestFolderPath(folderPathInput);
    } catch {
      // handled in hook
    }
  };

  if (compact) {
    return (
      <div className="flex items-center gap-1.5">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={LOCAL_RAG_INPUT_ACCEPT}
          className="hidden"
          onChange={handleFileChange}
        />
        <input
          ref={folderInputRef}
          type="file"
          multiple
          webkitdirectory=""
          directory=""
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
          title="Upload .zip codebase or documents to MCP Working Sparks"
        >
          <FileArchive className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>{index ? "Sparks Loaded" : "Upload Zip / Code"}</span>
          {index && (
            <Badge variant="secondary" className="ml-1 px-1.5 py-0 text-[10px] font-mono">
              {index.totalChunks}
            </Badge>
          )}
        </Button>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => folderInputRef.current?.click()}
          disabled={isBusy}
          className="h-8 gap-1 rounded-lg border-[var(--border)] bg-[var(--surface2)] px-2 text-xs font-medium hover:bg-[var(--surface)] hover:text-[var(--text)] transition-colors"
          title="Upload a folder to MCP Working Sparks"
        >
          <FolderUp className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span className="hidden sm:inline">Folder</span>
        </Button>

        {index && (
          <button
            type="button"
            onClick={() => setInspectOpen(true)}
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--muted)] hover:bg-[var(--surface2)] hover:text-[var(--text)] transition-colors"
            title="Inspect MCP folder tree & working sparks"
          >
            <Eye className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={LOCAL_RAG_INPUT_ACCEPT}
        className="hidden"
        onChange={handleFileChange}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        directory=""
        className="hidden"
        onChange={handleFileChange}
      />

      {/* Header & MCP + Gemini Status Card */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 shadow-[var(--shadow)] space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3 border-b border-[var(--border)]">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent)]/10 text-[var(--accent)]">
              <Cpu className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-heading text-sm font-semibold text-[var(--text)]">
                  Hybrid MCP + Gemini Context Pipeline
                </h3>
                <span className="rounded-full bg-[var(--accent)]/10 px-2 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
                  LocalFileServer MCP
                </span>
              </div>
              <p className="text-xs text-[var(--muted)]">
                Decoupled MCP <code className="font-mono text-[11px] text-[var(--text)]">working sparks</code> file state paired with server-side Gemini (<code className="font-mono text-[11px] text-[var(--text)]">gemini-4-hydrogen</code>).
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 self-start sm:self-auto">
            {hybridStatus?.online && hybridStatus.geminiConfigured ? (
              <Badge variant="outline" className="gap-1 border-emerald-500/30 bg-emerald-500/10 text-emerald-500 text-[11px]">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                MCP + Gemini Online
              </Badge>
            ) : hybridStatus?.online ? (
              <button
                type="button"
                onClick={() => setArchHelpOpen(true)}
                className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-medium text-amber-500 hover:bg-amber-500/20 transition-colors cursor-pointer"
              >
                <AlertTriangle className="h-3 w-3" />
                MCP Ready · Set GEMINI_API_KEY
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setArchHelpOpen(true)}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface2)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--muted)] hover:text-[var(--text)] transition-colors cursor-pointer"
              >
                <Terminal className="h-3 w-3" />
                Architecture Info
              </button>
            )}

            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-[var(--muted)] hover:text-[var(--text)]"
              onClick={() => void checkHealth()}
              disabled={checkingBackend}
              title="Refresh MCP & Gemini backend status"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${checkingBackend ? "animate-spin" : ""}`} />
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
                Drop a folder, repository zip, or documents
              </p>
              <p className="text-xs text-[var(--muted)] max-w-md mx-auto">
                Extracts <code className="font-mono text-[11px]">.zip</code>, folders, <code className="font-mono text-[11px]">.ts/.js/.py</code>, <code className="font-mono text-[11px]">.md</code>, <code className="font-mono text-[11px]">.json</code>, and <code className="font-mono text-[11px]">.pdf</code> into persistent MCP Working Sparks (skips <code className="font-mono text-[11px]">node_modules</code> & locks).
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
                Select Files or Zip
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => folderInputRef.current?.click()}
                disabled={isBusy}
                className="h-8 text-xs gap-1.5 border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--surface2)] shadow-sm"
              >
                <FolderUp className="h-3.5 w-3.5 text-[var(--accent)]" />
                Select Folder
              </Button>
            </div>
          </div>
        </div>

        {/* Direct MCP Local Folder Scanner (read_folder_structure) */}
        <form
          onSubmit={handleScanFolderPath}
          className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface2)]/60 p-2.5"
        >
          <div className="flex items-center gap-2 px-1.5 text-xs font-medium text-[var(--muted)] shrink-0">
            <FolderSearch className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>MCP Path:</span>
          </div>
          <input
            type="text"
            value={folderPathInput}
            onChange={(e) => setFolderPathInput(e.target.value)}
            placeholder="e.g. src or ./mcp_server"
            className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 font-mono text-xs text-[var(--text)] placeholder-[var(--muted)] outline-none focus:border-[var(--accent)]"
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={isBusy || !folderPathInput.trim()}
            className="h-8 text-xs gap-1.5 border-[var(--border)] bg-[var(--surface)] shrink-0"
          >
            <FolderTree className="h-3.5 w-3.5 text-[var(--accent)]" />
            Scan via read_folder_structure
          </Button>
        </form>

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
                  <div className="text-xs font-semibold text-[var(--text)] flex items-center gap-1.5 flex-wrap">
                    <span>{index.sourceName}</span>
                    <Badge variant="secondary" className="text-[10px] px-1.5 font-mono">
                      {index.files.length} files
                    </Badge>
                    <Badge variant="secondary" className="text-[10px] px-1.5 font-mono">
                      {index.totalChunks} sparks
                    </Badge>
                  </div>
                  <p className="text-[11px] text-[var(--muted)]">
                    Indexed in MCP LocalFileServer · Ready for {index.llmModel}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                {onSelectLocalModel && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      localStorage.setItem("austech_active_model", "gemini/hybrid-mcp");
                      window.dispatchEvent(new Event("austech_model_change"));
                      onSelectLocalModel();
                    }}
                    className="h-7 text-[11px] gap-1 border-[var(--border)]"
                  >
                    <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                    Query with Gemini + MCP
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
                  Inspect Sparks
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

      {/* Sparks & Folder Tree Inspector Dialog */}
      <Dialog open={inspectOpen} onOpenChange={setInspectOpen}>
        <DialogContent className="max-w-2xl max-h-[85vh] flex flex-col p-0 bg-[var(--surface)] border-[var(--border)]">
          <DialogHeader className="p-5 pb-3 border-b border-[var(--border)]">
            <DialogTitle className="font-heading text-base font-bold text-[var(--text)] flex items-center gap-2">
              <Layers className="h-4 w-4 text-[var(--accent)]" />
              MCP Working Sparks ({index?.totalChunks || 0})
            </DialogTitle>
            <DialogDescription className="text-xs text-[var(--muted)]">
              Source: <span className="font-mono text-[var(--text)]">{index?.sourceName}</span> · Managed by LocalFileServer MCP
            </DialogDescription>
          </DialogHeader>

          <Tabs defaultValue="sparks" className="flex-1 flex flex-col min-h-0">
            <div className="px-5 pt-3">
              <TabsList className="bg-[var(--surface2)] border border-[var(--border)]">
                <TabsTrigger value="sparks" className="text-xs gap-1.5">
                  <FileCode className="h-3.5 w-3.5" />
                  Chunks ({index?.totalChunks || 0})
                </TabsTrigger>
                <TabsTrigger value="tree" className="text-xs gap-1.5">
                  <FolderTree className="h-3.5 w-3.5" />
                  Folder Structure
                </TabsTrigger>
              </TabsList>
            </div>

            <TabsContent value="sparks" className="flex-1 min-h-0 mt-0">
              <ScrollArea className="h-[55vh] p-5">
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
            </TabsContent>

            <TabsContent value="tree" className="flex-1 min-h-0 mt-0">
              <ScrollArea className="h-[55vh] p-5">
                <pre className="font-mono text-xs bg-[var(--bg)] p-4 rounded-xl border border-[var(--border)] text-[var(--text)] overflow-x-auto leading-relaxed">
                  {index?.folderTree || "No folder tree available."}
                </pre>
              </ScrollArea>
            </TabsContent>
          </Tabs>
        </DialogContent>
      </Dialog>

      {/* Hybrid MCP + Gemini Architecture Dialog */}
      <Dialog open={archHelpOpen} onOpenChange={setArchHelpOpen}>
        <DialogContent className="max-w-lg bg-[var(--surface)] border-[var(--border)] p-6 space-y-4">
          <DialogHeader>
            <DialogTitle className="font-heading text-base font-bold text-[var(--text)] flex items-center gap-2">
              <Terminal className="h-4 w-4 text-[var(--accent)]" />
              Hybrid MCP + Gemini Architecture
            </DialogTitle>
            <DialogDescription className="text-xs text-[var(--muted)]">
              File & folder state is decoupled into the MCP server (<code className="font-mono">filesystem_mcp.py</code> & <code className="font-mono">/api/mcp/*</code>), while reasoning runs server-side via Google GenAI (<code className="font-mono">@google/genai</code>).
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 text-xs">
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--text)]">1. Optional Standalone Python MCP Server:</span>
                <button
                  type="button"
                  onClick={() => handleCopy("python3 mcp_server/filesystem_mcp.py", "py-mcp")}
                  className="text-[11px] text-[var(--accent)] hover:underline flex items-center gap-1"
                >
                  {copiedCmd === "py-mcp" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  Copy
                </button>
              </div>
              <pre className="bg-[var(--surface2)] border border-[var(--border)] p-2 rounded-lg font-mono text-[11.5px] text-[var(--text)] overflow-x-auto">
                python3 mcp_server/filesystem_mcp.py
              </pre>
            </div>

            <div className="space-y-1">
              <span className="font-semibold text-[var(--text)]">2. Server Environment Variable:</span>
              <p className="text-[11px] text-[var(--muted)]">
                Ensure <code className="font-mono text-[var(--text)]">GEMINI_API_KEY</code> is configured in your server environment (never exposed to browser clients).
              </p>
            </div>

            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface2)] p-3 text-[11px] space-y-1 text-[var(--muted)]">
              <div><strong className="text-[var(--text)]">Active Tools:</strong> <code className="font-mono">read_folder_structure</code>, <code className="font-mono">read_file_content</code>, <code className="font-mono">search_workspace_sparks</code></div>
              <div><strong className="text-[var(--text)]">Gemini Configured:</strong> {hybridStatus?.geminiConfigured ? "Yes" : "No (set GEMINI_API_KEY on server)"}</div>
            </div>
          </div>

          <div className="pt-2 flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setArchHelpOpen(false)}
              className="text-xs border-[var(--border)]"
            >
              Close
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={async () => {
                const res = await checkHealth();
                if (res.online && res.geminiConfigured) {
                  setArchHelpOpen(false);
                  toast.success("MCP + Gemini backend is online and configured!");
                } else if (res.online) {
                  toast.info("MCP server is online; set GEMINI_API_KEY on server to enable inference.");
                } else {
                  toast.error("Unable to reach /api/mcp/status");
                }
              }}
              className="text-xs bg-[var(--accent)] text-white hover:opacity-90"
            >
              Verify Backend
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
