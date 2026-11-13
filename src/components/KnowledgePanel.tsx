import { useRef, useState } from "react";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useDocuments } from "@/hooks/useDocuments";
import { useToast } from "@/hooks/use-toast";
import { BookOpen, Upload, Trash2, Loader2, CheckCircle2, AlertCircle, FileText, FileArchive } from "lucide-react";
import JSZip from "jszip";
import { isAllowedFile } from "@/lib/localRag";

function formatSize(bytes: number | null) {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function KnowledgePanel() {
  const { documents, upload, remove } = useDocuments();
  const { toast } = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setBusy(true);
    for (const file of Array.from(files)) {
      try {
        const isZip =
          file.name.toLowerCase().endsWith(".zip") ||
          file.type === "application/zip" ||
          file.type === "application/x-zip-compressed";

        if (isZip) {
          toast({ title: "Extracting Zip Archive", description: `Unpacking ${file.name}...` });
          const zip = await JSZip.loadAsync(await file.arrayBuffer());
          const entries = Object.values(zip.files).filter(
            (entry) => !entry.dir && isAllowedFile(entry.name)
          );

          let added = 0;
          for (const entry of entries) {
            const content = await entry.async("string");
            if (content.trim().length > 15) {
              const safeName = entry.name.replace(/[/\\?%*:|"<>]/g, "_");
              const subBlob = new Blob([content], { type: "text/plain" });
              const subFile = new File([subBlob], safeName, { type: "text/plain" });
              await upload(subFile);
              added++;
            }
          }
          toast({ title: "Zip Processed", description: `Extracted & queued ${added} files from ${file.name}.` });
        } else {
          await upload(file);
          toast({ title: "Uploaded", description: `${file.name} is being processed.` });
        }
      } catch (e) {
        toast({
          title: "Upload failed",
          description: e instanceof Error ? e.message : "Unknown error",
          variant: "destructive",
        });
      }
    }
    setBusy(false);
    if (inputRef.current) inputRef.current.value = "";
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
            Upload .txt, .md, .json, .csv, or .pdf (max 5MB). The AI will use these as context.
          </p>
        </SheetHeader>

        <div className="p-4">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              void handleFiles(e.dataTransfer.files);
            }}
            className={`rounded-lg border-2 border-dashed p-6 text-center transition-colors ${
              drag ? "border-primary bg-primary/5" : "border-border"
            }`}
          >
            <Upload className="h-6 w-6 mx-auto text-muted-foreground mb-2" />
            <p className="text-sm mb-2">Drag files here or</p>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => inputRef.current?.click()}
              disabled={busy}
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Choose file"}
            </Button>
            <input
              ref={inputRef}
              type="file"
              hidden
              multiple
              accept=".zip,.txt,.md,.js,.ts,.json,.pdf,application/zip"
              onChange={(e) => handleFiles(e.target.files)}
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
