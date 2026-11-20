import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface McpChunkRecord {
  id: string;
  fileName: string;
  fileType: string;
  chunkIndex: number;
  totalChunks: number;
  text: string;
  charCount: number;
}

export interface McpFileRecord {
  id: string;
  name: string;
  size: number;
  type: string;
  chunkCount: number;
  content: string;
  timestamp: number;
}

export interface McpRetrievalSpark {
  chunk: McpChunkRecord;
  similarity: number;
}

export interface McpWorkspaceState {
  id: string;
  sourceName: string;
  mode: "uploaded" | "filesystem";
  rootPath?: string;
  folderTree: string;
  files: McpFileRecord[];
  chunks: McpChunkRecord[];
  updatedAt: number;
}

const IGNORED_DIRS = new Set([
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
]);

const IGNORED_FILES = new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
  ".ds_store",
  "thumbs.db",
  ".env",
  ".env.local",
  ".env.production",
]);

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

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg"]);
const VIDEO_EXTENSIONS = new Set(["mp4", "webm", "mov"]);
const MEDIA_EXTENSIONS = new Set([...IMAGE_EXTENSIONS, ...VIDEO_EXTENSIONS]);

const MEDIA_MIME_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
};

export interface McpMediaAssetRecord {
  relativePath: string;
  fileName: string;
  mediaType: "image" | "video";
  mimeType: string;
  buffer: Buffer;
  size: number;
}

export class MediaAccessError extends Error {
  status = 403;
  constructor(message: string) {
    super(message);
    this.name = "MediaAccessError";
  }
}

export class MediaNotFoundError extends Error {
  status = 404;
  constructor(message: string) {
    super(message);
    this.name = "MediaNotFoundError";
  }
}

const MAX_SCAN_FILES = 400;
const MAX_MEDIA_SCAN_FILES = 600;
const MAX_FILE_BYTES = 1_000_000;
const DEFAULT_CHUNK_SIZE = 700;
const DEFAULT_CHUNK_OVERLAP = 120;

const workspaceStore = new Map<string, McpWorkspaceState>();
const workspaceMediaStore = new Map<string, Map<string, McpMediaAssetRecord>>();

export function isAllowedMcpPath(rawPath: string): boolean {
  const normalized = rawPath.replace(/\\/g, "/").toLowerCase();
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length === 0) return false;

  const fileName = segments[segments.length - 1];
  if (fileName === ".env.example") return true;
  if (fileName.startsWith(".")) return false;

  for (const seg of segments.slice(0, -1)) {
    if (IGNORED_DIRS.has(seg) || seg.startsWith(".")) {
      return false;
    }
  }

  if (IGNORED_FILES.has(fileName)) return false;
  if (ALLOWED_EXTENSIONLESS_FILES.has(fileName)) return true;

  const extMatch = fileName.match(/\.([a-z0-9_-]+)$/i);
  if (!extMatch) return false;

  const ext = extMatch[1].toLowerCase();
  if (BINARY_EXTENSIONS.has(ext)) return false;

  return ALLOWED_EXTENSIONS.has(ext);
}

export function sanitizeRelativePath(rawPath: string): string {
  const clean = rawPath
    .replace(/\\/g, "/")
    .split("/")
    .filter((seg) => seg && seg !== "." && seg !== "..")
    .join("/");
  return clean || "file.txt";
}

export function buildAsciiFolderTree(filePaths: string[], rootLabel = "workspace"): string {
  if (filePaths.length === 0) {
    return `${rootLabel}/\n  (empty)`;
  }

  interface TreeNode {
    dirs: Map<string, TreeNode>;
    files: string[];
  }

  const root: TreeNode = { dirs: new Map(), files: [] };

  for (const raw of filePaths.slice(0, MAX_SCAN_FILES)) {
    const clean = sanitizeRelativePath(raw);
    const parts = clean.split("/");
    let curr = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const dirName = parts[i];
      if (!curr.dirs.has(dirName)) {
        curr.dirs.set(dirName, { dirs: new Map(), files: [] });
      }
      curr = curr.dirs.get(dirName)!;
    }
    curr.files.push(parts[parts.length - 1]);
  }

  const lines: string[] = [`${rootLabel}/`];

  const renderNode = (node: TreeNode, prefix: string) => {
    const sortedDirs = Array.from(node.dirs.keys()).sort();
    const sortedFiles = [...node.files].sort();

    for (let i = 0; i < sortedDirs.length; i++) {
      const dName = sortedDirs[i];
      const isLast = i === sortedDirs.length - 1 && sortedFiles.length === 0;
      const connector = isLast ? "└── " : "├── ";
      lines.push(`${prefix}${connector}${dName}/`);
      renderNode(node.dirs.get(dName)!, `${prefix}${isLast ? "    " : "│   "}`);
    }

    for (let i = 0; i < sortedFiles.length; i++) {
      const isLast = i === sortedFiles.length - 1;
      const connector = isLast ? "└── " : "├── ";
      lines.push(`${prefix}${connector}${sortedFiles[i]}`);
    }
  };

  renderNode(root, "");
  if (filePaths.length > MAX_SCAN_FILES) {
    lines.push(`└── ... (${filePaths.length - MAX_SCAN_FILES} more files omitted)`);
  }
  return lines.join("\n");
}

export function chunkTextServer(
  text: string,
  chunkSize: number = DEFAULT_CHUNK_SIZE,
  overlap: number = DEFAULT_CHUNK_OVERLAP
): string[] {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  if (normalized.length <= chunkSize) return [normalized];

  const chunks: string[] = [];
  let startIndex = 0;

  while (startIndex < normalized.length) {
    let endIndex = startIndex + chunkSize;
    if (endIndex >= normalized.length) {
      const last = normalized.slice(startIndex).trim();
      if (last.length > 20) chunks.push(last);
      break;
    }

    const windowStart = Math.max(startIndex + Math.floor(chunkSize * 0.7), startIndex);
    const searchWindow = normalized.slice(
      windowStart,
      Math.min(endIndex + Math.floor(chunkSize * 0.2), normalized.length)
    );

    let breakOffset = -1;
    const dblNewline = searchWindow.lastIndexOf("\n\n");
    if (dblNewline !== -1) {
      breakOffset = dblNewline + 2;
    } else {
      const singleNewline = searchWindow.lastIndexOf("\n");
      if (singleNewline !== -1) {
        breakOffset = singleNewline + 1;
      } else {
        const spaceIdx = searchWindow.lastIndexOf(" ");
        if (spaceIdx !== -1) {
          breakOffset = spaceIdx + 1;
        }
      }
    }

    if (breakOffset !== -1) {
      endIndex = windowStart + breakOffset;
    }

    const piece = normalized.slice(startIndex, endIndex).trim();
    if (piece.length > 20) chunks.push(piece);
    startIndex = Math.max(startIndex + 1, endIndex - overlap);
  }

  return chunks;
}

function getAllowedBaseRoots(workspaceId = "default"): string[] {
  const roots = [path.resolve(process.cwd()), path.resolve(os.tmpdir())];
  const existing = workspaceStore.get(workspaceId);
  if (existing?.rootPath) {
    roots.push(path.resolve(existing.rootPath));
  }
  return roots;
}

export function resolveSafeFsPath(inputPath: string, workspaceId = "default"): string {
  const trimmed = (inputPath || ".").trim();
  const baseCandidate = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(process.cwd(), trimmed);

  const allowedRoots = getAllowedBaseRoots(workspaceId);
  const isInsideAllowedRoot = allowedRoots.some((root) => {
    const rel = path.relative(root, baseCandidate);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  });

  if (!isInsideAllowedRoot) {
    throw new Error(
      `Access denied: '${inputPath}' is outside authorized workspace roots.`
    );
  }

  return baseCandidate;
}

export function readFolderStructureTool(
  inputPath: string,
  options: { register?: boolean; workspaceId?: string } = {}
): { tree: string; workspace?: McpWorkspaceState } {
  const workspaceId = options.workspaceId || "default";
  const resolvedRoot = resolveSafeFsPath(inputPath, workspaceId);

  if (!fs.existsSync(resolvedRoot)) {
    throw new Error(`Directory does not exist: ${inputPath}`);
  }
  const stat = fs.statSync(resolvedRoot);
  if (!stat.isDirectory()) {
    throw new Error(`Path is not a directory: ${inputPath}`);
  }

  const collectedFiles: McpFileRecord[] = [];
  const collectedChunks: McpChunkRecord[] = [];
  const relativePaths: string[] = [];

  const walk = (dir: string) => {
    if (relativePaths.length >= MAX_SCAN_FILES) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (relativePaths.length >= MAX_SCAN_FILES) break;
      if (entry.name.startsWith(".") && entry.name !== ".env.example") continue;

      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name.toLowerCase())) continue;
        walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(resolvedRoot, full).replace(/\\/g, "/");
        if (!isAllowedMcpPath(rel)) continue;
        relativePaths.push(rel);

        if (options.register) {
          try {
            const fileStat = fs.statSync(full);
            if (fileStat.size > MAX_FILE_BYTES) continue;
            const content = fs.readFileSync(full, "utf-8");
            if (!content.trim()) continue;
            const ext = rel.split(".").pop() || "txt";
            const fileChunks = chunkTextServer(content);
            if (fileChunks.length === 0) continue;

            collectedFiles.push({
              id: `mcp-f-${collectedFiles.length + 1}`,
              name: rel,
              size: fileStat.size,
              type: ext,
              chunkCount: fileChunks.length,
              content,
              timestamp: Date.now(),
            });

            fileChunks.forEach((chunkText, idx) => {
              collectedChunks.push({
                id: `mcp-chk-${collectedChunks.length + 1}`,
                fileName: rel,
                fileType: ext,
                chunkIndex: idx + 1,
                totalChunks: fileChunks.length,
                text: chunkText,
                charCount: chunkText.length,
              });
            });
          } catch {
            // Skip unreadable or non-UTF8 files cleanly
          }
        }
      }
    }
  };

  walk(resolvedRoot);
  const rootLabel = path.basename(resolvedRoot) || "workspace";
  const tree = buildAsciiFolderTree(relativePaths, rootLabel);

  if (options.register) {
    if (collectedFiles.length === 0) {
      throw new Error(`No readable source or document files found in '${inputPath}'.`);
    }
    const state: McpWorkspaceState = {
      id: workspaceId,
      sourceName: `${rootLabel}/ (${collectedFiles.length} files)`,
      mode: "filesystem",
      rootPath: resolvedRoot,
      folderTree: tree,
      files: collectedFiles,
      chunks: collectedChunks,
      updatedAt: Date.now(),
    };
    workspaceStore.set(workspaceId, state);
    return { tree, workspace: state };
  }

  return { tree };
}

export function readFileContentTool(
  filePath: string,
  workspaceId = "default"
): { filePath: string; content: string; source: "sparks" | "filesystem" } {
  const cleanRel = sanitizeRelativePath(filePath);
  const workspace = workspaceStore.get(workspaceId);

  if (workspace) {
    const matched =
      workspace.files.find((f) => f.name === filePath || f.name === cleanRel) ||
      workspace.files.find((f) => f.name.endsWith(`/${cleanRel}`));
    if (matched) {
      return {
        filePath: matched.name,
        content: matched.content,
        source: "sparks",
      };
    }
  }

  const resolved = resolveSafeFsPath(filePath, workspaceId);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new Error(`File '${filePath}' was not found in working sparks or workspace.`);
  }
  const relForCheck = path.relative(process.cwd(), resolved).replace(/\\/g, "/");
  if (IGNORED_FILES.has(path.basename(resolved).toLowerCase()) || (!isAllowedMcpPath(relForCheck) && !workspace?.rootPath)) {
    throw new Error(`Access to '${path.basename(resolved)}' is restricted by MCP safety rules.`);
  }

  const stat = fs.statSync(resolved);
  if (stat.size > MAX_FILE_BYTES) {
    throw new Error(`File '${filePath}' exceeds ${MAX_FILE_BYTES} bytes limit.`);
  }

  return {
    filePath: relForCheck || filePath,
    content: fs.readFileSync(resolved, "utf-8"),
    source: "filesystem",
  };
}

export function registerUploadedWorkspace(opts: {
  workspaceId?: string;
  sourceName: string;
  files: Array<{
    name: string;
    size?: number;
    type?: string;
    content?: string;
  }>;
  chunks?: McpChunkRecord[];
}): McpWorkspaceState {
  const workspaceId = opts.workspaceId || "default";
  const normalizedFiles: McpFileRecord[] = [];
  const allChunks: McpChunkRecord[] = [];

  for (let i = 0; i < opts.files.length; i++) {
    const raw = opts.files[i];
    const cleanName = sanitizeRelativePath(raw.name);
    if (IGNORED_FILES.has(path.basename(cleanName).toLowerCase())) continue;

    const ext = raw.type || cleanName.split(".").pop() || "txt";
    const content = raw.content || "";
    const matchingChunks = opts.chunks?.filter(
      (c) => sanitizeRelativePath(c.fileName) === cleanName
    );

    const fileChunks: McpChunkRecord[] =
      matchingChunks && matchingChunks.length > 0
        ? matchingChunks.map((c, idx) => ({
            ...c,
            fileName: cleanName,
            chunkIndex: c.chunkIndex || idx + 1,
            totalChunks: c.totalChunks || matchingChunks.length,
          }))
        : chunkTextServer(content).map((text, idx, arr) => ({
            id: `mcp-chk-${cleanName}-${idx + 1}`,
            fileName: cleanName,
            fileType: ext,
            chunkIndex: idx + 1,
            totalChunks: arr.length,
            text,
            charCount: text.length,
          }));

    const reconstructedContent =
      content || fileChunks.map((c) => c.text).join("\n\n");

    if (!reconstructedContent.trim() && fileChunks.length === 0) continue;

    normalizedFiles.push({
      id: `mcp-f-${i + 1}`,
      name: cleanName,
      size: raw.size || reconstructedContent.length,
      type: ext,
      chunkCount: fileChunks.length,
      content: reconstructedContent,
      timestamp: Date.now(),
    });

    allChunks.push(...fileChunks);
  }

  if (normalizedFiles.length === 0 && opts.chunks && opts.chunks.length > 0) {
    // Fallback if caller supplied only chunks without file array
    const byFile = new Map<string, McpChunkRecord[]>();
    for (const c of opts.chunks) {
      const cleanName = sanitizeRelativePath(c.fileName);
      if (!byFile.has(cleanName)) byFile.set(cleanName, []);
      byFile.get(cleanName)!.push({ ...c, fileName: cleanName });
    }
    let idx = 0;
    for (const [name, list] of byFile.entries()) {
      idx++;
      normalizedFiles.push({
        id: `mcp-f-${idx}`,
        name,
        size: list.reduce((sum, item) => sum + item.charCount, 0),
        type: name.split(".").pop() || "txt",
        chunkCount: list.length,
        content: list.map((item) => item.text).join("\n\n"),
        timestamp: Date.now(),
      });
      allChunks.push(...list);
    }
  }

  if (normalizedFiles.length === 0) {
    throw new Error("No readable files were supplied to register with MCP.");
  }

  const folderTree = buildAsciiFolderTree(
    normalizedFiles.map((f) => f.name),
    opts.sourceName.replace(/\/.*$/, "") || "uploaded-workspace"
  );

  const state: McpWorkspaceState = {
    id: workspaceId,
    sourceName: opts.sourceName,
    mode: "uploaded",
    folderTree,
    files: normalizedFiles,
    chunks: allChunks,
    updatedAt: Date.now(),
  };

  workspaceStore.set(workspaceId, state);
  return state;
}

export function getMcpWorkspace(workspaceId = "default"): McpWorkspaceState | null {
  return workspaceStore.get(workspaceId) || null;
}

export function clearMcpWorkspace(workspaceId = "default"): void {
  workspaceStore.delete(workspaceId);
  workspaceMediaStore.delete(workspaceId);
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_./-]+/)
    .filter((t) => t.length >= 2);
}

export function searchWorkingSparks(
  query: string,
  topK = 5,
  workspaceId = "default"
): McpRetrievalSpark[] {
  const workspace = workspaceStore.get(workspaceId);
  if (!workspace || workspace.chunks.length === 0) return [];

  const queryTerms = tokenize(query);
  if (queryTerms.length === 0) {
    return workspace.chunks.slice(0, topK).map((chunk, i) => ({
      chunk,
      similarity: Math.max(0.5, 0.9 - i * 0.05),
    }));
  }

  const queryTermSet = new Set(queryTerms);

  // Document frequency for simple IDF weighting
  const docFreq = new Map<string, number>();
  for (const chunk of workspace.chunks) {
    const seen = new Set(tokenize(`${chunk.fileName} ${chunk.text}`));
    for (const term of queryTermSet) {
      if (seen.has(term)) {
        docFreq.set(term, (docFreq.get(term) || 0) + 1);
      }
    }
  }

  const totalDocs = workspace.chunks.length;
  const scored: McpRetrievalSpark[] = [];

  for (const chunk of workspace.chunks) {
    const fileTokens = tokenize(chunk.fileName);
    const bodyTokens = tokenize(chunk.text);
    const bodyCounts = new Map<string, number>();
    for (const t of bodyTokens) {
      bodyCounts.set(t, (bodyCounts.get(t) || 0) + 1);
    }

    let rawScore = 0;
    let matchedTerms = 0;

    for (const term of queryTermSet) {
      const tf = bodyCounts.get(term) || 0;
      const fileHit = fileTokens.some((ft) => ft.includes(term) || term.includes(ft)) ? 2.5 : 0;

      if (tf > 0 || fileHit > 0) {
        matchedTerms++;
        const df = docFreq.get(term) || 1;
        const idf = Math.log(1 + totalDocs / df);
        rawScore += (Math.min(tf, 6) * 0.6 + fileHit) * idf;
      }
    }

    if (rawScore > 0) {
      const coverageBonus = matchedTerms / queryTermSet.size;
      // Map score cleanly to [0.35, 0.99]
      const similarity = Math.min(0.99, 0.35 + coverageBonus * 0.35 + Math.min(rawScore / 12, 0.29));
      scored.push({ chunk, similarity });
    }
  }

  scored.sort((a, b) => b.similarity - a.similarity);

  if (scored.length === 0) {
    return workspace.chunks.slice(0, Math.min(topK, 3)).map((chunk, i) => ({
      chunk,
      similarity: Math.max(0.35, 0.55 - i * 0.05),
    }));
  }

  return scored.slice(0, topK);
}

export function buildMcpHybridSystemInstruction(opts: {
  workspace: McpWorkspaceState | null;
  retrievals: McpRetrievalSpark[];
  explicitFiles?: Array<{ filePath: string; content: string }>;
  mode?: "regular" | "dev";
  tone?: string;
}): string {
  const formattingRule =
    "When formatting markdown tables, limit columns to compact key-value pairs or 2-3 essential columns so they remain readable on narrow side panels and mobile screens.";

  const toneLine =
    opts.tone === "blunt"
      ? "Adopt a direct, concise, engineering-first tone."
      : opts.tone === "polite"
      ? "Adopt a warm, helpful, clear explanatory tone."
      : "Adopt a crisp, balanced technical tone.";

  const devRule =
    opts.mode === "dev"
      ? "Developer mode is active: prioritize concrete code, exact file paths, and minimal prose."
      : "";

  if (!opts.workspace && (!opts.explicitFiles || opts.explicitFiles.length === 0)) {
    return `You are an expert full-stack AI engineer inside Austech AI powered by Google Gemini + MCP. ${toneLine} ${devRule} ${formattingRule}`.trim();
  }

  const sections: string[] = [];

  if (opts.workspace?.folderTree) {
    sections.push(
      `--- MCP FOLDER STRUCTURE (${opts.workspace.sourceName}) ---\n${opts.workspace.folderTree}`
    );
  }

  if (opts.explicitFiles && opts.explicitFiles.length > 0) {
    const fileBlocks = opts.explicitFiles
      .map((f) => `[MCP FILE | Path: ${f.filePath}]\n${f.content.slice(0, 8000)}`)
      .join("\n\n---\n\n");
    sections.push(`--- MCP READ_FILE_CONTENT RESULTS ---\n${fileBlocks}`);
  }

  if (opts.retrievals.length > 0) {
    const chunkBlocks = opts.retrievals
      .map((r, i) => {
        const { chunk, similarity } = r;
        return `[WORKING SPARK ${i + 1} | File: ${chunk.fileName} | Part ${chunk.chunkIndex}/${chunk.totalChunks} | Relevance: ${(similarity * 100).toFixed(1)}%]\n${chunk.text}`;
      })
      .join("\n\n--------------------\n\n");
    sections.push(`--- MCP RETRIEVED WORKING SPARKS ---\n${chunkBlocks}`);
  }

  return `You are an expert software architect and AI engineer powered by the Austech AI Hybrid Gemini + MCP pipeline.
The MCP LocalFileServer provides persistent "working sparks" (folder structure and file excerpts) below.

Strict Grounding Rules:
1. Reference the exact file paths from the MCP working sparks when explaining behavior, bugs, or architecture.
2. Do not invent symbols or files that contradict the indexed folder structure.
3. If an answer requires reading a file not shown in the sparks, say which path from the folder structure should be inspected next.
4. ${toneLine} ${devRule}
5. ${formattingRule}

${sections.join("\n\n")}`.trim();
}

export function isAllowedMediaExtension(fileNameOrPath: string): {
  allowed: boolean;
  mediaType?: "image" | "video";
  mimeType?: string;
} {
  const clean = fileNameOrPath.replace(/\\/g, "/");
  const segments = clean.split("/").filter(Boolean);
  if (segments.length === 0) return { allowed: false };
  const baseName = segments[segments.length - 1];
  if (baseName.startsWith(".") || IGNORED_FILES.has(baseName.toLowerCase())) {
    return { allowed: false };
  }
  for (const seg of segments.slice(0, -1)) {
    if (IGNORED_DIRS.has(seg.toLowerCase()) || seg.startsWith(".")) {
      return { allowed: false };
    }
  }
  const match = baseName.match(/\.([a-z0-9]+)$/i);
  if (!match) return { allowed: false };
  const ext = match[1].toLowerCase();
  if (!MEDIA_EXTENSIONS.has(ext)) return { allowed: false };
  return {
    allowed: true,
    mediaType: VIDEO_EXTENSIONS.has(ext) ? "video" : "image",
    mimeType: MEDIA_MIME_TYPES[ext],
  };
}

export function registerUploadedMediaAssets(opts: {
  workspaceId?: string;
  assets: Array<{ path: string; base64Data: string; mimeType?: string }>;
}): McpMediaAssetRecord[] {
  const workspaceId = opts.workspaceId || "default";
  const bucket = workspaceMediaStore.get(workspaceId) || new Map<string, McpMediaAssetRecord>();
  const added: McpMediaAssetRecord[] = [];

  for (const asset of opts.assets.slice(0, 40)) {
    const cleanRel = sanitizeRelativePath(asset.path);
    const check = isAllowedMediaExtension(cleanRel);
    if (!check.allowed || !check.mediaType) continue;

    const b64Clean = asset.base64Data.replace(/^data:[^;]+;base64,/, "");
    const buffer = Buffer.from(b64Clean, "base64");
    if (buffer.length === 0 || buffer.length > 15 * 1024 * 1024) continue;

    const record: McpMediaAssetRecord = {
      relativePath: cleanRel,
      fileName: path.basename(cleanRel),
      mediaType: check.mediaType,
      mimeType: asset.mimeType || check.mimeType || "application/octet-stream",
      buffer,
      size: buffer.length,
    };
    bucket.set(cleanRel, record);
    added.push(record);
  }

  workspaceMediaStore.set(workspaceId, bucket);
  return added;
}

export function resolveUploadedMediaAsset(
  rawPath: string,
  workspaceId = "default"
): McpMediaAssetRecord | null {
  if (!rawPath || rawPath.includes("\0") || rawPath.includes("..")) {
    return null;
  }
  const normalized = rawPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const bucket = workspaceMediaStore.get(workspaceId);
  if (!bucket) return null;
  return bucket.get(normalized) || null;
}

export function resolveSafeMediaPath(
  rawPath: string,
  workspaceId = "default"
): { resolvedPath: string; mimeType: string; fileName: string; mediaType: "image" | "video" } {
  const input = (rawPath || "").trim();
  if (!input || input.includes("\0")) {
    throw new MediaAccessError("Access denied: invalid media path.");
  }

  // Reject any explicit traversal segments in URL parameter
  const rawSegments = input.replace(/\\/g, "/").split("/");
  if (rawSegments.some((seg) => seg === "..")) {
    throw new MediaAccessError("Access denied: path traversal is not permitted.");
  }

  let resolvedPath: string;
  try {
    const workspace = workspaceStore.get(workspaceId);
    if (!path.isAbsolute(input) && workspace?.rootPath) {
      const wsCandidate = path.resolve(workspace.rootPath, input);
      const wsRel = path.relative(path.resolve(workspace.rootPath), wsCandidate);
      if (!wsRel.startsWith("..") && !path.isAbsolute(wsRel) && fs.existsSync(wsCandidate)) {
        resolvedPath = wsCandidate;
      } else {
        resolvedPath = resolveSafeFsPath(input, workspaceId);
      }
    } else {
      resolvedPath = resolveSafeFsPath(input, workspaceId);
    }
  } catch {
    throw new MediaAccessError("Access denied: media path is outside authorized workspace roots.");
  }

  const allowedRoots = getAllowedBaseRoots(workspaceId);
  const matchingRoot = allowedRoots.find((root) => {
    const rel = path.relative(root, resolvedPath);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  });

  if (!matchingRoot) {
    throw new MediaAccessError("Access denied: media path is outside authorized workspace roots.");
  }

  const relFromRoot = path.relative(matchingRoot, resolvedPath).replace(/\\/g, "/");
  const relSegments = relFromRoot.split("/").filter(Boolean);
  for (const seg of relSegments) {
    if (seg.startsWith(".") || IGNORED_DIRS.has(seg.toLowerCase()) || IGNORED_FILES.has(seg.toLowerCase())) {
      throw new MediaAccessError(`Access denied: restricted path segment '${seg}'.`);
    }
  }

  const extCheck = isAllowedMediaExtension(resolvedPath);
  if (!extCheck.allowed || !extCheck.mimeType || !extCheck.mediaType) {
    throw new MediaAccessError("Access denied: unsupported or restricted media file type.");
  }

  if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isFile()) {
    throw new MediaNotFoundError(`Media file not found: ${input}`);
  }

  return {
    resolvedPath,
    mimeType: extCheck.mimeType,
    fileName: path.basename(resolvedPath),
    mediaType: extCheck.mediaType,
  };
}

export interface DiscoveredMcpMediaItem {
  type: "image" | "video";
  url: string;
  title: string;
  source: "mcp";
  mimeType: string;
  relativePath: string;
}

export function mcpFindMediaFromWorkspace(opts: {
  query?: string;
  path?: string;
  mediaType?: "all" | "image" | "video";
  limit?: number;
  workspaceId?: string;
} = {}): DiscoveredMcpMediaItem[] {
  const workspaceId = opts.workspaceId || "default";
  const requestedType = (opts.mediaType || "all").toLowerCase();
  const limit = Math.max(1, Math.min(opts.limit ?? 8, 24));
  const queryTerms = tokenize(opts.query || "");
  const workspace = workspaceStore.get(workspaceId);

  const candidates: Array<{ score: number; item: DiscoveredMcpMediaItem }> = [];
  const seenPaths = new Set<string>();

  // 1. Search uploaded MCP workspace media assets
  const uploadedBucket = workspaceMediaStore.get(workspaceId);
  if (uploadedBucket) {
    for (const asset of uploadedBucket.values()) {
      if (requestedType !== "all" && asset.mediaType !== requestedType) continue;
      const lower = asset.relativePath.toLowerCase();
      const score =
        queryTerms.length > 0
          ? queryTerms.reduce((acc, term) => acc + (lower.includes(term) ? 2 : 0), 0)
          : 1;
      if (queryTerms.length > 0 && score === 0) continue;
      seenPaths.add(asset.relativePath);
      candidates.push({
        score,
        item: {
          type: asset.mediaType,
          url: `/api/mcp/media?path=${encodeURIComponent(asset.relativePath)}&workspaceId=${encodeURIComponent(workspaceId)}`,
          title: asset.fileName,
          source: "mcp",
          mimeType: asset.mimeType,
          relativePath: asset.relativePath,
        },
      });
    }
  }

  // 2. Search filesystem workspace root (or specified directory, or public/assets if present)
  const searchRoots: string[] = [];
  if (opts.path) {
    try {
      searchRoots.push(resolveSafeFsPath(opts.path, workspaceId));
    } catch {
      // ignore invalid override root
    }
  } else {
    if (workspace?.rootPath) searchRoots.push(workspace.rootPath);
    const cwd = process.cwd();
    searchRoots.push(cwd);
  }

  let scanned = 0;
  const walkMedia = (dir: string, baseForUrl: string) => {
    if (scanned >= MAX_MEDIA_SCAN_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }

    for (const entry of entries) {
      if (scanned >= MAX_MEDIA_SCAN_FILES) break;
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name.toLowerCase())) continue;
        walkMedia(full, baseForUrl);
      } else if (entry.isFile()) {
        scanned++;
        const extCheck = isAllowedMediaExtension(entry.name);
        if (!extCheck.allowed || !extCheck.mediaType || !extCheck.mimeType) continue;
        if (requestedType !== "all" && extCheck.mediaType !== requestedType) continue;

        const rel = path.relative(baseForUrl, full).replace(/\\/g, "/");
        if (!rel || rel.startsWith("..") || seenPaths.has(rel)) continue;

        const lower = rel.toLowerCase();
        const score =
          queryTerms.length > 0
            ? queryTerms.reduce((acc, term) => acc + (lower.includes(term) ? 2 : 0), 0)
            : 1;
        if (queryTerms.length > 0 && score === 0) continue;

        seenPaths.add(rel);
        candidates.push({
          score,
          item: {
            type: extCheck.mediaType,
            url: `/api/mcp/media?path=${encodeURIComponent(rel)}${
              workspaceId !== "default" ? `&workspaceId=${encodeURIComponent(workspaceId)}` : ""
            }`,
            title: entry.name,
            source: "mcp",
            mimeType: extCheck.mimeType,
            relativePath: rel,
          },
        });
      }
    }
  };

  for (const root of Array.from(new Set(searchRoots))) {
    if (fs.existsSync(root) && fs.statSync(root).isDirectory()) {
      const baseForUrl =
        workspace?.rootPath && root === workspace.rootPath
          ? root
          : process.cwd();
      walkMedia(root, baseForUrl);
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, limit).map((c) => c.item);
}
