import JSZip from "jszip";
import { consumeSseStream } from "@/lib/chatStream";
import type { ChatContext } from "@/features/memory/types";
import type { MediaAttachment, MediaStatusEvent } from "@/types/media";

export interface DocumentChunk {
  id: string;
  fileName: string;
  fileType: string;
  chunkIndex: number;
  totalChunks: number;
  text: string;
  charCount: number;
  embedding?: number[];
}

export interface IngestedFileSummary {
  id: string;
  name: string;
  size: number;
  type: string;
  chunkCount: number;
  timestamp: number;
}

export interface LocalRagIndex {
  sourceName: string;
  files: IngestedFileSummary[];
  chunks: DocumentChunk[];
  totalChunks: number;
  indexedAt: number;
  embeddingModel: string;
  llmModel: string;
  folderTree?: string;
  mcpSynced?: boolean;
  rootPath?: string;
}

export interface RetrievalResult {
  chunk: DocumentChunk;
  similarity: number;
}

export interface OllamaStatus {
  online: boolean;
  version?: string;
  availableModels: string[];
  hasEmbeddingModel: boolean;
  hasLlmModel: boolean;
  error?: string;
}

export interface HybridBackendStatus {
  online: boolean;
  mcpServer: string;
  tools: string[];
  geminiConfigured: boolean;
  geminiModel: string;
  activeWorkspace: {
    id: string;
    sourceName: string;
    mode: "uploaded" | "filesystem";
    rootPath?: string;
    folderTree: string;
    fileCount: number;
    chunkCount: number;
    updatedAt: number;
    files: IngestedFileSummary[];
  } | null;
  error?: string;
}

export class HybridApiError extends Error {
  status: number;
  rawBody: string;

  constructor(status: number, rawBody: string, message: string) {
    super(message);
    this.name = "HybridApiError";
    this.status = status;
    this.rawBody = rawBody;
  }
}

export const DEFAULT_HYBRID_CONFIG = {
  mcpServerName: "LocalFileServer",
  embeddingModel: "mcp-working-sparks",
  llmModel: "gemini-4-hydrogen",
  topK: 5,
  chunkSize: 700,
  chunkOverlap: 120,
};

export const DEFAULT_OLLAMA_CONFIG = {
  baseUrl: "http://localhost:11434",
  embeddingModel: "nomic-embed-text:latest",
  llmModel: "qwen2.5-coder:7b",
  topK: 4,
  chunkSize: 700,
  chunkOverlap: 120,
};

// Ignored folders and files in zip archives
const IGNORED_DIRS = [
  "node_modules",
  ".git",
  ".svn",
  ".hg",
  "dist",
  "build",
  ".next",
  ".nuxt",
  "coverage",
  "__pycache__",
  ".pytest_cache",
  ".turbo",
  ".cache",
  ".vscode",
  ".idea",
  "vendor",
  "bin",
  "obj",
];

const IGNORED_FILES = [
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
  ".ds_store",
  "thumbs.db",
  ".env",
  ".env.local",
  ".env.production",
];

const BINARY_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "bmp", "tiff",
  "mp4", "webm", "mov", "avi", "mkv",
  "mp3", "wav", "ogg", "flac", "m4a",
  "exe", "dll", "so", "dylib", "wasm", "bin", "o", "a", "lib",
  "zip", "tar", "gz", "7z", "rar", "bz2", "xz",
  "pyc", "pyd", "class", "jar",
  "woff", "woff2", "ttf", "eot", "otf",
]);

const ALLOWED_EXTENSIONS = new Set([
  "txt", "md", "markdown", "mdown",
  "csv", "tsv", "log", "ini", "cfg", "conf",
  "js", "jsx", "mjs", "cjs",
  "ts", "tsx", "mts", "cts",
  "json", "jsonc", "json5",
  "pdf",
  "html", "htm", "css", "scss", "sass", "less",
  "vue", "svelte", "astro",
  "py", "pyw", "java", "c", "cpp", "h", "hpp", "cc", "cxx",
  "rs", "go", "php", "rb", "swift", "kt", "kts", "dart",
  "sql", "sh", "bash", "zsh", "yaml", "yml", "toml", "xml",
  "graphql", "gql", "prisma", "proto", "env.example",
]);

const ALLOWED_EXTENSIONLESS_FILES = new Set([
  "readme",
  "license",
  "changelog",
  "dockerfile",
  "makefile",
  "procfile",
]);

/**
 * Text chunking utility that breaks down large file contents into
 * manageable chunks (500-800 characters) with overlap to preserve context.
 */
export function chunkText(
  text: string,
  chunkSize: number = DEFAULT_HYBRID_CONFIG.chunkSize,
  overlap: number = DEFAULT_HYBRID_CONFIG.chunkOverlap
): string[] {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  if (normalized.length <= chunkSize) {
    return [normalized];
  }

  const chunks: string[] = [];
  let startIndex = 0;

  while (startIndex < normalized.length) {
    let endIndex = startIndex + chunkSize;

    if (endIndex >= normalized.length) {
      const lastChunk = normalized.slice(startIndex).trim();
      if (lastChunk.length > 20) {
        chunks.push(lastChunk);
      }
      break;
    }

    const searchWindow = normalized.slice(
      Math.max(startIndex + Math.floor(chunkSize * 0.7), startIndex),
      Math.min(endIndex + Math.floor(chunkSize * 0.2), normalized.length)
    );

    let breakOffset = -1;

    const dblNewlineIdx = searchWindow.lastIndexOf("\n\n");
    if (dblNewlineIdx !== -1) {
      breakOffset = dblNewlineIdx + 2;
    } else {
      const newlineIdx = searchWindow.lastIndexOf("\n");
      if (newlineIdx !== -1) {
        breakOffset = newlineIdx + 1;
      } else {
        const sentenceMatch = searchWindow.search(/([.;?!])\s+[A-Z0-9]/i);
        if (sentenceMatch !== -1) {
          breakOffset = sentenceMatch + 2;
        } else {
          const spaceIdx = searchWindow.lastIndexOf(" ");
          if (spaceIdx !== -1) {
            breakOffset = spaceIdx + 1;
          }
        }
      }
    }

    if (breakOffset !== -1) {
      const windowStart = Math.max(startIndex + Math.floor(chunkSize * 0.7), startIndex);
      endIndex = windowStart + breakOffset;
    }

    const chunk = normalized.slice(startIndex, endIndex).trim();
    if (chunk.length > 20) {
      chunks.push(chunk);
    }

    startIndex = Math.max(startIndex + 1, endIndex - overlap);
  }

  return chunks;
}

/**
 * Filter and validate whether a file inside a zip or direct upload is allowed.
 */
export function isAllowedFile(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/").toLowerCase();
  const segments = normalized.split("/");
  const fileName = segments[segments.length - 1];

  if (fileName === ".env.example") {
    return true;
  }

  if (fileName.startsWith(".")) {
    return false;
  }

  for (const seg of segments.slice(0, -1)) {
    if (IGNORED_DIRS.includes(seg) || seg.startsWith(".")) {
      return false;
    }
  }

  if (IGNORED_FILES.includes(fileName)) {
    return false;
  }

  if (ALLOWED_EXTENSIONLESS_FILES.has(fileName)) {
    return true;
  }

  const extMatch = fileName.match(/\.([a-z0-9_-]+)$/i);
  if (!extMatch) {
    return false;
  }

  const ext = extMatch[1].toLowerCase();
  if (BINARY_EXTENSIONS.has(ext)) {
    return false;
  }

  return ALLOWED_EXTENSIONS.has(ext);
}

/**
 * Builds an ASCII directory tree from extracted file paths for MCP structure visualization.
 */
export function buildFolderTree(filePaths: string[], rootLabel = "workspace"): string {
  if (filePaths.length === 0) {
    return `${rootLabel}/\n  (empty)`;
  }

  interface TreeNode {
    dirs: Map<string, TreeNode>;
    files: string[];
  }

  const root: TreeNode = { dirs: new Map(), files: [] };

  for (const raw of filePaths.slice(0, 400)) {
    const clean = raw.replace(/\\/g, "/").replace(/^\/+/, "");
    const parts = clean.split("/").filter(Boolean);
    if (parts.length === 0) continue;

    let curr = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const dir = parts[i];
      if (!curr.dirs.has(dir)) {
        curr.dirs.set(dir, { dirs: new Map(), files: [] });
      }
      curr = curr.dirs.get(dir)!;
    }
    curr.files.push(parts[parts.length - 1]);
  }

  const lines: string[] = [`${rootLabel}/`];

  const render = (node: TreeNode, prefix: string) => {
    const dirs = Array.from(node.dirs.keys()).sort();
    const files = [...node.files].sort();

    for (let i = 0; i < dirs.length; i++) {
      const dirName = dirs[i];
      const isLast = i === dirs.length - 1 && files.length === 0;
      lines.push(`${prefix}${isLast ? "└── " : "├── "}${dirName}/`);
      render(node.dirs.get(dirName)!, `${prefix}${isLast ? "    " : "│   "}`);
    }

    for (let i = 0; i < files.length; i++) {
      const isLast = i === files.length - 1;
      lines.push(`${prefix}${isLast ? "└── " : "├── "}${files[i]}`);
    }
  };

  render(root, "");
  return lines.join("\n");
}

/**
 * Basic PDF text sanitizer / stream extractor without heavy canvas dependencies.
 */
function extractBasicPdfText(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let raw = "";
  const chunkSize = 16384;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    raw += String.fromCharCode.apply(null, Array.from(chunk));
  }

  const textTokens: string[] = [];
  const tjRegex = /\(([^)]+)\)\s*Tj/g;
  let match: RegExpExecArray | null;
  while ((match = tjRegex.exec(raw)) !== null) {
    if (match[1].trim().length > 0) {
      textTokens.push(match[1]);
    }
  }

  if (textTokens.length > 0) {
    return textTokens.join(" ");
  }

  const printableStrings = raw.match(/[\x20-\x7E\t\r\n]{5,}/g);
  if (printableStrings && printableStrings.length > 0) {
    return printableStrings
      .filter((s) => !s.startsWith("/Filter") && !s.startsWith("endstream") && !s.startsWith("/Type"))
      .join("\n")
      .slice(0, 50000);
  }

  return "PDF content extracted.";
}

export interface CollectedUploadFile {
  file: File;
  relativePath: string;
}

export type RagUploadInput = File | File[] | FileList | CollectedUploadFile[];

function isCollectedUploadFile(item: File | CollectedUploadFile): item is CollectedUploadFile {
  return (
    typeof item === "object" &&
    item !== null &&
    "file" in item &&
    "relativePath" in item &&
    item.file instanceof File
  );
}

function normalizeUploadInput(input: RagUploadInput): CollectedUploadFile[] {
  if (input instanceof File) {
    const rel = (input as File & { webkitRelativePath?: string }).webkitRelativePath;
    return [{ file: input, relativePath: (rel || input.name).replace(/\\/g, "/").replace(/^\/+/, "") }];
  }
  const items = Array.from(input as ArrayLike<File | CollectedUploadFile>);
  return items.map((item) => {
    if (isCollectedUploadFile(item)) {
      return {
        file: item.file,
        relativePath: (item.relativePath || item.file.name).replace(/\\/g, "/").replace(/^\/+/, ""),
      };
    }
    const rel = (item as File & { webkitRelativePath?: string }).webkitRelativePath;
    return {
      file: item,
      relativePath: (rel || item.name).replace(/\\/g, "/").replace(/^\/+/, ""),
    };
  });
}

function isZipUpload(file: File): boolean {
  const lower = file.name.toLowerCase();
  return (
    lower.endsWith(".zip") ||
    file.type === "application/zip" ||
    file.type === "application/x-zip-compressed" ||
    file.type === "multipart/x-zip"
  );
}

function appendFileChunks(
  filePath: string,
  fileSize: number,
  content: string,
  files: IngestedFileSummary[],
  chunks: DocumentChunk[],
  fileContents: Record<string, string>
): boolean {
  if (!content || content.trim().length === 0) return false;

  const fileChunks = chunkText(content);
  if (fileChunks.length === 0) return false;

  const ext = filePath.split(".").pop() || "txt";
  fileContents[filePath] = content;

  files.push({
    id: `f-${Math.random().toString(36).substring(2, 9)}`,
    name: filePath,
    size: fileSize || content.length,
    type: ext,
    chunkCount: fileChunks.length,
    timestamp: Date.now(),
  });

  fileChunks.forEach((cText, idx) => {
    chunks.push({
      id: `chk-${Math.random().toString(36).substring(2, 9)}`,
      fileName: filePath,
      fileType: ext,
      chunkIndex: idx + 1,
      totalChunks: fileChunks.length,
      text: cText,
      charCount: cText.length,
    });
  });

  return true;
}

async function readBlobAsArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") {
    return blob.arrayBuffer();
  }
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read file bytes"));
    reader.readAsArrayBuffer(blob);
  });
}

async function readBlobAsText(blob: Blob): Promise<string> {
  if (typeof blob.text === "function") {
    return blob.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read file text"));
    reader.readAsText(blob);
  });
}

/**
 * Extracts and chunks files from a .zip, single file, multiple files, or folder upload.
 */
export async function extractAndChunkFiles(
  input: RagUploadInput,
  onProgress?: (status: string, percent?: number) => void
): Promise<{
  sourceName: string;
  files: IngestedFileSummary[];
  chunks: DocumentChunk[];
  fileContents: Record<string, string>;
  folderTree: string;
}> {
  const collected = normalizeUploadInput(input);
  if (collected.length === 0) {
    throw new Error("No files were selected for indexing.");
  }

  const chunks: DocumentChunk[] = [];
  const files: IngestedFileSummary[] = [];
  const fileContents: Record<string, string> = {};

  const isMultiOrFolder =
    collected.length > 1 || collected.some((item) => item.relativePath.includes("/"));

  let processedSteps = 0;
  const totalSteps = collected.length;

  for (const { file, relativePath } of collected) {
    processedSteps++;

    if (isZipUpload(file)) {
      onProgress?.(`Extracting zip archive ${file.name}...`, 15);
      const arrayBuffer = await readBlobAsArrayBuffer(file);
      const zip = await JSZip.loadAsync(arrayBuffer);

      const entries = Object.values(zip.files).filter(
        (entry) => !entry.dir && isAllowedFile(entry.name)
      );

      if (entries.length === 0 && collected.length === 1) {
        throw new Error("No readable text or code files found in the zip archive.");
      }

      let entryIdx = 0;
      const totalEntries = entries.length || 1;
      for (const entry of entries) {
        entryIdx++;
        const pct = Math.round(15 + (entryIdx / totalEntries) * 55);
        onProgress?.(`Indexing ${entry.name} (${entryIdx}/${totalEntries})...`, pct);

        try {
          const content = entry.name.toLowerCase().endsWith(".pdf")
            ? extractBasicPdfText(await entry.async("arraybuffer"))
            : await entry.async("string");
          appendFileChunks(entry.name, content.length, content, files, chunks, fileContents);
        } catch (err) {
          console.warn(`[localRag] Skipped unreadable entry: ${entry.name}`, err);
        }
      }
      continue;
    }

    if (isMultiOrFolder && !isAllowedFile(relativePath)) {
      continue;
    }

    const pct = Math.round(15 + (processedSteps / totalSteps) * 55);
    onProgress?.(`Reading ${relativePath} (${processedSteps}/${totalSteps})...`, pct);

    try {
      const content = relativePath.toLowerCase().endsWith(".pdf")
        ? extractBasicPdfText(await readBlobAsArrayBuffer(file))
        : await readBlobAsText(file);

      const appended = appendFileChunks(relativePath, file.size, content, files, chunks, fileContents);
      if (!appended && !isMultiOrFolder) {
        throw new Error(`The file ${file.name} is empty or unreadable.`);
      }
    } catch (err) {
      if (!isMultiOrFolder) {
        throw err instanceof Error ? err : new Error(String(err));
      }
      console.warn(`[localRag] Skipped unreadable file: ${relativePath}`, err);
    }
  }

  if (chunks.length === 0) {
    throw new Error(
      isMultiOrFolder
        ? "No readable text, document, or code files found in the selected folder/files."
        : "No extractable text chunks could be produced from the selected upload."
    );
  }

  let sourceName = collected[0].relativePath;
  if (collected.length > 1 || collected[0].relativePath.includes("/")) {
    const roots = new Set(
      collected
        .map((c) => {
          const parts = c.relativePath.split("/");
          return parts.length > 1 ? parts[0] : "";
        })
        .filter(Boolean)
    );
    if (roots.size === 1) {
      sourceName = `${Array.from(roots)[0]}/ (${files.length} files)`;
    } else {
      sourceName = `${files.length} files`;
    }
  }

  const folderTree = buildFolderTree(
    files.map((f) => f.name),
    sourceName.replace(/\/.*$/, "") || "workspace"
  );

  return {
    sourceName,
    files,
    chunks,
    fileContents,
    folderTree,
  };
}

/**
 * Checks the server-side MCP LocalFileServer + Gemini hybrid backend status.
 */
export async function checkHybridBackendStatus(): Promise<HybridBackendStatus> {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3000);
    const resp = await fetch("/api/mcp/status", { signal: controller.signal });
    clearTimeout(timeoutId);

    if (resp.ok) {
      return (await resp.json()) as HybridBackendStatus;
    }

    const errText = await resp.text().catch(() => "");
    return {
      online: false,
      mcpServer: "LocalFileServer",
      tools: [],
      geminiConfigured: false,
      geminiModel: DEFAULT_HYBRID_CONFIG.llmModel,
      activeWorkspace: null,
      error: errText || `Backend status check returned HTTP ${resp.status}`,
    };
  } catch (err) {
    return {
      online: false,
      mcpServer: "LocalFileServer",
      tools: [],
      geminiConfigured: false,
      geminiModel: DEFAULT_HYBRID_CONFIG.llmModel,
      activeWorkspace: null,
      error:
        err instanceof Error
          ? err.message
          : "Unable to reach /api/mcp/status backend endpoint.",
    };
  }
}

/**
 * Registers extracted workspace files and chunks as persistent MCP Working Sparks on the server.
 */
export async function registerWorkspaceWithMcp(opts: {
  sourceName: string;
  files: IngestedFileSummary[];
  chunks: DocumentChunk[];
  fileContents: Record<string, string>;
}): Promise<{ ok: boolean; folderTree: string; fileCount: number; chunkCount: number }> {
  const payload = {
    sourceName: opts.sourceName,
    files: opts.files.map((f) => ({
      name: f.name,
      size: f.size,
      type: f.type,
      content: opts.fileContents[f.name] || "",
    })),
    chunks: opts.chunks,
  };

  const resp = await fetch("/api/mcp/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(errText || `Failed to register workspace with MCP (${resp.status})`);
  }

  return (await resp.json()) as {
    ok: boolean;
    folderTree: string;
    fileCount: number;
    chunkCount: number;
  };
}

/**
 * Invokes MCP read_folder_structure(path) on the server to scan & register a local directory.
 */
export async function scanFolderWithMcp(folderPath: string): Promise<{
  tree: string;
  index: LocalRagIndex;
}> {
  const resp = await fetch("/api/mcp/tools/read_folder_structure", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: folderPath, register: true }),
  });

  if (!resp.ok) {
    const raw = await resp.text().catch(() => "");
    let msg = raw;
    try {
      const parsed = JSON.parse(raw) as { error?: { message?: string } };
      msg = parsed.error?.message || raw;
    } catch {
      // keep raw
    }
    throw new Error(msg || `MCP read_folder_structure failed (${resp.status})`);
  }

  const data = (await resp.json()) as {
    tree: string;
    workspace: {
      sourceName: string;
      rootPath?: string;
      folderTree: string;
      files: IngestedFileSummary[];
      chunks: DocumentChunk[];
      totalChunks: number;
    };
  };

  return {
    tree: data.tree,
    index: {
      sourceName: data.workspace.sourceName,
      files: data.workspace.files,
      chunks: data.workspace.chunks,
      totalChunks: data.workspace.totalChunks,
      indexedAt: Date.now(),
      embeddingModel: DEFAULT_HYBRID_CONFIG.embeddingModel,
      llmModel: DEFAULT_HYBRID_CONFIG.llmModel,
      folderTree: data.workspace.folderTree,
      rootPath: data.workspace.rootPath,
      mcpSynced: true,
    },
  };
}

/**
 * Invokes MCP read_file_content(filePath) against active working sparks or server path.
 */
export async function readFileWithMcp(filePath: string): Promise<{
  filePath: string;
  content: string;
  source: "sparks" | "filesystem";
}> {
  const resp = await fetch("/api/mcp/tools/read_file_content", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filePath }),
  });

  if (!resp.ok) {
    const raw = await resp.text().catch(() => "");
    throw new Error(raw || `MCP read_file_content failed (${resp.status})`);
  }

  return (await resp.json()) as {
    filePath: string;
    content: string;
    source: "sparks" | "filesystem";
  };
}

export async function clearMcpWorkspaceBackend(): Promise<void> {
  try {
    await fetch("/api/mcp/clear", { method: "DELETE" });
  } catch {
    // Ignore transient network errors on clear
  }
}

/**
 * Client-side lexical TF-IDF / path matching working-sparks retrieval (no external Ollama required).
 */
export function retrieveSparksLocally(
  query: string,
  chunks: DocumentChunk[],
  topK: number = DEFAULT_HYBRID_CONFIG.topK
): RetrievalResult[] {
  if (!query.trim() || chunks.length === 0) return [];

  const tokenize = (s: string) =>
    s
      .toLowerCase()
      .split(/[^a-z0-9_./-]+/)
      .filter((t) => t.length >= 2);

  const terms = Array.from(new Set(tokenize(query)));
  if (terms.length === 0) {
    return chunks.slice(0, topK).map((chunk, i) => ({
      chunk,
      similarity: Math.max(0.45, 0.85 - i * 0.06),
    }));
  }

  const scored: RetrievalResult[] = [];
  for (const chunk of chunks) {
    const lowerFile = chunk.fileName.toLowerCase();
    const lowerBody = chunk.text.toLowerCase();
    let score = 0;
    let matched = 0;

    for (const term of terms) {
      const inFile = lowerFile.includes(term) ? 2.5 : 0;
      let count = 0;
      let pos = lowerBody.indexOf(term);
      while (pos !== -1 && count < 6) {
        count++;
        pos = lowerBody.indexOf(term, pos + term.length);
      }
      if (inFile > 0 || count > 0) {
        matched++;
        score += inFile + count * 0.7;
      }
    }

    if (score > 0) {
      const similarity = Math.min(0.99, 0.35 + (matched / terms.length) * 0.35 + Math.min(score / 12, 0.29));
      scored.push({ chunk, similarity });
    }
  }

  scored.sort((a, b) => b.similarity - a.similarity);

  if (scored.length === 0) {
    return chunks.slice(0, Math.min(topK, 3)).map((chunk, i) => ({
      chunk,
      similarity: Math.max(0.35, 0.52 - i * 0.05),
    }));
  }

  return scored.slice(0, topK);
}

/**
 * Streams response from the server-side Hybrid Gemini + MCP endpoint (/api/gemini/hybrid).
 */
export async function streamGeminiHybridGeneration(opts: {
  query: string;
  messages?: Array<{ role: "user" | "assistant"; content: string }>;
  mode?: "regular" | "dev";
  tone?: string;
  model?: string;
  signal?: AbortSignal;
  onContext?: (ctx: ChatContext) => void;
  onMedia?: (media: MediaAttachment[]) => void;
  onMediaStatus?: (status: MediaStatusEvent) => void;
  onReasoning?: (delta: string) => void;
  onChunk: (token: string) => void;
}): Promise<{ text: string; media: MediaAttachment[]; receivedDone: boolean }> {
  const resp = await fetch("/api/gemini/hybrid", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query: opts.query,
      messages: opts.messages,
      mode: opts.mode,
      tone: opts.tone,
      model: opts.model,
      topK: DEFAULT_HYBRID_CONFIG.topK,
    }),
    signal: opts.signal,
  });

  if (!resp.ok) {
    const rawBody = await resp.text().catch(() => "");
    let msg = `Hybrid Gemini + MCP request failed (${resp.status})`;
    try {
      const parsed = JSON.parse(rawBody) as { error?: { message?: string } | string };
      if (typeof parsed.error === "string") msg = parsed.error;
      else if (parsed.error?.message) msg = parsed.error.message;
    } catch {
      if (rawBody.trim()) msg = rawBody.trim();
    }
    throw new HybridApiError(resp.status, rawBody, msg);
  }

  const reader = resp.body?.getReader();
  if (!reader) {
    throw new Error("Hybrid Gemini response stream is unavailable.");
  }

  let fullText = "";
  let mediaItems: MediaAttachment[] = [];
  const { receivedDone } = await consumeSseStream(reader, {
    onContext: opts.onContext,
    onReasoning: opts.onReasoning,
    onMediaStatus: opts.onMediaStatus,
    onMedia: (items) => {
      mediaItems = items;
      opts.onMedia?.(items);
    },
    onToken: (token) => {
      fullText += token;
      opts.onChunk(token);
    },
  });

  return { text: fullText, media: mediaItems, receivedDone };
}

/**
 * Computes Cosine Similarity between two numerical vectors.
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a || !b || a.length !== b.length || a.length === 0) return 0;
  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  if (normA === 0 || normB === 0) return 0;
  return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Legacy helper retained for compatibility with pure unit tests and optional local Ollama inspection.
 */
export async function checkOllamaHealth(
  baseUrl: string = DEFAULT_OLLAMA_CONFIG.baseUrl
): Promise<OllamaStatus> {
  const cleanBase = baseUrl.replace(/\/+$/, "");

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2500);

    const resp = await fetch(`${cleanBase}/api/tags`, {
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (resp.ok) {
      const json = await resp.json();
      const models = Array.isArray(json.models)
        ? json.models.map((m: { name?: string }) => m.name || "")
        : [];

      return {
        online: true,
        availableModels: models,
        hasEmbeddingModel: models.some((m: string) =>
          m.toLowerCase().includes("nomic-embed-text")
        ),
        hasLlmModel: models.some((m: string) =>
          m.toLowerCase().includes("qwen2.5-coder")
        ),
      };
    }
  } catch {
    // Offline
  }

  return {
    online: false,
    availableModels: [],
    hasEmbeddingModel: false,
    hasLlmModel: false,
    error: `Ollama not detected at ${baseUrl}. Hybrid MCP + Gemini mode operates without requiring Ollama.`,
  };
}

/**
 * Constructs the strict system prompt injecting retrieved context chunks.
 */
export function buildRagSystemPrompt(retrievals: RetrievalResult[]): string {
  const formattingRule =
    "When formatting markdown tables, limit columns to compact key-value pairs or 2-3 essential columns so they stay legible on narrow side panels and mobile screens.";

  if (retrievals.length === 0) {
    return `You are an expert full-stack AI engineer and code assistant. Answer the user's inquiry accurately and concisely with production-grade code. ${formattingRule}`;
  }

  const contextSnippets = retrievals
    .map((r, i) => {
      const { chunk, similarity } = r;
      return `[CONTEXT CHUNK ${i + 1} | File: ${chunk.fileName} | Part ${chunk.chunkIndex}/${chunk.totalChunks} | Similarity: ${(similarity * 100).toFixed(1)}%]\n${chunk.text}`;
    })
    .join("\n\n--------------------\n\n");

  return `You are an expert software engineer and AI workspace assistant powered by Hybrid Gemini + MCP.
Use the following retrieved working sparks extracted from the user's uploaded repository/documents to answer their question accurately.

Strict Grounding Rules:
1. Prioritize and cite the provided files and code snippets accurately when answering.
2. When referencing code or architectural patterns, mention the relevant file name (e.g., "[File: ${retrievals[0]?.chunk.fileName || "file"}]").
3. If the context does not contain enough information to fully resolve the question, state clearly what is missing and extrapolate cleanly based on standard software engineering practices.
4. Output concise, production-ready code with syntax highlighting.
5. ${formattingRule}

--- RETRIEVED CONTEXT START ---
${contextSnippets}
--- RETRIEVED CONTEXT END ---`;
}

// Local Storage Persistence for Workspace Index
const LOCAL_RAG_STORAGE_KEY = "austech_local_rag_index_v1";

export function saveLocalRagIndex(index: LocalRagIndex | null): void {
  if (!index) {
    localStorage.removeItem(LOCAL_RAG_STORAGE_KEY);
    return;
  }
  try {
    localStorage.setItem(LOCAL_RAG_STORAGE_KEY, JSON.stringify(index));
  } catch (err) {
    console.warn("[localRag] Could not persist index to localStorage (size exceeded):", err);
  }
}

export function loadLocalRagIndex(): LocalRagIndex | null {
  try {
    const raw = localStorage.getItem(LOCAL_RAG_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as LocalRagIndex;
  } catch {
    return null;
  }
}
