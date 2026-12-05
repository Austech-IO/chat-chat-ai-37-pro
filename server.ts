import express from "express";
import type { Request, Response } from "express";
import path from "path";
import { fileURLToPath } from "url";
import fs from "fs";
import {
  GEMINI_HYBRID_MODEL,
  classifyGeminiError,
  isGeminiConfigured,
  streamGeminiHybridResponse,
  type HybridConversationMessage,
} from "./server/geminiClient";
import {
  MediaAccessError,
  MediaNotFoundError,
  buildMcpHybridSystemInstruction,
  clearMcpWorkspace,
  getMcpWorkspace,
  mcpFindMediaFromWorkspace,
  readFileContentTool,
  readFolderStructureTool,
  registerUploadedMediaAssets,
  registerUploadedWorkspace,
  resolveSafeMediaPath,
  resolveUploadedMediaAsset,
  searchWorkingSparks,
  type McpChunkRecord,
} from "./server/mcpFileStore";
import {
  GEMINI_IMAGE_MODEL,
  ImageGenerationApiError,
  SUPPORTED_IMAGE_ASPECT_RATIOS,
  detectImageGenerationIntent,
  generateImageAsset,
  getGeneratedMedia,
  isValidImageAspectRatio,
  normalizeMediaList,
  resolveTieredMediaForQuery,
  shouldAttemptMediaRouting,
  type MediaAttachment,
  type MediaStatusEvent,
} from "./server/mediaTools";
import {
  getBigPickleConfig,
  getOllamaConfig,
  getOpenRouterConfig,
  getRemoteProviders,
  isBigPickleModel,
  isOllamaEmbeddingModel,
  isOllamaModel,
  isOpenRouterCloudModel,
  resolveOllamaWireModel,
} from "./server/providerConfig";
import {
  BigPickleProviderError,
  streamBigPickleChatCompletions,
} from "./server/bigPickleClient";
import {
  OpenRouterProviderError,
  streamOpenRouterChatCompletions,
} from "./server/openrouterClient";
import {
  OllamaProviderError,
  generateOllamaEmbedding,
  getCachedDiscoveredOllamaModelNames,
  listOllamaModels,
  streamOllamaChat,
} from "./server/ollamaClient";
import {
  WebSearchClientError,
  checkWebSearchWorkerHealth,
  detectWebSearchIntent,
  getWebSearchConfig,
  performLiveWebSearch,
  prependLiveDateAndRules,
  toWebChatCitations,
  type WebSearchHealthStatus,
  type WebSearchResult,
  type WebSearchSource,
} from "./server/webSearchClient";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** Load .env / .env.local into process.env when variables are not already provided */
function hydrateServerEnv() {
  const candidates = [".env.local", ".env.development", ".env"];
  for (const name of candidates) {
    const filePath = path.resolve(__dirname, name);
    if (!fs.existsSync(filePath)) continue;
    try {
      const content = fs.readFileSync(filePath, "utf-8");
      for (const line of content.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const eqIdx = trimmed.indexOf("=");
        if (eqIdx === -1) continue;
        const key = trimmed.slice(0, eqIdx).trim();
        let val = trimmed.slice(eqIdx + 1).trim();
        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1);
        }
        if (!(key in process.env) && val) {
          process.env[key] = val;
        }
      }
    } catch {
      // Ignore unreadable optional env files
    }
  }
}

hydrateServerEnv();

const isProduction = process.env.NODE_ENV === "production";
const PORT = parseInt(process.env.PORT || "3000", 10);

function parseHttpByteRange(
  rangeHeader: string,
  totalSize: number
): { start: number; end: number } | "invalid" {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return "invalid";

  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return "invalid";

  if (!rawStart && rawEnd) {
    const suffixLength = parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return "invalid";
    const start = Math.max(0, totalSize - suffixLength);
    return { start, end: totalSize - 1 };
  }

  const start = parseInt(rawStart, 10);
  const end = rawEnd ? parseInt(rawEnd, 10) : totalSize - 1;
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end < start ||
    start >= totalSize
  ) {
    return "invalid";
  }

  return { start, end: Math.min(end, totalSize - 1) };
}

export interface CreateAppServerOptions {
  attachVite?: boolean;
  streamHybridRunner?: typeof streamGeminiHybridResponse;
  mediaResolver?: typeof resolveTieredMediaForQuery;
  imageGenerator?: typeof generateImageAsset;
  bigPickleRunner?: typeof streamBigPickleChatCompletions;
  openRouterRunner?: typeof streamOpenRouterChatCompletions;
  ollamaRunner?: typeof streamOllamaChat;
  ollamaTagsLister?: typeof listOllamaModels;
  webSearchRunner?: typeof performLiveWebSearch;
  webSearchHealthChecker?: () => Promise<WebSearchHealthStatus>;
}

export async function createAppServer(options: CreateAppServerOptions = {}) {
  const app = express();
  const attachVite = options.attachVite ?? true;
  const runStreamHybrid = options.streamHybridRunner ?? streamGeminiHybridResponse;
  const resolveMedia = options.mediaResolver ?? resolveTieredMediaForQuery;
  const generateImage = options.imageGenerator ?? generateImageAsset;
  const runBigPickle = options.bigPickleRunner ?? streamBigPickleChatCompletions;
  const runOpenRouter = options.openRouterRunner ?? streamOpenRouterChatCompletions;
  const runOllama = options.ollamaRunner ?? streamOllamaChat;
  const listOllamaTags = options.ollamaTagsLister ?? listOllamaModels;
  const runWebSearch = options.webSearchRunner ?? performLiveWebSearch;

  // Basic security and json middleware
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    next();
  });
  app.use(express.json({ limit: "25mb" }));

  // Health check API route
  app.get("/api/health", async (_req: Request, res: Response) => {
    const workspace = getMcpWorkspace();
    const ollamaCfg = getOllamaConfig();
    const webSearchCfg = getWebSearchConfig();
    const webSearchStatus = options.webSearchHealthChecker
      ? await options.webSearchHealthChecker()
      : await checkWebSearchWorkerHealth();
    res.json({
      status: "ok",
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
      environment: process.env.NODE_ENV || "development",
      geminiConfigured: isGeminiConfigured(),
      geminiModel: GEMINI_HYBRID_MODEL,
      bigPickleConfigured: getBigPickleConfig().configured,
      openRouterConfigured: getOpenRouterConfig().configured,
      ollamaBaseUrl: ollamaCfg.baseUrl,
      ollamaDefaultModel: ollamaCfg.defaultModel,
      ollamaEmbedModel: ollamaCfg.embedModel,
      webSearchConfigured: webSearchCfg.configured,
      webSearchWorkerUrl: webSearchCfg.workerUrl,
      webSearchStatus,
      mcpSparksActive: Boolean(workspace),
    });
  });

  // Live Web Search & Markdown Reader Proxy Routes
  const handleWebSearchRequest = async (req: Request, res: Response) => {
    try {
      const rawQuery =
        req.method === "GET"
          ? req.query.q ?? req.query.query
          : (req.body as { query?: unknown; q?: unknown } | undefined)?.query ??
            (req.body as { query?: unknown; q?: unknown } | undefined)?.q;
      const query = typeof rawQuery === "string" ? rawQuery.trim() : "";
      if (!query) {
        res.status(400).json({
          error: {
            code: "WEB_SEARCH_QUERY_REQUIRED",
            title: "Query Required",
            message: "Provide a non-empty 'query' (or 'q') parameter.",
          },
        });
        return;
      }

      const rawLimit =
        req.method === "GET"
          ? req.query.limit
          : (req.body as { limit?: unknown } | undefined)?.limit;
      const rawTopK =
        req.method === "GET"
          ? req.query.readTopK ?? req.query.read_top_k
          : (req.body as { readTopK?: unknown; read_top_k?: unknown } | undefined)?.readTopK ??
            (req.body as { readTopK?: unknown; read_top_k?: unknown } | undefined)?.read_top_k;

      const parsedLimit = Number(rawLimit);
      const limit =
        Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 15) : 5;
      const parsedTopK = Number(rawTopK);
      const readTopK =
        rawTopK !== undefined && Number.isFinite(parsedTopK) && parsedTopK >= 0
          ? Math.min(parsedTopK, limit)
          : 3;

      const abortController = new AbortController();
      res.on("close", () => {
        if (!res.writableEnded) {
          abortController.abort();
        }
      });

      const result = await runWebSearch(query, limit, readTopK, {
        signal: abortController.signal,
      });

      res.json({
        ok: true,
        ...result,
      });
    } catch (err) {
      if (err instanceof WebSearchClientError) {
        res.status(err.status).json({
          error: {
            code: err.code,
            title: err.title,
            message: err.message,
          },
        });
        return;
      }
      res.status(502).json({
        error: {
          code: "WEB_SEARCH_FAILED",
          title: "Web Search Error",
          message: err instanceof Error ? err.message : "Live web search failed.",
        },
      });
    }
  };

  app.get("/api/web-search", handleWebSearchRequest);
  app.post("/api/web-search", handleWebSearchRequest);

  // Unified Provider Registry (Remote providers + live-discovered Local Ollama chat models, cleanly separated)
  app.get("/api/providers", async (req: Request, res: Response) => {
    const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
    const ollama = await listOllamaTags({ forceRefresh });
    res.json({
      remoteProviders: getRemoteProviders(),
      localProviders: ollama.models,
      ollama,
      localOllamaSeparated: true,
    });
  });

  // Live Local Ollama /api/tags discovery proxy with short-lived caching & graceful offline fallback
  app.get("/api/ollama/tags", async (req: Request, res: Response) => {
    const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
    const discovery = await listOllamaTags({ forceRefresh });
    res.json(discovery);
  });

  // Local Ollama embedding helper (/api/embed -> /api/embeddings)
  app.post("/api/ollama/embeddings", async (req: Request, res: Response) => {
    try {
      const { input, model } = req.body as {
        input?: string | string[];
        model?: string;
      };
      if (
        input === undefined ||
        (typeof input === "string" && !input.trim()) ||
        (Array.isArray(input) && input.length === 0)
      ) {
        res.status(400).json({ error: { message: "Embedding 'input' text is required." } });
        return;
      }
      const result = await generateOllamaEmbedding({ input, model });
      res.json(result);
    } catch (err) {
      if (err instanceof OllamaProviderError) {
        res.status(err.status).json({
          error: { code: err.code, title: err.title, message: err.message },
        });
        return;
      }
      res.status(500).json({
        error: {
          message: err instanceof Error ? err.message : "Failed to generate local Ollama embeddings.",
        },
      });
    }
  });

  // MCP Status ("Working Sparks")
  app.get("/api/mcp/status", (req: Request, res: Response) => {
    const workspaceId = typeof req.query.workspaceId === "string" ? req.query.workspaceId : "default";
    const workspace = getMcpWorkspace(workspaceId);
    res.json({
      online: true,
      mcpServer: "LocalFileServer",
      tools: [
        "read_folder_structure",
        "read_file_content",
        "search_workspace_sparks",
        "mcp_find_media",
      ],
      geminiConfigured: isGeminiConfigured(),
      geminiModel: GEMINI_HYBRID_MODEL,
      activeWorkspace: workspace
        ? {
            id: workspace.id,
            sourceName: workspace.sourceName,
            mode: workspace.mode,
            rootPath: workspace.rootPath,
            folderTree: workspace.folderTree,
            fileCount: workspace.files.length,
            chunkCount: workspace.chunks.length,
            updatedAt: workspace.updatedAt,
            files: workspace.files.map((f) => ({
              id: f.id,
              name: f.name,
              size: f.size,
              type: f.type,
              chunkCount: f.chunkCount,
              timestamp: f.timestamp,
            })),
          }
        : null,
    });
  });

  // Register uploaded files / extracted zip archive into persistent MCP working sparks
  app.post("/api/mcp/register", (req: Request, res: Response) => {
    try {
      const { workspaceId, sourceName, files, chunks, mediaAssets } = req.body as {
        workspaceId?: string;
        sourceName?: string;
        files?: Array<{ name: string; size?: number; type?: string; content?: string }>;
        chunks?: McpChunkRecord[];
        mediaAssets?: Array<{ path: string; base64Data: string; mimeType?: string }>;
      };

      if (!sourceName || (!Array.isArray(files) && !Array.isArray(chunks))) {
        res.status(400).json({
          error: { message: "Request must include sourceName and files or chunks array." },
        });
        return;
      }

      const state = registerUploadedWorkspace({
        workspaceId: workspaceId || "default",
        sourceName,
        files: Array.isArray(files) ? files : [],
        chunks: Array.isArray(chunks) ? chunks : undefined,
      });

      const mediaCount = Array.isArray(mediaAssets)
        ? registerUploadedMediaAssets({ workspaceId: workspaceId || "default", assets: mediaAssets }).length
        : 0;

      res.json({
        ok: true,
        sourceName: state.sourceName,
        mode: state.mode,
        folderTree: state.folderTree,
        fileCount: state.files.length,
        chunkCount: state.chunks.length,
        mediaCount,
        updatedAt: state.updatedAt,
      });
    } catch (err) {
      res.status(400).json({
        error: { message: err instanceof Error ? err.message : "Failed to register MCP workspace." },
      });
    }
  });

  // Clear active MCP working sparks
  app.delete("/api/mcp/clear", (req: Request, res: Response) => {
    const workspaceId = typeof req.query.workspaceId === "string" ? req.query.workspaceId : "default";
    clearMcpWorkspace(workspaceId);
    res.json({ ok: true });
  });

  // Tier 1: Path-validated, HTTP Range-request-capable local MCP media endpoint
  app.get("/api/mcp/media", (req: Request, res: Response) => {
    const rawPath = typeof req.query.path === "string" ? req.query.path : "";
    const workspaceId = typeof req.query.workspaceId === "string" ? req.query.workspaceId : "default";

    if (!rawPath) {
      res.status(400).json({ error: { message: "A 'path' query parameter is required." } });
      return;
    }

    // Check uploaded MCP media memory buffer first
    const uploadedAsset = resolveUploadedMediaAsset(rawPath, workspaceId);
    if (uploadedAsset) {
      const totalSize = uploadedAsset.size;
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Content-Type", uploadedAsset.mimeType);
      res.setHeader("Cache-Control", "private, max-age=300");

      const rangeHeader = req.headers.range;
      if (rangeHeader) {
        const parsedRange = parseHttpByteRange(rangeHeader, totalSize);
        if (parsedRange === "invalid") {
          res.status(416).setHeader("Content-Range", `bytes */${totalSize}`).end();
          return;
        }
        const { start, end } = parsedRange;
        const slice = uploadedAsset.buffer.subarray(start, end + 1);
        res.status(206);
        res.setHeader("Content-Range", `bytes ${start}-${end}/${totalSize}`);
        res.setHeader("Content-Length", String(slice.length));
        res.send(slice);
        return;
      }

      res.setHeader("Content-Length", String(totalSize));
      res.send(uploadedAsset.buffer);
      return;
    }

    // Resolve safely against authorized workspace filesystem paths
    try {
      const safeMedia = resolveSafeMediaPath(rawPath, workspaceId);
      const stat = fs.statSync(safeMedia.resolvedPath);
      const totalSize = stat.size;

      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Content-Type", safeMedia.mimeType);
      res.setHeader("Cache-Control", "private, max-age=300");

      const rangeHeader = req.headers.range;
      if (rangeHeader) {
        const parsedRange = parseHttpByteRange(rangeHeader, totalSize);
        if (parsedRange === "invalid") {
          res.status(416).setHeader("Content-Range", `bytes */${totalSize}`).end();
          return;
        }
        const { start, end } = parsedRange;
        res.status(206);
        res.setHeader("Content-Range", `bytes ${start}-${end}/${totalSize}`);
        res.setHeader("Content-Length", String(end - start + 1));
        fs.createReadStream(safeMedia.resolvedPath, { start, end }).pipe(res);
        return;
      }

      res.setHeader("Content-Length", String(totalSize));
      fs.createReadStream(safeMedia.resolvedPath).pipe(res);
    } catch (err) {
      if (err instanceof MediaAccessError) {
        res.status(403).json({ error: { message: err.message } });
        return;
      }
      if (err instanceof MediaNotFoundError) {
        res.status(404).json({ error: { message: err.message } });
        return;
      }
      res.status(500).json({ error: { message: "Unable to serve local MCP media file." } });
    }
  });

  // Tier 2: Session cache endpoint for AI-generated images
  app.get("/api/media/generated/:id", (req: Request, res: Response) => {
    const entry = getGeneratedMedia(req.params.id);
    if (!entry) {
      res.status(404).json({ error: { message: "Generated image was not found or has expired." } });
      return;
    }

    res.setHeader("Content-Type", entry.mimeType);
    res.setHeader("Content-Length", String(entry.buffer.length));
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.send(entry.buffer);
  });

  // Dedicated Backend Image Generation Endpoint
  app.post("/api/images/generate", async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        prompt?: unknown;
        aspect_ratio?: unknown;
        aspectRatio?: unknown;
        title?: unknown;
      };

      const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
      if (!prompt) {
        res.status(400).json({
          error: {
            code: "IMAGE_PROMPT_REQUIRED",
            title: "Prompt Required",
            message: "Request body must include a non-empty 'prompt' string.",
          },
        });
        return;
      }

      const rawAspect = body.aspect_ratio ?? body.aspectRatio;
      if (rawAspect !== undefined && rawAspect !== null && String(rawAspect).trim() !== "") {
        const cleanAspect = String(rawAspect).trim();
        if (!isValidImageAspectRatio(cleanAspect)) {
          res.status(400).json({
            error: {
              code: "INVALID_ASPECT_RATIO",
              title: "Invalid Aspect Ratio",
              message: `Unsupported aspect_ratio '${cleanAspect}'. Supported values: ${SUPPORTED_IMAGE_ASPECT_RATIOS.join(", ")}.`,
            },
          });
          return;
        }
      }

      const abortController = new AbortController();
      res.on("close", () => {
        if (!res.writableEnded) {
          abortController.abort();
        }
      });

      const result = await generateImage({
        prompt,
        title: typeof body.title === "string" ? body.title : undefined,
        aspect_ratio: typeof rawAspect === "string" ? rawAspect.trim() : undefined,
        retryOptions: { signal: abortController.signal },
      });

      res.json({
        imageUrl: result.imageUrl,
        mimeType: result.mimeType,
        revisedPrompt: result.revisedPrompt,
        media: result.media,
      });
    } catch (err) {
      if (err instanceof ImageGenerationApiError) {
        res.status(err.status).json({
          error: {
            code: err.code,
            title: err.title,
            message: err.message,
          },
        });
        return;
      }
      const info = classifyGeminiError(err);
      res.status(info.status).json({
        error: {
          code: info.code,
          title: info.title,
          message: info.message,
        },
      });
    }
  });

  // MCP Tool: read_folder_structure(path)
  app.post("/api/mcp/tools/read_folder_structure", (req: Request, res: Response) => {
    try {
      const { path: targetPath, register = true, workspaceId = "default" } = req.body as {
        path?: string;
        register?: boolean;
        workspaceId?: string;
      };

      if (!targetPath || typeof targetPath !== "string") {
        res.status(400).json({ error: { message: "A directory 'path' string is required." } });
        return;
      }

      const result = readFolderStructureTool(targetPath, { register, workspaceId });
      res.json({
        ok: true,
        tool: "read_folder_structure",
        tree: result.tree,
        workspace: result.workspace
          ? {
              sourceName: result.workspace.sourceName,
              mode: result.workspace.mode,
              rootPath: result.workspace.rootPath,
              folderTree: result.workspace.folderTree,
              files: result.workspace.files.map((f) => ({
                id: f.id,
                name: f.name,
                size: f.size,
                type: f.type,
                chunkCount: f.chunkCount,
                timestamp: f.timestamp,
              })),
              chunks: result.workspace.chunks,
              totalChunks: result.workspace.chunks.length,
            }
          : null,
      });
    } catch (err) {
      res.status(400).json({
        error: { message: err instanceof Error ? err.message : "Failed to read folder structure." },
      });
    }
  });

  // MCP Tool: read_file_content(file_path)
  app.post("/api/mcp/tools/read_file_content", (req: Request, res: Response) => {
    try {
      const { filePath, workspaceId = "default" } = req.body as {
        filePath?: string;
        workspaceId?: string;
      };

      if (!filePath || typeof filePath !== "string") {
        res.status(400).json({ error: { message: "A 'filePath' string is required." } });
        return;
      }

      const result = readFileContentTool(filePath, workspaceId);
      res.json({
        ok: true,
        tool: "read_file_content",
        ...result,
      });
    } catch (err) {
      res.status(404).json({
        error: { message: err instanceof Error ? err.message : "Failed to read file content." },
      });
    }
  });

  // MCP Tool: mcp_find_media(path, query, mediaType)
  app.post("/api/mcp/tools/find_media", (req: Request, res: Response) => {
    const { query = "", path: searchPath, mediaType = "all", workspaceId = "default", limit = 8 } = req.body as {
      query?: string;
      path?: string;
      mediaType?: "all" | "image" | "video";
      workspaceId?: string;
      limit?: number;
    };

    const items = mcpFindMediaFromWorkspace({
      query,
      path: searchPath,
      mediaType,
      workspaceId,
      limit,
    });
    res.json({ ok: true, tool: "mcp_find_media", media: items });
  });

  // Hybrid Gemini + MCP, Remote OpenCode & Local Ollama Inference Endpoint (SSE Streaming + Rich Media)
  const handleHybridChatRequest = async (req: Request, res: Response) => {
    const body = req.body as {
      query?: string;
      messages?: HybridConversationMessage[];
      workspaceId?: string;
      topK?: number;
      mode?: "regular" | "dev";
      tone?: string;
      model?: string;
      fallback?: boolean;
      fallbackModel?: string;
      fileContextPaths?: string[];
      stream?: boolean;
    };

    const history = Array.isArray(body.messages) ? body.messages : [];
    const lastUserMessage = [...history].reverse().find((m) => m.role === "user")?.content;
    const query = (body.query || lastUserMessage || "").trim();

    if (!query) {
      res.status(400).json({ error: { message: "Query text is required." } });
      return;
    }

    const discoveredNames = getCachedDiscoveredOllamaModelNames();
    const targetIsOllama = isOllamaModel(body.model, discoveredNames);
    const targetIsBigPickle = !targetIsOllama && isBigPickleModel(body.model);
    const targetIsCloudOpenRouter =
      !targetIsOllama && !targetIsBigPickle && isOpenRouterCloudModel(body.model);
    const allowFallback = body.fallback !== false;
    const fallbackTargetsOllama = Boolean(
      body.fallbackModel &&
        isOllamaModel(body.fallbackModel, discoveredNames) &&
        !isOllamaEmbeddingModel(body.fallbackModel)
    );

    if (targetIsOllama) {
      const wireOllamaModel = resolveOllamaWireModel(body.model);
      if (isOllamaEmbeddingModel(wireOllamaModel)) {
        res.status(400).json({
          error: {
            code: "OLLAMA_EMBEDDING_MODEL_UNSUPPORTED",
            title: "Embedding-Only Model Selected",
            message: `Model '${wireOllamaModel}' is an embedding-only model and cannot be used for chat completions. Select a local chat/code model (e.g. ${getOllamaConfig().defaultModel}) or use /api/ollama/embeddings.`,
          },
        });
        return;
      }
    }

    const workspaceId = body.workspaceId || "default";
    const workspace = getMcpWorkspace(workspaceId);
    const retrievals = searchWorkingSparks(query, body.topK ?? 5, workspaceId);

    const explicitFiles: Array<{ filePath: string; content: string }> = [];
    if (Array.isArray(body.fileContextPaths)) {
      for (const fp of body.fileContextPaths.slice(0, 4)) {
        try {
          const readRes = readFileContentTool(fp, workspaceId);
          explicitFiles.push({ filePath: readRes.filePath, content: readRes.content });
        } catch {
          // Skip unavailable explicit paths gracefully
        }
      }
    }

    let systemInstruction = buildMcpHybridSystemInstruction({
      workspace,
      retrievals,
      explicitFiles,
      mode: body.mode,
      tone: body.tone,
    });
    systemInstruction = prependLiveDateAndRules(
      `${systemInstruction}\n\nAlways verify time-sensitive facts against live web search context when provided or invoke the web_search tool when needed.`,
      false
    );

    const hasCustomTestRunners = Boolean(
      options.streamHybridRunner ||
        options.mediaResolver ||
        options.bigPickleRunner ||
        options.openRouterRunner ||
        options.ollamaRunner
    );

    if (targetIsBigPickle) {
      const bpCfg = getBigPickleConfig();
      if (!options.bigPickleRunner && !bpCfg.configured) {
        if (!(allowFallback && (isGeminiConfigured() || fallbackTargetsOllama))) {
          res.status(503).json({
            error: {
              code: "BIG_PICKLE_NOT_CONFIGURED",
              title: "Big Pickle API Key Required",
              message:
                "BIG_PICKLE_API_KEY is missing on the server. Set BIG_PICKLE_API_KEY in your environment or switch to Gemini 4 Hydrogen or a Local Ollama model.",
            },
          });
          return;
        }
      }
    } else if (targetIsCloudOpenRouter) {
      const orCfg = getOpenRouterConfig();
      if (!options.openRouterRunner && !orCfg.configured) {
        if (
          !(
            allowFallback &&
            (isGeminiConfigured() || options.streamHybridRunner || fallbackTargetsOllama)
          )
        ) {
          res.status(503).json({
            error: {
              code: "OPENROUTER_NOT_CONFIGURED",
              title: "OpenRouter API Key Required",
              message:
                "OPENROUTER_API_KEY is missing on the server. Add OPENROUTER_API_KEY in your environment or switch to Gemini 4 Hydrogen, Big Pickle, or a Local Ollama model.",
            },
          });
          return;
        }
      }
    } else if (!targetIsOllama && !hasCustomTestRunners && !isGeminiConfigured()) {
      res.status(503).json({
        error: {
          code: "GEMINI_NOT_CONFIGURED",
          title: "Gemini API Key Required",
          message:
            "Server-side GEMINI_API_KEY is missing. Add GEMINI_API_KEY to your environment so Austech AI can run Hybrid Gemini + MCP inference.",
        },
        context: {
          sourceName: workspace?.sourceName || null,
          sparksMatched: retrievals.length,
        },
      });
      return;
    }

    const abortController = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    const mediaStatusEvents: MediaStatusEvent[] = [];
    const queuedMediaStatuses: MediaStatusEvent[] = [];
    let sseStreamOpen = false;

    const emitMediaStatus = (evt: MediaStatusEvent) => {
      mediaStatusEvents.push(evt);
      if (body.stream === false || abortController.signal.aborted || res.writableEnded) {
        return;
      }
      if (sseStreamOpen) {
        res.write(`event: media_status\ndata: ${JSON.stringify(evt)}\n\n`);
      } else {
        queuedMediaStatuses.push(evt);
      }
    };

    const imageIntent = detectImageGenerationIntent(query);
    const webSearchIntent = detectWebSearchIntent(query, history);
    const shouldPreSearchWeb = !imageIntent.isImageIntent && webSearchIntent.isWebSearchIntent;

    let webSources: WebSearchSource[] = [];
    let webSearchStatusInfo: {
      status: "success" | "failed";
      query: string;
      provider?: string;
      resultCount?: number;
      error?: string;
    } | null = null;

    if (shouldPreSearchWeb && !abortController.signal.aborted) {
      try {
        const preSearch = await runWebSearch(webSearchIntent.searchQuery, 5, 3, {
          signal: abortController.signal,
        });
        webSources = preSearch.sources;
        if (preSearch.sources.length > 0) {
          webSearchStatusInfo = {
            status: "success",
            query: webSearchIntent.searchQuery,
            provider: preSearch.provider,
            resultCount: preSearch.sources.length,
          };
          systemInstruction = prependLiveDateAndRules(
            `${systemInstruction}\n\n${preSearch.contextBlock}`,
            true
          );
        } else {
          webSearchStatusInfo = {
            status: "failed",
            query: webSearchIntent.searchQuery,
            provider: preSearch.provider,
            resultCount: 0,
            error: "No live web search results returned across providers.",
          };
          console.warn(
            `[hybrid] Live web search returned 0 results for query "${webSearchIntent.searchQuery}"`
          );
        }
      } catch (wsErr) {
        const reason = wsErr instanceof Error ? wsErr.message : String(wsErr);
        webSearchStatusInfo = {
          status: "failed",
          query: webSearchIntent.searchQuery,
          resultCount: 0,
          error: reason,
        };
        console.warn(
          `[hybrid] Live web search failed for query "${webSearchIntent.searchQuery}": ${reason}`
        );
      }
    }

    const shouldPreRouteImage =
      !options.mediaResolver &&
      imageIntent.isImageIntent &&
      (Boolean(options.imageGenerator) || isGeminiConfigured());

    let preRouteErrorMessage: string | null = null;

    const shouldRunMediaRouter =
      Boolean(options.mediaResolver) || shouldAttemptMediaRouting(query, workspaceId);

    // Start tiered media tool routing (only when explicit image intent, media hint, local asset match, or test mock)
    const mediaPromise: Promise<MediaAttachment[]> = shouldPreRouteImage
      ? generateImage({
          prompt: imageIntent.prompt,
          aspect_ratio: imageIntent.aspectRatio,
          retryOptions: { signal: abortController.signal },
          onStatus: emitMediaStatus,
        })
          .then((resPayload) => [resPayload.media])
          .catch((imgErr) => {
            preRouteErrorMessage =
              imgErr instanceof Error ? imgErr.message : "Image generation failed.";
            emitMediaStatus({
              phase: "degraded",
              stage: "generate_image",
              model: GEMINI_IMAGE_MODEL,
              statusCode:
                imgErr instanceof ImageGenerationApiError ? imgErr.status : undefined,
              message: preRouteErrorMessage,
            });
            return [];
          })
      : shouldRunMediaRouter
      ? resolveMedia({
          query,
          workspaceId,
          signal: abortController.signal,
          onStatus: emitMediaStatus,
        }).catch(() => [])
      : Promise.resolve([]);

    const handleExplicitImageTurnText = async (opts: {
      onChunk: (token: string) => void;
    }): Promise<{
      text: string;
      media: MediaAttachment[];
    } | null> => {
      if (!targetIsOllama || options.ollamaRunner || !imageIntent.isImageIntent) {
        return null;
      }
      const resolved = await mediaPromise;
      if (resolved.length > 0) {
        const img = resolved[0];
        const msg =
          img.revisedPrompt && img.revisedPrompt !== img.prompt
            ? `Generated image for: "${img.prompt || imageIntent.prompt}".\n\n${img.revisedPrompt}`
            : `Generated image for: "${img.prompt || imageIntent.prompt}".`;
        opts.onChunk(msg);
        return { text: msg, media: resolved };
      }
      const notice =
        preRouteErrorMessage ||
        "Image generation requires a configured GEMINI_API_KEY on the server so Austech AI can route your request from the local model to Gemini image generation.";
      opts.onChunk(notice);
      return { text: notice, media: [] };
    };

    const emitWebSources = (result: WebSearchResult) => {
      const incoming = result.sources ?? [];
      if (incoming.length > 0) {
        const seen = new Set(webSources.map((s) => s.url));
        const newSources = incoming.filter((s) => !seen.has(s.url));
        webSources = [...webSources, ...newSources];
        webSearchStatusInfo = {
          status: "success",
          query: result.query,
          provider: result.provider,
          resultCount: webSources.length,
        };
      } else if (!webSearchStatusInfo) {
        webSearchStatusInfo = {
          status: "failed",
          query: result.query,
          provider: result.provider,
          resultCount: 0,
          error: "No live web search results returned.",
        };
      }

      if (body.stream === false || !sseStreamOpen || abortController.signal.aborted || res.writableEnded) {
        return;
      }
      if (webSources.length > 0) {
        res.write(
          `event: sources\ndata: ${JSON.stringify({
            provider: webSearchStatusInfo?.provider,
            query: webSearchStatusInfo?.query,
            sources: webSources,
          })}\n\n`
        );
      }
      res.write(
        `event: context\ndata: ${JSON.stringify({
          memories: [],
          citations: toWebChatCitations(webSources),
          webSearch: webSearchStatusInfo,
        })}\n\n`
      );
    };

    const emitWebSearchError = (info: { query: string; error: string }) => {
      webSearchStatusInfo = {
        status: "failed",
        query: info.query,
        resultCount: webSources.length,
        error: info.error,
      };
      if (body.stream === false || !sseStreamOpen || abortController.signal.aborted || res.writableEnded) {
        return;
      }
      res.write(
        `event: context\ndata: ${JSON.stringify({
          memories: [],
          citations: toWebChatCitations(webSources),
          webSearch: webSearchStatusInfo,
        })}\n\n`
      );
    };

    if (body.stream === false) {
      try {
        let fullText = "";
        let reasoningContent: string | null = null;
        let usedModel = GEMINI_HYBRID_MODEL;
        let usedProvider = "google";
        let isLocal = false;
        let providerMedia: MediaAttachment[] = [];
        let fallbackUsed = false;

        if (targetIsOllama) {
          const directImageTurn = await handleExplicitImageTurnText({
            onChunk: (token) => {
              fullText += token;
            },
          });
          if (directImageTurn) {
            providerMedia = directImageTurn.media;
            usedModel = GEMINI_IMAGE_MODEL;
            usedProvider = "google";
            isLocal = false;
          } else {
            const ollamaRes = await runOllama({
              query,
              history,
              systemInstruction,
              model: body.model,
              workspaceId,
              signal: abortController.signal,
              webSearchRunner: runWebSearch,
              onWebSources: emitWebSources,
              onChunk: (token) => {
                fullText += token;
              },
              onReasoning: () => {},
              onMediaStatus: emitMediaStatus,
            });
            reasoningContent = ollamaRes.reasoningContent;
            providerMedia = ollamaRes.media;
            usedModel = ollamaRes.model;
            usedProvider = "ollama";
            isLocal = true;
          }
        } else if (targetIsBigPickle) {
          try {
            const bpResult = await runBigPickle({
              query,
              history,
              systemInstruction,
              model: body.model,
              workspaceId,
              signal: abortController.signal,
              webSearchRunner: runWebSearch,
              onWebSources: emitWebSources,
              onChunk: (token) => {
                fullText += token;
              },
              onReasoning: () => {},
              onMediaStatus: emitMediaStatus,
            });
            reasoningContent = bpResult.reasoningContent;
            providerMedia = bpResult.media;
            usedModel = bpResult.model;
            usedProvider = "opencode";
          } catch (bpErr) {
            if (allowFallback && fallbackTargetsOllama) {
              fallbackUsed = true;
              fullText = "";
              const ollamaFb = await runOllama({
                query,
                history,
                systemInstruction,
                model: body.fallbackModel,
                workspaceId,
                signal: abortController.signal,
                webSearchRunner: runWebSearch,
                onWebSources: emitWebSources,
                onChunk: (token) => {
                  fullText += token;
                },
                onReasoning: () => {},
              });
              reasoningContent = ollamaFb.reasoningContent;
              providerMedia = ollamaFb.media;
              usedModel = ollamaFb.model;
              usedProvider = "ollama";
              isLocal = true;
            } else if (allowFallback && (options.streamHybridRunner || isGeminiConfigured())) {
              fallbackUsed = true;
              fullText = "";
              await runStreamHybrid({
                query,
                history,
                systemInstruction,
                signal: abortController.signal,
                webSearchRunner: runWebSearch,
                onWebSources: emitWebSources,
                onChunk: (token) => {
                  fullText += token;
                },
              });
              usedProvider = "google";
            } else {
              throw bpErr;
            }
          }
        } else if (targetIsCloudOpenRouter) {
          const orCfg = getOpenRouterConfig();
          if (options.openRouterRunner || orCfg.configured) {
            try {
              const orRes = await runOpenRouter({
                query,
                history,
                systemInstruction,
                model: body.model,
                workspaceId,
                signal: abortController.signal,
                webSearchRunner: runWebSearch,
                onWebSources: emitWebSources,
                onWebSearchError: emitWebSearchError,
                onChunk: (token) => {
                  fullText += token;
                },
                onReasoning: () => {},
                onMediaStatus: emitMediaStatus,
              });
              reasoningContent = orRes.reasoningContent;
              providerMedia = orRes.media;
              usedModel = orRes.model;
              usedProvider = "openrouter";
            } catch (orErr) {
              if (allowFallback && fallbackTargetsOllama) {
                fallbackUsed = true;
                fullText = "";
                const ollamaFb = await runOllama({
                  query,
                  history,
                  systemInstruction,
                  model: body.fallbackModel,
                  workspaceId,
                  signal: abortController.signal,
                  webSearchRunner: runWebSearch,
                  onWebSources: emitWebSources,
                  onChunk: (token) => {
                    fullText += token;
                  },
                  onReasoning: () => {},
                });
                reasoningContent = ollamaFb.reasoningContent;
                providerMedia = ollamaFb.media;
                usedModel = ollamaFb.model;
                usedProvider = "ollama";
                isLocal = true;
              } else if (allowFallback && (options.streamHybridRunner || isGeminiConfigured())) {
                fallbackUsed = true;
                fullText = "";
                await runStreamHybrid({
                  query,
                  history,
                  systemInstruction,
                  model: GEMINI_HYBRID_MODEL,
                  signal: abortController.signal,
                  webSearchRunner: runWebSearch,
                  onWebSources: emitWebSources,
                  onWebSearchError: emitWebSearchError,
                  onChunk: (token) => {
                    fullText += token;
                  },
                });
                usedModel = GEMINI_HYBRID_MODEL;
                usedProvider = "google";
              } else {
                throw orErr;
              }
            }
          } else if (allowFallback && fallbackTargetsOllama) {
            fallbackUsed = true;
            const ollamaFb = await runOllama({
              query,
              history,
              systemInstruction,
              model: body.fallbackModel,
              workspaceId,
              signal: abortController.signal,
              webSearchRunner: runWebSearch,
              onWebSources: emitWebSources,
              onChunk: (token) => {
                fullText += token;
              },
              onReasoning: () => {},
            });
            reasoningContent = ollamaFb.reasoningContent;
            providerMedia = ollamaFb.media;
            usedModel = ollamaFb.model;
            usedProvider = "ollama";
            isLocal = true;
          } else {
            fallbackUsed = true;
            await runStreamHybrid({
              query,
              history,
              systemInstruction,
              model: GEMINI_HYBRID_MODEL,
              signal: abortController.signal,
              webSearchRunner: runWebSearch,
              onWebSources: emitWebSources,
              onWebSearchError: emitWebSearchError,
              onChunk: (token) => {
                fullText += token;
              },
            });
            usedModel = GEMINI_HYBRID_MODEL;
            usedProvider = "google";
          }
        } else {
          try {
            await runStreamHybrid({
              query,
              history,
              systemInstruction,
              model: body.model,
              signal: abortController.signal,
              webSearchRunner: runWebSearch,
              onWebSources: emitWebSources,
              onWebSearchError: emitWebSearchError,
              onChunk: (token) => {
                fullText += token;
              },
            });
          } catch (gemErr) {
            if (allowFallback && fallbackTargetsOllama) {
              fallbackUsed = true;
              fullText = "";
              const ollamaFb = await runOllama({
                query,
                history,
                systemInstruction,
                model: body.fallbackModel,
                workspaceId,
                signal: abortController.signal,
                webSearchRunner: runWebSearch,
                onWebSources: emitWebSources,
                onChunk: (token) => {
                  fullText += token;
                },
                onReasoning: () => {},
              });
              reasoningContent = ollamaFb.reasoningContent;
              providerMedia = ollamaFb.media;
              usedModel = ollamaFb.model;
              usedProvider = "ollama";
              isLocal = true;
            } else {
              throw gemErr;
            }
          }
        }

        const resolvedMedia = await mediaPromise;
        const mergedMedia = normalizeMediaList(
          [...providerMedia, ...resolvedMedia] as unknown as Array<Record<string, unknown>>
        );
        res.json({
          text: fullText,
          reasoning_content: reasoningContent,
          model: usedModel,
          provider: usedProvider,
          is_local: isLocal,
          fallback_used: fallbackUsed,
          retrievals,
          sources: webSources,
          webSearch: webSearchStatusInfo,
          media: mergedMedia,
          media_status: mediaStatusEvents,
        });
      } catch (err) {
        if (err instanceof OllamaProviderError) {
          res.status(err.status).json({
            error: {
              code: err.code,
              title: err.title,
              message: err.message,
            },
          });
          return;
        }
        if (err instanceof BigPickleProviderError) {
          res.status(err.status).json({
            error: {
              code: err.code,
              title: err.title,
              message: err.message,
            },
          });
          return;
        }
        if (err instanceof OpenRouterProviderError) {
          res.status(err.status).json({
            error: {
              code: err.code,
              title: err.title,
              message: err.message,
            },
          });
          return;
        }
        const info = classifyGeminiError(err);
        res.status(info.status).json({
          error: {
            code: info.code,
            title: info.title,
            message: info.message,
          },
        });
      }
      return;
    }

    // Stream SSE frames compatible with src/lib/chatStream.ts
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");

    const webCitations = toWebChatCitations(webSources);
    const chatContext =
      workspace || retrievals.length > 0 || webCitations.length > 0 || webSearchStatusInfo
        ? {
            memories: workspace
              ? [
                  {
                    title: `MCP Sparks: ${workspace.sourceName}`,
                    memory_type: "project",
                    similarity: retrievals[0]?.similarity ?? 0.92,
                  },
                ]
              : [],
            citations: [
              ...retrievals.map((r, idx) => ({
                id: r.chunk.id || `mcp-cit-${idx}`,
                document_id: r.chunk.fileName,
                file_name: r.chunk.fileName,
                page_number: r.chunk.chunkIndex,
                snippet: r.chunk.text,
                score: r.similarity,
                similarity: r.similarity,
                source_type: "document" as const,
              })),
              ...webCitations,
            ],
            ...(webSearchStatusInfo ? { webSearch: webSearchStatusInfo } : {}),
          }
        : null;

    if (chatContext) {
      res.write(`event: context\ndata: ${JSON.stringify(chatContext)}\n\n`);
    }
    if (webSources.length > 0) {
      res.write(
        `event: sources\ndata: ${JSON.stringify({
          provider: webSearchStatusInfo?.provider,
          query: webSearchStatusInfo?.query,
          sources: webSources,
        })}\n\n`
      );
    }

    sseStreamOpen = true;
    while (queuedMediaStatuses.length > 0) {
      const evt = queuedMediaStatuses.shift();
      if (evt && !abortController.signal.aborted && !res.writableEnded) {
        res.write(`event: media_status\ndata: ${JSON.stringify(evt)}\n\n`);
      }
    }

    try {
      let providerMedia: MediaAttachment[] = [];

      if (targetIsOllama) {
        const directImageTurn = await handleExplicitImageTurnText({
          onChunk: (token) => {
            res.write(
              `data: ${JSON.stringify({
                choices: [{ delta: { content: token } }],
              })}\n\n`
            );
          },
        });
        if (directImageTurn) {
          providerMedia = directImageTurn.media;
        } else {
          const ollamaRes = await runOllama({
            query,
            history,
            systemInstruction,
            model: body.model,
            workspaceId,
            signal: abortController.signal,
            onMediaStatus: emitMediaStatus,
            webSearchRunner: runWebSearch,
            onWebSources: emitWebSources,
            onReasoning: (delta) => {
              res.write(`event: reasoning\ndata: ${JSON.stringify({ delta })}\n\n`);
            },
            onChunk: (token) => {
              res.write(
                `data: ${JSON.stringify({
                  choices: [{ delta: { content: token } }],
                })}\n\n`
              );
            },
          });
          providerMedia = ollamaRes.media;
        }
      } else if (targetIsBigPickle) {
        try {
          const bpRes = await runBigPickle({
            query,
            history,
            systemInstruction,
            model: body.model,
            workspaceId,
            signal: abortController.signal,
            onMediaStatus: emitMediaStatus,
            webSearchRunner: runWebSearch,
            onWebSources: emitWebSources,
            onReasoning: (delta) => {
              res.write(`event: reasoning\ndata: ${JSON.stringify({ delta })}\n\n`);
            },
            onChunk: (token) => {
              res.write(
                `data: ${JSON.stringify({
                  choices: [{ delta: { content: token } }],
                })}\n\n`
              );
            },
          });
          providerMedia = bpRes.media;
        } catch (bpErr) {
          if (allowFallback && fallbackTargetsOllama) {
            const ollamaFb = await runOllama({
              query,
              history,
              systemInstruction,
              model: body.fallbackModel,
              workspaceId,
              signal: abortController.signal,
              webSearchRunner: runWebSearch,
              onWebSources: emitWebSources,
              onReasoning: (delta) => {
                res.write(`event: reasoning\ndata: ${JSON.stringify({ delta })}\n\n`);
              },
              onChunk: (token) => {
                res.write(
                  `data: ${JSON.stringify({
                    choices: [{ delta: { content: token } }],
                  })}\n\n`
                );
              },
            });
            providerMedia = ollamaFb.media;
          } else if (allowFallback && (options.streamHybridRunner || isGeminiConfigured())) {
            await runStreamHybrid({
              query,
              history,
              systemInstruction,
              signal: abortController.signal,
              webSearchRunner: runWebSearch,
              onWebSources: emitWebSources,
              onChunk: (token) => {
                res.write(
                  `data: ${JSON.stringify({
                    choices: [{ delta: { content: token } }],
                  })}\n\n`
                );
              },
            });
          } else {
            throw bpErr;
          }
        }
      } else if (targetIsCloudOpenRouter) {
        const orCfg = getOpenRouterConfig();
        const streamToken = (token: string) => {
          res.write(
            `data: ${JSON.stringify({
              choices: [{ delta: { content: token } }],
            })}\n\n`
          );
        };
        if (options.openRouterRunner || orCfg.configured) {
          try {
            const orRes = await runOpenRouter({
              query,
              history,
              systemInstruction,
              model: body.model,
              workspaceId,
              signal: abortController.signal,
              onMediaStatus: emitMediaStatus,
              webSearchRunner: runWebSearch,
              onWebSources: emitWebSources,
              onWebSearchError: emitWebSearchError,
              onReasoning: (delta) => {
                res.write(`event: reasoning\ndata: ${JSON.stringify({ delta })}\n\n`);
              },
              onChunk: streamToken,
            });
            providerMedia = orRes.media;
          } catch (orErr) {
            if (allowFallback && fallbackTargetsOllama) {
              const ollamaFb = await runOllama({
                query,
                history,
                systemInstruction,
                model: body.fallbackModel,
                workspaceId,
                signal: abortController.signal,
                webSearchRunner: runWebSearch,
                onWebSources: emitWebSources,
                onReasoning: (delta) => {
                  res.write(`event: reasoning\ndata: ${JSON.stringify({ delta })}\n\n`);
                },
                onChunk: streamToken,
              });
              providerMedia = ollamaFb.media;
            } else if (allowFallback && (options.streamHybridRunner || isGeminiConfigured())) {
              await runStreamHybrid({
                query,
                history,
                systemInstruction,
                model: GEMINI_HYBRID_MODEL,
                signal: abortController.signal,
                webSearchRunner: runWebSearch,
                onWebSources: emitWebSources,
                onWebSearchError: emitWebSearchError,
                onChunk: streamToken,
              });
            } else {
              throw orErr;
            }
          }
        } else if (allowFallback && fallbackTargetsOllama) {
          const ollamaFb = await runOllama({
            query,
            history,
            systemInstruction,
            model: body.fallbackModel,
            workspaceId,
            signal: abortController.signal,
            webSearchRunner: runWebSearch,
            onWebSources: emitWebSources,
            onReasoning: (delta) => {
              res.write(`event: reasoning\ndata: ${JSON.stringify({ delta })}\n\n`);
            },
            onChunk: streamToken,
          });
          providerMedia = ollamaFb.media;
        } else {
          await runStreamHybrid({
            query,
            history,
            systemInstruction,
            model: GEMINI_HYBRID_MODEL,
            signal: abortController.signal,
            webSearchRunner: runWebSearch,
            onWebSources: emitWebSources,
            onWebSearchError: emitWebSearchError,
            onChunk: streamToken,
          });
        }
      } else {
        try {
          await runStreamHybrid({
            query,
            history,
            systemInstruction,
            model: body.model,
            signal: abortController.signal,
            webSearchRunner: runWebSearch,
            onWebSources: emitWebSources,
            onWebSearchError: emitWebSearchError,
            onChunk: (token) => {
              res.write(
                `data: ${JSON.stringify({
                  choices: [{ delta: { content: token } }],
                })}\n\n`
              );
            },
          });
        } catch (gemErr) {
          if (allowFallback && fallbackTargetsOllama) {
            const ollamaFb = await runOllama({
              query,
              history,
              systemInstruction,
              model: body.fallbackModel,
              workspaceId,
              signal: abortController.signal,
              webSearchRunner: runWebSearch,
              onWebSources: emitWebSources,
              onReasoning: (delta) => {
                res.write(`event: reasoning\ndata: ${JSON.stringify({ delta })}\n\n`);
              },
              onChunk: (token) => {
                res.write(
                  `data: ${JSON.stringify({
                    choices: [{ delta: { content: token } }],
                  })}\n\n`
                );
              },
            });
            providerMedia = ollamaFb.media;
          } else {
            throw gemErr;
          }
        }
      }

      const resolvedMedia = await mediaPromise;
      const mergedMedia = normalizeMediaList(
        [...providerMedia, ...resolvedMedia] as unknown as Array<Record<string, unknown>>
      );
      res.write(`event: media\ndata: ${JSON.stringify(mergedMedia)}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    } catch (err) {
      const info =
        err instanceof OllamaProviderError
          ? { code: err.code, title: err.title, message: err.message }
          : err instanceof BigPickleProviderError
          ? { code: err.code, title: err.title, message: err.message }
          : err instanceof OpenRouterProviderError
          ? { code: err.code, title: err.title, message: err.message }
          : classifyGeminiError(err);
      res.write(
        `data: ${JSON.stringify({
          error: {
            code: info.code,
            title: info.title,
            message: info.message,
          },
        })}\n\n`
      );
      res.end();
    }
  };

  app.post("/api/gemini/hybrid", handleHybridChatRequest);
  app.post("/api/chat", handleHybridChatRequest);

  if (attachVite && !isProduction && !process.env.VERCEL) {
    // Development mode: Mount Vite dev server middleware
    const viteModule = "vite";
    const { createServer: createViteServer } = (await import(
      /* @vite-ignore */ viteModule
    )) as typeof import("vite");
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        host: "0.0.0.0",
        port: PORT,
        hmr: false,
      },
      appType: "spa",
    });

    app.use(vite.middlewares);
  } else if (attachVite && isProduction) {
    // Production mode: Serve built static files from dist
    const distPath = path.resolve(__dirname, "dist");

    if (fs.existsSync(distPath)) {
      app.use(
        express.static(distPath, {
          maxAge: "1d",
          setHeaders: (res, filePath) => {
            if (filePath.includes("/assets/")) {
              res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
            }
          },
        })
      );

      // SPA fallback to index.html for React Router client-side routing (Express 5 compatible)
      app.use((req: Request, res: Response, next) => {
        if (req.method !== "GET" && req.method !== "HEAD") {
          next();
          return;
        }
        res.sendFile(path.resolve(distPath, "index.html"));
      });
    } else {
      app.use((_req: Request, res: Response) => {
        res.status(503).send("Application dist bundle not found. Please run 'npm run build' first.");
      });
    }
  }

  return app;
}

const isDirectEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectEntry) {
  createAppServer()
    .then((app) => {
      const server = app.listen(PORT, "0.0.0.0", () => {
        console.log(
          `[austech] Server running on http://0.0.0.0:${PORT} (${isProduction ? "production" : "development"})`
        );
      });

      const shutdown = () => {
        console.log("[austech] Received termination signal. Closing server...");
        server.close(() => {
          console.log("[austech] Server closed.");
          process.exit(0);
        });
      };

      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
    })
    .catch((err) => {
      console.error("[austech] Failed to start server:", err);
      process.exit(1);
    });
}
