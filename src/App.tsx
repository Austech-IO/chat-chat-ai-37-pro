import { HelmetProvider } from "react-helmet-async";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider, useAuth } from "@/hooks/useAuth";
import Index from "./pages/Index";
import AuthPage from "./pages/Auth";
import Landing from "./pages/Landing";
import NotFound from "./pages/NotFound";
import GeneratePage from "./pages/Generate";
import SettingsPage from "./pages/Settings";
import QwenStudioPage from "./pages/QwenStudio";
import DashboardLayout from "@/components/dashboard/DashboardLayout";
import MemoryPage from "@/features/memory/MemoryPage";
import KnowledgePage from "@/pages/dashboard/KnowledgePage";
import AgentsPage from "@/pages/dashboard/AgentsPage";
import AdminPage from "@/pages/dashboard/AdminPage";

import { AustechThemeProvider } from "@/hooks/useAustechTheme";
import { ConversationsProvider } from "@/hooks/useConversations";
import ErrorBoundary from "@/components/ErrorBoundary";

const queryClient = new QueryClient();

function Protected({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="h-6 w-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }
  if (!user) return <Navigate to="/auth" replace />;
  return <>{children}</>;
}

const App = () => (
  <HelmetProvider>
    <AustechThemeProvider>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <Toaster />
          <Sonner />
          <BrowserRouter
            future={{
              v7_startTransition: true,
              v7_relativeSplatPath: true,
            }}
          >
            <AuthProvider>
              <ConversationsProvider>
                <ErrorBoundary fallbackTitle="Application Error">
                  <Routes>
                    <Route path="/" element={<Landing />} />
                    <Route path="/auth" element={<AuthPage />} />

                    {/* Dashboard (source of truth) */}
                    <Route path="/dashboard" element={<Protected><DashboardLayout /></Protected>}>
                      <Route index element={<Navigate to="/dashboard/chat" replace />} />
                      <Route path="chat" element={<Index />} />
                      <Route path="chat/*" element={<Index />} />
                      <Route path="agents" element={<AgentsPage />} />
                      <Route path="agents/*" element={<AgentsPage />} />
                      <Route path="memory" element={<MemoryPage />} />
                      <Route path="memory/*" element={<MemoryPage />} />
                      <Route path="knowledge" element={<KnowledgePage />} />
                      <Route path="knowledge/*" element={<KnowledgePage />} />
                      <Route path="generate" element={<GeneratePage />} />
                      <Route path="generate/*" element={<GeneratePage />} />
                      <Route path="qwen" element={<QwenStudioPage />} />
                      <Route path="qwen/*" element={<QwenStudioPage />} />
                      <Route path="settings" element={<SettingsPage />} />
                      <Route path="settings/*" element={<SettingsPage />} />
                      <Route path="admin" element={<AdminPage />} />
                      <Route path="admin/*" element={<AdminPage />} />
                      <Route path="*" element={<Navigate to="/dashboard/chat" replace />} />
                    </Route>

                    {/* Redirects from legacy routes */}
                    <Route path="/chat" element={<Navigate to="/dashboard/chat" replace />} />
                    <Route path="/chat/*" element={<Navigate to="/dashboard/chat" replace />} />
                    <Route path="/agents" element={<Navigate to="/dashboard/agents" replace />} />
                    <Route path="/agents/*" element={<Navigate to="/dashboard/agents" replace />} />
                    <Route path="/admin" element={<Navigate to="/dashboard/admin" replace />} />
                    <Route path="/admin/*" element={<Navigate to="/dashboard/admin" replace />} />
                    <Route path="/generate" element={<Navigate to="/dashboard/generate" replace />} />
                    <Route path="/generate/*" element={<Navigate to="/dashboard/generate" replace />} />
                    <Route path="/qwen" element={<Navigate to="/dashboard/qwen" replace />} />
                    <Route path="/qwen/*" element={<Navigate to="/dashboard/qwen" replace />} />
                    <Route path="/settings" element={<Navigate to="/dashboard/settings" replace />} />
                    <Route path="/settings/*" element={<Navigate to="/dashboard/settings" replace />} />

                    <Route path="*" element={<NotFound />} />
                  </Routes>
                </ErrorBoundary>
              </ConversationsProvider>
            </AuthProvider>
          </BrowserRouter>
        </TooltipProvider>
      </QueryClientProvider>
    </AustechThemeProvider>
  </HelmetProvider>
);

export default App;
