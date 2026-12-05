import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ContextChips } from "@/components/ContextChips";
import Index from "@/pages/Index";
import { AustechThemeProvider } from "@/hooks/useAustechTheme";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/toaster";

const mockUser = { id: "u1", email: "dev@austech.ai" };

vi.mock("@/integrations/supabase/client", () => {
  const createChain = () => {
    const result = Promise.resolve({ data: [], error: null });
    const chain: Record<string, unknown> = {
      select: () => chain,
      eq: () => chain,
      or: () => chain,
      order: () => chain,
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
      single: () => Promise.resolve({ data: null, error: null }),
      insert: () => chain,
      update: () => chain,
      delete: () => chain,
      then: result.then.bind(result),
      catch: result.catch.bind(result),
    };
    return chain;
  };
  const mockChannel = {
    on: () => mockChannel,
    subscribe: () => mockChannel,
  };
  return {
    SUPABASE_URL: "https://placeholder-project.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "placeholder-anon-key",
    getFunctionUrl: (name: string) =>
      `https://placeholder-project.supabase.co/functions/v1/${name}`,
    getFunctionHeaders: () => ({ "Content-Type": "application/json" }),
    supabase: {
      auth: {
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
        getSession: () => Promise.resolve({ data: { session: null } }),
      },
      channel: () => mockChannel,
      removeChannel: () => Promise.resolve("ok"),
      from: () => createChain(),
    },
  };
});

vi.mock("@/hooks/useAuth", () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({
    user: mockUser,
    session: null,
    loading: false,
    role: "admin",
    isAdmin: true,
    signOut: async () => {},
    refreshRole: async () => {},
  }),
}));

vi.mock("@/hooks/useConversations", () => ({
  ConversationsProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useConversations: () => ({
    conversations: [],
    activeId: null,
    setActiveId: () => {},
    loading: false,
    create: async () => "conv-web-1",
    rename: async () => {},
    remove: async () => {},
    refresh: async () => {},
    touch: async () => {},
  }),
}));

vi.mock("@/hooks/useDailyUsage", () => ({
  useDailyUsage: () => ({ refresh: () => {} }),
}));

describe("Web Search Citations & Routing UI", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    localStorage.clear();
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.scrollTo = vi.fn();
    Element.prototype.scrollBy = vi.fn();
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
  });

  it("renders Live Web count + host domain chips on success and Web search failed badge on error", () => {
    const { rerender } = render(
      <MemoryRouter>
        <ContextChips
          context={{
            memories: [],
            citations: [
              {
                document_id: "web-1",
                file_name: "Rockstar GTA VI",
                snippet: "Launching Nov 19, 2026.",
                similarity: 0.96,
                score: 0.96,
                page_number: 1,
                source_type: "web",
                url: "https://www.rockstargames.com/VI",
              },
            ],
            webSearch: {
              status: "success",
              query: "GTA VI release date",
              provider: "jina-search+wikipedia-fallback",
              resultCount: 1,
            },
          }}
        />
      </MemoryRouter>
    );

    expect(screen.getByTestId("web-search-success-badge").textContent).toContain(
      "Live Web (1) · jina-search+wikipedia-fallback"
    );
    expect(screen.getByText("Rockstar GTA VI")).toBeTruthy();
    expect(screen.getByText("(rockstargames.com)")).toBeTruthy();

    rerender(
      <MemoryRouter>
        <ContextChips
          context={{
            memories: [],
            citations: [],
            webSearch: {
              status: "failed",
              query: "GTA VI release date",
              error: "Upstream timeout",
            },
          }}
        />
      </MemoryRouter>
    );

    expect(screen.getByTestId("web-search-failed-badge").textContent).toBe(
      "Web search failed: Upstream timeout"
    );
  });

  it("routes Gemini 3 Flash (google/gemini-3-flash-preview) through /api/gemini/hybrid instead of placeholder Supabase and renders live web citations", async () => {
    localStorage.setItem("austech_active_model", "google/gemini-3-flash-preview");

    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      requestedUrls.push(url);

      if (url.startsWith("/api/providers")) {
        return new Response(
          JSON.stringify({
            remoteProviders: [],
            localProviders: [],
            ollama: { online: false, models: [], embeddingModels: [], allModels: [] },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      if (url === "/api/mcp/status") {
        return new Response(
          JSON.stringify({
            online: true,
            mcpServer: "LocalFileServer",
            tools: [],
            geminiConfigured: true,
            geminiModel: "gemini-4-hydrogen",
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      if (url === "/api/gemini/hybrid") {
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                'event: context\ndata: {"memories":[],"citations":[{"document_id":"web-1","file_name":"GTA VI Official","snippet":"Nov 19, 2026","similarity":0.96,"score":0.96,"page_number":1,"source_type":"web","url":"https://www.rockstargames.com/VI"}],"webSearch":{"status":"success","query":"GTA VI release date","provider":"duckduckgo-html-direct","resultCount":1}}\n\n'
              )
            );
            controller.enqueue(
              encoder.encode(
                'data: {"choices":[{"delta":{"content":"GTA VI releases Nov 19, 2026 [1]."}}]}\n\n'
              )
            );
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }

      return new Response("{}", { status: 200 });
    });

    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      <AustechThemeProvider>
        <TooltipProvider>
          <Toaster />
          <MemoryRouter>
            <Index />
          </MemoryRouter>
        </TooltipProvider>
      </AustechThemeProvider>
    );

    const textarea = screen.getByPlaceholderText(/Ask anything/i);
    fireEvent.change(textarea, { target: { value: "Search latest GTA VI release date" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    await waitFor(() => {
      expect(screen.getByText("GTA VI releases Nov 19, 2026 [1].")).toBeTruthy();
    });

    await waitFor(() => {
      expect(screen.getByTestId("web-search-success-badge").textContent).toContain("Live Web (1)");
    });
    expect(screen.getByText("GTA VI Official")).toBeTruthy();
    expect(requestedUrls.some((u) => u === "/api/gemini/hybrid")).toBe(true);
    expect(requestedUrls.some((u) => u.includes("placeholder-project.supabase.co"))).toBe(false);
  });

  it("routes DeepSeek V3 (deepseek/deepseek-chat) through /api/gemini/hybrid and preserves Live Web provider badge across context + sources events", async () => {
    localStorage.setItem("austech_active_model", "deepseek/deepseek-chat");

    let sentBody: { model?: string; query?: string } | null = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();

      if (url.startsWith("/api/providers")) {
        return new Response(
          JSON.stringify({
            remoteProviders: [],
            localProviders: [],
            ollama: { online: false, models: [], embeddingModels: [], allModels: [] },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      if (url === "/api/mcp/status") {
        return new Response(
          JSON.stringify({
            online: true,
            mcpServer: "LocalFileServer",
            tools: [],
            geminiConfigured: true,
            geminiModel: "gemini-4-hydrogen",
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      if (url === "/api/gemini/hybrid") {
        sentBody = JSON.parse(String(init?.body || "{}")) as { model?: string; query?: string };
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                'event: context\ndata: {"memories":[],"citations":[{"document_id":"web-1","file_name":"Rockstar Newswire","snippet":"Nov 19, 2026","similarity":0.95,"score":0.95,"page_number":1,"source_type":"web","url":"https://www.rockstargames.com/VI"}],"webSearch":{"status":"success","query":"GTA VI release date","provider":"cloudflare-worker","resultCount":1}}\n\n'
              )
            );
            controller.enqueue(
              encoder.encode(
                'event: sources\ndata: {"sources":[{"index":1,"title":"Rockstar Newswire","url":"https://www.rockstargames.com/VI","snippet":"Nov 19, 2026"}]}\n\n'
              )
            );
            controller.enqueue(
              encoder.encode(
                'data: {"choices":[{"delta":{"content":"DeepSeek V3 confirmed November 19, 2026 [1]."}}]}\n\n'
              )
            );
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }

      return new Response("{}", { status: 200 });
    });

    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      <AustechThemeProvider>
        <TooltipProvider>
          <Toaster />
          <MemoryRouter>
            <Index />
          </MemoryRouter>
        </TooltipProvider>
      </AustechThemeProvider>
    );

    const textarea = screen.getByPlaceholderText(/Ask anything/i);
    fireEvent.change(textarea, { target: { value: "Search the web for GTA VI release date" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    await waitFor(() => {
      expect(screen.getByText("DeepSeek V3 confirmed November 19, 2026 [1].")).toBeTruthy();
    });

    expect(sentBody?.model).toBe("deepseek/deepseek-chat");
    expect(screen.getByTestId("web-search-success-badge").textContent).toBe(
      "Live Web (1) · cloudflare-worker"
    );
    expect(screen.getByText("Rockstar Newswire")).toBeTruthy();
  });
});
