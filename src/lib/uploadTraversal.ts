import JSZip from "jszip";
import { isAllowedFile } from "@/lib/localRag";

export interface CollectedFile {
  file: File;
  relativePath: string;
}

export const KNOWLEDGE_ALLOWED_EXTENSIONS = [
  ".txt",
  ".md",
  ".markdown",
  ".json",
  ".csv",
  ".tsv",
  ".pdf",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".py",
  ".html",
  ".htm",
  ".css",
  ".scss",
  ".sass",
  ".less",
  ".sql",
  ".sh",
  ".bash",
  ".zsh",
  ".yaml",
  ".yml",
  ".xml",
  ".toml",
  ".ini",
  ".cfg",
  ".conf",
  ".log",
  ".go",
  ".rs",
  ".java",
  ".c",
  ".cpp",
  ".h",
  ".hpp",
  ".php",
  ".rb",
  ".swift",
  ".kt",
  ".vue",
  ".svelte",
  ".astro",
  ".graphql",
  ".gql",
  ".prisma",
] as const;

export const KNOWLEDGE_INPUT_ACCEPT = [
  ".zip",
  "application/zip",
  "application/x-zip-compressed",
  ...KNOWLEDGE_ALLOWED_EXTENSIONS,
].join(",");

export const LOCAL_RAG_INPUT_ACCEPT = [
  ".zip",
  "application/zip",
  "application/x-zip-compressed",
  ...KNOWLEDGE_ALLOWED_EXTENSIONS,
].join(",");

// Minimal interfaces for File System Access / Drag-and-Drop Directory Entries
export interface FileSystemEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath?: string;
}

export interface FileSystemFileEntryLike extends FileSystemEntryLike {
  file: (success: (file: File) => void, error?: (err: unknown) => void) => void;
}

export interface FileSystemDirectoryReaderLike {
  readEntries: (
    success: (entries: FileSystemEntryLike[]) => void,
    error?: (err: unknown) => void
  ) => void;
}

export interface FileSystemDirectoryEntryLike extends FileSystemEntryLike {
  createReader: () => FileSystemDirectoryReaderLike;
}

export function normalizeRelativePath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/^\.\//, "")
    .replace(/\/{2,}/g, "/");
}

function stripControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    out += value.charCodeAt(i) < 32 ? "_" : value[i];
  }
  return out;
}

export function sanitizeDocumentName(rawName: string): string {
  const normalized = normalizeRelativePath(rawName)
    .split("/")
    .filter((seg) => seg !== "" && seg !== "." && seg !== "..")
    .map((seg) => stripControlChars(seg).replace(/[?%*:|"<>#]/g, "_").trim())
    .filter(Boolean)
    .join("/");
  return normalized || "document.txt";
}

export function isZipFile(file: File): boolean {
  const lower = file.name.toLowerCase();
  return (
    lower.endsWith(".zip") ||
    file.type === "application/zip" ||
    file.type === "application/x-zip-compressed" ||
    file.type === "multipart/x-zip"
  );
}

export function isKnowledgeSupportedFile(fileName: string): boolean {
  const lower = fileName.toLowerCase().trim();
  const baseName = lower.split("/").pop() || lower;
  if (baseName === ".env.example") return true;
  return KNOWLEDGE_ALLOWED_EXTENSIONS.some((ext) => baseName.endsWith(ext));
}

export function getKnowledgeMimeType(file: File, fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".csv")) return "text/csv";
  // Browsers frequently misclassify TypeScript (.ts) as video/mp2t or leave code extensions blank
  if (file.type && file.type.startsWith("text/")) {
    return file.type;
  }
  return "text/plain;charset=utf-8";
}

export function collectFilesFromFileList(
  files: FileList | File[] | null | undefined
): CollectedFile[] {
  if (!files) return [];
  const arr = Array.from(files);
  return arr
    .filter((f) => f && f.name)
    .map((file) => {
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
      return {
        file,
        relativePath: normalizeRelativePath(rel && rel.length > 0 ? rel : file.name),
      };
    });
}

async function readAllDirectoryEntries(
  reader: FileSystemDirectoryReaderLike
): Promise<FileSystemEntryLike[]> {
  const all: FileSystemEntryLike[] = [];
  // Per spec, readEntries may return batches (e.g. 100 items in Chromium) until it returns []
  while (true) {
    const batch = await new Promise<FileSystemEntryLike[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (!batch || batch.length === 0) break;
    all.push(...batch);
  }
  return all;
}

export async function traverseFileSystemEntry(
  entry: FileSystemEntryLike,
  parentPath: string = ""
): Promise<CollectedFile[]> {
  if (entry.isFile) {
    const fileEntry = entry as FileSystemFileEntryLike;
    const file = await new Promise<File>((resolve, reject) => {
      fileEntry.file(resolve, reject);
    });
    const rawRel = entry.fullPath
      ? normalizeRelativePath(entry.fullPath)
      : normalizeRelativePath(parentPath ? `${parentPath}/${file.name}` : file.name);
    return [{ file, relativePath: rawRel || file.name }];
  }

  if (entry.isDirectory) {
    const dirEntry = entry as FileSystemDirectoryEntryLike;
    const reader = dirEntry.createReader();
    const childEntries = await readAllDirectoryEntries(reader);
    const nextParent = entry.fullPath
      ? normalizeRelativePath(entry.fullPath)
      : normalizeRelativePath(parentPath ? `${parentPath}/${entry.name}` : entry.name);

    const results: CollectedFile[] = [];
    for (const child of childEntries) {
      const nested = await traverseFileSystemEntry(child, nextParent);
      results.push(...nested);
    }
    return results;
  }

  return [];
}

/**
 * Collects files recursively from a drag-and-drop DataTransfer object,
 * supporting dropped folders, nested directories, zip archives, and files.
 */
export async function collectFilesFromDataTransfer(
  dataTransfer: DataTransfer | null | undefined
): Promise<CollectedFile[]> {
  if (!dataTransfer) return [];

  const items = dataTransfer.items;
  if (items && items.length > 0) {
    const collected: CollectedFile[] = [];
    let usedEntryApi = false;

    const entries: FileSystemEntryLike[] = [];
    const fallbackFiles: File[] = [];

    for (const item of Array.from(items)) {
      if (item.kind !== "file") continue;
      const getAsEntry = (
        item as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntryLike | null }
      ).webkitGetAsEntry;
      const entry = typeof getAsEntry === "function" ? getAsEntry.call(item) : null;
      if (entry) {
        usedEntryApi = true;
        entries.push(entry);
      } else {
        const f = item.getAsFile();
        if (f) fallbackFiles.push(f);
      }
    }

    if (usedEntryApi) {
      for (const entry of entries) {
        try {
          const traversed = await traverseFileSystemEntry(entry);
          collected.push(...traversed);
        } catch (err) {
          console.warn("[uploadTraversal] Failed to traverse dropped entry:", entry.name, err);
        }
      }
      for (const f of fallbackFiles) {
        collected.push({ file: f, relativePath: normalizeRelativePath(f.name) });
      }
      if (collected.length > 0) {
        return collected;
      }
    }
  }

  return collectFilesFromFileList(dataTransfer.files);
}

export function inferUploadSourceName(items: CollectedFile[]): string {
  if (items.length === 0) return "Upload";
  if (items.length === 1) return items[0].relativePath || items[0].file.name;

  const firstSegs = new Set(
    items
      .map((item) => {
        const parts = normalizeRelativePath(item.relativePath).split("/");
        return parts.length > 1 ? parts[0] : "";
      })
      .filter(Boolean)
  );

  if (firstSegs.size === 1) {
    const [folderName] = Array.from(firstSegs);
    return `${folderName}/ (${items.length} files)`;
  }

  return `${items.length} files`;
}

export interface PreparedKnowledgeUpload {
  filesToUpload: CollectedFile[];
  skippedIgnored: number;
  skippedEmpty: number;
  unsupportedFiles: string[];
  zipArchivesExpanded: number;
}

async function readFileAsArrayBuffer(file: Blob): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === "function") {
    return file.arrayBuffer();
  }
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read file bytes"));
    reader.readAsArrayBuffer(file);
  });
}

/**
 * Expands any .zip archives and filters folder/multi-file selections into
 * validated uploadable File entries for the Cloud Knowledge Base.
 */
export async function prepareKnowledgeUploads(
  collected: CollectedFile[]
): Promise<PreparedKnowledgeUpload> {
  const filesToUpload: CollectedFile[] = [];
  const unsupportedFiles: string[] = [];
  let skippedIgnored = 0;
  let skippedEmpty = 0;
  let zipArchivesExpanded = 0;

  const isBatchOrFolder =
    collected.length > 1 || collected.some((item) => item.relativePath.includes("/"));

  for (const item of collected) {
    const { file, relativePath } = item;

    if (isZipFile(file)) {
      zipArchivesExpanded++;
      const zip = await JSZip.loadAsync(await readFileAsArrayBuffer(file));
      const entries = Object.values(zip.files).filter((entry) => !entry.dir);

      for (const entry of entries) {
        const cleanPath = normalizeRelativePath(entry.name);
        if (!isAllowedFile(cleanPath) || !isKnowledgeSupportedFile(cleanPath)) {
          skippedIgnored++;
          continue;
        }

        const isPdf = cleanPath.toLowerCase().endsWith(".pdf");
        if (isPdf) {
          const buffer = await entry.async("arraybuffer");
          if (buffer.byteLength === 0) {
            skippedEmpty++;
            continue;
          }
          const pdfFile = new File([buffer], cleanPath, { type: "application/pdf" });
          filesToUpload.push({ file: pdfFile, relativePath: cleanPath });
        } else {
          const content = await entry.async("string");
          if (!content || content.trim().length === 0) {
            skippedEmpty++;
            continue;
          }
          const textFile = new File([content], cleanPath, { type: "text/plain;charset=utf-8" });
          filesToUpload.push({ file: textFile, relativePath: cleanPath });
        }
      }
      continue;
    }

    if (isBatchOrFolder) {
      if (!isAllowedFile(relativePath) || !isKnowledgeSupportedFile(relativePath)) {
        skippedIgnored++;
        continue;
      }
      if (file.size === 0) {
        skippedEmpty++;
        continue;
      }
      filesToUpload.push({ file, relativePath });
    } else {
      if (!isKnowledgeSupportedFile(file.name)) {
        unsupportedFiles.push(file.name);
        continue;
      }
      if (file.size === 0) {
        skippedEmpty++;
        continue;
      }
      filesToUpload.push({ file, relativePath });
    }
  }

  return {
    filesToUpload,
    skippedIgnored,
    skippedEmpty,
    unsupportedFiles,
    zipArchivesExpanded,
  };
}
