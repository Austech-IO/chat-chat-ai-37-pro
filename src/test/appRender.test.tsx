import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import fs from "node:fs";
import path from "node:path";

import App from "@/App";
import Landing from "@/pages/Landing";
import AuthPage from "@/pages/Auth";
import NotFound from "@/pages/NotFound";
import DashboardLayout from "@/components/dashboard/DashboardLayout";
import Index from "@/pages/Index";
import AgentsPage from "@/pages/dashboard/AgentsPage";
import KnowledgePage from "@/pages/dashboard/KnowledgePage";
import MemoryPage from "@/features/memory/MemoryPage";
import GeneratePage from "@/pages/Generate";
import QwenStudioPage from "@/pages/QwenStudio";
import SettingsPage from "@/pages/Settings";
import AdminPage from "@/pages/dashboard/AdminPage";
import { StreamingMarkdown } from "@/components/StreamingMarkdown";
import { AustechThemeProvider } from "@/hooks/useAustechTheme";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import ErrorBoundary from "@/components/ErrorBoundary";

const mockUser = {
  id: "user-test-1",
  email: "tester@austech.ai",
  user_metadata: { role: "admin" },
  app_metadata: {},
  aud: "authenticated",
  created_at: "2026-01-01T00:00:00Z",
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
    getFunctionUrl: (name: string) => `https://placeholder-project.supabase.co/functions/v1/${name}`,
    getFunctionHeaders: () => ({ "Content-Type": "application/json", apikey: "placeholder-anon-key" }),
    supabase: {
      auth: {
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
        getSession: () => Promise.resolve({ data: { session: null } }),
        signOut: () => Promise.resolve({ error: null }),
        signInWithPassword: () => Promise.resolve({ error: null }),
        signUp: () => Promise.resolve({ error: null }),
      },
      channel: () => mockChannel,
      removeChannel: () => Promise.resolve("ok"),
      from: () => createChain(),
      rpc: () => Promise.resolve({ data: [], error: null }),
      functions: {
        invoke: () => Promise.resolve({ data: null, error: null }),
      },
      storage: {
        from: () => ({
          upload: () => Promise.resolve({ error: null }),
          remove: () => Promise.resolve({ error: null }),
        }),
      },
    },
  };
});

vi.mock("@/hooks/useAuth", () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({
    user: mockUser,
    session: { access_token: "test-token", user: mockUser },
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
    conversations: [
      { id: "c1", title: "Sample Thread", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" },
    ],
    activeId: null,
    setActiveId: () => {},
    loading: false,
    create: async () => "c1",
    rename: async () => {},
    remove: async () => {},
    refresh: async () => {},
    touch: async () => {},
  }),
}));

function renderWithProviders(ui: React.ReactElement, initialEntries = ["/"]) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <HelmetProvider>
      <AustechThemeProvider>
        <QueryClientProvider client={qc}>
          <TooltipProvider>
            <Toaster />
            <Sonner />
            <MemoryRouter
              initialEntries={initialEntries}
              future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
            >
              <ErrorBoundary fallbackTitle="Test Boundary">{ui}</ErrorBoundary>
            </MemoryRouter>
          </TooltipProvider>
        </QueryClientProvider>
      </AustechThemeProvider>
    </HelmetProvider>
  );
}

describe("Full App & Route Render Audit", () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    window.HTMLElement.prototype.scrollTo = vi.fn();
    window.HTMLElement.prototype.scrollBy = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        json: async () => ({ error: "offline" }),
      })
    );
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    consoleErrorSpy.mockRestore();
    vi.unstubAllGlobals();
  });

  it("renders top-level App without crashing", () => {
    render(<App />);
    expect(screen.queryByText("Application Error")).toBeNull();
  });

  it("renders Landing, Auth, and NotFound pages cleanly", () => {
    renderWithProviders(<Landing />, ["/"]);
    expect(screen.getByText(/Next-gen intelligence/i)).toBeInTheDocument();
    cleanup();

    renderWithProviders(<AuthPage />, ["/auth"]);
    expect(screen.getByText(/Austech AI/i)).toBeInTheDocument();
    cleanup();

    renderWithProviders(<NotFound />, ["/unknown"]);
    expect(screen.getByText("404")).toBeInTheDocument();
  });

  const dashboardRoutes: Array<{ path: string; element: React.ReactElement; text: RegExp }> = [
    { path: "/dashboard/chat", element: <Index />, text: /What will you create\?/i },
    { path: "/dashboard/agents", element: <AgentsPage />, text: /Specialized Agents Suite/i },
    { path: "/dashboard/knowledge", element: <KnowledgePage />, text: /Knowledge Base & Citations/i },
    { path: "/dashboard/memory", element: <MemoryPage />, text: /Memory Workspace/i },
    { path: "/dashboard/generate", element: <GeneratePage />, text: /AI Studio/i },
    { path: "/dashboard/qwen", element: <QwenStudioPage />, text: /Qwen Studio/i },
    { path: "/dashboard/settings", element: <SettingsPage />, text: /Settings & Integrations/i },
    { path: "/dashboard/admin", element: <AdminPage />, text: /Admin/i },
  ];

  it.each(dashboardRoutes)("renders $path inside DashboardLayout without ErrorBoundary fallback", (r) => {
    renderWithProviders(
      <Routes>
        <Route path="/dashboard" element={<DashboardLayout />}>
          <Route path={r.path.replace("/dashboard/", "")} element={r.element} />
        </Route>
      </Routes>,
      [r.path]
    );
    const errHeading = screen.queryByText("Dashboard View Error");
    if (errHeading) {
      throw new Error(`Dashboard View Error on ${r.path}: ${document.body.textContent}`);
    }
    expect(screen.queryByText("Test Boundary")).toBeNull();
    expect(screen.getAllByText(r.text).length).toBeGreaterThan(0);
  });

  it("defensively handles non-string or null content in StreamingMarkdown", () => {
    render(
      <StreamingMarkdown
        content={null as unknown as string}
        isStreaming={false}
      />
    );
    render(
      <StreamingMarkdown
        content={undefined as unknown as string}
        isStreaming={true}
      />
    );
  });

  it("keeps CSS variables --muted, --border, and --accent as valid CSS color values (not bare HSL triplets)", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/index.css"), "utf8");
    const tailwindCfg = fs.readFileSync(path.resolve(process.cwd(), "tailwind.config.ts"), "utf8");

    // Bare HSL triplets like `229 33% 46%` must NOT be assigned to --muted, --border, or --accent
    // because components directly consume var(--accent), var(--muted), var(--border) as CSS colors.
    expect(css).not.toMatch(/--accent:\s*\d+\s+\d+%\s+\d+%/);
    expect(css).not.toMatch(/--muted:\s*\d+\s+\d+%\s+\d+%/);
    expect(css).not.toMatch(/--border:\s*\d+\s+\d+%\s+\d+%/);

    // Tailwind shadcn color tokens should point to --ui-border, --ui-muted, --ui-accent
    expect(tailwindCfg).toContain("hsl(var(--ui-border))");
    expect(tailwindCfg).toContain("hsl(var(--ui-muted))");
    expect(tailwindCfg).toContain("hsl(var(--ui-accent))");
  });
});
