// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  getBigPickleConfig,
  getRemoteProviders,
  isBigPickleModel,
  resolveBigPickleWireModel,
} from "../../server/providerConfig";
import {
  BigPickleConfigurationError,
  BigPickleRateLimitError,
  streamBigPickleChatCompletions,
} from "../../server/bigPickleClient";
import {
  clearMcpWorkspace,
  readFolderStructureTool,
} from "../../server/mcpFileStore";
import { createAppServer } from "../../server";
import { consumeSseStream } from "../lib/chatStream";

function createSseReadableStream(frames: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(encoder.encode(frame));
      }
      controller.close();
    },
  });
}

describe("OpenCode Big Pickle Remote Provider & Hybrid Routing", () => {
  const envBackup = {
    BIG_PICKLE_API_KEY: process.env.BIG_PICKLE_API_KEY,
    BIG_PICKLE_BASE_URL: process.env.BIG_PICKLE_BASE_URL,
    BIG_PICKLE_MODEL: process.env.BIG_PICKLE_MODEL,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  };

  beforeEach(() => {
    clearMcpWorkspace("default");
    delete process.env.BIG_PICKLE_API_KEY;
    delete process.env.BIG_PICKLE_BASE_URL;
    delete process.env.BIG_PICKLE_MODEL;
    delete process.env.GEMINI_API_KEY;
  });

  afterEach(() => {
    for (const [key, val] of Object.entries(envBackup)) {
      if (val !== undefined) process.env[key] = val;
      else delete process.env[key];
    }
  });

  it("exposes opencode/big-pickle metadata separated from local Ollama models", () => {
    const defaultCfg = getBigPickleConfig();
    expect(defaultCfg.baseUrl).toBe("https://opencode.ai/zen/v1");
    expect(defaultCfg.model).toBe("big-pickle");
    expect(defaultCfg.configured).toBe(false);

    process.env.BIG_PICKLE_API_KEY = "bp-test-secret";
    process.env.BIG_PICKLE_BASE_URL = "https://opencode.ai/zen/v1/";

    expect(isBigPickleModel("opencode/big-pickle")).toBe(true);
    expect(isBigPickleModel("big-pickle")).toBe(true);
    expect(isBigPickleModel("qwen2.5-coder:7b")).toBe(false);
    expect(resolveBigPickleWireModel("opencode/big-pickle")).toBe("big-pickle");

    const providers = getRemoteProviders();
    const bp = providers.find((p) => p.id === "opencode/big-pickle");
    expect(bp).toBeDefined();
    expect(bp?.provider).toBe("opencode");
    expect(bp?.is_local).toBe(false);
    expect(bp?.is_ollama).toBe(false);
    expect(bp?.supports_reasoning).toBe(true);
    expect(bp?.context_window).toBe(200000);
    expect(bp?.configured).toBe(true);
  });

  it("streams reasoning_content, content deltas, and MCP media tool calls from /chat/completions", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "austech-bp-media-"));
    try {
      fs.mkdirSync(path.join(tmpDir, "assets"), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, "README.md"), "# Workspace\nPipeline docs");
      fs.writeFileSync(
        path.join(tmpDir, "assets", "pipeline.png"),
        Buffer.from("89504e470d0a1a0a", "hex")
      );
      readFolderStructureTool(tmpDir, { register: true, workspaceId: "default" });

      process.env.BIG_PICKLE_API_KEY = "bp-test-key";

      const sseBody = createSseReadableStream([
        'data: {"choices":[{"delta":{"reasoning_content":"Checking workspace assets. "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"Here is the "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"pipeline diagram."}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"mcp_find_media","arguments":"{\\"query\\":\\"pipeline\\",\\"media_type\\":\\"image\\"}"}}]}}]}\n\n',
        "data: [DONE]\n\n",
      ]);

      const fetchMock = vi.fn(async () => {
        return new Response(sseBody, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      });

      const chunks: string[] = [];
      const reasonings: string[] = [];
      const res = await streamBigPickleChatCompletions({
        query: "Show pipeline diagram",
        systemInstruction: "System MCP context",
        model: "opencode/big-pickle",
        workspaceId: "default",
        onChunk: (t) => chunks.push(t),
        onReasoning: (r) => reasonings.push(r),
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [calledUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(calledUrl).toBe("https://opencode.ai/zen/v1/chat/completions");
      const sentPayload = JSON.parse(String(init.body)) as { model: string; stream: boolean };
      expect(sentPayload.model).toBe("big-pickle");
      expect(sentPayload.stream).toBe(true);

      expect(reasonings.join("")).toBe("Checking workspace assets. ");
      expect(chunks.join("")).toBe("Here is the pipeline diagram.");
      expect(res.reasoningContent).toBe("Checking workspace assets.");
      expect(res.media).toHaveLength(1);
      expect(res.media[0].source).toBe("mcp");
      expect(res.media[0].title).toBe("pipeline.png");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("throws structured BigPickleConfigurationError and BigPickleRateLimitError on missing key or 429", async () => {
    await expect(
      streamBigPickleChatCompletions({
        query: "Hi",
        systemInstruction: "Sys",
        onChunk: () => {},
      })
    ).rejects.toBeInstanceOf(BigPickleConfigurationError);

    process.env.BIG_PICKLE_API_KEY = "bp-test-key";
    const fetch429 = vi.fn(async () => {
      return new Response(
        JSON.stringify({ error: { message: "Too many requests to big-pickle" } }),
        { status: 429, headers: { "content-type": "application/json" } }
      );
    });

    await expect(
      streamBigPickleChatCompletions({
        query: "Hi",
        systemInstruction: "Sys",
        maxRetries: 1,
        onChunk: () => {},
        fetchImpl: fetch429 as unknown as typeof fetch,
      })
    ).rejects.toBeInstanceOf(BigPickleRateLimitError);
    expect(fetch429).toHaveBeenCalledTimes(2);
  });

  it("routes /api/gemini/hybrid to opencode/big-pickle, serves /api/providers, and falls back safely to Gemini on 429", async () => {
    process.env.BIG_PICKLE_API_KEY = "bp-test-key";

    const app = await createAppServer({
      attachVite: false,
      mediaResolver: async () => [],
      bigPickleRunner: async (opts) => {
        opts.onReasoning?.("Thinking step 1.");
        opts.onChunk("Big Pickle response.");
        return {
          text: "Big Pickle response.",
          reasoningContent: "Thinking step 1.",
          media: [
            {
              type: "image",
              url: "/api/media/generated/bp-1",
              title: "Generated Chart",
              source: "generated",
            },
          ],
          model: "big-pickle",
        };
      },
    });

    let server: Server;
    let baseUrl = "";
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    try {
      const providersResp = await fetch(`${baseUrl}/api/providers`);
      expect(providersResp.status).toBe(200);
      const providersJson = (await providersResp.json()) as {
        localOllamaSeparated: boolean;
        remoteProviders: Array<{ id: string; is_local: boolean; is_ollama: boolean }>;
      };
      expect(providersJson.localOllamaSeparated).toBe(true);
      expect(
        providersJson.remoteProviders.some(
          (p) => p.id === "opencode/big-pickle" && p.is_local === false && p.is_ollama === false
        )
      ).toBe(true);

      const sseResp = await fetch(`${baseUrl}/api/gemini/hybrid`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: "Analyze repo",
          model: "opencode/big-pickle",
        }),
      });
      expect(sseResp.status).toBe(200);
      expect(sseResp.body).not.toBeNull();

      const tokens: string[] = [];
      const reasoning: string[] = [];
      const media: unknown[] = [];
      await consumeSseStream(sseResp.body!.getReader(), {
        onToken: (t) => tokens.push(t),
        onReasoning: (r) => reasoning.push(r),
        onMedia: (m) => media.push(...m),
      });

      expect(reasoning).toEqual(["Thinking step 1."]);
      expect(tokens.join("")).toBe("Big Pickle response.");
      expect(media).toHaveLength(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // Fallback when bigPickleRunner hits rate limit
    const fallbackApp = await createAppServer({
      attachVite: false,
      mediaResolver: async () => [],
      bigPickleRunner: async () => {
        throw new BigPickleRateLimitError("Rate limited on opencode/big-pickle");
      },
      streamHybridRunner: async (opts) => {
        opts.onChunk("Safe Gemini fallback.");
        return "Safe Gemini fallback.";
      },
    });

    await new Promise<void>((resolve) => {
      server = fallbackApp.listen(0, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    try {
      const fbResp = await fetch(`${baseUrl}/api/gemini/hybrid`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: "Fallback check",
          model: "opencode/big-pickle",
          stream: false,
        }),
      });
      expect(fbResp.status).toBe(200);
      const fbJson = (await fbResp.json()) as {
        text: string;
        provider: string;
        fallback_used: boolean;
      };
      expect(fbJson.text).toBe("Safe Gemini fallback.");
      expect(fbJson.provider).toBe("google");
      expect(fbJson.fallback_used).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
