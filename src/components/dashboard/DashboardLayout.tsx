import { useState, useEffect, useRef } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
  MessageSquare, Brain, BookOpen, Wand2, Zap, Settings as SettingsIcon,
  Plus, LogOut, Sun, Moon, Trash2, Search, Share2, Menu, X, Sparkles,
  Bot, ShieldCheck, ChevronDown, ArrowUp, ArrowDown,
} from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { useConversations } from "@/hooks/useConversations";
import { useAustechTheme } from "@/hooks/useAustechTheme";
import { useToast } from "@/hooks/use-toast";
import { useProviderModels } from "@/hooks/useProviderModels";
import { isOllamaSelection } from "@/lib/providers";
import ErrorBoundary from "@/components/ErrorBoundary";

const WORKSPACE_NAV = [
  { to: "/dashboard/chat", label: "Chat", icon: MessageSquare },
  { to: "/dashboard/agents", label: "Agents", icon: Bot, badge: "Suite" },
  { to: "/dashboard/memory", label: "Memory", icon: Brain },
  { to: "/dashboard/knowledge", label: "Knowledge", icon: BookOpen },
  { to: "/dashboard/generate", label: "AI Studio", icon: Wand2 },
  { to: "/dashboard/qwen", label: "Qwen Studio", icon: Zap },
  { to: "/dashboard/settings", label: "Settings", icon: SettingsIcon },
  { to: "/dashboard/admin", label: "Admin Panel", icon: ShieldCheck },
];

// Cloud/hybrid and local Ollama models are provided by useProviderModels()

export default function DashboardLayout() {
  const { user, signOut, isAdmin } = useAuth();
  const { resolvedTheme, toggleTheme } = useAustechTheme();
  const { conversations, activeId, setActiveId, create, remove } = useConversations();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { toast } = useToast();
  const providerCatalog = useProviderModels();

  const [mobileOpen, setMobileOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [showSearch, setShowSearch] = useState(false);
  const [themeRotating, setThemeRotating] = useState(false);
  const [isScrolled, setIsScrolled] = useState(false);
  const [topbarModel, setTopbarModel] = useState(() => {
    const saved = localStorage.getItem("austech_active_model");
    return saved || "Auto";
  });
  const [modelDropdownOpen, setModelDropdownOpen] = useState(false);

  const isChatRoute = pathname === "/dashboard/chat";
  const mainContentRef = useRef<HTMLElement>(null);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  // Listen to main container scroll to toggle topbar border and scroll indicators
  useEffect(() => {
    const handleScroll = (e: Event) => {
      const target = e.target as HTMLElement;
      if (target?.scrollTop !== undefined) {
        setIsScrolled(target.scrollTop > 6);
      }
    };
    window.addEventListener("scroll", handleScroll, true);
    return () => window.removeEventListener("scroll", handleScroll, true);
  }, []);

  // Track main content vertical scroll position for smooth navigation
  useEffect(() => {
    const el = mainContentRef.current;
    if (!el) return;

    const checkScroll = () => {
      const hasOverflow = el.scrollHeight > el.clientHeight + 40;
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      setShowScrollTop(el.scrollTop > 80);
      setShowScrollBottom(hasOverflow && distanceFromBottom > 80);
      setIsScrolled(el.scrollTop > 6);
    };

    checkScroll();
    el.addEventListener("scroll", checkScroll, { passive: true });
    return () => el.removeEventListener("scroll", checkScroll);
  }, [pathname]);

  // Enable desktop keyboard scrolling from top to bottom (Home, End, PageUp, PageDown) on dashboard views
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const activeEl = document.activeElement;
      const isInputActive =
        activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement;
      if (isInputActive) return;

      if (!isChatRoute && mainContentRef.current) {
        if (e.key === "Home") {
          e.preventDefault();
          scrollToTop();
        } else if (e.key === "End") {
          e.preventDefault();
          scrollToBottom();
        } else if (e.key === "PageDown") {
          e.preventDefault();
          mainContentRef.current.scrollBy({ top: window.innerHeight * 0.75, behavior: "smooth" });
        } else if (e.key === "PageUp") {
          e.preventDefault();
          mainContentRef.current.scrollBy({ top: -window.innerHeight * 0.75, behavior: "smooth" });
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isChatRoute]);

  // Reset scroll on navigation
  useEffect(() => {
    mainContentRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, [pathname]);

  const scrollToTop = () => {
    mainContentRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  };

  const scrollToBottom = () => {
    const el = mainContentRef.current;
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    }
  };

  const handleSelectModel = (modelId: string) => {
    setTopbarModel(modelId);
    localStorage.setItem("austech_active_model", modelId);
    window.dispatchEvent(new Event("austech_model_change"));
    setModelDropdownOpen(false);
    toast({ title: "Active model updated", description: `Switched to ${modelId}` });
  };

  const handleNewChat = async () => {
    setActiveId(null);
    if (!isChatRoute) {
      navigate("/dashboard/chat");
    }
    setMobileOpen(false);
  };

  const handleSelectConvo = (id: string) => {
    setActiveId(id);
    if (!isChatRoute) {
      navigate("/dashboard/chat");
    }
    setMobileOpen(false);
  };

  const handleDeleteConvo = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    await remove(id);
    toast({ title: "Conversation deleted" });
  };

  const handleToggleTheme = () => {
    setThemeRotating(true);
    toggleTheme();
    setTimeout(() => setThemeRotating(false), 300);
  };

  const handleShare = () => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(window.location.href);
      toast({ title: "Link copied to clipboard", description: "You can share this workspace URL." });
    }
  };

  const filteredConversations = searchQuery.trim()
    ? conversations.filter((c) => c.title.toLowerCase().includes(searchQuery.toLowerCase()))
    : conversations;

  const currentNav = WORKSPACE_NAV.find((n) => pathname.startsWith(n.to));
  const activeConvo = conversations.find((c) => c.id === activeId);

  const pageTitle = isChatRoute
    ? activeConvo?.title || "New conversation"
    : currentNav?.label || "Workspace";

  const activeModelObj =
    providerCatalog.allModels.find(
      (m) => m.id === topbarModel || m.label === topbarModel
    ) || {
      id: topbarModel,
      label: topbarModel.replace(/^ollama\//i, ""),
      provider: isOllamaSelection(topbarModel) ? "Local (Ollama)" : "Model",
      desc: "",
      isLocal: isOllamaSelection(topbarModel),
    };

  return (
    <div className="flex h-screen h-[100dvh] w-full overflow-hidden bg-[var(--bg)] text-[var(--text)] transition-colors duration-300">
      {/* Mobile Scrim Overlay */}
      <div
        className={`fixed inset-0 z-30 bg-black/40 backdrop-blur-[2px] transition-opacity duration-200 lg:hidden ${
          mobileOpen ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"
        }`}
        onClick={() => setMobileOpen(false)}
      />

      {/* 264px Collapsible Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-[264px] flex-col border-r border-[var(--border)] bg-[var(--surface2)] px-3 py-4 transition-transform duration-300 ease-out lg:static lg:translate-x-0 ${
          mobileOpen ? "translate-x-0 shadow-2xl" : "-translate-x-full lg:translate-x-0"
        }`}
      >
        {/* Brand Header */}
        <div className="flex items-center justify-between px-2 pb-4 pt-1">
          <div className="flex items-center gap-2 font-heading font-bold text-[15px] tracking-[0.2px]">
            <span className="text-[17px] text-[var(--accent)] select-none">✦</span>
            <span>AUSTECH AI</span>
          </div>
          <button
            type="button"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--text)] lg:hidden"
            onClick={() => setMobileOpen(false)}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* New Conversation Button */}
        <button
          type="button"
          onClick={handleNewChat}
          className="group mb-4 flex w-full items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13.5px] font-medium text-[var(--text)] shadow-sm transition-all duration-150 hover:bg-[var(--bg)] hover:border-[var(--muted)] active:scale-[0.98]"
        >
          <Plus className="h-4 w-4 text-[var(--accent)] transition-transform group-hover:rotate-90" />
          <span>New conversation</span>
        </button>

        {/* Navigation Sections */}
        <div className="mb-3">
          <div className="px-2 pb-1.5 text-[11px] font-semibold tracking-wider text-[var(--muted)] uppercase">
            Workspace
          </div>
          <nav className="flex flex-col gap-0.5">
            {WORKSPACE_NAV.map((item) => {
              const active = pathname === item.to || pathname.startsWith(item.to + "/");
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  onClick={() => setMobileOpen(false)}
                  className={`flex items-center justify-between rounded-lg px-2.5 py-1.5 text-[13.5px] font-medium transition-all duration-150 ${
                    active
                      ? "bg-[var(--surface)] text-[var(--text)] shadow-[var(--shadow)] font-semibold"
                      : "text-[var(--muted)] hover:bg-[var(--surface)]/60 hover:text-[var(--text)]"
                  }`}
                >
                  <div className="flex items-center gap-2.5 truncate">
                    <Icon className={`h-4 w-4 shrink-0 ${active ? "text-[var(--accent)]" : ""}`} />
                    <span className="truncate">{item.label}</span>
                  </div>
                  {item.badge && (
                    <span className="rounded-full bg-[var(--accent)]/10 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
                      {item.badge}
                    </span>
                  )}
                  {item.to === "/dashboard/admin" && isAdmin && (
                    <span className="rounded-full bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-500">
                      RBAC
                    </span>
                  )}
                </NavLink>
              );
            })}
          </nav>
        </div>

        {/* Recent Conversations */}
        <div className="flex flex-1 min-h-0 flex-col pt-1">
          <div className="flex items-center justify-between px-2 pb-1.5">
            <span className="text-[11px] font-semibold tracking-wider text-[var(--muted)] uppercase">
              Recent
            </span>
            <button
              type="button"
              onClick={() => setShowSearch(!showSearch)}
              className="text-[var(--muted)] hover:text-[var(--text)] p-0.5 rounded"
              title="Search conversations"
            >
              <Search className="h-3.5 w-3.5" />
            </button>
          </div>

          {showSearch && (
            <div className="px-1 pb-2">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter chats…"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs text-[var(--text)] placeholder-[var(--muted)] outline-none focus:border-[var(--accent)]"
                autoFocus
              />
            </div>
          )}

          <div className="flex-1 overflow-y-auto pr-1 space-y-0.5">
            {filteredConversations.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-[var(--muted)]">
                {searchQuery ? "No matches" : "No recent chats"}
              </div>
            ) : (
              filteredConversations.map((c) => {
                const isActive = activeId === c.id && isChatRoute;
                return (
                  <div
                    key={c.id}
                    onClick={() => handleSelectConvo(c.id)}
                    className={`group relative flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-[13px] transition-all duration-150 ${
                      isActive
                        ? "bg-[var(--surface)] font-medium text-[var(--text)] shadow-[var(--shadow)]"
                        : "text-[var(--muted)] hover:bg-[var(--surface)]/60 hover:text-[var(--text)] hover:translate-x-0.5"
                    }`}
                  >
                    {isActive && (
                      <span className="absolute -left-1 top-1/2 -translate-y-1/2 h-3.5 w-1 rounded-r bg-[var(--accent)] animate-in fade-in" />
                    )}
                    <span className="truncate pr-2">{c.title || "Untitled"}</span>
                    <button
                      type="button"
                      onClick={(e) => handleDeleteConvo(e, c.id)}
                      className="opacity-0 group-hover:opacity-100 p-1 text-[var(--muted)] hover:text-red-500 transition-opacity"
                      title="Delete"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Sidebar Footer */}
        <div className="mt-2 border-t border-[var(--border)] pt-3 space-y-1">
          {/* Theme toggle row */}
          <button
            type="button"
            onClick={handleToggleTheme}
            className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[13px] text-[var(--muted)] hover:bg-[var(--surface)]/70 hover:text-[var(--text)] transition-colors"
          >
            <div className="flex items-center gap-2.5">
              <span
                style={{
                  display: "inline-block",
                  transform: themeRotating ? "rotate(180deg)" : "rotate(0deg)",
                  transition: "transform 0.3s cubic-bezier(0.34, 1.56, 0.64, 1)",
                }}
              >
                {resolvedTheme === "dark" ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
              </span>
              <span>{resolvedTheme === "dark" ? "Dark mode" : "Light mode"}</span>
            </div>
            <span className="text-[11px] uppercase tracking-wider text-[var(--muted)] opacity-70">
              {resolvedTheme}
            </span>
          </button>

          {/* User profile row */}
          <div className="flex items-center justify-between rounded-lg px-2.5 py-1.5 text-[13px] text-[var(--text)]">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[11px] font-bold text-white uppercase">
                {user?.email?.charAt(0) || "A"}
              </span>
              <span className="truncate text-xs font-medium text-[var(--muted)]" title={user?.email || "User"}>
                {user?.email?.split("@")[0] || "Augustine"}
              </span>
            </div>
            <button
              type="button"
              onClick={signOut}
              className="p-1 text-[var(--muted)] hover:text-[var(--text)] rounded transition-colors"
              title="Sign out"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex flex-1 min-w-0 flex-col overflow-hidden">
        {/* 60px Topbar */}
        <header
          className={`flex h-[60px] shrink-0 items-center justify-between border-b px-5 sm:px-8 bg-[var(--bg)]/90 backdrop-blur-md z-10 transition-all duration-200 ${
            isScrolled ? "border-[var(--border)] shadow-sm" : "border-transparent"
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)] lg:hidden"
              aria-label="Open menu"
            >
              <Menu className="h-4 w-4" />
            </button>

            <div className="flex items-center gap-3 min-w-0">
              <h1 className="truncate font-heading text-sm sm:text-[15px] font-semibold text-[var(--text)]">
                {pageTitle}
              </h1>

              {/* Interactive Topbar Model Selection Dropdown (`✦ Auto ▾`) */}
              <div className="relative hidden sm:block">
                <button
                  type="button"
                  onClick={() => {
                    const nextOpen = !modelDropdownOpen;
                    setModelDropdownOpen(nextOpen);
                    if (nextOpen) void providerCatalog.refresh(false);
                  }}
                  className="flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs font-medium text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface2)] transition-colors"
                >
                  <span className="text-[var(--accent)]">✦</span>
                  <span>{activeModelObj.label.replace(/^✦\s*/, "")}</span>
                  {activeModelObj.isLocal && (
                    <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.2 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                      Local (Ollama)
                    </span>
                  )}
                  <ChevronDown className="h-3 w-3 text-[var(--muted)]" />
                </button>

                {modelDropdownOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-40"
                      onClick={() => setModelDropdownOpen(false)}
                    />
                    <div className="absolute left-0 top-full mt-1.5 z-50 w-72 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1.5 shadow-[var(--shadow)] animate-in fade-in zoom-in-95">
                      <div className="max-h-72 overflow-y-auto space-y-0.5">
                        <div className="px-2 py-1 text-[10px] font-semibold text-[var(--muted)] uppercase tracking-wider">
                          Hybrid & Cloud Models
                        </div>
                        {providerCatalog.cloudModels.map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => handleSelectModel(m.id)}
                            className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs text-left transition-colors ${
                              topbarModel === m.id
                                ? "bg-[var(--surface2)] font-semibold text-[var(--text)]"
                                : "text-[var(--text)] hover:bg-[var(--surface2)]"
                            }`}
                          >
                            <span className="truncate">{m.label}</span>
                            <span className="text-[10px] text-[var(--muted)] shrink-0">{m.provider}</span>
                          </button>
                        ))}

                        <div className="mt-1 border-t border-[var(--border)] pt-1">
                          <div className="flex items-center justify-between px-2 py-1">
                            <span className="text-[10px] font-semibold text-[var(--muted)] uppercase tracking-wider">
                              Local (Ollama)
                            </span>
                            <span className="text-[10px] text-[var(--muted)]">
                              {providerCatalog.ollamaOnline ? "Online" : "Offline"}
                            </span>
                          </div>
                          {providerCatalog.localModels.map((m) => (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => handleSelectModel(m.id)}
                              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs text-left transition-colors ${
                                topbarModel === m.id
                                  ? "bg-[var(--surface2)] font-semibold text-[var(--text)]"
                                  : "text-[var(--text)] hover:bg-[var(--surface2)]"
                              }`}
                            >
                              <span className="truncate">{m.label}</span>
                              <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.2 text-[10px] font-medium text-emerald-600 dark:text-emerald-400 shrink-0">
                                Local (Ollama)
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Right Action Icons */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleShare}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--text)] transition-colors"
              title="Share"
            >
              <Share2 className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={handleToggleTheme}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--text)] transition-transform duration-300"
              style={{
                transform: themeRotating ? "rotate(180deg)" : "rotate(0deg)",
              }}
              title="Toggle theme"
            >
              {resolvedTheme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </header>

        {/* Content View with Smooth Vertical Scroll */}
        <main
          ref={mainContentRef}
          tabIndex={0}
          className={`flex-1 min-w-0 relative scroll-smooth overscroll-contain focus:outline-none ${
            isChatRoute ? "overflow-hidden" : "overflow-y-auto pb-24 sm:pb-32"
          }`}
        >
          <ErrorBoundary fallbackTitle="Dashboard View Error">
            <Outlet />
          </ErrorBoundary>

          {/* Floating Smooth Scroll Navigation Buttons */}
          {!isChatRoute && (
            <div className="fixed bottom-6 right-6 z-30 flex flex-col gap-2 animate-in fade-in">
              {showScrollTop && (
                <button
                  type="button"
                  onClick={scrollToTop}
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--surface)] text-[var(--text)] border border-[var(--border)] shadow-[var(--shadow)] hover:bg-[var(--surface2)] hover:scale-105 active:scale-95 transition-all"
                  title="Smooth scroll to top"
                  aria-label="Scroll to top"
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
              )}
              {showScrollBottom && (
                <button
                  type="button"
                  onClick={scrollToBottom}
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--surface)] text-[var(--text)] border border-[var(--border)] shadow-[var(--shadow)] hover:bg-[var(--surface2)] hover:scale-105 active:scale-95 transition-all"
                  title="Smooth scroll to bottom"
                  aria-label="Scroll to bottom"
                >
                  <ArrowDown className="h-4 w-4" />
                </button>
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
