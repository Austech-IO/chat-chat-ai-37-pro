import JSZip from "jszip";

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
  "js", "jsx", "mjs", "cjs",
  "ts", "tsx", "mts", "cts",
  "json", "jsonc", "json5",
  "pdf",
  "html", "htm", "css", "scss", "sass", "less",
  "py", "pyw", "java", "c", "cpp", "h", "hpp", "cc", "cxx",
  "rs", "go", "php", "rb", "swift", "kt", "kts", "dart",
  "sql", "sh", "bash", "zsh", "yaml", "yml", "toml", "xml",
  "graphql", "gql", "prisma", "proto", "env.example",
]);

/**
 * Text chunking utility that breaks down large file contents into
 * manageable chunks (500-800 characters) with overlap to preserve context.
 */
export function chunkText(
  text: string,
  chunkSize: number = DEFAULT_OLLAMA_CONFIG.chunkSize,
  overlap: number = DEFAULT_OLLAMA_CONFIG.chunkOverlap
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

    // Try to find a natural break near endIndex
    // 1. Paragraph boundary (\n\n)
    // 2. Line boundary (\n)
    // 3. Sentence boundary (. or ; or ? or !)
    // 4. Word boundary (space)
    const searchWindow = normalized.slice(
      Math.max(startIndex + Math.floor(chunkSize * 0.7), startIndex),
      Math.min(endIndex + Math.floor(chunkSize * 0.2), normalized.length)
    );

    let breakOffset = -1;

    // Check for double newline
    const dblNewlineIdx = searchWindow.lastIndexOf("\n\n");
    if (dblNewlineIdx !== -1) {
      breakOffset = dblNewlineIdx + 2;
    } else {
      // Check for single newline
      const newlineIdx = searchWindow.lastIndexOf("\n");
      if (newlineIdx !== -1) {
        breakOffset = newlineIdx + 1;
      } else {
        // Check for sentence end
        const sentenceMatch = searchWindow.search(/([.;?!])\s+[A-Z0-9]/i);
        if (sentenceMatch !== -1) {
          breakOffset = sentenceMatch + 2;
        } else {
          // Check for space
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

    // Slide window forward with overlap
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

  // Allow .env.example template explicitly
  if (fileName === ".env.example") {
    return true;
  }

  // Filter hidden files and dotfiles
  if (fileName.startsWith(".")) {
    return false;
  }

  // Filter ignored directories
  for (const seg of segments.slice(0, -1)) {
    if (IGNORED_DIRS.includes(seg) || seg.startsWith(".")) {
      return false;
    }
  }

  // Filter ignored file names
  if (IGNORED_FILES.includes(fileName)) {
    return false;
  }

  // Extract extension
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
 * Basic PDF text sanitizer / stream extractor without heavy canvas dependencies.
 */
function extractBasicPdfText(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let raw = "";
  // Decode in chunks to avoid stack overflow
  const chunkSize = 16384;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    raw += String.fromCharCode.apply(null, Array.from(chunk));
  }

  // Find all text inside parentheses following 'Tj' or 'TJ' operators in PDF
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

  // Fallback: extract printable ASCII / UTF-8 text strings of length >= 4
  const printableStrings = raw.match(/[\x20-\x7E\t\r\n]{5,}/g);
  if (printableStrings && printableStrings.length > 0) {
    return printableStrings
      .filter((s) => !s.startsWith("/Filter") && !s.startsWith("endstream") && !s.startsWith("/Type"))
      .join("\n")
      .slice(0, 50000);
  }

  return "PDF content extracted.";
}

/**
 * Extracts and chunks files from a .zip or single file upload.
 */
export async function extractAndChunkFiles(
  file: File,
  onProgress?: (status: string, percent?: number) => void
): Promise<{ sourceName: string; files: IngestedFileSummary[]; chunks: DocumentChunk[] }> {
  const isZip =
    file.name.toLowerCase().endsWith(".zip") ||
    file.type === "application/zip" ||
    file.type === "application/x-zip-compressed";

  const chunks: DocumentChunk[] = [];
  const files: IngestedFileSummary[] = [];

  if (isZip) {
    onProgress?.("Reading zip archive...", 10);
    const arrayBuffer = await file.arrayBuffer();
    const zip = await JSZip.loadAsync(arrayBuffer);

    const entries = Object.values(zip.files).filter((entry) => !entry.dir && isAllowedFile(entry.name));

    if (entries.length === 0) {
      throw new Error("No readable text or code files found in the zip archive.");
    }

    let processedCount = 0;
    const totalEntries = entries.length;

    for (const entry of entries) {
      processedCount++;
      const pct = Math.round(10 + (processedCount / totalEntries) * 40);
      onProgress?.(`Extracting ${entry.name} (${processedCount}/${totalEntries})...`, pct);

      try {
        let content = "";
        if (entry.name.toLowerCase().endsWith(".pdf")) {
          const buf = await entry.async("arraybuffer");
          content = extractBasicPdfText(buf);
        } else {
          content = await entry.async("string");
        }

        if (!content || content.trim().length < 15) continue;

        const fileChunks = chunkText(content);
        if (fileChunks.length === 0) continue;

        files.push({
          id: `f-${Math.random().toString(36).substring(2, 9)}`,
          name: entry.name,
          size: content.length,
          type: entry.name.split(".").pop() || "txt",
          chunkCount: fileChunks.length,
          timestamp: Date.now(),
        });

        fileChunks.forEach((cText, idx) => {
          chunks.push({
            id: `chk-${Math.random().toString(36).substring(2, 9)}`,
            fileName: entry.name,
            fileType: entry.name.split(".").pop() || "txt",
            chunkIndex: idx + 1,
            totalChunks: fileChunks.length,
            text: cText,
            charCount: cText.length,
          });
        });
      } catch (err) {
        console.warn(`[localRag] Skipped unreadable entry: ${entry.name}`, err);
      }
    }
  } else {
    // Single file upload (.txt, .md, .js, .ts, .json, .pdf)
    onProgress?.(`Reading ${file.name}...`, 25);
    let content = "";
    if (file.name.toLowerCase().endsWith(".pdf")) {
      const buf = await file.arrayBuffer();
      content = extractBasicPdfText(buf);
    } else {
      content = await file.text();
    }

    if (!content || content.trim().length < 15) {
      throw new Error(`The file ${file.name} is empty or unreadable.`);
    }

    const fileChunks = chunkText(content);
    files.push({
      id: `f-${Math.random().toString(36).substring(2, 9)}`,
      name: file.name,
      size: file.size,
      type: file.name.split(".").pop() || "txt",
      chunkCount: fileChunks.length,
      timestamp: Date.now(),
    });

    fileChunks.forEach((cText, idx) => {
      chunks.push({
        id: `chk-${Math.random().toString(36).substring(2, 9)}`,
        fileName: file.name,
        fileType: file.name.split(".").pop() || "txt",
        chunkIndex: idx + 1,
        totalChunks: fileChunks.length,
        text: cText,
        charCount: cText.length,
      });
    });
  }

  if (chunks.length === 0) {
    throw new Error("No extractable text chunks could be produced from the selected upload.");
  }

  return {
    sourceName: file.name,
    files,
    chunks,
  };
}

/**
 * Checks connectivity to the local Ollama instance and verifies model availability.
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

      const hasEmbedding = models.some((m: string) =>
        m.toLowerCase().includes("nomic-embed-text")
      );
      const hasLlm = models.some((m: string) =>
        m.toLowerCase().includes("qwen2.5-coder")
      );

      return {
        online: true,
        availableModels: models,
        hasEmbeddingModel: hasEmbedding,
        hasLlmModel: hasLlm,
      };
    }
  } catch {
    // Ollama is offline or unreachable directly on the client machine
  }

  return {
    online: false,
    availableModels: [],
    hasEmbeddingModel: false,
    hasLlmModel: false,
    error: `Could not connect to Ollama at ${baseUrl}. Ensure Ollama is running ('ollama serve') with OLLAMA_ORIGINS="*".`,
  };
}

/**
 * Generates an embedding vector using the local Ollama /api/embeddings endpoint.
 */
export async function generateOllamaEmbedding(
  text: string,
  model: string = DEFAULT_OLLAMA_CONFIG.embeddingModel,
  baseUrl: string = DEFAULT_OLLAMA_CONFIG.baseUrl
): Promise<number[]> {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const payload = {
    model,
    prompt: text,
  };

  const urlsToTry = [
    `${cleanBase}/api/embeddings`,
    `${cleanBase}/api/embed`,
  ];

  let lastError: Error | null = null;

  for (const url of urlsToTry) {
    try {
      const isEmbedV2 = url.endsWith("/embed");
      const body = isEmbedV2
        ? JSON.stringify({ model, input: text })
        : JSON.stringify(payload);

      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });

      if (!resp.ok) {
        const errText = await resp.text();
        throw new Error(`Ollama embedding error (${resp.status}): ${errText}`);
      }

      const json = await resp.json();
      if (Array.isArray(json.embedding)) {
        return json.embedding;
      }
      if (Array.isArray(json.embeddings) && Array.isArray(json.embeddings[0])) {
        return json.embeddings[0];
      }
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw (
    lastError ||
    new Error(
      `Failed to generate embedding with Ollama model '${model}'. Ensure Ollama is running and model is pulled: 'ollama pull ${model}'`
    )
  );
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
 * Embeds all chunks in an index sequentially with progress reporting.
 */
export async function embedAllChunks(
  chunks: DocumentChunk[],
  model: string = DEFAULT_OLLAMA_CONFIG.embeddingModel,
  baseUrl: string = DEFAULT_OLLAMA_CONFIG.baseUrl,
  onProgress?: (current: number, total: number, message: string) => void
): Promise<DocumentChunk[]> {
  const embeddedChunks: DocumentChunk[] = [];
  const total = chunks.length;

  for (let i = 0; i < total; i++) {
    const chunk = chunks[i];
    onProgress?.(
      i + 1,
      total,
      `Embedding chunk ${i + 1}/${total} via ${model} (${chunk.fileName})...`
    );

    // Truncate overly long chunk if needed for embedding context
    const textToEmbed = chunk.text.slice(0, 2048);
    const embedding = await generateOllamaEmbedding(textToEmbed, model, baseUrl);
    embeddedChunks.push({
      ...chunk,
      embedding,
    });
  }

  return embeddedChunks;
}

/**
 * Performs vector search: embeds query and retrieves top K matching chunks by cosine similarity.
 */
export async function retrieveRelevantChunks(
  query: string,
  chunks: DocumentChunk[],
  topK: number = DEFAULT_OLLAMA_CONFIG.topK,
  model: string = DEFAULT_OLLAMA_CONFIG.embeddingModel,
  baseUrl: string = DEFAULT_OLLAMA_CONFIG.baseUrl
): Promise<RetrievalResult[]> {
  if (!query.trim() || chunks.length === 0) return [];

  // Generate query embedding
  const queryEmbedding = await generateOllamaEmbedding(query.trim(), model, baseUrl);

  // Score all chunks
  const scored: RetrievalResult[] = [];
  for (const chunk of chunks) {
    if (!chunk.embedding || chunk.embedding.length === 0) continue;
    const similarity = cosineSimilarity(queryEmbedding, chunk.embedding);
    scored.push({ chunk, similarity });
  }

  // Sort descending by similarity score
  scored.sort((a, b) => b.similarity - a.similarity);

  return scored.slice(0, topK);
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

  return `You are an expert software engineer and AI workspace assistant powered by local Qwen 2.5 Coder.
Use the following retrieved context chunks extracted from the user's uploaded repository/documents to answer their question accurately.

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

/**
 * Streams completion from the local Ollama /api/generate endpoint with qwen2.5-coder:7b.
 */
export async function streamOllamaGeneration({
  prompt,
  systemPrompt,
  model = DEFAULT_OLLAMA_CONFIG.llmModel,
  baseUrl = DEFAULT_OLLAMA_CONFIG.baseUrl,
  signal,
  onChunk,
}: {
  prompt: string;
  systemPrompt: string;
  model?: string;
  baseUrl?: string;
  signal?: AbortSignal;
  onChunk: (token: string) => void;
}): Promise<string> {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const payload = {
    model,
    prompt,
    system: systemPrompt,
    stream: true,
    options: {
      temperature: 0.3,
      top_p: 0.9,
    },
  };

  const urlsToTry = [`${cleanBase}/api/generate`];
  let responseBody: ReadableStream<Uint8Array> | null = null;
  let lastErr: Error | null = null;

  for (const url of urlsToTry) {
    try {
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal,
      });

      if (!resp.ok) {
        const errText = await resp.text();
        throw new Error(`Ollama generation error (${resp.status}): ${errText}`);
      }

      if (resp.body) {
        responseBody = resp.body;
        break;
      }
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw err;
      }
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
  }

  if (!responseBody) {
    throw (
      lastErr ||
      new Error(
        `Failed to connect to Ollama at ${baseUrl}. Ensure model '${model}' is pulled: 'ollama pull ${model}' and Ollama is running ('ollama serve').`
      )
    );
  }

  const reader = responseBody.getReader();
  const decoder = new TextDecoder("utf-8");
  let fullText = "";
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    let newlineIdx: number;

    while ((newlineIdx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newlineIdx).trim();
      buffer = buffer.slice(newlineIdx + 1);

      if (!line) continue;

      try {
        const parsed = JSON.parse(line);
        if (parsed.response) {
          fullText += parsed.response;
          onChunk(parsed.response);
        }
        if (parsed.done) {
          return fullText;
        }
      } catch {
        // partial json, wait for next chunk
      }
    }
  }

  // Handle any trailing buffer
  if (buffer.trim()) {
    try {
      const parsed = JSON.parse(buffer.trim());
      if (parsed.response) {
        fullText += parsed.response;
        onChunk(parsed.response);
      }
    } catch {
      // ignore
    }
  }

  return fullText;
}

// Local Storage Persistence for Local RAG Index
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
