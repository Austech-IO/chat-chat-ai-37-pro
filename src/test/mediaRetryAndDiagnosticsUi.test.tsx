import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import Index from "@/pages/Index";
import { OllamaDiagnostics } from "@/components/OllamaDiagnostics";
import { AustechThemeProvider } from "@/hooks/useAustechTheme";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/toaster";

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
  create: async () => "conv-media-503",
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

describe("Media 503 Retry Transparency UI & Ollama Diagnostics Component", () => {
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

  it("displays toast notification and inline fallback indicator when /api/gemini/hybrid emits 503 media retry & fallback events", async () => {
    localStorage.setItem("austech_active_model", "gemini/hybrid-mcp");

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();

      if (url.startsWith("/api/providers")) {
        return new Response(
          JSON.stringify({
            remoteProviders: [],
            localProviders: [],
            ollama: {
              online: false,
              baseUrl: "http://localhost:11434",
              defaultModel: "qwen3.5:4b",
              embedModel: "nomic-embed-text:latest",
              timeoutSeconds: 120,
              models: [],
              embeddingModels: [],
              allModels: [],
              fallbackToDefaults: true,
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
            geminiConfigured: true,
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
                'event: media_status\ndata: {"phase":"retrying","stage":"generate_image","model":"gemini-3.1-flash-lite-image","attempt":1,"maxRetries":2,"delayMs":200,"statusCode":503,"message":"Image generation received 503 (high demand) — retrying (1/2)…"}\n\n'
              )
            );
            controller.enqueue(
              encoder.encode(
                'data: {"choices":[{"delta":{"content":"Here is your text answer."}}]}\n\n'
              )
            );
            controller.enqueue(
              encoder.encode(
                'event: media_status\ndata: {"phase":"fallback","stage":"router","model":"gemini-4-hydrogen","fallbackModel":"gemini-3.1-flash-lite","statusCode":503,"message":"Primary media model (gemini-4-hydrogen) remained 503 — falling back to gemini-3.1-flash-lite…"}\n\n'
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
    fireEvent.change(textarea, { target: { value: "Generate an architecture diagram" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    await waitFor(() => {
      expect(screen.getByText("Here is your text answer.")).toBeTruthy();
    });

    // Inline UI status indicator reflects the fallback step clearly
    await waitFor(() => {
      const statusBanner = screen.getByRole("status");
      expect(statusBanner.textContent).toContain(
        "Primary media model (gemini-4-hydrogen) remained 503 — falling back to gemini-3.1-flash-lite…"
      );
    });

    // Toast notifications also surfaced transparency for 503 retry & fallback
    await waitFor(() => {
      expect(
        screen.getAllByText(/Media Generation Busy \(503\)|Switching to Media Fallback Model/i)
          .length
      ).toBeGreaterThanOrEqual(1);
    });
  });

  it("checks connectivity to OLLAMA_BASE_URL, shows offline -> online status, and lists local models from /api/tags", async () => {
    let probeCount = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/ollama/tags")) {
        probeCount += 1;
        if (probeCount === 1) {
          return new Response(
            JSON.stringify({
              online: false,
              provider: "ollama",
              baseUrl: "http://localhost:11434",
              defaultModel: "qwen3.5:4b",
              embedModel: "nomic-embed-text:latest",
              timeoutSeconds: 120,
              models: [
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
                  discovered: false,
                  configured: true,
                },
              ],
              embeddingModels: [],
              allModels: [],
              fallbackToDefaults: true,
              error: "Ollama daemon unreachable at http://localhost:11434. Start it with `ollama serve`.",
              latencyMs: 4,
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }

        return new Response(
          JSON.stringify({
            online: true,
            provider: "ollama",
            baseUrl: "http://172.24.0.1:11434",
            defaultModel: "qwen3.5:4b",
            embedModel: "nomic-embed-text:latest",
            timeoutSeconds: 120,
            models: [
              {
                id: "ollama/qwen3.5:4b",
                model: "qwen3.5:4b",
                provider: "ollama",
                baseUrl: "http://172.24.0.1:11434",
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
                size: 3 * 1024 * 1024 * 1024,
              },
              {
                id: "ollama/qwen2.5-coder:7b",
                model: "qwen2.5-coder:7b",
                provider: "ollama",
                baseUrl: "http://172.24.0.1:11434",
                is_local: true,
                is_ollama: true,
                is_embedding_only: false,
                capability: "chat",
                supports_chat: true,
                supports_embeddings: false,
                supports_tools: true,
                supports_reasoning: false,
                context_window: 32768,
                discovered: true,
                configured: true,
                size: 4700000000,
              },
            ],
            embeddingModels: [
              {
                id: "ollama/nomic-embed-text:latest",
                model: "nomic-embed-text:latest",
                provider: "ollama",
                baseUrl: "http://172.24.0.1:11434",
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
            allModels: [],
            fallbackToDefaults: false,
            error: null,
            latencyMs: 12,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("{}", { status: 200 });
    });

    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(<OllamaDiagnostics />);

    // Initial check shows offline status and configured OLLAMA_BASE_URL
    await waitFor(() => {
      expect(screen.getByText("Daemon Offline")).toBeTruthy();
    });
    expect(screen.getByText("http://localhost:11434")).toBeTruthy();
    expect(screen.getByText(/Unable to connect to local Ollama daemon/i)).toBeTruthy();

    // Trigger Check Connectivity -> now daemon is online with models from /api/tags
    fireEvent.click(screen.getByRole("button", { name: /Check Connectivity/i }));

    await waitFor(() => {
      expect(screen.getByText("Daemon Online")).toBeTruthy();
    });
    expect(screen.getByText("http://172.24.0.1:11434")).toBeTruthy();
    expect(screen.getByText("qwen2.5-coder:7b")).toBeTruthy();
    expect(screen.getAllByText(/Fetched from \/api\/tags/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("nomic-embed-text:latest").length).toBeGreaterThanOrEqual(1);
  });
});
