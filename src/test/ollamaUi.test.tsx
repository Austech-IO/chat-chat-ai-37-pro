import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import Index from "@/pages/Index";
import { AustechThemeProvider } from "@/hooks/useAustechTheme";
import { TooltipProvider } from "@/components/ui/tooltip";

const mockUser = { id: "u1", email: "dev@austech.ai" };

const mockAuthResult = {
  user: mockUser,
  session: null,
  loading: false,
  role: "admin",
  isAdmin: true,
  signOut: async () => {},
  refreshRole: async () => {},
};

const mockConversationsResult = {
  conversations: [],
  activeId: null,
  setActiveId: () => {},
  loading: false,
  create: async () => "conv-local-1",
  rename: async () => {},
  remove: async () => {},
  refresh: async () => {},
  touch: async () => {},
};

const mockDailyUsageResult = {
  refresh: () => {},
};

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
  useAuth: () => mockAuthResult,
}));

vi.mock("@/hooks/useConversations", () => ({
  ConversationsProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useConversations: () => mockConversationsResult,
}));

vi.mock("@/hooks/useDailyUsage", () => ({
  useDailyUsage: () => mockDailyUsageResult,
}));

describe("Model Selector UI — Local (Ollama) Discovery & Badges", () => {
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

  it("lists discovered local Ollama chat models with Local (Ollama) badge, hides embedding-only models, and routes selected local model to /api/gemini/hybrid", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();

      if (url.startsWith("/api/providers")) {
        return new Response(
          JSON.stringify({
            remoteProviders: [],
            localProviders: [
              {
                id: "ollama/qwen3.5:4b",
                model: "qwen3.5:4b",
                provider: "ollama",
                baseUrl: "http://localhost:11434",
                is_local: true,
                is_ollama: true,
                is_embedding_only: false,
                capability: "chat",
                supports_chat: true,
                supports_embeddings: false,
                supports_tools: true,
                supports_reasoning: true,
                context_window: 32768,
                discovered: true,
                configured: true,
              },
              {
                id: "ollama/nomic-embed-text:latest",
                model: "nomic-embed-text:latest",
                provider: "ollama",
                baseUrl: "http://localhost:11434",
                is_local: true,
                is_ollama: true,
                is_embedding_only: true,
                capability: "embedding",
                supports_chat: false,
                supports_embeddings: true,
                supports_tools: false,
                supports_reasoning: false,
                context_window: 8192,
                discovered: true,
                configured: true,
              },
            ],
            ollama: {
              online: true,
              baseUrl: "http://localhost:11434",
              defaultModel: "qwen3.5:4b",
              embedModel: "nomic-embed-text:latest",
              timeoutSeconds: 120,
              models: [],
              embeddingModels: [],
              fallbackToDefaults: false,
              error: null,
            },
            localOllamaSeparated: true,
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
            geminiConfigured: false,
            geminiModel: "gemini-4-hydrogen",
            activeWorkspace: null,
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
                'data: {"choices":[{"delta":{"content":"Hello from local Ollama!"}}]}\n\n'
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
          <MemoryRouter>
            <Index />
          </MemoryRouter>
        </TooltipProvider>
      </AustechThemeProvider>
    );

    // Open composer model selector
    const selectorBtn = screen.getByRole("button", { name: /✦ Auto/i });
    fireEvent.click(selectorBtn);

    // Wait for discovered qwen3.5:4b model with Local (Ollama) badge
    await waitFor(() => {
      expect(screen.getByText("qwen3.5:4b")).toBeTruthy();
    });
    expect(screen.getAllByText("Local (Ollama)").length).toBeGreaterThanOrEqual(1);
    // Embedding-only model must NOT appear as a selectable chat model
    expect(screen.queryByText("nomic-embed-text:latest")).toBeNull();

    // Select local Ollama model
    fireEvent.click(screen.getByText("qwen3.5:4b"));
    expect(localStorage.getItem("austech_active_model")).toBe("ollama/qwen3.5:4b");

    // Send a prompt and verify /api/gemini/hybrid receives model: "ollama/qwen3.5:4b"
    const textarea = screen.getByPlaceholderText(/Ask anything/i);
    fireEvent.change(textarea, { target: { value: "Run locally" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    await waitFor(() => {
      const hybridCall = fetchMock.mock.calls.find(
        (c) => String(c[0]) === "/api/gemini/hybrid"
      );
      expect(hybridCall).toBeDefined();
      const body = JSON.parse(String(hybridCall![1]?.body)) as { model?: string };
      expect(body.model).toBe("ollama/qwen3.5:4b");
    });

    await waitFor(() => {
      expect(screen.getByText("Hello from local Ollama!")).toBeTruthy();
    });
  });
});
