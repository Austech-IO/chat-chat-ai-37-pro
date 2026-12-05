// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { GoogleGenAI } from "@google/genai";
import {
  clearMcpWorkspace,
  mcpFindMediaFromWorkspace,
  readFolderStructureTool,
  registerUploadedMediaAssets,
} from "../../server/mcpFileStore";
import { GEMINI_HYBRID_MODEL } from "../../server/geminiClient";
import {
  clearGeneratedMediaCache,
  clearMediaQuotaCooldown,
  dispatchMediaToolCall,
  isDailyQuotaExhaustedError,
  isRetryableGeminiMediaError,
  normalizeMediaList,
  resolveTieredMediaForQuery,
  shouldAttemptMediaRouting,
  storeGeneratedMedia,
  type MediaAttachment,
} from "../../server/mediaTools";
import { createAppServer } from "../../server";

describe("Tiered Rich Media Backend & /api/mcp/media Security Pipeline", () => {
  let tmpDir: string;
  let server: Server;
  let baseUrl: string;

  beforeEach(async () => {
    clearMcpWorkspace("default");
    clearGeneratedMediaCache();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "austech-media-test-"));
    fs.mkdirSync(path.join(tmpDir, "assets"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "node_modules", "badpkg"), { recursive: true });

    // Create sample files inside temp workspace
    fs.writeFileSync(path.join(tmpDir, "README.md"), "# Workspace\nDemo codebase");
    fs.writeFileSync(
      path.join(tmpDir, "assets", "sample.png"),
      Buffer.from("89504e470d0a1a0a0000000d49484452", "hex")
    );
    // 20-byte fake mp4 payload for HTTP Range tests
    fs.writeFileSync(
      path.join(tmpDir, "assets", "clip.mp4"),
      Buffer.from("0123456789ABCDEFGHIJ", "utf-8")
    );
    fs.writeFileSync(
      path.join(tmpDir, "node_modules", "badpkg", "logo.png"),
      Buffer.from("blocked-node-modules")
    );
    fs.writeFileSync(path.join(tmpDir, ".env"), "SECRET_KEY=topsecret");

    readFolderStructureTool(tmpDir, { register: true, workspaceId: "default" });
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("serves local MCP images and supports HTTP Range 206 streaming for video while blocking path traversal", async () => {
    const app = await createAppServer({ attachVite: false });
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    // 1. Valid local workspace image returns 200 + image/png + Accept-Ranges
    const imgResp = await fetch(`${baseUrl}/api/mcp/media?path=${encodeURIComponent("assets/sample.png")}`);
    expect(imgResp.status).toBe(200);
    expect(imgResp.headers.get("content-type")).toBe("image/png");
    expect(imgResp.headers.get("accept-ranges")).toBe("bytes");

    // 2. HTTP Range request on MP4 returns 206 Partial Content
    const rangeResp = await fetch(`${baseUrl}/api/mcp/media?path=${encodeURIComponent("assets/clip.mp4")}`, {
      headers: { Range: "bytes=0-9" },
    });
    expect(rangeResp.status).toBe(206);
    expect(rangeResp.headers.get("content-type")).toBe("video/mp4");
    expect(rangeResp.headers.get("content-range")).toBe("bytes 0-9/20");
    expect(await rangeResp.text()).toBe("0123456789");

    // 3. Invalid HTTP Range returns 416
    const badRangeResp = await fetch(`${baseUrl}/api/mcp/media?path=${encodeURIComponent("assets/clip.mp4")}`, {
      headers: { Range: "bytes=999-1200" },
    });
    expect(badRangeResp.status).toBe(416);

    // 4. Path traversal & restricted files MUST return 403
    const traversalResp = await fetch(`${baseUrl}/api/mcp/media?path=${encodeURIComponent("../../etc/passwd")}`);
    expect(traversalResp.status).toBe(403);

    const envResp = await fetch(`${baseUrl}/api/mcp/media?path=${encodeURIComponent(".env")}`);
    expect(envResp.status).toBe(403);

    const nodeModulesResp = await fetch(
      `${baseUrl}/api/mcp/media?path=${encodeURIComponent("node_modules/badpkg/logo.png")}`
    );
    expect(nodeModulesResp.status).toBe(403);

    const codeFileResp = await fetch(`${baseUrl}/api/mcp/media?path=${encodeURIComponent("server.ts")}`);
    expect(codeFileResp.status).toBe(403);

    // 5. Missing media with valid extension returns 404
    const missingResp = await fetch(`${baseUrl}/api/mcp/media?path=${encodeURIComponent("assets/missing.png")}`);
    expect(missingResp.status).toBe(404);
  });

  it("normalizes media across all 3 tiers (mcp, generated, web) and serves /api/media/generated/:id", async () => {
    // Tier 1: Workspace MCP discovery
    const localFound = mcpFindMediaFromWorkspace({ query: "sample", workspaceId: "default" });
    expect(localFound.some((m) => m.title === "sample.png" && m.source === "mcp")).toBe(true);

    // Uploaded media asset registration also serves via /api/mcp/media
    registerUploadedMediaAssets({
      workspaceId: "default",
      assets: [
        {
          path: "uploads/diagram.webp",
          base64Data: Buffer.from("RIFFDATA").toString("base64"),
          mimeType: "image/webp",
        },
      ],
    });
    const uploadedFound = mcpFindMediaFromWorkspace({ query: "diagram", workspaceId: "default" });
    expect(uploadedFound.some((m) => m.title === "diagram.webp" && m.source === "mcp")).toBe(true);

    // Tier 2 & 3 normalization + YouTube embed rewrite
    const normalized = normalizeMediaList([
      {
        type: "image",
        url: "/api/media/generated/test-id",
        title: "Generated Architecture",
        source: "generated",
        mimeType: "image/png",
      },
      {
        type: "video",
        url: "https://youtu.be/dQw4w9WgXcQ",
        title: "Demo Walkthrough",
        source: "web",
      },
      {
        type: "image",
        url: "javascript:alert(1)",
        title: "Unsafe XSS URI",
        source: "web",
      },
    ]);

    expect(normalized).toEqual([
      {
        type: "image",
        url: "/api/media/generated/test-id",
        title: "Generated Architecture",
        source: "generated",
        mimeType: "image/png",
      },
      {
        type: "video",
        url: "https://www.youtube.com/embed/dQw4w9WgXcQ",
        title: "Demo Walkthrough",
        source: "web",
      },
    ]);

    // Tool dispatcher Tier 1 test
    const dispatchedMcp = await dispatchMediaToolCall({
      name: "mcp_find_media",
      args: { query: "clip", media_type: "video" },
      workspaceId: "default",
    });
    expect(dispatchedMcp).toHaveLength(1);
    expect(dispatchedMcp[0].type).toBe("video");
    expect(dispatchedMcp[0].source).toBe("mcp");

    // Generated cache HTTP serving
    const genId = storeGeneratedMedia({
      buffer: Buffer.from("fake-png-bytes"),
      mimeType: "image/png",
      title: "Generated Topology",
    });

    const app = await createAppServer({ attachVite: false });
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    const genResp = await fetch(`${baseUrl}/api/media/generated/${genId}`);
    expect(genResp.status).toBe(200);
    expect(genResp.headers.get("content-type")).toBe("image/png");
    expect(await genResp.text()).toBe("fake-png-bytes");

    const missingGenResp = await fetch(`${baseUrl}/api/media/generated/does-not-exist`);
    expect(missingGenResp.status).toBe(404);
  });

  it("streams text tokens progressively before delayed media resolution completes and keeps media: [] backward compatible", async () => {
    const eventsOrder: string[] = [];
    const expectedMedia: MediaAttachment[] = [
      {
        type: "image",
        url: "/api/media/generated/img-1",
        title: "Pipeline Flowchart",
        source: "generated",
        mimeType: "image/png",
      },
    ];

    const app = await createAppServer({
      attachVite: false,
      streamHybridRunner: async (opts) => {
        eventsOrder.push("text_start");
        opts.onChunk("Streaming ");
        opts.onChunk("text first.");
        eventsOrder.push("text_end");
        return "Streaming text first.";
      },
      mediaResolver: async () => {
        await new Promise((r) => setTimeout(r, 35));
        eventsOrder.push("media_resolved");
        return expectedMedia;
      },
    });

    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    const sseResp = await fetch(`${baseUrl}/api/gemini/hybrid`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "Visualize our RAG pipeline" }),
    });
    expect(sseResp.status).toBe(200);
    const bodyText = await sseResp.text();

    // Text chunks were streamed BEFORE media resolution finished
    expect(eventsOrder.indexOf("text_end")).toBeLessThan(eventsOrder.indexOf("media_resolved"));
    expect(bodyText).toContain('"content":"Streaming "');
    expect(bodyText).toContain('"content":"text first."');
    expect(bodyText).toContain("event: media");
    expect(bodyText).toContain('"title":"Pipeline Flowchart"');
    expect(bodyText).toContain("data: [DONE]");

    // Backward compatible JSON mode returns media: [] when no media matched
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const textOnlyApp = await createAppServer({
      attachVite: false,
      streamHybridRunner: async (opts) => {
        opts.onChunk("Pure text answer.");
        return "Pure text answer.";
      },
      mediaResolver: async () => [],
    });
    await new Promise<void>((resolve) => {
      server = textOnlyApp.listen(0, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    const jsonResp = await fetch(`${baseUrl}/api/gemini/hybrid`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "Explain closures", stream: false }),
    });
    expect(jsonResp.status).toBe(200);
    const jsonData = (await jsonResp.json()) as { text: string; media: unknown[] };
    expect(jsonData.text).toBe("Pure text answer.");
    expect(jsonData.media).toEqual([]);
  });

  it("retries transient Gemini 503 and 429 errors with exponential backoff + jitter without stalling normal turns", async () => {
    const delays: number[] = [];
    const sleepSpy = vi.fn(async (ms: number) => {
      delays.push(ms);
    });

    // 1. Happy path: zero retry delays
    const happyAi = {
      models: {
        generateContent: vi.fn().mockResolvedValue({ functionCalls: [] }),
      },
    } as unknown as GoogleGenAI;

    const happyRes = await resolveTieredMediaForQuery({
      query: "Explain TypeScript generics",
      aiClient: happyAi,
      retryOptions: { sleep: sleepSpy, baseDelayMs: 50 },
    });
    expect(happyRes).toEqual([]);
    expect(sleepSpy).not.toHaveBeenCalled();

    // 2. Transient 503 twice, then 429 check on separate run, recovering on 3rd attempt
    const err503 = Object.assign(new Error("The model is currently experiencing high demand."), {
      status: 503,
    });
    const retry503Ai = {
      models: {
        generateContent: vi
          .fn()
          .mockRejectedValueOnce(err503)
          .mockRejectedValueOnce(err503)
          .mockResolvedValueOnce({
            functionCalls: [{ name: "mcp_find_media", args: { query: "sample", media_type: "image" } }],
          }),
      },
    } as unknown as GoogleGenAI;

    const recovered503 = await resolveTieredMediaForQuery({
      query: "Show sample asset",
      workspaceId: "default",
      aiClient: retry503Ai,
      retryOptions: {
        maxRetries: 2,
        baseDelayMs: 100,
        random: () => 0.5,
        sleep: sleepSpy,
      },
    });
    expect(recovered503).toHaveLength(1);
    expect(recovered503[0].source).toBe("mcp");
    expect(recovered503[0].title).toBe("sample.png");
    // Exponential backoff + jitter: attempt 0 -> 100 + 25 = 125ms, attempt 1 -> 200 + 50 = 250ms
    expect(delays).toEqual([125, 250]);

    // 3. Transient 429 also retries cleanly
    delays.length = 0;
    const err429 = Object.assign(new Error("RESOURCE_EXHAUSTED"), { status: 429 });
    const retry429Ai = {
      models: {
        generateContent: vi
          .fn()
          .mockRejectedValueOnce(err429)
          .mockResolvedValueOnce({
            functionCalls: [{ name: "mcp_find_media", args: { query: "clip", media_type: "video" } }],
          }),
      },
    } as unknown as GoogleGenAI;

    const recovered429 = await resolveTieredMediaForQuery({
      query: "Find clip video",
      workspaceId: "default",
      aiClient: retry429Ai,
      retryOptions: {
        maxRetries: 2,
        baseDelayMs: 80,
        random: () => 0,
        sleep: sleepSpy,
      },
    });
    expect(recovered429).toHaveLength(1);
    expect(recovered429[0].type).toBe("video");
    expect(delays).toEqual([80]);
  });

  it("falls back to MEDIA_FALLBACK_MODEL when primary remains 503 and degrades non-fatally when unavailable", async () => {
    const prevFallback = process.env.MEDIA_FALLBACK_MODEL;
    process.env.MEDIA_FALLBACK_MODEL = "gemini-3.1-flash-lite";
    const sleepSpy = vi.fn(async () => {});

    try {
      const err503 = Object.assign(new Error("UNAVAILABLE"), { status: 503 });
      const calls: string[] = [];

      const fallbackSuccessAi = {
        models: {
          generateContent: vi.fn(async (params: { model: string }) => {
            calls.push(params.model);
            if (params.model === GEMINI_HYBRID_MODEL) {
              throw err503;
            }
            return {
              functionCalls: [{ name: "mcp_find_media", args: { query: "sample", media_type: "image" } }],
            };
          }),
        },
      } as unknown as GoogleGenAI;

      const media = await resolveTieredMediaForQuery({
        query: "Attach image asset",
        workspaceId: "default",
        aiClient: fallbackSuccessAi,
        retryOptions: { maxRetries: 2, baseDelayMs: 1, sleep: sleepSpy },
      });

      // 3 attempts on primary (initial + 2 retries), then 1 call to MEDIA_FALLBACK_MODEL
      expect(calls).toEqual([
        GEMINI_HYBRID_MODEL,
        GEMINI_HYBRID_MODEL,
        GEMINI_HYBRID_MODEL,
        "gemini-3.1-flash-lite",
      ]);
      expect(media).toHaveLength(1);
      expect(media[0].title).toBe("sample.png");

      // Both primary and fallback return 503 -> non-fatal degradation returns [] (no matching local files)
      const totalFailureAi = {
        models: {
          generateContent: vi.fn().mockRejectedValue(err503),
        },
      } as unknown as GoogleGenAI;

      const emptyGraceful = await resolveTieredMediaForQuery({
        query: "Visualize an unrelated abstract nebula",
        workspaceId: "default",
        aiClient: totalFailureAi,
        retryOptions: { maxRetries: 1, baseDelayMs: 1, sleep: sleepSpy },
      });
      expect(emptyGraceful).toEqual([]);
    } finally {
      if (prevFallback === undefined) {
        delete process.env.MEDIA_FALLBACK_MODEL;
      } else {
        process.env.MEDIA_FALLBACK_MODEL = prevFallback;
      }
    }
  });

  it("preserves Tier 1 (Local / MCP) media items even when Tier 2 (generate_image) or router encounters 503", async () => {
    const sleepSpy = vi.fn(async () => {});
    const err503 = Object.assign(new Error("503 UNAVAILABLE"), { status: 503 });

    // Case A: Router invokes Tier 1 mcp_find_media AND Tier 2 generate_image; Tier 2 fails with 503
    const partialFailAi = {
      models: {
        generateContent: vi.fn(async (params: { model: string }) => {
          if (params.model === GEMINI_HYBRID_MODEL) {
            return {
              functionCalls: [
                { name: "mcp_find_media", args: { query: "sample", media_type: "image" } },
                { name: "generate_image", args: { prompt: "New architecture diagram" } },
              ],
            };
          }
          // Tier 2 image model throws 503 across retries
          throw err503;
        }),
      },
    } as unknown as GoogleGenAI;

    const preservedFromToolList = await resolveTieredMediaForQuery({
      query: "Show sample and draw a new architecture diagram",
      workspaceId: "default",
      aiClient: partialFailAi,
      retryOptions: { maxRetries: 2, baseDelayMs: 1, sleep: sleepSpy },
    });

    expect(preservedFromToolList).toHaveLength(1);
    expect(preservedFromToolList[0].source).toBe("mcp");
    expect(preservedFromToolList[0].title).toBe("sample.png");

    // Case B: Router itself returns 503 after retries, yet query references matching local MCP media
    const routerDownAi = {
      models: {
        generateContent: vi.fn().mockRejectedValue(err503),
      },
    } as unknown as GoogleGenAI;

    const preservedFromWorkspace = await resolveTieredMediaForQuery({
      query: "Please attach clip.mp4 from assets",
      workspaceId: "default",
      aiClient: routerDownAi,
      retryOptions: { maxRetries: 1, baseDelayMs: 1, sleep: sleepSpy },
    });

    expect(preservedFromWorkspace.some((m) => m.title === "clip.mp4" && m.source === "mcp")).toBe(
      true
    );
  });

  it("streams event: media_status frames during 503 retry & fallback in /api/gemini/hybrid SSE", async () => {
    const app = await createAppServer({
      attachVite: false,
      streamHybridRunner: async (opts) => {
        await new Promise((r) => setTimeout(r, 15));
        opts.onChunk("Text response delivered cleanly.");
        return "Text response delivered cleanly.";
      },
      mediaResolver: async (opts) => {
        opts.onStatus?.({
          phase: "retrying",
          stage: "router",
          model: GEMINI_HYBRID_MODEL,
          attempt: 1,
          maxRetries: 2,
          delayMs: 200,
          statusCode: 503,
          message: "Media model returned 503 — retrying (1/2)…",
        });
        await new Promise((r) => setTimeout(r, 10));
        opts.onStatus?.({
          phase: "fallback",
          stage: "router",
          model: GEMINI_HYBRID_MODEL,
          fallbackModel: "gemini-3.1-flash-lite",
          statusCode: 503,
          message: "Primary media model remained 503 — falling back to gemini-3.1-flash-lite…",
        });
        return [];
      },
    });

    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    const sseResp = await fetch(`${baseUrl}/api/gemini/hybrid`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "Draw system architecture" }),
    });
    expect(sseResp.status).toBe(200);
    const bodyText = await sseResp.text();

    expect(bodyText).toContain("event: media_status");
    expect(bodyText).toContain('"phase":"retrying"');
    expect(bodyText).toContain('"statusCode":503');
    expect(bodyText).toContain('"phase":"fallback"');
    expect(bodyText).toContain('"fallbackModel":"gemini-3.1-flash-lite"');
    expect(bodyText).toContain("Text response delivered cleanly.");
    expect(bodyText).toContain("data: [DONE]");
  });

  it("gates media routing with shouldAttemptMediaRouting so plain text/code/web turns do not waste Gemini quota", () => {
    // Plain text, coding, and web-search prompts should skip media routing
    expect(shouldAttemptMediaRouting("Explain JavaScript closures with a quick example", "default")).toBe(false);
    expect(shouldAttemptMediaRouting("What is the latest TypeScript 5.8 release notes?", "default")).toBe(false);
    expect(shouldAttemptMediaRouting("Write a binary search function in TypeScript", "default")).toBe(false);

    // Explicit image generation, visual media hints, or matching local workspace files should run routing
    expect(shouldAttemptMediaRouting("Draw a minimalist cloud architecture diagram", "default")).toBe(true);
    expect(shouldAttemptMediaRouting("Show me a screenshot of the dashboard layout", "default")).toBe(true);
    expect(shouldAttemptMediaRouting("Please reference sample.png from the project", "default")).toBe(true);
    expect(shouldAttemptMediaRouting("Inspect clip.mp4", "default")).toBe(true);
  });

  it("does not retry or emit raw stderr logs on Free Tier daily 429 quota exhaustion and preserves Tier 1 MCP media", async () => {
    clearMediaQuotaCooldown();
    const sleepSpy = vi.fn(async () => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const dailyQuotaErr = Object.assign(
        new Error(
          JSON.stringify({
            error: {
              code: 429,
              message:
                "You exceeded your current quota... Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 20, model: gemini-4-hydrogen, description: Generate content requests per day limit exceeded on Free Tier. Please retry in 11h3m8s.",
              status: "RESOURCE_EXHAUSTED",
              details: [
                {
                  "@type": "type.googleapis.com/google.rpc.QuotaFailure",
                  violations: [
                    {
                      quotaMetric:
                        "generativelanguage.googleapis.com/generate_content_free_tier_requests",
                      quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier",
                    },
                  ],
                },
                {
                  "@type": "type.googleapis.com/google.rpc.RetryInfo",
                  retryDelay: "39788s",
                },
              ],
            },
          })
        ),
        { status: 429 }
      );

      // Daily quota errors must NOT trigger retries, while generic transient 429 still retries
      expect(isDailyQuotaExhaustedError(dailyQuotaErr)).toBe(true);
      expect(isRetryableGeminiMediaError(dailyQuotaErr)).toBe(false);
      expect(
        isRetryableGeminiMediaError(Object.assign(new Error("RESOURCE_EXHAUSTED"), { status: 429 }))
      ).toBe(true);

      const generateContentSpy = vi.fn().mockRejectedValue(dailyQuotaErr);
      const dailyLimitedAi = {
        models: { generateContent: generateContentSpy },
      } as unknown as GoogleGenAI;

      const statusEvents: Array<{ phase: string; statusCode?: number; preservedTier1Count?: number }> =
        [];

      const result = await resolveTieredMediaForQuery({
        query: "Please attach clip.mp4 from assets",
        workspaceId: "default",
        aiClient: dailyLimitedAi,
        retryOptions: { maxRetries: 2, baseDelayMs: 10, sleep: sleepSpy },
        onStatus: (evt) => statusEvents.push(evt),
      });

      // Only 1 attempt (no pointless backoff retries) and zero sleep calls
      expect(generateContentSpy).toHaveBeenCalledTimes(1);
      expect(sleepSpy).not.toHaveBeenCalled();

      // No raw ApiError stderr spam that would trigger monitor false-positives
      expect(warnSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();

      // Preserves matching Tier 1 MCP asset and reports clean degraded status
      expect(result.some((m) => m.title === "clip.mp4" && m.source === "mcp")).toBe(true);
      expect(statusEvents.some((e) => e.phase === "degraded" && e.statusCode === 429)).toBe(true);
    } finally {
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });
});

