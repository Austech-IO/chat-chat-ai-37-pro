import { useState, useEffect, useCallback, useRef } from "react";
import {
  extractAndChunkFiles,
  embedAllChunks,
  retrieveRelevantChunks,
  buildRagSystemPrompt,
  streamOllamaGeneration,
  checkOllamaHealth,
  saveLocalRagIndex,
  loadLocalRagIndex,
  type LocalRagIndex,
  type RetrievalResult,
  type OllamaStatus,
  DEFAULT_OLLAMA_CONFIG,
} from "@/lib/localRag";
import { toast } from "sonner";

export type RagPhase = "idle" | "extracting" | "chunking" | "embedding" | "ready" | "error";

export function useLocalRag() {
  const [index, setIndex] = useState<LocalRagIndex | null>(() => loadLocalRagIndex());
  const [phase, setPhase] = useState<RagPhase>(() => (loadLocalRagIndex() ? "ready" : "idle"));
  const [statusMessage, setStatusMessage] = useState("");
  const [progressPercent, setProgressPercent] = useState(0);
  const [ollamaStatus, setOllamaStatus] = useState<OllamaStatus | null>(null);
  const [checkingOllama, setCheckingOllama] = useState(false);
  const isBusy = phase === "extracting" || phase === "chunking" || phase === "embedding";

  const abortRef = useRef<AbortController | null>(null);

  const checkHealth = useCallback(async (): Promise<OllamaStatus> => {
    setCheckingOllama(true);
    try {
      const status = await checkOllamaHealth(DEFAULT_OLLAMA_CONFIG.baseUrl);
      setOllamaStatus(status);
      return status;
    } finally {
      setCheckingOllama(false);
    }
  }, []);

  // Periodic health check on mount or when index is active
  useEffect(() => {
    checkHealth();
  }, [checkHealth]);

  const ingestFile = useCallback(
    async (file: File) => {
      // Step 1: Health check Ollama first
      setPhase("extracting");
      setStatusMessage(`Inspecting ${file.name}...`);
      setProgressPercent(5);

      const health = await checkHealth();
      if (!health.online) {
        setPhase("error");
        setStatusMessage("Local Ollama instance not reachable at http://localhost:11434");
        toast.error("Ollama Offline", {
          description: "Please start Ollama with 'ollama serve' and ensure OLLAMA_ORIGINS='*'",
        });
        throw new Error(
          "Local Ollama is offline. Run 'ollama serve' on your machine."
        );
      }

      try {
        // Step 2: Extraction & Chunking
        setStatusMessage(`Extracting files from ${file.name}...`);
        const { sourceName, files, chunks } = await extractAndChunkFiles(
          file,
          (msg, pct) => {
            setStatusMessage(msg);
            if (pct !== undefined) setProgressPercent(pct);
          }
        );

        // Step 3: Embeddings via nomic-embed-text:latest
        setPhase("embedding");
        setStatusMessage(`Generating embeddings for ${chunks.length} chunks via ${DEFAULT_OLLAMA_CONFIG.embeddingModel}...`);

        const embeddedChunks = await embedAllChunks(
          chunks,
          DEFAULT_OLLAMA_CONFIG.embeddingModel,
          DEFAULT_OLLAMA_CONFIG.baseUrl,
          (current, total, msg) => {
            const pct = Math.round(50 + (current / total) * 50);
            setProgressPercent(pct);
            setStatusMessage(msg);
          }
        );

        const newIndex: LocalRagIndex = {
          sourceName,
          files,
          chunks: embeddedChunks,
          totalChunks: embeddedChunks.length,
          indexedAt: Date.now(),
          embeddingModel: DEFAULT_OLLAMA_CONFIG.embeddingModel,
          llmModel: DEFAULT_OLLAMA_CONFIG.llmModel,
        };

        setIndex(newIndex);
        saveLocalRagIndex(newIndex);
        setPhase("ready");
        setStatusMessage(`Successfully indexed ${files.length} files (${embeddedChunks.length} chunks)`);
        setProgressPercent(100);

        toast.success("Codebase Indexed!", {
          description: `${sourceName}: ${embeddedChunks.length} chunks embedded with ${DEFAULT_OLLAMA_CONFIG.embeddingModel}`,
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

  const clearIndex = useCallback(() => {
    setIndex(null);
    saveLocalRagIndex(null);
    setPhase("idle");
    setStatusMessage("");
    setProgressPercent(0);
    toast.info("Local RAG index cleared");
  }, []);

  const queryContext = useCallback(
    async (query: string, topK: number = DEFAULT_OLLAMA_CONFIG.topK): Promise<RetrievalResult[]> => {
      if (!index || index.chunks.length === 0) return [];
      return await retrieveRelevantChunks(
        query,
        index.chunks,
        topK,
        index.embeddingModel,
        DEFAULT_OLLAMA_CONFIG.baseUrl
      );
    },
    [index]
  );

  const generateLocalResponse = useCallback(
    async (
      userQuery: string,
      signal?: AbortSignal,
      onChunk?: (chunk: string) => void
    ): Promise<{ answer: string; retrievals: RetrievalResult[] }> => {
      // 1. Retrieve top-k context chunks
      let retrievals: RetrievalResult[] = [];
      if (index && index.chunks.length > 0) {
        try {
          retrievals = await queryContext(userQuery, DEFAULT_OLLAMA_CONFIG.topK);
        } catch (err) {
          console.warn("[useLocalRag] Retrieval fallback:", err);
        }
      }

      // 2. Build system prompt injecting chunks
      const systemPrompt = buildRagSystemPrompt(retrievals);

      // 3. Stream from qwen2.5-coder:7b
      const answer = await streamOllamaGeneration({
        prompt: userQuery,
        systemPrompt,
        model: index?.llmModel || DEFAULT_OLLAMA_CONFIG.llmModel,
        baseUrl: DEFAULT_OLLAMA_CONFIG.baseUrl,
        signal,
        onChunk: onChunk || (() => {}),
      });

      return { answer, retrievals };
    },
    [index, queryContext]
  );

  return {
    index,
    phase,
    isBusy,
    statusMessage,
    progressPercent,
    ollamaStatus,
    checkingOllama,
    checkHealth,
    ingestFile,
    clearIndex,
    queryContext,
    generateLocalResponse,
  };
}
