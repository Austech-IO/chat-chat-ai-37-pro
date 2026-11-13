import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act, fireEvent, renderHook } from "@testing-library/react";
import { useSmoothedStream } from "@/hooks/useSmoothedStream";
import { useSmartScroll } from "@/hooks/useSmartScroll";
import { normalizeIncompleteMarkdown } from "@/lib/markdownStream";
import { StreamingMarkdown } from "@/components/StreamingMarkdown";
import {
  consumeSseStream,
  parseChatErrorResponse,
  classifyStreamNetworkError,
} from "@/lib/chatStream";
import {
  buildAgentRequestPayload,
  consumePlainTextStream,
} from "@/lib/agentStream";

describe("AI Chat Streaming & Rendering Pipeline", () => {
  describe("useSmoothedStream (rAF buffer capped at ~60fps)", () => {
    let rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;

    beforeEach(() => {
      rafCallbacks = [];
      nextRafId = 1;
      vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
        const id = nextRafId++;
        rafCallbacks.push({ id, cb });
        return id;
      });
      vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
        rafCallbacks = rafCallbacks.filter((item) => item.id !== id);
      });
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    const flushNextRaf = (timestamp: number) => {
      const pending = [...rafCallbacks];
      rafCallbacks = [];
      for (const item of pending) {
        item.cb(timestamp);
      }
    };

    it("batches multiple rapid chunks into a single requestAnimationFrame flush", () => {
      const onFlush = vi.fn();
      const { result } = renderHook(() =>
        useSmoothedStream({ frameIntervalMs: 15, onFlush })
      );

      act(() => {
        result.current.start();
        result.current.pushChunk("Hello");
        result.current.pushChunk(", ");
        result.current.pushChunk("world");
        result.current.pushChunk("!");
      });

      expect(result.current.streamedText).toBe("");
      expect(result.current.getFullText()).toBe("Hello, world!");
      expect(onFlush).not.toHaveBeenCalled();

      act(() => {
        flushNextRaf(100);
      });

      expect(result.current.streamedText).toBe("Hello, world!");
      expect(onFlush).toHaveBeenCalledTimes(1);
      expect(onFlush).toHaveBeenCalledWith("Hello, world!");
    });

    it("throttles subsequent flushes within frameIntervalMs to eliminate jitter", () => {
      const { result } = renderHook(() =>
        useSmoothedStream({ frameIntervalMs: 16 })
      );

      act(() => {
        result.current.start();
        result.current.pushChunk("A");
      });

      act(() => {
        flushNextRaf(100);
      });
      expect(result.current.streamedText).toBe("A");

      act(() => {
        result.current.pushChunk("B");
      });

      act(() => {
        flushNextRaf(105);
      });
      expect(result.current.streamedText).toBe("A");

      act(() => {
        flushNextRaf(117);
      });
      expect(result.current.streamedText).toBe("AB");
    });

    it("flushes remaining buffered tokens immediately on finish() and preserves partial output on abort()", () => {
      const { result } = renderHook(() => useSmoothedStream());

      act(() => {
        result.current.start();
        result.current.pushChunk("Final ");
        result.current.pushChunk("chunk");
      });

      let finalValue = "";
      act(() => {
        finalValue = result.current.finish();
      });

      expect(finalValue).toBe("Final chunk");
      expect(result.current.streamedText).toBe("Final chunk");
      expect(result.current.isStreaming).toBe(false);
      expect(result.current.isDone).toBe(true);

      act(() => {
        result.current.start();
        result.current.pushChunk("Partial ");
        result.current.pushChunk("stream");
      });

      let abortedValue = "";
      act(() => {
        abortedValue = result.current.abort();
      });

      expect(abortedValue).toBe("Partial stream");
      expect(result.current.streamedText).toBe("Partial stream");
      expect(result.current.isStreaming).toBe(false);
      expect(result.current.isDone).toBe(false);

      act(() => {
        result.current.reset();
      });
      expect(result.current.streamedText).toBe("");
    });
  });

  describe("normalizeIncompleteMarkdown & StreamingMarkdown", () => {
    it("closes unclosed triple-backtick code fences while streaming", () => {
      const partial = "Here is code:\n```ts\nconst x = 42;";
      expect(normalizeIncompleteMarkdown(partial, true)).toBe(
        "Here is code:\n```ts\nconst x = 42;\n```"
      );
    });

    it("completes partial closing fences (e.g. trailing ``) while streaming", () => {
      const partial = "```js\nconsole.log(1)\n``";
      expect(normalizeIncompleteMarkdown(partial, true)).toBe(
        "```js\nconsole.log(1)\n```"
      );
    });

    it("balances single and multi-backtick inline spans and partial links/images mid-stream", () => {
      expect(normalizeIncompleteMarkdown("Use `myFunc", true)).toBe(
        "Use `myFunc`"
      );
      expect(normalizeIncompleteMarkdown("Run ``const a = `b`", true)).toBe(
        "Run ``const a = `b```"
      );
      expect(
        normalizeIncompleteMarkdown("See [docs](https://example.com/pa", true)
      ).toBe("See [docs](https://example.com/pa)");
      expect(
        normalizeIncompleteMarkdown("Preview ![chart](https://example.com/im", true)
      ).toBe("Preview ![chart](https://example.com/im)");
    });

    it("leaves finalized markdown untouched when isStreaming is false", () => {
      const partial = "```ts\nconst x = 1;";
      expect(normalizeIncompleteMarkdown(partial, false)).toBe(partial);
    });

    it("defers Highlight.js syntax highlighting while streaming and highlights once [DONE]", () => {
      const snippet = "```typescript\nconst count: number = 42;\n```";

      const { container, rerender } = render(
        <StreamingMarkdown content={snippet} isStreaming={true} />
      );

      expect(container.querySelector("code.hljs")).toBeNull();
      expect(container.querySelector(".hljs-keyword")).toBeNull();
      expect(screen.getByText(/const count: number = 42;/)).toBeInTheDocument();

      rerender(<StreamingMarkdown content={snippet} isStreaming={false} />);

      const highlightedCode = container.querySelector("code.hljs");
      expect(highlightedCode).not.toBeNull();
      expect(container.querySelector(".hljs-keyword")).not.toBeNull();
    });
  });

  describe("useSmartScroll (user intent detection & unread indicator)", () => {
    function SmartScrollHarness() {
      const smart = useSmartScroll({ bottomThreshold: 48 });
      return (
        <div>
          <div data-testid="scroll-container" ref={smart.scrollRef} />
          <div data-testid="paused">{String(smart.isAutoScrollPaused)}</div>
          <div data-testid="unread">{String(smart.hasUnreadBelow)}</div>
          <button
            data-testid="notify-streaming"
            onClick={() => smart.notifyContentUpdate(true)}
          />
          <button
            data-testid="jump-bottom"
            onClick={() => smart.jumpToBottom("auto")}
          />
        </div>
      );
    }

    it("sticks to bottom by default, pauses on upward wheel/scroll intent (even gentle), tracks unread, and resumes on downward scroll or jump", () => {
      render(<SmartScrollHarness />);
      const el = screen.getByTestId("scroll-container") as HTMLDivElement;

      let mockScrollTop = 600;
      Object.defineProperty(el, "scrollHeight", {
        configurable: true,
        get: () => 1000,
      });
      Object.defineProperty(el, "clientHeight", {
        configurable: true,
        get: () => 400,
      });
      Object.defineProperty(el, "scrollTop", {
        configurable: true,
        get: () => mockScrollTop,
        set: (val: number) => {
          mockScrollTop = val;
        },
      });
      el.scrollTo = ((opts: ScrollToOptions | number) => {
        if (typeof opts === "object" && opts !== null && typeof opts.top === "number") {
          mockScrollTop = opts.top;
        }
      }) as typeof el.scrollTo;

      // Stick to bottom initially
      act(() => {
        fireEvent.click(screen.getByTestId("notify-streaming"));
      });
      expect(mockScrollTop).toBe(1000);

      // Gentle upward wheel + scroll within 48px threshold stays paused
      act(() => {
        mockScrollTop = 580;
        fireEvent.wheel(el, { deltaY: -20 });
        fireEvent.scroll(el);
      });
      expect(screen.getByTestId("paused").textContent).toBe("true");

      // Scroll further up and receive streamed tokens -> stays at 200 and flags unread
      act(() => {
        mockScrollTop = 200;
        fireEvent.scroll(el);
        fireEvent.click(screen.getByTestId("notify-streaming"));
      });
      expect(mockScrollTop).toBe(200);
      expect(screen.getByTestId("unread").textContent).toBe("true");

      // Scrolling manually back down near bottom resumes auto-scroll and clears unread
      act(() => {
        mockScrollTop = 590;
        fireEvent.scroll(el);
      });
      expect(screen.getByTestId("paused").textContent).toBe("false");
      expect(screen.getByTestId("unread").textContent).toBe("false");

      // Pause again and verify jumpToBottom resumes & clears unread
      act(() => {
        mockScrollTop = 200;
        fireEvent.scroll(el);
        fireEvent.click(screen.getByTestId("notify-streaming"));
      });
      expect(screen.getByTestId("unread").textContent).toBe("true");

      act(() => {
        fireEvent.click(screen.getByTestId("jump-bottom"));
      });
      expect(mockScrollTop).toBe(1000);
      expect(screen.getByTestId("paused").textContent).toBe("false");
      expect(screen.getByTestId("unread").textContent).toBe("false");
    });
  });

  describe("consumeSseStream & Error Parsing", () => {
    it("reads SSE tokens cleanly across split TCP chunks and stops on [DONE]", async () => {
      const encoder = new TextEncoder();
      const payloads = [
        'event: context\ndata: {"memories":[{"title":"Pref","memory_type":"fact","similarity":0.9}]}\n\n',
        'data: {"choices":[{"delta":{"content":"Hel',
        'lo "}}]}\n\ndata: {"choices":[{"delta":{"content":"world"}}]}\n\ndata: [DONE]\n\n',
      ];

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const part of payloads) {
            controller.enqueue(encoder.encode(part));
          }
          controller.close();
        },
      });

      const tokens: string[] = [];
      const contexts: unknown[] = [];
      const onDone = vi.fn();

      const res = await consumeSseStream(stream.getReader(), {
        onContext: (ctx) => contexts.push(ctx),
        onToken: (t) => tokens.push(t),
        onDone,
      });

      expect(res.receivedDone).toBe(true);
      expect(contexts).toHaveLength(1);
      expect(tokens.join("")).toBe("Hello world");
      expect(onDone).toHaveBeenCalledTimes(1);
    });

    it("maps server error statuses (429, 400 API key, 401, 403, 502) and network drops to structured banners", () => {
      const rateLimit = parseChatErrorResponse(
        429,
        JSON.stringify({ error: "Daily quota reached", limit_reached: true }),
        "retry prompt"
      );
      expect(rateLimit.title).toBe("Rate Limit Reached");
      expect(rateLimit.retryText).toBe("retry prompt");

      const missingKey = parseChatErrorResponse(
        400,
        JSON.stringify({ error: "OpenRouter API key not configured" }),
        "retry prompt"
      );
      expect(missingKey.title).toBe("API Key Required");
      expect(missingKey.actionPath).toBe("/dashboard/settings");

      const authErr = parseChatErrorResponse(401, "");
      expect(authErr.title).toBe("Authentication Required");
      expect(authErr.actionPath).toBe("/auth");

      const forbiddenErr = parseChatErrorResponse(403, "");
      expect(forbiddenErr.title).toBe("Access Denied");

      const gatewayErr = parseChatErrorResponse(502, "Bad gateway", "hello");
      expect(gatewayErr.title).toBe("AI Service Unavailable");

      const networkDrop = classifyStreamNetworkError(
        new TypeError("Failed to fetch"),
        true,
        "hello"
      );
      expect(networkDrop.title).toBe("Network Connection Lost");
      expect(networkDrop.message).toContain("Partial output above has been preserved");
    });
  });

  describe("Narrow-Viewport & Mobile-Friendly Table Handling", () => {
    it("parses compact 2-3 column GFM markdown tables with overflow-x-auto wrapper", () => {
      const md = [
        "| Model | Latency | Role |",
        "| --- | --- | --- |",
        "| Qwen 2.5 | 42ms | Local RAG |",
        "| Gemini Flash | 180ms | Cloud |",
      ].join("\n");

      const { container } = render(
        <StreamingMarkdown content={md} isStreaming={false} />
      );

      const wrapper = screen.getByTestId("responsive-markdown-table");
      expect(wrapper).toBeInTheDocument();
      const scrollDiv = wrapper.querySelector(".overflow-x-auto");
      expect(scrollDiv).not.toBeNull();
      expect(container.querySelector("table")).not.toBeNull();
      expect(screen.getByText("Qwen 2.5")).toBeInTheDocument();
      expect(screen.getByText("Gemini Flash")).toBeInTheDocument();
    });

    it("switches wide (>3 col) tables into stacked key-value card layout in ~360-420px containers and supports toggling back to table", () => {
      let observerCallback: ResizeObserverCallback | null = null;
      const OriginalResizeObserver = globalThis.ResizeObserver;

      class MockResizeObserver {
        constructor(cb: ResizeObserverCallback) {
          observerCallback = cb;
        }
        observe() {}
        disconnect() {}
        unobserve() {}
      }

      globalThis.ResizeObserver =
        MockResizeObserver as unknown as typeof ResizeObserver;

      try {
        const wideMd = [
          "| Metric | Baseline | Current | Target | Status |",
          "| --- | --- | --- | --- | --- |",
          "| TTFT | 420ms | 140ms | <200ms | Pass |",
        ].join("\n");

        const { container } = render(
          <StreamingMarkdown content={wideMd} isStreaming={false} />
        );

        const wrapper = screen.getByTestId("responsive-markdown-table");

        // Simulate constrained 380px side panel resize observation
        act(() => {
          observerCallback?.(
            [
              {
                contentRect: { width: 380 } as DOMRectReadOnly,
                target: wrapper,
              } as ResizeObserverEntry,
            ],
            {} as ResizeObserver
          );
        });

        expect(screen.getByTestId("markdown-table-cards")).toBeInTheDocument();
        expect(screen.getByText("TTFT")).toBeInTheDocument();
        expect(screen.getByText("Pass")).toBeInTheDocument();

        // User can toggle back to horizontal-scroll Table view
        const toggleBtn = screen.getByRole("button", { name: /table/i });
        act(() => {
          fireEvent.click(toggleBtn);
        });

        expect(screen.queryByTestId("markdown-table-cards")).toBeNull();
        expect(container.querySelector("table")).not.toBeNull();
      } finally {
        globalThis.ResizeObserver = OriginalResizeObserver;
      }
    });
  });

  describe("Agent Request Parity & Plain-Text Streaming", () => {
    it("serializes { agent, task, input } matching the agent edge function contract", () => {
      const payload = buildAgentRequestPayload(
        "career",
        "resume",
        "Staff Engineer resume content"
      );
      expect(payload).toEqual({
        agent: "career",
        task: "resume",
        input: "Staff Engineer resume content",
      });
      expect("prompt" in payload).toBe(false);
    });

    it("streams plain-text UTF-8 chunks cleanly across split byte boundaries", async () => {
      const encoder = new TextEncoder();
      const bytes = encoder.encode("## Agent Brief\n\nSummary with emoji 🚀!");
      const splitPoint = bytes.length - 3; // split multi-byte emoji across chunks

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes.slice(0, splitPoint));
          controller.enqueue(bytes.slice(splitPoint));
          controller.close();
        },
      });

      const chunks: string[] = [];
      const res = await consumePlainTextStream(stream.getReader(), (c) =>
        chunks.push(c)
      );

      expect(chunks.join("")).toBe("## Agent Brief\n\nSummary with emoji 🚀!");
      expect(res.totalChars).toBeGreaterThan(0);
    });
  });
});

