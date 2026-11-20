// @vitest-environment node
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { GoogleGenAI } from "@google/genai";
import {
  ImageGenerationApiError,
  clearGeneratedMediaCache,
  createToolCallStreamFilter,
  detectImageGenerationIntent,
  generateImageAsset,
  generateImageDeclaration,
  interceptRawImageToolCall,
} from "../../server/mediaTools";
import { streamOllamaChat } from "../../server/ollamaClient";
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

describe("End-to-End Image Generation Pipeline, Tool Interception & /api/images/generate", () => {
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  let server: Server | undefined;

  beforeEach(() => {
    clearGeneratedMediaCache();
    delete process.env.GEMINI_API_KEY;
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }
    if (prevGeminiKey !== undefined) {
      process.env.GEMINI_API_KEY = prevGeminiKey;
    } else {
      delete process.env.GEMINI_API_KEY;
    }
  });

  it("exposes standardized generate_image tool schema and detects explicit image intent accurately", () => {
    expect(generateImageDeclaration.name).toBe("generate_image");
    const props = generateImageDeclaration.parameters?.properties as Record<
      string,
      { enum?: string[] }
    >;
    expect(props.prompt).toBeDefined();
    expect(props.aspect_ratio?.enum).toEqual(["1:1", "16:9", "9:16", "4:3", "3:4"]);

    const imgIntent = detectImageGenerationIntent(
      "Generate a futuristic cyberpunk skyline image in 16:9"
    );
    expect(imgIntent.isImageIntent).toBe(true);
    expect(imgIntent.aspectRatio).toBe("16:9");

    const drawIntent = detectImageGenerationIntent("Draw a cute geometric fox logo");
    expect(drawIntent.isImageIntent).toBe(true);
    expect(drawIntent.aspectRatio).toBe("1:1");

    const codeIntent = detectImageGenerationIntent(
      "Generate a TypeScript unit test for user authentication"
    );
    expect(codeIntent.isImageIntent).toBe(false);
  });

  it("intercepts raw tool-call JSON (dalle.text2im, generate_image, fenced JSON, <tool_call>) while preserving normal code blocks", () => {
    const dalleRaw =
      'Sure! {"name": "dalle.text2im", "arguments": {"prompt": "Neon Tokyo rain", "size": "1792x1024"}}';
    const parsedDalle = interceptRawImageToolCall(dalleRaw);
    expect(parsedDalle.cleanedText).toBe("Sure!");
    expect(parsedDalle.toolCall).toMatchObject({
      name: "dalle.text2im",
      prompt: "Neon Tokyo rain",
      aspect_ratio: "16:9",
    });

    const fencedRaw =
      'Here you go:\n```json\n{"name":"generate_image","arguments":{"prompt":"Sunlit mountain lake","aspect_ratio":"4:3"}}\n```';
    const parsedFenced = interceptRawImageToolCall(fencedRaw);
    expect(parsedFenced.cleanedText).toBe("Here you go:");
    expect(parsedFenced.toolCall).toMatchObject({
      name: "generate_image",
      prompt: "Sunlit mountain lake",
      aspect_ratio: "4:3",
    });

    const xmlRaw =
      '<tool_call>{"name": "generate_image", "parameters": {"prompt": "Isometric server diagram", "aspect_ratio": "1:1"}}</tool_call>';
    const parsedXml = interceptRawImageToolCall(xmlRaw);
    expect(parsedXml.cleanedText).toBe("");
    expect(parsedXml.toolCall).toMatchObject({
      prompt: "Isometric server diagram",
      aspect_ratio: "1:1",
    });

    // Streaming filter suppresses raw tool-call JSON tokens but streams TypeScript code blocks cleanly
    const emitted: string[] = [];
    const filter = createToolCallStreamFilter((chunk) => emitted.push(chunk));
    const tokens = [
      "Here is ",
      "code:\n```ts\nconst cfg = { port: 3000 };\n```\n",
      '{"name":"dalle.text2im","arguments":{"prompt":"Synthwave sunset"}}',
    ];
    for (const t of tokens) filter.push(t);
    filter.flush();

    const joined = emitted.join("");
    expect(joined).toContain("```ts\nconst cfg = { port: 3000 };\n```");
    expect(joined).not.toContain("dalle.text2im");
    expect(joined).not.toContain("Synthwave sunset");
  });

  it("intercepts raw JSON tool calls from local text-only Ollama stream and generates image without leaking JSON", async () => {
    const fakeAi = {
      models: {
        generateContent: vi.fn().mockResolvedValue({
          candidates: [
            {
              finishReason: "STOP",
              content: {
                parts: [
                  { text: "A vivid retro-futuristic synthwave mountain skyline." },
                  {
                    inlineData: {
                      mimeType: "image/png",
                      data: Buffer.from("fake-ollama-png-bytes").toString("base64"),
                    },
                  },
                ],
              },
            },
          ],
        }),
      },
    } as unknown as GoogleGenAI;

    const ndjson = createNdjsonStream([
      {
        message: { role: "assistant", content: '{"name": "dalle.text2im", ' },
        done: false,
      },
      {
        message: {
          role: "assistant",
          content: '"arguments": {"prompt": "Retro synthwave skyline", "size": "1792x1024"}}',
        },
        done: true,
      },
    ]);

    const fetchMock = vi.fn(
      async () =>
        new Response(ndjson, {
          status: 200,
          headers: { "content-type": "application/x-ndjson" },
        })
    );

    const streamedChunks: string[] = [];
    const statuses: string[] = [];
    const res = await streamOllamaChat({
      query: "Draw a retro synthwave skyline",
      systemInstruction: "Sys",
      model: "ollama/qwen2.5-coder:7b",
      aiClient: fakeAi,
      onChunk: (t) => streamedChunks.push(t),
      onMediaStatus: (s) => statuses.push(s.phase),
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const combinedStream = streamedChunks.join("");
    expect(combinedStream).not.toContain("dalle.text2im");
    expect(combinedStream).toContain("Generated image");
    expect(statuses).toContain("generating");
    expect(res.media).toHaveLength(1);
    expect(res.media[0]).toMatchObject({
      type: "image",
      source: "generated",
      mimeType: "image/png",
      prompt: "Retro synthwave skyline",
      aspectRatio: "16:9",
    });
    expect(res.media[0].url).toMatch(/^\/api\/media\/generated\//);
  });

  it("handles missing API key, safety blocks, and rate limits cleanly in generateImageAsset", async () => {
    await expect(generateImageAsset({ prompt: "Space whale" })).rejects.toMatchObject({
      status: 503,
      code: "GEMINI_NOT_CONFIGURED",
    });

    const safetyAi = {
      models: {
        generateContent: vi.fn().mockResolvedValue({
          candidates: [{ finishReason: "SAFETY", content: { parts: [] } }],
        }),
      },
    } as unknown as GoogleGenAI;

    await expect(
      generateImageAsset({ prompt: "Blocked prompt", aiClient: safetyAi })
    ).rejects.toMatchObject({
      status: 422,
      code: "IMAGE_SAFETY_BLOCKED",
    });

    const rateLimitAi = {
      models: {
        generateContent: vi
          .fn()
          .mockRejectedValue(Object.assign(new Error("429 RESOURCE_EXHAUSTED"), { status: 429 })),
      },
    } as unknown as GoogleGenAI;

    await expect(
      generateImageAsset({
        prompt: "Rate limited",
        aiClient: rateLimitAi,
        retryOptions: { maxRetries: 0 },
      })
    ).rejects.toMatchObject({
      status: 429,
      code: "GEMINI_RATE_LIMIT",
    });
  });

  it("serves POST /api/images/generate and pre-routes explicit image requests from local Ollama in /api/gemini/hybrid", async () => {
    const app = await createAppServer({
      attachVite: false,
      imageGenerator: async (opts) => {
        if (opts.prompt === "trigger-safety") {
          throw new ImageGenerationApiError("Blocked by safety filters.", {
            status: 422,
            code: "IMAGE_SAFETY_BLOCKED",
            title: "Safety Filter Triggered",
          });
        }
        return {
          imageUrl: "/api/media/generated/mock-img-42",
          mimeType: "image/png",
          revisedPrompt: `Enhanced: ${opts.prompt}`,
          media: {
            type: "image",
            url: "/api/media/generated/mock-img-42",
            title: opts.title || opts.prompt,
            source: "generated",
            mimeType: "image/png",
            prompt: opts.prompt,
            revisedPrompt: `Enhanced: ${opts.prompt}`,
            aspectRatio: (opts.aspect_ratio as "1:1" | "16:9") || "1:1",
          },
        };
      },
    });

    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. Valid POST /api/images/generate
    const okResp = await fetch(`${baseUrl}/api/images/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: "Minimalist glassmorphic compass icon",
        aspect_ratio: "16:9",
      }),
    });
    expect(okResp.status).toBe(200);
    const okJson = (await okResp.json()) as {
      imageUrl: string;
      mimeType: string;
      revisedPrompt: string;
      media: { source: string; aspectRatio: string };
    };
    expect(okJson.imageUrl).toBe("/api/media/generated/mock-img-42");
    expect(okJson.mimeType).toBe("image/png");
    expect(okJson.revisedPrompt).toBe("Enhanced: Minimalist glassmorphic compass icon");
    expect(okJson.media.aspectRatio).toBe("16:9");

    // 2. Validation: missing prompt -> 400
    const badPrompt = await fetch(`${baseUrl}/api/images/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "   " }),
    });
    expect(badPrompt.status).toBe(400);

    // 3. Validation: unsupported aspect_ratio -> 400
    const badRatio = await fetch(`${baseUrl}/api/images/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "Valid prompt", aspect_ratio: "21:9" }),
    });
    expect(badRatio.status).toBe(400);

    // 4. Safety error mapping -> 422
    const safetyResp = await fetch(`${baseUrl}/api/images/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "trigger-safety" }),
    });
    expect(safetyResp.status).toBe(422);
    const safetyJson = (await safetyResp.json()) as { error: { code: string } };
    expect(safetyJson.error.code).toBe("IMAGE_SAFETY_BLOCKED");

    // 5. Explicit image request while local Ollama model is active routes cleanly to Gemini image backend
    const sseResp = await fetch(`${baseUrl}/api/gemini/hybrid`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: "Generate an image of an alpine cabin in 16:9",
        model: "ollama/qwen2.5-coder:7b",
      }),
    });
    expect(sseResp.status).toBe(200);
    const tokens: string[] = [];
    const media: unknown[] = [];
    await consumeSseStream(sseResp.body!.getReader(), {
      onToken: (t) => tokens.push(t),
      onMedia: (m) => media.push(...m),
    });

    expect(tokens.join("")).toContain("Generated image");
    expect(media).toHaveLength(1);
    expect(media[0]).toMatchObject({
      type: "image",
      url: "/api/media/generated/mock-img-42",
      source: "generated",
    });
  });
});
