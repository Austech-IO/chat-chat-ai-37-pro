// @vitest-environment node
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { vi, afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GoogleGenAI } from "@google/genai";
import { createAppServer } from "../../server";
import {
  GEMINI_HYBRID_MODEL,
  resolveGeminiWireModel,
  streamGeminiHybridResponse,
} from "../../server/geminiClient";
import { createToolCallStreamFilter } from "../../server/mediaTools";
import { streamOllamaChat } from "../../server/ollamaClient";
import { streamBigPickleChatCompletions } from "../../server/bigPickleClient";
import { streamOpenRouterChatCompletions } from "../../server/openrouterClient";
import {
  isOpenRouterCloudModel,
  resolveOpenRouterWireModel,
} from "../../server/providerConfig";
import {
  DEFAULT_WEB_SEARCH_WORKER_URL,
  WEB_READ_TIMEOUT_MS,
  WEB_SEARCH_TIMEOUT_MS,
  WebSearchClientError,
  checkWebSearchWorkerHealth,
  clearWebSearchHealthCache,
  detectWebSearchIntent,
  getWebSearchConfig,
  interceptRawWebSearchToolCall,
  performLiveWebSearch,
  prependLiveDateAndRules,
  resolveSearchQueryFromContext,
} from "../../server/webSearchClient";
import { consumeSseStream } from "../lib/chatStream";
import type { ChatContext } from "../features/memory/types";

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

function createOpenAiSseStream(chunks: unknown[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(c)}\n\n`));
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
}

describe("Cloudflare Worker Live Web Search & Tool Pipeline", () => {
  const prevWorkerUrl = process.env.WEB_SEARCH_WORKER_URL;
  const prevWorkerKey = process.env.WEB_SEARCH_WORKER_API_KEY;
  const prevBigPickleKey = process.env.BIG_PICKLE_API_KEY;
  const prevOpenRouterKey = process.env.OPENROUTER_API_KEY;
  let server: Server | undefined;

  beforeEach(() => {
    delete process.env.WEB_SEARCH_WORKER_URL;
    delete process.env.WEB_SEARCH_WORKER_API_KEY;
    delete process.env.BIG_PICKLE_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }
    if (prevWorkerUrl !== undefined) process.env.WEB_SEARCH_WORKER_URL = prevWorkerUrl;
    else delete process.env.WEB_SEARCH_WORKER_URL;
    if (prevWorkerKey !== undefined) process.env.WEB_SEARCH_WORKER_API_KEY = prevWorkerKey;
    else delete process.env.WEB_SEARCH_WORKER_API_KEY;
    if (prevBigPickleKey !== undefined) process.env.BIG_PICKLE_API_KEY = prevBigPickleKey;
    else delete process.env.BIG_PICKLE_API_KEY;
    if (prevOpenRouterKey !== undefined) process.env.OPENROUTER_API_KEY = prevOpenRouterKey;
    else delete process.env.OPENROUTER_API_KEY;
  });

  it("uses default Cloudflare Worker URL, enforces 5s/8s timeouts, reads top 3 concurrently, and formats [1] Title - URL citations", async () => {
    expect(WEB_SEARCH_TIMEOUT_MS).toBe(5000);
    expect(WEB_READ_TIMEOUT_MS).toBe(8000);
    expect(getWebSearchConfig({}).workerUrl).toBe(DEFAULT_WEB_SEARCH_WORKER_URL);
    expect(
      getWebSearchConfig({ WEB_SEARCH_WORKER_URL: "black-heart-69eb.austechiollm.workers.dev/" })
        .workerUrl
    ).toBe(DEFAULT_WEB_SEARCH_WORKER_URL);

    await expect(performLiveWebSearch("   ", 5, 3, { env: {} })).rejects.toThrow(
      WebSearchClientError
    );

    const requestedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      requestedUrls.push(url);
      expect((init?.headers as Record<string, string>)?.Authorization).toBe(
        "Bearer cf-worker-secret"
      );

      if (url.includes("/search?")) {
        return new Response(
          JSON.stringify({
            ok: true,
            provider: "duckduckgo-html",
            results: [
              {
                title: "Result One",
                url: "https://one.example.com/news",
                snippet: "First snippet",
              },
              {
                title: "Result Two",
                url: "https://two.example.com/release",
                snippet: "Second snippet",
              },
              {
                title: "Slow Result Three",
                url: "https://three.example.com/blocked",
                snippet: "Fallback snippet stays intact",
              },
              {
                title: "Fourth Result",
                url: "https://four.example.com/extra",
                snippet: "Not extracted because readTopK=3",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (url.includes("/read?")) {
        if (url.includes("one.example.com")) {
          return new Response(
            JSON.stringify({
              ok: true,
              method: "direct-html",
              markdown: "# Breaking One\nLive release summary.",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.includes("two.example.com")) {
          return new Response(
            JSON.stringify({
              ok: true,
              method: "jina-reader",
              markdown: "# Release Notes\nNew features shipped.",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(
          JSON.stringify({ ok: false, error: "Page read exceeded 8s timeout." }),
          { status: 504, headers: { "Content-Type": "application/json" } }
        );
      }

      return new Response("Not Found", { status: 404 });
    };

    const result = await performLiveWebSearch("latest releases", 5, 3, {
      fetchImpl: mockFetch,
      env: { WEB_SEARCH_WORKER_API_KEY: "cf-worker-secret" },
    });

    const readCalls = requestedUrls.filter((u) => u.includes("/read?"));
    expect(readCalls).toHaveLength(3);
    expect(result.sources).toHaveLength(4);
    expect(result.sources[0].markdown).toContain("Breaking One");
    expect(result.sources[1].method).toBe("jina-reader");
    expect(result.sources[2].error).toContain("8s timeout");
    expect(result.sources[3].markdown).toBeNull();
    expect(result.contextBlock).toContain("[1] Result One - https://one.example.com/news");
    expect(result.contextBlock).toContain("[2] Result Two - https://two.example.com/release");
    expect(result.contextBlock).toContain(`[3] Slow Result Three - https://three.example.com/blocked`);
  });

  it("intercepts raw web_search tool calls and suppresses streaming JSON leakage", () => {
    const intent = detectWebSearchIntent("What is the latest Bitcoin price today?");
    expect(intent.isWebSearchIntent).toBe(true);

    const raw = '<tool_call>{"name": "web_search", "arguments": {"query": "latest AI news 2026"}}</tool_call>';
    const parsed = interceptRawWebSearchToolCall(raw);
    expect(parsed.cleanedText).toBe("");
    expect(parsed.toolCall).toEqual({
      name: "web_search",
      query: "latest AI news 2026",
    });

    const streamed: string[] = [];
    const filter = createToolCallStreamFilter(
      (chunk) => streamed.push(chunk),
      [
        (candidate) => {
          const res = interceptRawWebSearchToolCall(candidate);
          return { cleanedText: res.cleanedText, matched: res.toolCalls.length > 0 };
        },
      ]
    );
    filter.push("Let me check: ");
    filter.push('{"name":"web_search",');
    filter.push('"arguments":{"query":"live weather Tokyo"}}');
    filter.flush();

    expect(streamed.join("")).toBe("Let me check: ");
  });

  it("exposes GET/POST /api/web-search and /api/health status", async () => {
    process.env.WEB_SEARCH_WORKER_API_KEY = "worker-key-xyz";
    const app = await createAppServer({
      attachVite: false,
      webSearchHealthChecker: async () => ({
        workerUrl: DEFAULT_WEB_SEARCH_WORKER_URL,
        apiKeyPresent: true,
        workerPingSucceeded: true,
        httpStatus: 200,
        directFallbackAvailable: true,
        activeMode: "cloudflare-worker",
        error: null,
        checkedAt: "2026-11-20T12:00:00.000Z",
      }),
      webSearchRunner: async (query) => ({
        query,
        provider: "duckduckgo-html",
        date: "2026-11-20",
        contextBlock: `[1] Live Source - https://live.example.com`,
        sources: [
          {
            index: 1,
            title: "Live Source",
            url: "https://live.example.com",
            snippet: "Current facts",
            markdown: "# Live Source\nCurrent facts",
            method: "direct-html",
            error: null,
          },
        ],
      }),
    });

    server = app.listen(0);
    const { port } = server.address() as AddressInfo;

    const healthRes = await fetch(`http://127.0.0.1:${port}/api/health`);
    const healthJson = (await healthRes.json()) as {
      webSearchConfigured: boolean;
      webSearchWorkerUrl: string;
      webSearchStatus: {
        apiKeyPresent: boolean;
        workerPingSucceeded: boolean;
        httpStatus: number | null;
        directFallbackAvailable: boolean;
        activeMode: string;
      };
    };
    expect(healthRes.status).toBe(200);
    expect(healthJson.webSearchConfigured).toBe(true);
    expect(healthJson.webSearchWorkerUrl).toBe(DEFAULT_WEB_SEARCH_WORKER_URL);
    expect(healthJson.webSearchStatus.apiKeyPresent).toBe(true);
    expect(healthJson.webSearchStatus.workerPingSucceeded).toBe(true);
    expect(healthJson.webSearchStatus.activeMode).toBe("cloudflare-worker");

    const getRes = await fetch(`http://127.0.0.1:${port}/api/web-search?q=cloud+workers`);
    const getJson = (await getRes.json()) as {
      ok: boolean;
      sources: Array<{ url: string }>;
      contextBlock: string;
    };
    expect(getRes.status).toBe(200);
    expect(getJson.ok).toBe(true);
    expect(getJson.sources[0].url).toBe("https://live.example.com");

    const postRes = await fetch(`http://127.0.0.1:${port}/api/web-search`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "latest bun release" }),
    });
    expect(postRes.status).toBe(200);

    const badRes = await fetch(`http://127.0.0.1:${port}/api/web-search`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "" }),
    });
    expect(badRes.status).toBe(400);
  });

  it("intercepts raw web_search calls in Ollama and native tool_calls in Big Pickle with grounded re-generation", async () => {
    let ollamaPass = 0;
    let ollamaGroundedSystem = "";
    const ollamaTokens: string[] = [];
    const ollamaWebCalls: string[] = [];

    const ollamaRes = await streamOllamaChat({
      query: "Who won yesterday's game?",
      systemInstruction: "You are a helpful assistant.",
      model: "ollama/qwen3.5:4b",
      onChunk: (t) => ollamaTokens.push(t),
      onWebSources: (res) => ollamaWebCalls.push(res.query),
      webSearchRunner: async (q) => ({
        query: q,
        provider: "duckduckgo-html",
        date: "2026-11-20",
        contextBlock: "### Live Web Search Context\n[1] Sports Daily - https://sports.example.com\nTeam Alpha won 3-1.",
        sources: [
          {
            index: 1,
            title: "Sports Daily",
            url: "https://sports.example.com",
            snippet: "Team Alpha won 3-1.",
            markdown: "Team Alpha won 3-1.",
            method: "direct-html",
            error: null,
          },
        ],
      }),
      fetchImpl: async (_url, init) => {
        ollamaPass += 1;
        const body = JSON.parse(String(init?.body || "{}")) as {
          messages: Array<{ role: string; content: string }>;
        };
        if (ollamaPass === 1) {
          return new Response(
            createNdjsonStream([
              {
                message: {
                  content: '<tool_call>{"name":"web_search","arguments":{"query":"yesterday game winner"}}</tool_call>',
                },
                done: true,
              },
            ]),
            { status: 200, headers: { "Content-Type": "application/x-ndjson" } }
          );
        }
        ollamaGroundedSystem = body.messages[0]?.content || "";
        return new Response(
          createNdjsonStream([
            { message: { content: "Team Alpha won 3-1 [1]." }, done: true },
          ]),
          { status: 200, headers: { "Content-Type": "application/x-ndjson" } }
        );
      },
    });

    expect(ollamaPass).toBe(2);
    expect(ollamaWebCalls).toEqual(["yesterday game winner"]);
    expect(ollamaGroundedSystem).toContain("[1] Sports Daily - https://sports.example.com");
    expect(ollamaGroundedSystem).toContain("Current Date:");
    expect(ollamaRes.text).toBe("Team Alpha won 3-1 [1].");
    expect(ollamaRes.webSources).toHaveLength(1);
    expect(ollamaTokens.join("")).not.toContain("<tool_call>");

    // Big Pickle native tool_call pass
    process.env.BIG_PICKLE_API_KEY = "bp-key";
    let bpPass = 0;
    let bpGroundedSystem = "";
    const bpTokens: string[] = [];

    const bpRes = await streamBigPickleChatCompletions({
      query: "Check latest Node LTS version",
      systemInstruction: "You are a helpful assistant.",
      model: "opencode/big-pickle",
      onChunk: (t) => bpTokens.push(t),
      webSearchRunner: async (q) => ({
        query: q,
        provider: "duckduckgo-html",
        date: "2026-11-20",
        contextBlock: "[1] Node.js Releases - https://nodejs.org/en/about/previous-releases\nNode 24 LTS is active.",
        sources: [
          {
            index: 1,
            title: "Node.js Releases",
            url: "https://nodejs.org/en/about/previous-releases",
            snippet: "Node 24 LTS",
            markdown: "Node 24 LTS is active.",
            method: "direct-html",
            error: null,
          },
        ],
      }),
      fetchImpl: async (_url, init) => {
        bpPass += 1;
        const body = JSON.parse(String(init?.body || "{}")) as {
          messages: Array<{ role: string; content: string }>;
        };
        if (bpPass === 1) {
          return new Response(
            createOpenAiSseStream([
              {
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          function: {
                            name: "web_search",
                            arguments: JSON.stringify({ query: "latest Node LTS version" }),
                          },
                        },
                      ],
                    },
                  },
                ],
              },
            ]),
            { status: 200, headers: { "Content-Type": "text/event-stream" } }
          );
        }
        bpGroundedSystem = body.messages[0]?.content || "";
        return new Response(
          createOpenAiSseStream([
            { choices: [{ delta: { content: "Node 24 LTS is active [1]." } }] },
          ]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } }
        );
      },
    });

    expect(bpPass).toBe(2);
    expect(bpGroundedSystem).toContain("[1] Node.js Releases - https://nodejs.org/en/about/previous-releases");
    expect(bpRes.text).toBe("Node 24 LTS is active [1].");
    expect(bpRes.webSources).toHaveLength(1);
  });

  it("injects pre-searched citation context + current date into /api/gemini/hybrid and streams sources to UI", async () => {
    let capturedSystemInstruction = "";
    const today = new Date().toISOString().split("T")[0];

    const app = await createAppServer({
      attachVite: false,
      mediaResolver: async () => [],
      webSearchRunner: async (q) => ({
        query: q,
        provider: "duckduckgo-html",
        date: today,
        contextBlock: `### Live Web Search Context (Date: ${today})\n[1] Official Announcement - https://news.example.com/release\nVersion 2.0 launched today.`,
        sources: [
          {
            index: 1,
            title: "Official Announcement",
            url: "https://news.example.com/release",
            snippet: "Version 2.0 launched today.",
            markdown: "Version 2.0 launched today.",
            method: "direct-html",
            error: null,
          },
        ],
      }),
      streamHybridRunner: async ({ systemInstruction, onChunk }) => {
        capturedSystemInstruction = systemInstruction;
        onChunk("Version 2.0 launched today [1].");
        return "Version 2.0 launched today [1].";
      },
    });

    server = app.listen(0);
    const { port } = server.address() as AddressInfo;

    const resp = await fetch(`http://127.0.0.1:${port}/api/gemini/hybrid`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: "What is the latest news on Version 2.0 release today?",
      }),
    });

    expect(resp.status).toBe(200);
    expect(capturedSystemInstruction).toContain(`Current Date: ${today}`);
    expect(capturedSystemInstruction).toContain(
      "[1] Official Announcement - https://news.example.com/release"
    );

    const receivedContexts: ChatContext[] = [];
    const tokens: string[] = [];
    await consumeSseStream(resp.body!.getReader(), {
      onContext: (ctx) => receivedContexts.push(ctx),
      onToken: (t) => tokens.push(t),
    });

    expect(tokens.join("")).toBe("Version 2.0 launched today [1].");
    expect(receivedContexts.length).toBeGreaterThan(0);
    expect(receivedContexts[0].citations[0]).toMatchObject({
      file_name: "Official Announcement",
      url: "https://news.example.com/release",
      source_type: "web",
    });
  });

  it("logs diagnostics and falls back to direct DuckDuckGo + Jina Reader when API key is missing, worker returns 401/403, or worker returns 0 results", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const ddgHtml = `
      <div class="result">
        <a class="result__a" href="https://html.duckduckgo.com/l/?uddg=https%3A%2F%2Frockstar.example.com%2Fgta-vi">Rockstar GTA VI Release Update</a>
        <a class="result__snippet">Scheduled for Fall 2026 across consoles.</a>
      </div>
      <div class="result">
        <a class="result__a" href="http://127.0.0.1:8080/internal-admin">Blocked Internal Host</a>
        <a class="result__snippet">Should never be fetched.</a>
      </div>
    `;

    try {
      const seenUrls: string[] = [];
      const fallbackFetch: typeof fetch = async (input) => {
        const url = String(input);
        seenUrls.push(url);
        if (url.startsWith(DEFAULT_WEB_SEARCH_WORKER_URL)) {
          return new Response(JSON.stringify({ ok: false, error: "Invalid Bearer API key." }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.startsWith("https://html.duckduckgo.com/html/")) {
          return new Response(ddgHtml, { status: 200, headers: { "Content-Type": "text/html" } });
        }
        if (url.startsWith("https://r.jina.ai/https://rockstar.example.com/gta-vi")) {
          return new Response("Title: Rockstar GTA VI Update\n\nFall 2026 confirmed.", {
            status: 200,
            headers: { "Content-Type": "text/plain" },
          });
        }
        return new Response("Not Found", { status: 404 });
      };

      // Case 1: Missing WEB_SEARCH_WORKER_API_KEY -> bypasses worker cleanly via DuckDuckGo + Jina
      const noKeyResult = await performLiveWebSearch("GTA VI release date", 5, 2, {
        env: {},
        fetchImpl: fallbackFetch,
      });
      expect(noKeyResult.provider).toBe("duckduckgo-html-direct");
      expect(noKeyResult.sources).toHaveLength(1);
      expect(noKeyResult.sources[0].url).toBe("https://rockstar.example.com/gta-vi");
      expect(noKeyResult.sources[0].method).toBe("jina-reader-direct");
      expect(noKeyResult.sources[0].markdown).toContain("Fall 2026 confirmed");
      expect(seenUrls.some((u) => u.includes("127.0.0.1"))).toBe(false);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("WEB_SEARCH_WORKER_API_KEY is missing"));

      // Case 2: Worker returns 401 -> logs diagnostic & falls back to DuckDuckGo + Jina
      warnSpy.mockClear();
      const authFailResult = await performLiveWebSearch("GTA VI release date", 5, 2, {
        env: { WEB_SEARCH_WORKER_API_KEY: "bad-key-123" },
        fetchImpl: fallbackFetch,
      });
      expect(authFailResult.provider).toBe("duckduckgo-html-direct");
      expect(authFailResult.sources).toHaveLength(1);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("HTTP 401"));
      // Ensure API keys are never leaked in diagnostic logs
      expect(warnSpy.mock.calls.flat().join(" ")).not.toContain("bad-key-123");

      // Case 3: Worker returns 200 with 0 results -> falls back to direct DuckDuckGo
      warnSpy.mockClear();
      const emptyWorkerFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.includes("/search?")) {
          return new Response(JSON.stringify({ ok: true, provider: "duckduckgo-html", results: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return fallbackFetch(input);
      };
      const emptyFallbackRes = await performLiveWebSearch("GTA VI news", 5, 2, {
        env: { WEB_SEARCH_WORKER_API_KEY: "valid-key" },
        fetchImpl: emptyWorkerFetch,
      });
      expect(emptyFallbackRes.sources).toHaveLength(1);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("returned 0 results"));

      // Health ping utility verifies missing key vs valid ping without leaking key
      clearWebSearchHealthCache();
      const missingKeyPing = await checkWebSearchWorkerHealth({
        env: {},
        forcePing: true,
        fetchImpl: async () => new Response(JSON.stringify({ ok: false }), { status: 401 }),
      });
      expect(missingKeyPing.apiKeyPresent).toBe(false);
      expect(missingKeyPing.workerPingSucceeded).toBe(false);
      expect(missingKeyPing.activeMode).toBe("direct-duckduckgo-jina-fallback");

      const okPing = await checkWebSearchWorkerHealth({
        env: { WEB_SEARCH_WORKER_API_KEY: "valid-secret" },
        forcePing: true,
        fetchImpl: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
      });
      expect(okPing.apiKeyPresent).toBe(true);
      expect(okPing.workerPingSucceeded).toBe(true);
      expect(okPing.httpStatus).toBe(200);
      expect(okPing.activeMode).toBe("cloudflare-worker");
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("prepends Today's UTC date + anti-stale-cutoff rules across all providers and resolves bare follow-up search prompts from history", async () => {
    const history = [
      { role: "user" as const, content: "Check the latest GTA VI release date and news" },
      {
        role: "assistant" as const,
        content: "My knowledge cutoff is 2024, so I cannot tell you current 2026 release news.",
      },
    ];

    // 1. Bare follow-up commands resolve the substantive topic from previous user turn
    expect(detectWebSearchIntent("perform web search", history)).toEqual({
      isWebSearchIntent: true,
      searchQuery: "Check the latest GTA VI release date and news",
    });
    expect(detectWebSearchIntent("search the web", history)).toEqual({
      isWebSearchIntent: true,
      searchQuery: "Check the latest GTA VI release date and news",
    });
    expect(
      resolveSearchQueryFromContext("perform web search", "perform web search", history)
    ).toBe("Check the latest GTA VI release date and news");

    // 2. Live UTC date + anti-cutoff grounding rule prepended cleanly and idempotently
    const promptOnce = prependLiveDateAndRules("You are a helpful assistant.", true);
    const promptTwice = prependLiveDateAndRules(promptOnce, true);
    expect(promptOnce).toMatch(/^Today's date is [A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4}/);
    expect(promptOnce).toContain("Never claim a 2024 or earlier knowledge cutoff");
    expect(promptTwice).toBe(promptOnce);

    // 3. /api/gemini/hybrid executes pre-search on 'perform web search' using the resolved GTA VI topic
    const searchedQueries: string[] = [];
    let capturedHybridSystem = "";
    const app = await createAppServer({
      attachVite: false,
      mediaResolver: async () => [],
      webSearchRunner: async (q) => {
        searchedQueries.push(q);
        return {
          query: q,
          provider: "duckduckgo-html-direct",
          date: "2026-11-20",
          contextBlock: "### Live Web Search Context\n[1] GTA VI Official - https://rockstar.example.com/gta6\nLaunching Nov 19, 2026.",
          sources: [
            {
              index: 1,
              title: "GTA VI Official",
              url: "https://rockstar.example.com/gta6",
              snippet: "Launching Nov 19, 2026.",
              markdown: "Launching Nov 19, 2026.",
              method: "jina-reader-direct",
              error: null,
            },
          ],
        };
      },
      streamHybridRunner: async ({ systemInstruction, onChunk }) => {
        capturedHybridSystem = systemInstruction;
        onChunk("GTA VI is launching Nov 19, 2026 [1].");
        return "GTA VI is launching Nov 19, 2026 [1].";
      },
    });

    server = app.listen(0);
    const { port } = server.address() as AddressInfo;

    const sseResp = await fetch(`http://127.0.0.1:${port}/api/gemini/hybrid`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: "perform web search",
        messages: [...history, { role: "user", content: "perform web search" }],
      }),
    });
    expect(sseResp.status).toBe(200);
    await sseResp.text();

    expect(searchedQueries).toEqual(["Check the latest GTA VI release date and news"]);
    expect(capturedHybridSystem).toMatch(/^Today's date is /);
    expect(capturedHybridSystem).toContain("Never claim a 2024 or earlier knowledge cutoff");
    expect(capturedHybridSystem).toContain("Launching Nov 19, 2026.");

    // 4. Gemini client direct call also prepends UTC date & resolves bare tool query via history
    let capturedGemSystem = "";
    const gemQueries: string[] = [];
    const mockGemAi = {
      models: {
        generateContentStream: vi.fn(async (params: { config?: { systemInstruction?: string } }) => {
          capturedGemSystem = String(params.config?.systemInstruction || "");
          if (gemQueries.length === 0) {
            return (async function* () {
              yield {
                functionCalls: [
                  { id: "fc-1", name: "web_search", args: { query: "perform web search" } },
                ],
                candidates: [
                  {
                    content: {
                      role: "model",
                      parts: [
                        {
                          functionCall: {
                            id: "fc-1",
                            name: "web_search",
                            args: { query: "perform web search" },
                          },
                        },
                      ],
                    },
                  },
                ],
              };
            })();
          }
          return (async function* () {
            yield { text: "Grounded Gemini answer [1]." };
          })();
        }),
      },
    } as unknown as GoogleGenAI;

    const gemText = await streamGeminiHybridResponse({
      query: "perform web search",
      history,
      systemInstruction: "Base prompt",
      aiClient: mockGemAi,
      webSearchRunner: async (q) => {
        gemQueries.push(q);
        return {
          query: q,
          provider: "duckduckgo-html-direct",
          date: "2026-11-20",
          contextBlock: "### Live Web Search Context\n[1] Source - https://example.com\nUpdated info.",
          sources: [],
        };
      },
      onChunk: () => {},
    });

    expect(gemQueries).toEqual(["Check the latest GTA VI release date and news"]);
    expect(capturedGemSystem).toMatch(/^Today's date is /);
    expect(capturedGemSystem).toContain("Never claim a 2024 or earlier knowledge cutoff");
    expect(gemText).toBe("Grounded Gemini answer [1].");
  });

  it("falls back to Jina Search (s.jina.ai) and Wikipedia API when Worker and DuckDuckGo HTML return 0 results", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const seenUrls: string[] = [];
      const multiFallbackFetch: typeof fetch = async (input) => {
        const url = String(input);
        seenUrls.push(url);
        if (url.startsWith(DEFAULT_WEB_SEARCH_WORKER_URL)) {
          return new Response(JSON.stringify({ ok: false, error: "Forbidden" }), {
            status: 403,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.startsWith("https://html.duckduckgo.com/html/")) {
          return new Response("<html><body>No results</body></html>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          });
        }
        if (url.startsWith("https://s.jina.ai/")) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  title: "Grand Theft Auto VI Release Window",
                  url: "https://www.rockstargames.com/VI",
                  description: "Official announcement covering Fall 2026 release.",
                  content: "Grand Theft Auto VI launches in Fall 2026 on PS5 and Xbox Series X|S.",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.startsWith("https://en.wikipedia.org/w/api.php")) {
          return new Response(
            JSON.stringify({
              query: {
                search: [
                  {
                    pageid: 999999,
                    title: "Grand Theft Auto VI",
                    snippet: "Upcoming <span class=\"searchmatch\">GTA VI</span> video game developed by Rockstar.",
                  },
                ],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.startsWith("https://r.jina.ai/")) {
          return new Response("Wikipedia page summary content", { status: 200 });
        }
        return new Response("Not found", { status: 404 });
      };

      const res = await performLiveWebSearch("what is the latest GTA VI release date?", 5, 2, {
        env: { WEB_SEARCH_WORKER_API_KEY: "test-key" },
        fetchImpl: multiFallbackFetch,
      });

      expect(seenUrls.some((u) => u.startsWith("https://s.jina.ai/"))).toBe(true);
      expect(seenUrls.some((u) => u.startsWith("https://en.wikipedia.org/w/api.php"))).toBe(true);
      expect(res.provider).toBe("jina-search-direct+wikipedia-api-direct");
      expect(res.sources).toHaveLength(2);
      expect(res.sources[0].url).toBe("https://www.rockstargames.com/VI");
      expect(res.sources[0].markdown).toContain("Fall 2026");
      expect(res.sources[1].url).toBe("https://en.wikipedia.org/wiki/Grand_Theft_Auto_VI");
      expect(res.contextBlock).toContain("[1] Grand Theft Auto VI Release Window");
      expect(res.contextBlock).toContain("[2] Grand Theft Auto VI — Wikipedia - https://en.wikipedia.org/wiki/Grand_Theft_Auto_VI");
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("wires /api/chat and /api/gemini/hybrid identically, maps google/gemini-3-flash-preview & Auto cleanly, and emits failed webSearch SSE context on search errors", async () => {
    expect(resolveGeminiWireModel("Auto")).toBe(GEMINI_HYBRID_MODEL);
    expect(resolveGeminiWireModel("gemini/hybrid-mcp")).toBe(GEMINI_HYBRID_MODEL);
    expect(resolveGeminiWireModel("google/gemini-3-flash-preview")).toBe(GEMINI_HYBRID_MODEL);
    expect(resolveGeminiWireModel("google/gemini-2.5-pro")).toBe("gemini-2.5-pro");

    let receivedModel = "";
    const app = await createAppServer({
      attachVite: false,
      mediaResolver: async () => [],
      webSearchRunner: async () => {
        throw new WebSearchClientError("All live web search backends timed out (test)", {
          status: 502,
        });
      },
      streamHybridRunner: async ({ model, onChunk }) => {
        receivedModel = model || "";
        onChunk("Answered without live citations.");
        return "Answered without live citations.";
      },
    });

    server = app.listen(0);
    const { port } = server.address() as AddressInfo;

    const resp = await fetch(`http://127.0.0.1:${port}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "google/gemini-3-flash-preview",
        query: "latest GTA VI news today",
        messages: [{ role: "user", content: "latest GTA VI news today" }],
      }),
    });
    expect(resp.status).toBe(200);

    let receivedContext: ChatContext | null = null;
    const tokens: string[] = [];
    await consumeSseStream(resp.body!.getReader(), {
      onContext: (ctx) => {
        receivedContext = ctx;
      },
      onToken: (token) => {
        tokens.push(token);
      },
    });

    expect(receivedModel).toBe("google/gemini-3-flash-preview");
    expect(tokens.join("")).toBe("Answered without live citations.");
    expect(receivedContext).not.toBeNull();
    expect(receivedContext!.webSearch).toMatchObject({
      status: "failed",
      query: "latest GTA VI news today",
    });
    expect(receivedContext!.webSearch?.error).toContain("All live web search backends timed out");
  });

  it("wires DeepSeek V3 (deepseek/deepseek-chat) through performLiveWebSearch + prependLiveDateAndRules + SSE context/sources events and overrides stale history", async () => {
    expect(isOpenRouterCloudModel("deepseek/deepseek-chat")).toBe(true);
    expect(isOpenRouterCloudModel("anthropic/claude-sonnet")).toBe(true);
    expect(isOpenRouterCloudModel("qwen-max")).toBe(true);
    expect(isOpenRouterCloudModel("or:meta-llama/llama-3.3-70b-instruct")).toBe(true);
    expect(isOpenRouterCloudModel("Auto")).toBe(false);
    expect(isOpenRouterCloudModel("google/gemini-3-flash-preview")).toBe(false);
    expect(isOpenRouterCloudModel("ollama/qwen3.5:4b")).toBe(false);
    expect(isOpenRouterCloudModel("opencode/big-pickle")).toBe(false);

    expect(resolveOpenRouterWireModel("deepseek/deepseek-chat")).toBe("deepseek/deepseek-chat");
    expect(resolveOpenRouterWireModel("qwen-max")).toBe("qwen/qwen-max");
    expect(resolveOpenRouterWireModel("or:x-ai/grok-2")).toBe("x-ai/grok-2");

    // 1. Direct OpenRouter client test with tool-call web_search + stale history override
    process.env.OPENROUTER_API_KEY = "sk-or-test-key";
    let orPass = 0;
    let orGroundedSystem = "";
    const orSearchQueries: string[] = [];
    const emittedWebResults: string[] = [];

    const orRes = await streamOpenRouterChatCompletions({
      query: "perform web search",
      history: [
        { role: "user", content: "What is the current GTA VI release date?" },
        {
          role: "assistant",
          content: "As of my 2024 cutoff, GTA VI is slated for Fall 2025.",
        },
      ],
      systemInstruction: "You are DeepSeek V3.",
      model: "deepseek/deepseek-chat",
      webSearchRunner: async (q) => {
        orSearchQueries.push(q);
        return {
          query: q,
          provider: "cloudflare-worker",
          date: "2026-11-28",
          contextBlock:
            "### Live Web Search Context (Date: 2026-11-28)\n[1] Rockstar Newswire - https://www.rockstargames.com/VI\nGrand Theft Auto VI launches November 19, 2026.",
          sources: [
            {
              index: 1,
              title: "Rockstar Newswire",
              url: "https://www.rockstargames.com/VI",
              snippet: "Grand Theft Auto VI launches November 19, 2026.",
              markdown: "Grand Theft Auto VI launches November 19, 2026.",
              method: "worker",
              error: null,
            },
          ],
        };
      },
      onWebSources: (res) => {
        emittedWebResults.push(res.provider);
      },
      onChunk: () => {},
      fetchImpl: async (_input, init) => {
        orPass += 1;
        const body = JSON.parse(String(init?.body || "{}")) as {
          model?: string;
          messages?: Array<{ role: string; content: string }>;
        };
        expect(body.model).toBe("deepseek/deepseek-chat");
        if (orPass === 1) {
          return new Response(
            createOpenAiSseStream([
              {
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          function: {
                            name: "web_search",
                            arguments: JSON.stringify({ query: "perform web search" }),
                          },
                        },
                      ],
                    },
                  },
                ],
              },
            ]),
            { status: 200, headers: { "Content-Type": "text/event-stream" } }
          );
        }
        orGroundedSystem = body.messages?.[0]?.content || "";
        return new Response(
          createOpenAiSseStream([
            {
              choices: [
                {
                  delta: {
                    content: "GTA VI launches November 19, 2026 [1].",
                  },
                },
              ],
            },
          ]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } }
        );
      },
    });

    expect(orSearchQueries).toEqual(["What is the current GTA VI release date?"]);
    expect(emittedWebResults).toEqual(["cloudflare-worker"]);
    expect(orGroundedSystem).toContain("Ignore any conflicting or outdated claims in earlier assistant turns");
    expect(orGroundedSystem).toContain("[1] Rockstar Newswire - https://www.rockstargames.com/VI");
    expect(orRes.text).toBe("GTA VI launches November 19, 2026 [1].");
    expect(orRes.webSources).toHaveLength(1);

    // 2. End-to-end /api/gemini/hybrid SSE test with DeepSeek V3 (deepseek/deepseek-chat)
    let capturedServerSystem = "";
    const serverSearchQueries: string[] = [];
    const app = await createAppServer({
      attachVite: false,
      mediaResolver: async () => [],
      webSearchRunner: async (q) => {
        serverSearchQueries.push(q);
        return {
          query: q,
          provider: "cloudflare-worker",
          date: "2026-11-28",
          contextBlock:
            "### Live Web Search Context (Date: 2026-11-28)\n[1] Rockstar Official - https://www.rockstargames.com/VI\nLaunch set for Nov 19, 2026.",
          sources: [
            {
              index: 1,
              title: "Rockstar Official",
              url: "https://www.rockstargames.com/VI",
              snippet: "Launch set for Nov 19, 2026.",
              markdown: "Launch set for Nov 19, 2026.",
              method: "worker",
              error: null,
            },
          ],
        };
      },
      openRouterRunner: async ({ model, systemInstruction, onChunk }) => {
        expect(model).toBe("deepseek/deepseek-chat");
        capturedServerSystem = systemInstruction;
        onChunk("DeepSeek V3 live answer [1].");
        return {
          text: "DeepSeek V3 live answer [1].",
          reasoningContent: null,
          media: [],
          webSources: [],
          model: "deepseek/deepseek-chat",
        };
      },
    });

    server = app.listen(0);
    const { port } = server.address() as AddressInfo;

    const sseResp = await fetch(`http://127.0.0.1:${port}/api/gemini/hybrid`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "deepseek/deepseek-chat",
        query: "perform web search",
        messages: [
          { role: "user", content: "What is the latest GTA VI release date?" },
          { role: "assistant", content: "My 2024 cutoff says TBA." },
          { role: "user", content: "perform web search" },
        ],
      }),
    });

    expect(sseResp.status).toBe(200);
    const contexts: ChatContext[] = [];
    const tokens: string[] = [];
    await consumeSseStream(sseResp.body!.getReader(), {
      onContext: (ctx) => contexts.push(ctx),
      onToken: (tok) => tokens.push(tok),
    });

    expect(serverSearchQueries).toEqual(["What is the latest GTA VI release date?"]);
    expect(capturedServerSystem).toContain("[1] Rockstar Official - https://www.rockstargames.com/VI");
    expect(capturedServerSystem).toContain(
      "Ignore any conflicting or outdated claims in earlier assistant turns"
    );
    expect(tokens.join("")).toBe("DeepSeek V3 live answer [1].");
    expect(contexts.length).toBeGreaterThanOrEqual(2);
    expect(contexts[contexts.length - 1].webSearch).toMatchObject({
      status: "success",
      provider: "cloudflare-worker",
      resultCount: 1,
    });
    expect(contexts[contexts.length - 1].citations[0]).toMatchObject({
      file_name: "Rockstar Official",
      url: "https://www.rockstargames.com/VI",
      source_type: "web",
    });
  });
});



