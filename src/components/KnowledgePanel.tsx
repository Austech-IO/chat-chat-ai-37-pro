import { useRef, useState } from "react";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useDocuments } from "@/hooks/useDocuments";
import { useToast } from "@/hooks/use-toast";
import {
  BookOpen,
  Upload,
  FolderUp,
  Trash2,
  Loader2,
  CheckCircle2,
  AlertCircle,
  FileText,
} from "lucide-react";
import {
  KNOWLEDGE_INPUT_ACCEPT,
  collectFilesFromDataTransfer,
  collectFilesFromFileList,
  prepareKnowledgeUploads,
  type CollectedFile,
} from "@/lib/uploadTraversal";

function formatSize(bytes: number | null) {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function KnowledgePanel() {
  const { documents, isSignedIn, upload, remove, refresh } = useDocuments();
  const { toast } = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);

  const resetInputs = () => {
    if (inputRef.current) inputRef.current.value = "";
    if (folderInputRef.current) folderInputRef.current.value = "";
  };

  const processCollectedFiles = async (collected: CollectedFile[]) => {
    if (collected.length === 0) return;

    if (!isSignedIn) {
      toast({
        title: "Sign in required",
        description: "Please sign in to upload documents or folders to the Knowledge Base.",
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
        const suffix =
          failures.length > 0 ? ` (${failures.length} failed)` : "";
        const sourceDesc =
          zipArchivesExpanded > 0
            ? `Extracted & queued ${added} file${added === 1 ? "" : "s"}${suffix}.`
            : `Queued ${added} file${added === 1 ? "" : "s"} for processing${suffix}.`;
        toast({ title: "Upload Complete", description: sourceDesc });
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

  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-9 w-9"
          aria-label="Knowledge base"
          title="Knowledge base"
        >
          <BookOpen className="h-4 w-4" />
        </Button>
      </SheetTrigger>
      <SheetContent side="right" className="w-full sm:max-w-md flex flex-col p-0">
        <SheetHeader className="p-4 border-b border-border">
          <SheetTitle>Knowledge base</SheetTitle>
          <p className="text-xs text-muted-foreground">
            Upload documents, source code, .zip archives, or folders (max 5MB/file). The AI will use these as context.
          </p>
        </SheetHeader>

        <div className="p-4">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={async (e) => {
              e.preventDefault();
              e.stopPropagation();
              setDrag(false);
              const collected = await collectFilesFromDataTransfer(e.dataTransfer);
              await processCollectedFiles(collected);
            }}
            className={`rounded-lg border-2 border-dashed p-6 text-center transition-colors ${
              drag ? "border-primary bg-primary/5" : "border-border"
            }`}
          >
            <Upload className="h-6 w-6 mx-auto text-muted-foreground mb-2" />
            <p className="text-sm mb-3">Drag files, zips, or folders here</p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => inputRef.current?.click()}
                disabled={busy}
                className="gap-1.5"
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                Choose files
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => folderInputRef.current?.click()}
                disabled={busy}
                className="gap-1.5"
              >
                <FolderUp className="h-3.5 w-3.5" />
                Choose folder
              </Button>
            </div>
            <input
              ref={inputRef}
              type="file"
              hidden
              multiple
              accept={KNOWLEDGE_INPUT_ACCEPT}
              onChange={(e) => void processCollectedFiles(collectFilesFromFileList(e.target.files))}
            />
            <input
              ref={folderInputRef}
              type="file"
              hidden
              multiple
              webkitdirectory=""
              directory=""
              onChange={(e) => void processCollectedFiles(collectFilesFromFileList(e.target.files))}
            />
          </div>
        </div>

        <ScrollArea className="flex-1">
          <div className="p-4 pt-0 space-y-2">
            {documents.length === 0 && (
              <p className="text-xs text-muted-foreground text-center py-6">No documents yet.</p>
            )}
            {documents.map((d) => (
              <div
                key={d.id}
                className="flex items-center gap-2 rounded-md border border-border p-2.5 text-sm"
              >
                <FileText className="h-4 w-4 text-muted-foreground shrink-0" />
                <div className="flex-1 min-w-0">
                  <div className="truncate font-medium">{d.file_name}</div>
                  <div className="text-xs text-muted-foreground flex items-center gap-1.5">
                    {d.status === "ready" && (
                      <>
                        <CheckCircle2 className="h-3 w-3 text-green-500" /> Ready
                      </>
                    )}
                    {(d.status === "queued" || d.status === "processing") && (
                      <>
                        <Loader2 className="h-3 w-3 animate-spin" /> Processing
                      </>
                    )}
                    {d.status === "error" && (
                      <>
                        <AlertCircle className="h-3 w-3 text-destructive" />
                        <span className="truncate" title={d.error ?? ""}>
                          {d.error ?? "Error"}
                        </span>
                      </>
                    )}
                    {d.size_bytes && <span>· {formatSize(d.size_bytes)}</span>}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 shrink-0"
                  onClick={() => remove(d.id)}
                  aria-label={`Delete ${d.file_name}`}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))}
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}
