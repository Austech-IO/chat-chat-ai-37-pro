// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  buildOllamaModelDescriptor,
  getOllamaConfig,
  getRemoteProviders,
  isOllamaEmbeddingModel,
  isOllamaModel,
  resolveOllamaWireModel,
} from "../../server/providerConfig";
import {
  OllamaValidationError,
  OllamaUnavailableError,
  clearOllamaDiscoveryCache,
  generateOllamaEmbedding,
  listOllamaModels,
  streamOllamaChat,
} from "../../server/ollamaClient";
import { BigPickleRateLimitError } from "../../server/bigPickleClient";
import {
  clearMcpWorkspace,
  readFolderStructureTool,
} from "../../server/mcpFileStore";
import { createAppServer } from "../../server";
import { consumeSseStream } from "../lib/chatStream";

function createNdjsonStream(objects: unknown[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const obj of objects) {
        controller.enqueue(encoder.encode(`${JSON.stringify(obj)}\n`));
      }
      controller.close();
    },
  });
}

describe("Local Ollama Provider Config, Discovery, Streaming & API Routing", () => {
  const envBackup = {
    OLLAMA_BASE_URL: process.env.OLLAMA_BASE_URL,
    OLLAMA_WSL_HOST: process.env.OLLAMA_WSL_HOST,
    WSL_HOST_IP: process.env.WSL_HOST_IP,
    OLLAMA_DEFAULT_MODEL: process.env.OLLAMA_DEFAULT_MODEL,
    OLLAMA_EMBED_MODEL: process.env.OLLAMA_EMBED_MODEL,
    OLLAMA_TIMEOUT: process.env.OLLAMA_TIMEOUT,
    BIG_PICKLE_API_KEY: process.env.BIG_PICKLE_API_KEY,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  };

  beforeEach(() => {
    clearMcpWorkspace("default");
    clearOllamaDiscoveryCache();
    for (const key of Object.keys(envBackup)) {
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const [key, val] of Object.entries(envBackup)) {
      if (val !== undefined) process.env[key] = val;
      else delete process.env[key];
    }
  });

  it("reads OLLAMA_* env defaults, WSL bridge, and separates chat vs embedding-only metadata", () => {
    const defaults = getOllamaConfig();
    expect(defaults.baseUrl).toBe("http://localhost:11434");
    expect(defaults.defaultModel).toBe("qwen3.5:4b");
    expect(defaults.embedModel).toBe("nomic-embed-text:latest");
    expect(defaults.timeoutSeconds).toBe(120);
    expect(defaults.chatModels).toContain("qwen3.5:4b");
    expect(defaults.chatModels).toContain("gemma3:4b");
    expect(defaults.chatModels).toContain("qwen2.5-coder:7b");
    expect(defaults.chatModels).toContain("llama3.2:3b");
    expect(defaults.chatModels).toContain("glm-5.3-flash:cloud");
    expect(defaults.chatModels).not.toContain("nomic-embed-text:latest");

    process.env.WSL_HOST_IP = "172.25.16.1";
    expect(getOllamaConfig().baseUrl).toBe("http://172.25.16.1:11434");

    process.env.OLLAMA_BASE_URL = "http://127.0.0.1:11435/";
    process.env.OLLAMA_TIMEOUT = "180";
    const custom = getOllamaConfig();
    expect(custom.baseUrl).toBe("http://127.0.0.1:11435");
    expect(custom.timeoutSeconds).toBe(180);

    expect(isOllamaModel("ollama/qwen3.5:4b")).toBe(true);
    expect(isOllamaModel("qwen2.5-coder:7b")).toBe(true);
    expect(isOllamaModel("opencode/big-pickle")).toBe(false);
    expect(resolveOllamaWireModel("ollama/gemma3:4b")).toBe("gemma3:4b");

    expect(isOllamaEmbeddingModel("nomic-embed-text:latest")).toBe(true);
    expect(isOllamaEmbeddingModel("ollama/nomic-embed-text:latest")).toBe(true);
    expect(isOllamaEmbeddingModel("qwen3.5:4b")).toBe(false);

    const chatMeta = buildOllamaModelDescriptor("qwen3.5:4b", { discovered: true });
    expect(chatMeta.provider).toBe("ollama");
    expect(chatMeta.is_local).toBe(true);
    expect(chatMeta.is_embedding_only).toBe(false);
    expect(chatMeta.supports_chat).toBe(true);

    const embedMeta = buildOllamaModelDescriptor("nomic-embed-text:latest");
    expect(embedMeta.is_embedding_only).toBe(true);
    expect(embedMeta.supports_chat).toBe(false);

    // Remote provider registry remains cleanly separated
    const remotes = getRemoteProviders();
    expect(remotes.some((r) => r.provider === "ollama")).toBe(false);
  });

  it("discovers models from /api/tags, separates nomic-embed-text, and falls back gracefully when Ollama is offline", async () => {
    const fetchTagsMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          models: [
            { name: "qwen3.5:4b", size: 2500000000 },
            { name: "gemma3:4b", size: 2600000000 },
            {
              name: "nomic-embed-text:latest",
              size: 274000000,
              details: { family: "nomic-bert" },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    const onlineRes = await listOllamaModels({
      forceRefresh: true,
      fetchImpl: fetchTagsMock as unknown as typeof fetch,
    });
    expect(onlineRes.online).toBe(true);
    expect(onlineRes.fallbackToDefaults).toBe(false);
    expect(onlineRes.models.map((m) => m.model)).toEqual(["qwen3.5:4b", "gemma3:4b"]);
    expect(onlineRes.embeddingModels.map((m) => m.model)).toEqual([
      "nomic-embed-text:latest",
    ]);

    const offlineFetchMock = vi.fn(async () => {
      throw new Error("ECONNREFUSED 127.0.0.1:11434");
    });
    const offlineRes = await listOllamaModels({
      forceRefresh: true,
      fetchImpl: offlineFetchMock as unknown as typeof fetch,
    });
    expect(offlineRes.online).toBe(false);
    expect(offlineRes.fallbackToDefaults).toBe(true);
    expect(offlineRes.error).toContain("ollama serve");
    expect(offlineRes.models.some((m) => m.model === "qwen3.5:4b")).toBe(true);
  });

  it("streams /api/chat NDJSON with tool calls, rejects embedding-only models, and generates embeddings", async () => {
    await expect(
      streamOllamaChat({
        query: "Hello",
        systemInstruction: "Sys",
        model: "ollama/nomic-embed-text:latest",
        onChunk: () => {},
      })
    ).rejects.toBeInstanceOf(OllamaValidationError);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "austech-ollama-media-"));
    try {
      fs.mkdirSync(path.join(tmpDir, "assets"), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, "README.md"), "# Local Ollama Demo");
      fs.writeFileSync(
        path.join(tmpDir, "assets", "diagram.png"),
        Buffer.from("89504e470d0a1a0a", "hex")
      );
      readFolderStructureTool(tmpDir, { register: true, workspaceId: "default" });

      const ndjson = createNdjsonStream([
        { message: { role: "assistant", thinking: "Inspecting local sparks. " }, done: false },
        { message: { role: "assistant", content: "Local " }, done: false },
        {
          message: {
            role: "assistant",
            content: "answer.",
            tool_calls: [
              {
                function: {
                  name: "mcp_find_media",
                  arguments: { query: "diagram", media_type: "image" },
                },
              },
            ],
          },
          done: true,
        },
      ]);

      const chatFetchMock = vi.fn(async () => {
        return new Response(ndjson, {
          status: 200,
          headers: { "content-type": "application/x-ndjson" },
        });
      });

      const chunks: string[] = [];
      const reasonings: string[] = [];
      const chatRes = await streamOllamaChat({
        query: "Show diagram",
        systemInstruction: "MCP context",
        model: "ollama/qwen3.5:4b",
        workspaceId: "default",
        onChunk: (t) => chunks.push(t),
        onReasoning: (r) => reasonings.push(r),
        fetchImpl: chatFetchMock as unknown as typeof fetch,
      });

      expect(reasonings.join("")).toBe("Inspecting local sparks. ");
      expect(chunks.join("")).toBe("Local answer.");
      expect(chatRes.model).toBe("qwen3.5:4b");
      expect(chatRes.media).toHaveLength(1);
      expect(chatRes.media[0].source).toBe("mcp");
      expect(chatRes.media[0].title).toBe("diagram.png");

      // Offline error surface
      const downFetch = vi.fn(async () => {
        throw new Error("ECONNREFUSED");
      });
      await expect(
        streamOllamaChat({
          query: "Hi",
          systemInstruction: "Sys",
          model: "ollama/qwen3.5:4b",
          onChunk: () => {},
          fetchImpl: downFetch as unknown as typeof fetch,
        })
      ).rejects.toBeInstanceOf(OllamaUnavailableError);

      // Embedding helper (/api/embed)
      const embedFetch = vi.fn(async () => {
        return new Response(
          JSON.stringify({ embeddings: [[0.25, 0.75]] }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      });
      const embRes = await generateOllamaEmbedding({
        input: "Chunk text",
        fetchImpl: embedFetch as unknown as typeof fetch,
      });
      expect(embRes.provider).toBe("ollama");
      expect(embRes.model).toBe("nomic-embed-text:latest");
      expect(embRes.embeddings).toEqual([[0.25, 0.75]]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("exposes /api/providers, /api/ollama/tags, routes ollama models in /api/gemini/hybrid, rejects embedding models, and supports remote->ollama fallback", async () => {
    const app = await createAppServer({
      attachVite: false,
      mediaResolver: async () => [],
      ollamaTagsLister: async () => ({
        online: true,
        provider: "ollama",
        baseUrl: "http://localhost:11434",
        defaultModel: "qwen3.5:4b",
        embedModel: "nomic-embed-text:latest",
        timeoutSeconds: 120,
        models: [buildOllamaModelDescriptor("qwen3.5:4b", { discovered: true })],
        embeddingModels: [
          buildOllamaModelDescriptor("nomic-embed-text:latest", { discovered: true }),
        ],
        allModels: [
          buildOllamaModelDescriptor("qwen3.5:4b", { discovered: true }),
          buildOllamaModelDescriptor("nomic-embed-text:latest", { discovered: true }),
        ],
        fallbackToDefaults: false,
        error: null,
      }),
      bigPickleRunner: async () => {
        throw new BigPickleRateLimitError("Zero credits / rate limited");
      },
      ollamaRunner: async (opts) => {
        opts.onReasoning?.("Local reasoning.");
        opts.onChunk("Streamed from local Ollama.");
        return {
          text: "Streamed from local Ollama.",
          reasoningContent: "Local reasoning.",
          media: [],
          model: resolveOllamaWireModel(opts.model),
        };
      },
    });

    let server!: Server;
    let baseUrl = "";
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    try {
      // 1. /api/providers returns separated remoteProviders & localProviders
      const provResp = await fetch(`${baseUrl}/api/providers`);
      expect(provResp.status).toBe(200);
      const provJson = (await provResp.json()) as {
        remoteProviders: Array<{ id: string; is_local: boolean }>;
        localProviders: Array<{ id: string; provider: string; is_local: boolean }>;
        localOllamaSeparated: boolean;
      };
      expect(provJson.localOllamaSeparated).toBe(true);
      expect(provJson.remoteProviders.every((r) => r.is_local === false)).toBe(true);
      expect(provJson.localProviders).toHaveLength(1);
      expect(provJson.localProviders[0].id).toBe("ollama/qwen3.5:4b");
      expect(provJson.localProviders[0].provider).toBe("ollama");
      expect(provJson.localProviders[0].is_local).toBe(true);

      // 2. /api/ollama/tags returns discovery details
      const tagsResp = await fetch(`${baseUrl}/api/ollama/tags`);
      expect(tagsResp.status).toBe(200);
      const tagsJson = (await tagsResp.json()) as { online: boolean; models: unknown[] };
      expect(tagsJson.online).toBe(true);
      expect(tagsJson.models).toHaveLength(1);

      // 3. Rejects embedding-only model for chat completions with 400
      const badEmbedResp = await fetch(`${baseUrl}/api/gemini/hybrid`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: "Say hello",
          model: "ollama/nomic-embed-text:latest",
        }),
      });
      expect(badEmbedResp.status).toBe(400);
      const badEmbedJson = (await badEmbedResp.json()) as { error: { code: string } };
      expect(badEmbedJson.error.code).toBe("OLLAMA_EMBEDDING_MODEL_UNSUPPORTED");

      // 4. Direct local Ollama SSE stream works without GEMINI_API_KEY
      const sseResp = await fetch(`${baseUrl}/api/gemini/hybrid`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: "Explain MCP sparks",
          model: "ollama/qwen3.5:4b",
        }),
      });
      expect(sseResp.status).toBe(200);
      const tokens: string[] = [];
      const reasoning: string[] = [];
      await consumeSseStream(sseResp.body!.getReader(), {
        onToken: (t) => tokens.push(t),
        onReasoning: (r) => reasoning.push(r),
      });
      expect(reasoning).toEqual(["Local reasoning."]);
      expect(tokens.join("")).toBe("Streamed from local Ollama.");

      // 5. Fallback from opencode/big-pickle to local Ollama when fallbackModel is provided
      const fbResp = await fetch(`${baseUrl}/api/gemini/hybrid`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: "Fallback to local",
          model: "opencode/big-pickle",
          fallbackModel: "ollama/qwen3.5:4b",
          stream: false,
        }),
      });
      expect(fbResp.status).toBe(200);
      const fbJson = (await fbResp.json()) as {
        text: string;
        provider: string;
        is_local: boolean;
        fallback_used: boolean;
      };
      expect(fbJson.text).toBe("Streamed from local Ollama.");
      expect(fbJson.provider).toBe("ollama");
      expect(fbJson.is_local).toBe(true);
      expect(fbJson.fallback_used).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
