import { useState, useEffect, useCallback } from "react";
import {
  extractAndChunkFiles,
  checkHybridBackendStatus,
  registerWorkspaceWithMcp,
  scanFolderWithMcp,
  clearMcpWorkspaceBackend,
  retrieveSparksLocally,
  streamGeminiHybridGeneration,
  saveLocalRagIndex,
  loadLocalRagIndex,
  type LocalRagIndex,
  type RetrievalResult,
  type HybridBackendStatus,
  type RagUploadInput,
  DEFAULT_HYBRID_CONFIG,
} from "@/lib/localRag";
import type { ChatContext } from "@/features/memory/types";
import type { MediaAttachment, MediaStatusEvent } from "@/types/media";
import { toast } from "sonner";

export type RagPhase = "idle" | "extracting" | "chunking" | "registering" | "ready" | "error";

export function useLocalRag() {
  const [index, setIndex] = useState<LocalRagIndex | null>(() => loadLocalRagIndex());
  const [phase, setPhase] = useState<RagPhase>(() => (loadLocalRagIndex() ? "ready" : "idle"));
  const [statusMessage, setStatusMessage] = useState("");
  const [progressPercent, setProgressPercent] = useState(0);
  const [hybridStatus, setHybridStatus] = useState<HybridBackendStatus | null>(null);
  const [checkingBackend, setCheckingBackend] = useState(false);

  const isBusy = phase === "extracting" || phase === "chunking" || phase === "registering";

  const checkHealth = useCallback(async (): Promise<HybridBackendStatus> => {
    setCheckingBackend(true);
    try {
      const status = await checkHybridBackendStatus();
      setHybridStatus(status);
      return status;
    } finally {
      setCheckingBackend(false);
    }
  }, []);

  useEffect(() => {
    void checkHealth();
  }, [checkHealth]);

  const ingestFiles = useCallback(
    async (input: RagUploadInput) => {
      const label =
        input instanceof File
          ? input.name
          : `${Array.isArray(input) ? input.length : input.length} selected item(s)`;

      setPhase("extracting");
      setStatusMessage(`Inspecting ${label}...`);
      setProgressPercent(10);

      try {
        const { sourceName, files, chunks, fileContents, folderTree } =
          await extractAndChunkFiles(input, (msg, pct) => {
            setStatusMessage(msg);
            if (pct !== undefined) setProgressPercent(pct);
          });

        setPhase("registering");
        setStatusMessage(`Registering ${files.length} files (${chunks.length} chunks) with MCP LocalFileServer...`);
        setProgressPercent(82);

        let mcpSynced = false;
        let resolvedTree = folderTree;
        try {
          const mcpResult = await registerWorkspaceWithMcp({
            sourceName,
            files,
            chunks,
            fileContents,
          });
          mcpSynced = mcpResult.ok;
          if (mcpResult.folderTree) {
            resolvedTree = mcpResult.folderTree;
          }
        } catch (err) {
          console.warn("[useLocalRag] MCP registration warning (continuing with local index):", err);
        }

        const newIndex: LocalRagIndex = {
          sourceName,
          files,
          chunks,
          totalChunks: chunks.length,
          indexedAt: Date.now(),
          embeddingModel: DEFAULT_HYBRID_CONFIG.embeddingModel,
          llmModel: DEFAULT_HYBRID_CONFIG.llmModel,
          folderTree: resolvedTree,
          mcpSynced,
        };

        setIndex(newIndex);
        saveLocalRagIndex(newIndex);
        setPhase("ready");
        setStatusMessage(
          `Indexed ${files.length} files (${chunks.length} working sparks)${mcpSynced ? " · MCP synced" : ""}`
        );
        setProgressPercent(100);
        void checkHealth();

        toast.success("MCP Working Sparks Ready", {
          description: `${sourceName}: ${chunks.length} chunks indexed for Gemini + MCP reasoning`,
        });

        return newIndex;
      } catch (err) {
        setPhase("error");
        const msg = err instanceof Error ? err.message : "Ingestion failed";
        setStatusMessage(msg);
        toast.error("Ingestion failed", { description: msg });
        throw err;
      }
    },
    [checkHealth]
  );

  const ingestFolderPath = useCallback(
    async (folderPath: string) => {
      const trimmed = folderPath.trim();
      if (!trimmed) {
        throw new Error("Please enter a directory path to scan with MCP.");
      }

      setPhase("registering");
      setStatusMessage(`Scanning folder '${trimmed}' via MCP read_folder_structure...`);
      setProgressPercent(45);

      try {
        const result = await scanFolderWithMcp(trimmed);
        setIndex(result.index);
        saveLocalRagIndex(result.index);
        setPhase("ready");
        setStatusMessage(
          `Scanned ${result.index.files.length} files (${result.index.totalChunks} chunks) via MCP`
        );
        setProgressPercent(100);
        void checkHealth();

        toast.success("MCP Folder Scanned", {
          description: `${result.index.sourceName}: ${result.index.totalChunks} working sparks ready`,
        });

        return result.index;
      } catch (err) {
        setPhase("error");
        const msg = err instanceof Error ? err.message : "MCP folder scan failed";
        setStatusMessage(msg);
        toast.error("MCP Scan Failed", { description: msg });
        throw err;
      }
    },
    [checkHealth]
  );

  const ingestFile = useCallback(
    async (file: File) => ingestFiles(file),
    [ingestFiles]
  );

  const clearIndex = useCallback(() => {
    setIndex(null);
    saveLocalRagIndex(null);
    setPhase("idle");
    setStatusMessage("");
    setProgressPercent(0);
    void clearMcpWorkspaceBackend().then(() => checkHealth());
    toast.info("MCP workspace context cleared");
  }, [checkHealth]);

  const queryContext = useCallback(
    async (query: string, topK: number = DEFAULT_HYBRID_CONFIG.topK): Promise<RetrievalResult[]> => {
      if (!index || index.chunks.length === 0) return [];
      return retrieveSparksLocally(query, index.chunks, topK);
    },
    [index]
  );

  const ensureMcpSynced = useCallback(async () => {
    if (!index || index.chunks.length === 0) return;
    try {
      const status = await checkHybridBackendStatus();
      if (status.online && !status.activeWorkspace) {
        const byFile = new Map<string, string[]>();
        for (const chunk of index.chunks) {
          const list = byFile.get(chunk.fileName) || [];
          list.push(chunk.text);
          byFile.set(chunk.fileName, list);
        }
        const fileContents: Record<string, string> = {};
        byFile.forEach((parts, name) => {
          fileContents[name] = parts.join("\n\n");
        });
        await registerWorkspaceWithMcp({
          sourceName: index.sourceName,
          files: index.files,
          chunks: index.chunks,
          fileContents,
        });
      }
    } catch {
      // Ignore sync retry failure; inference route handles missing workspace gracefully
    }
  }, [index]);

  const generateHybridResponse = useCallback(
    async (opts: {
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
    }): Promise<{
      answer: string;
      retrievals: RetrievalResult[];
      media: MediaAttachment[];
      receivedDone: boolean;
    }> => {
      await ensureMcpSynced();

      const retrievals = index && index.chunks.length > 0
        ? retrieveSparksLocally(opts.query, index.chunks, DEFAULT_HYBRID_CONFIG.topK)
        : [];

      const { text, media, receivedDone } = await streamGeminiHybridGeneration({
        query: opts.query,
        messages: opts.messages,
        mode: opts.mode,
        tone: opts.tone,
        model: opts.model,
        signal: opts.signal,
        onContext: opts.onContext,
        onMedia: opts.onMedia,
        onMediaStatus: opts.onMediaStatus,
        onReasoning: opts.onReasoning,
        onChunk: opts.onChunk,
      });

      return { answer: text, retrievals, media, receivedDone };
    },
    [ensureMcpSynced, index]
  );

  const generateLocalResponse = useCallback(
    async (
      userQuery: string,
      signal?: AbortSignal,
      onChunk?: (chunk: string) => void
    ): Promise<{ answer: string; retrievals: RetrievalResult[] }> => {
      const res = await generateHybridResponse({
        query: userQuery,
        signal,
        onChunk: onChunk || (() => {}),
      });
      return { answer: res.answer, retrievals: res.retrievals };
    },
    [generateHybridResponse]
  );

  return {
    index,
    phase,
    isBusy,
    statusMessage,
    progressPercent,
    hybridStatus,
    checkingBackend,
    checkHealth,
    ingestFile,
    ingestFiles,
    ingestFolderPath,
    clearIndex,
    queryContext,
    generateHybridResponse,
    generateLocalResponse,
  };
}
