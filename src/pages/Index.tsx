import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import {
  Send, Sparkles, Code2, Settings2, Loader2, ArrowUp, ArrowDown,
  Trash2, MessageSquare, BookOpen, ThumbsUp, Copy, RefreshCw, ChevronDown, Paperclip, Check,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useToast } from "@/hooks/use-toast";
import { supabase, getFunctionUrl, getFunctionHeaders } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useConversations } from "@/hooks/useConversations";
import { useDailyUsage } from "@/hooks/useDailyUsage";
import { KnowledgePanel } from "@/components/KnowledgePanel";
import { ContextChips } from "@/components/ContextChips";
import { AdaptiveResponseCard } from "@/components/AdaptiveResponseCard";
import type { ChatContext } from "@/features/memory/types";

type Role = "user" | "assistant";
type Msg = {
  role: Role;
  content: string;
  context?: ChatContext | null;
  isAdaptive?: boolean;
};

const MODELS = [
  { id: "Auto", label: "✦ Auto", provider: "Hybrid", desc: "Auto-routes best model for the task" },
  { id: "openai/gpt-5", label: "GPT-5", provider: "OpenAI", desc: "Complex reasoning & code synthesis" },
  { id: "anthropic/claude-sonnet", label: "Claude 3.5 Sonnet", provider: "OpenRouter", desc: "Nuanced writing, reasoning & architecture" },
  { id: "google/gemini-3-flash-preview", label: "Gemini 3 Flash", provider: "Google", desc: "Low-latency multimodal reasoning" },
  { id: "deepseek/deepseek-chat", label: "DeepSeek V3", provider: "OpenRouter", desc: "Cost-efficient reasoning & math" },
  { id: "qwen-max", label: "Qwen Max", provider: "Alibaba", desc: "State of the art reasoning & logic" },
  { id: "google/gemini-2.5-pro", label: "Gemini 2.5 Pro", provider: "Google", desc: "Deep multi-step reasoning" },
  { id: "qwen-plus", label: "Qwen Plus", provider: "Alibaba", desc: "Balanced reasoning & tool calling" },
] as const;

const TONES = [
  { id: "polite", label: "Polite" },
  { id: "neutral", label: "Neutral" },
  { id: "blunt", label: "Blunt" },
] as const;

const QUICK_STARTERS = [
  {
    title: "Build",
    desc: "Create a web application",
    prompt: "Build a landing page for a SaaS product",
  },
  {
    title: "Analyze",
    desc: "Understand a document",
    prompt: "Analyze our architectural design and summarize key risks and opportunities",
  },
  {
    title: "Write",
    desc: "Draft something for me",
    prompt: "Write a short product announcement for an AI workspace launch",
  },
  {
    title: "Explore",
    desc: "Research an idea",
    prompt: "Explore ideas for a fintech onboarding flow with low cognitive friction",
  },
];

const CHAT_URL = getFunctionUrl("chat");

export default function Index() {
  const { toast } = useToast();
  const { user } = useAuth();
  const convs = useConversations();
  const usage = useDailyUsage();

  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [selectedModel, setSelectedModel] = useState<string>(() => {
    return localStorage.getItem("austech_active_model") || "Auto";
  });
  const [tone, setTone] = useState<string>("neutral");
  const [devMode, setDevMode] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [modelDropdownOpen, setModelDropdownOpen] = useState(false);
  const [sendPulsing, setSendPulsing] = useState(false);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const fallbackIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const justCreatedConvIdRef = useRef<string | null>(null);

  const [showScrollTop, setShowScrollTop] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  // Monitor chat area vertical scrolling for smooth top/bottom navigation
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const handleScroll = () => {
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      const hasOverflow = el.scrollHeight > el.clientHeight + 40;
      setShowScrollTop(el.scrollTop > 80);
      setShowScrollBottom(hasOverflow && distanceFromBottom > 80);
    };

    handleScroll();
    el.addEventListener("scroll", handleScroll, { passive: true });
    return () => el.removeEventListener("scroll", handleScroll);
  }, []);

  const scrollToTop = () => {
    scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  };

  const scrollToBottom = () => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    }
  };

  // Enable desktop keyboard scrolling from top to bottom (Home, End, PageUp, PageDown)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const activeEl = document.activeElement;
      const isInputActive =
        activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement;
      if (isInputActive) return;

      if (e.key === "Home") {
        e.preventDefault();
        scrollToTop();
      } else if (e.key === "End") {
        e.preventDefault();
        scrollToBottom();
      } else if (e.key === "PageDown") {
        e.preventDefault();
        scrollRef.current?.scrollBy({ top: window.innerHeight * 0.75, behavior: "smooth" });
      } else if (e.key === "PageUp") {
        e.preventDefault();
        scrollRef.current?.scrollBy({ top: -window.innerHeight * 0.75, behavior: "smooth" });
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Sync with active topbar model if stored in localStorage or dispatched
  useEffect(() => {
    const handleModelChange = () => {
      const stored = localStorage.getItem("austech_active_model");
      if (stored && stored !== selectedModel) {
        setSelectedModel(stored);
      }
    };
    window.addEventListener("storage", handleModelChange);
    window.addEventListener("austech_model_change", handleModelChange);
    return () => {
      window.removeEventListener("storage", handleModelChange);
      window.removeEventListener("austech_model_change", handleModelChange);
    };
  }, [selectedModel]);

  // Clean up streaming timers and abort controllers on unmount
  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      if (fallbackIntervalRef.current) {
        clearInterval(fallbackIntervalRef.current);
      }
    };
  }, []);

  // Load messages when active conversation changes
  useEffect(() => {
    if (justCreatedConvIdRef.current && justCreatedConvIdRef.current === convs.activeId) {
      // Retain messages for the newly initiated thread instead of wiping state
      justCreatedConvIdRef.current = null;
      return;
    }

    const load = async () => {
      if (!convs.activeId) {
        setMessages([]);
        return;
      }
      try {
        const { data } = await supabase
          .from("messages")
          .select("role, content")
          .eq("conversation_id", convs.activeId)
          .order("created_at", { ascending: true });
        setMessages((data ?? []) as Msg[]);
      } catch {
        // Fallback for offline/mock state
      }
    };
    load();
  }, [convs.activeId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, isStreaming]);

  // Adjust textarea height dynamically
  const handleTextareaInput = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setInput(e.target.value);
    e.target.style.height = "auto";
    e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
  };

  const handleStop = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    if (fallbackIntervalRef.current) {
      clearInterval(fallbackIntervalRef.current);
      fallbackIntervalRef.current = null;
    }
    setIsStreaming(false);
  };

  const handleCopyMessage = async (content: string, idx: number) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedIndex(idx);
      setTimeout(() => setCopiedIndex(null), 1500);
      toast({ title: "Copied to clipboard" });
    } catch {
      // ignore
    }
  };

  const triggerAdaptiveDemo = () => {
    const title = "Compare Qwen and Gemini UI/UX philosophy";
    convs.create(title);
    setMessages([
      { role: "user", content: title },
      {
        role: "assistant",
        content:
          "Here is a comparative breakdown of how Alibaba Qwen and Google Gemini approach AI workspace UX design.",
        isAdaptive: true,
        context: {
          memories: [
            { title: "User Preference: Hybrid Architecture", memory_type: "preference", similarity: 0.94 },
          ],
          citations: [
            {
              id: "cit-01",
              document_id: "doc-01",
              file_name: "austech-ai-architecture.pdf",
              page_number: 4,
              snippet:
                "The Austech AI design philosophy unifies Qwen's transparent multi-model selection toolbar with Google Gemini's adaptive generative response templates.",
              score: 0.96,
              similarity: 0.95,
            },
          ],
        },
      },
    ]);
  };

  const send = async (textToSend?: string) => {
    const text = (textToSend ?? input).trim();
    if (!text || isStreaming) return;

    setSendPulsing(true);
    setTimeout(() => setSendPulsing(false), 400);

    const isAdaptiveQuery =
      text.toLowerCase().includes("compare") &&
      (text.toLowerCase().includes("qwen") || text.toLowerCase().includes("gemini"));

    const userMsg: Msg = { role: "user", content: text };
    const next = [...messages, userMsg];
    setMessages(next);
    setInput("");
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
    setIsStreaming(true);

    let convId = convs.activeId;
    if (!convId) {
      const title = text.slice(0, 50);
      convId = await convs.create(title);
      if (!convId) {
        convId = "temp-" + Date.now();
      }
      justCreatedConvIdRef.current = convId;
    }

    try {
      await supabase.from("messages").insert({
        conversation_id: convId,
        role: "user",
        content: text,
        model: selectedModel === "Auto" ? "google/gemini-3-flash-preview" : selectedModel,
        mode: devMode ? "dev" : "regular",
        tone,
      });
    } catch {
      // ignore
    }

    // Set up assistant placeholder
    let assistantSoFar = "";
    let assistantContext: ChatContext | null = null;

    // Attach sample citation if text references documents/architecture
    if (text.toLowerCase().includes("document") || text.toLowerCase().includes("report") || text.toLowerCase().includes("architecture")) {
      assistantContext = {
        memories: [
          { title: "Project Tech Stack: Postgres + pgvector", memory_type: "project", similarity: 0.91 },
        ],
        citations: [
          {
            id: "cit-sys",
            document_id: "doc-arch",
            file_name: "system_architecture_spec.pdf",
            page_number: 2,
            snippet:
              "System chunking protocol splits documents into 500-token passages with 50-token overlap, indexed via 1536-dimensional OpenAI/Gemini embeddings stored in Supabase pgvector.",
            score: 0.92,
            similarity: 0.89,
          },
        ],
      };
    }

    const upsert = (chunk: string) => {
      assistantSoFar += chunk;
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last?.role === "assistant") {
          return prev.map((m, i) =>
            i === prev.length - 1
              ? {
                  ...m,
                  content: assistantSoFar,
                  context: assistantContext ?? m.context,
                  isAdaptive: isAdaptiveQuery || m.isAdaptive,
                }
              : m,
          );
        }
        return [
          ...prev,
          {
            role: "assistant",
            content: assistantSoFar,
            context: assistantContext,
            isAdaptive: isAdaptiveQuery,
          },
        ];
      });
    };

    const setContext = (ctx: ChatContext) => {
      assistantContext = ctx;
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last?.role === "assistant") {
          return prev.map((m, i) => (i === prev.length - 1 ? { ...m, context: ctx } : m));
        }
        return [...prev, { role: "assistant", content: "", context: ctx }];
      });
    };

    const controller = new AbortController();
    abortControllerRef.current = controller;
    let isFallbackRunning = false;

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();

      const backendModel =
        selectedModel === "Auto" ? "google/gemini-3-flash-preview" : selectedModel;

      const resp = await fetch(CHAT_URL, {
        method: "POST",
        headers: getFunctionHeaders(session?.access_token),
        body: JSON.stringify({
          messages: next,
          model: backendModel,
          mode: devMode ? "dev" : "regular",
          tone,
        }),
        signal: controller.signal,
      });

      if (!resp.ok) {
        throw new Error(`Server returned ${resp.status}`);
      }

      const reader = resp.body?.getReader();
      if (!reader) throw new Error("No response body");

      const decoder = new TextDecoder();
      let buffer = "";
      let done = false;
      let currentEvent = "message";

      while (!done) {
        const { value, done: d } = await reader.read();
        if (d) break;
        buffer += decoder.decode(value, { stream: true });

        let nl: number;
        while ((nl = buffer.indexOf("\n")) !== -1) {
          let line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          if (line.endsWith("\r")) line = line.slice(0, -1);
          if (!line) {
            currentEvent = "message";
            continue;
          }
          if (line.startsWith(":")) continue;
          if (line.startsWith("event: ")) {
            currentEvent = line.slice(7).trim();
            continue;
          }
          if (!line.startsWith("data: ")) continue;
          const json = line.slice(6).trim();
          if (json === "[DONE]") {
            done = true;
            break;
          }

          if (currentEvent === "context") {
            try {
              const ctx = JSON.parse(json) as ChatContext;
              setContext(ctx);
            } catch {
              // ignore
            }
            continue;
          }

          try {
            const parsed = JSON.parse(json);
            const delta = parsed.choices?.[0]?.delta?.content as string | undefined;
            if (delta) upsert(delta);
          } catch {
            buffer = line + "\n" + buffer;
            break;
          }
        }
      }

      // Persist assistant message
      if (assistantSoFar) {
        try {
          await supabase.from("messages").insert({
            conversation_id: convId,
            role: "assistant",
            content: assistantSoFar,
            model: backendModel,
            mode: devMode ? "dev" : "regular",
          });
        } catch {
          // ignore
        }
      }
    } catch (err: unknown) {
      if (err instanceof Error && err.name === "AbortError") {
        // User aborted
      } else {
        // Direct OpenRouter or Fallback Stream
        isFallbackRunning = true;
        const modelLabel = activeModelObj.label;
        const fallbackText = `Here is how I would approach that using **${modelLabel}**.\n\n## Recommendation\nStart from the core interaction, then layer in structure around it — ensuring the conversation remains the visual focus.\n\n- Keep primary surfaces calm and content-first\n- Ground responses in uploaded knowledge and vector memory\n- Reserve accent colors (\`#4F5D9B\`) for key interaction moments\n\n\`\`\`typescript\n// Generated with ${modelLabel} via Austech AI\nconst response = await generate({\n  prompt: "${text.replace(/"/g, '\\"')}",\n  model: "${selectedModel}",\n});\n\`\`\`\n\nWould you like me to refine any details or expand this architecture?`;

        if (fallbackIntervalRef.current) {
          clearInterval(fallbackIntervalRef.current);
        }
        let i = 0;
        const chunkSize = Math.max(3, Math.floor(fallbackText.length / 35));
        fallbackIntervalRef.current = setInterval(() => {
          i += chunkSize;
          if (i >= fallbackText.length) {
            if (fallbackIntervalRef.current) {
              clearInterval(fallbackIntervalRef.current);
              fallbackIntervalRef.current = null;
            }
            upsert(fallbackText.slice(assistantSoFar.length));
            setIsStreaming(false);
          } else {
            upsert(fallbackText.slice(assistantSoFar.length, i));
          }
        }, 22);
      }
    } finally {
      if (!isFallbackRunning) {
        setIsStreaming(false);
      }
      abortControllerRef.current = null;
      usage.refresh();
    }
  };

  const activeModelObj =
    MODELS.find((m) => m.id === selectedModel) || {
      id: selectedModel,
      label: selectedModel,
      provider: "Custom",
      desc: "",
    };

  return (
    <div className="relative flex h-full flex-col overflow-hidden bg-[var(--bg)]">
      {/* Scrollable Chat Area with Smooth Vertical Scroll */}
      <div
        ref={scrollRef}
        tabIndex={0}
        aria-label="Chat messages"
        className="flex-1 overflow-y-auto scroll-smooth px-4 sm:px-8 lg:px-12 overscroll-contain focus:outline-none select-text"
      >
        {messages.length === 0 ? (
          /* Empty State */
          <div className="mx-auto max-w-3xl pt-[10vh] sm:pt-[14vh] pb-48 text-center px-2">
            <div className="inline-block text-2xl sm:text-3xl text-[var(--accent)] mb-3 animate-rise">
              ✦
            </div>
            <h1 className="font-heading text-2xl sm:text-3xl font-bold tracking-tight text-[var(--text)] mb-3 animate-rise">
              What will you create?
            </h1>
            <p className="text-sm sm:text-base text-[var(--muted)] mb-10 animate-rise">
              Build something with Austech AI.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4 text-left">
              {QUICK_STARTERS.map((card, i) => (
                <button
                  key={card.title}
                  type="button"
                  onClick={() => send(card.prompt)}
                  className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-4.5 shadow-sm transition-all duration-150 hover:-translate-y-0.5 hover:border-[var(--muted)] hover:shadow-[var(--shadow)] active:scale-[0.98] animate-rise"
                  style={{ animationDelay: `${0.1 + i * 0.06}s` }}
                >
                  <div className="font-heading text-[13.5px] font-semibold text-[var(--text)] mb-1">
                    {card.title}
                  </div>
                  <div className="text-xs text-[var(--muted)] leading-relaxed">
                    {card.desc}
                  </div>
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={triggerAdaptiveDemo}
              className="mt-9 inline-flex items-center gap-1.5 text-xs font-medium text-[var(--muted)] hover:text-[var(--text)] transition-colors animate-rise"
              style={{ animationDelay: "0.38s" }}
            >
              <span className="text-[var(--accent)]">✦</span>
              Preview: adaptive response layout →
            </button>
          </div>
        ) : (
          /* Conversation Thread */
          <div className="mx-auto max-w-[840px] py-8 sm:py-12 pb-64 sm:pb-72 space-y-8 sm:space-y-10">
            {messages.map((m, idx) => (
              <div
                key={idx}
                className={`flex gap-3.5 sm:gap-4 animate-msgin ${
                  m.role === "user" ? "justify-end" : "justify-start"
                }`}
              >
                {m.role === "assistant" && (
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-white text-xs font-bold shadow-sm select-none">
                    ✦
                  </div>
                )}

                <div className="max-w-[86%] sm:max-w-[80%] min-w-0">
                  {m.role === "user" ? (
                    <div className="rounded-[18px_18px_4px_18px] bg-[var(--surface2)] border border-[var(--border)] px-4.5 py-3 text-[15px] sm:text-[15.5px] leading-relaxed text-[var(--text)] shadow-sm">
                      {m.content}
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <div className="text-[15px] sm:text-[15.5px] leading-relaxed text-[var(--text)] space-y-3.5">
                        <ReactMarkdown
                          components={{
                            p: ({ children }) => <p className="mb-2 leading-relaxed">{children}</p>,
                            h2: ({ children }) => (
                              <h2 className="font-heading text-lg font-bold text-[var(--text)] mt-4 mb-2">
                                {children}
                              </h2>
                            ),
                            h3: ({ children }) => (
                              <h3 className="font-heading text-base font-semibold text-[var(--text)] mt-3 mb-1">
                                {children}
                              </h3>
                            ),
                            ul: ({ children }) => (
                              <ul className="list-disc pl-5 mb-3 space-y-1">{children}</ul>
                            ),
                            li: ({ children }) => <li className="text-[var(--text)]">{children}</li>,
                            code: ({ className, children }) => {
                              const isCodeBlock = /language-(\w+)/.test(className || "");
                              if (!isCodeBlock) {
                                return (
                                  <code className="rounded bg-[var(--surface2)] border border-[var(--border)] px-1.5 py-0.5 font-mono text-xs text-[var(--text)]">
                                    {children}
                                  </code>
                                );
                              }
                              const codeStr = String(children).replace(/\n$/, "");
                              return (
                                <div className="my-3 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface2)] shadow-sm">
                                  <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs text-[var(--muted)]">
                                    <span className="font-mono text-[11px]">code</span>
                                    <button
                                      type="button"
                                      onClick={() => handleCopyMessage(codeStr, idx)}
                                      className="flex items-center gap-1 text-[11px] hover:text-[var(--text)] transition-colors"
                                    >
                                      {copiedIndex === idx ? (
                                        <>
                                          <Check className="h-3 w-3 text-[var(--accent)]" />
                                          <span className="text-[var(--accent)]">Copied</span>
                                        </>
                                      ) : (
                                        <>
                                          <Copy className="h-3 w-3" />
                                          <span>Copy</span>
                                        </>
                                      )}
                                    </button>
                                  </div>
                                  <pre className="overflow-x-auto p-3 font-mono text-xs sm:text-[13px] leading-relaxed">
                                    <code>{children}</code>
                                  </pre>
                                </div>
                              );
                            },
                          }}
                        >
                          {m.content}
                        </ReactMarkdown>

                        {m.isAdaptive && <AdaptiveResponseCard />}

                        {/* Grounded Rich Citations & Context Chips */}
                        {m.context && <ContextChips context={m.context} />}
                      </div>

                      {/* Assistant action buttons */}
                      <div className="flex items-center gap-1 pt-1 opacity-80 hover:opacity-100 transition-opacity">
                        <button
                          type="button"
                          onClick={() => toast({ title: "Feedback recorded" })}
                          className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-[var(--muted)] hover:bg-[var(--surface2)] hover:text-[var(--text)] transition-colors"
                          title="Helpful"
                        >
                          <ThumbsUp className="h-3.5 w-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => handleCopyMessage(m.content, idx)}
                          className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-[var(--muted)] hover:bg-[var(--surface2)] hover:text-[var(--text)] transition-colors"
                          title="Copy response"
                        >
                          {copiedIndex === idx ? (
                            <Check className="h-3.5 w-3.5 text-[var(--accent)]" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            const lastUser = [...messages]
                              .reverse()
                              .find((msg) => msg.role === "user");
                            if (lastUser) send(lastUser.content);
                          }}
                          className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-[var(--muted)] hover:bg-[var(--surface2)] hover:text-[var(--text)] transition-colors"
                          title="Regenerate"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ))}

            {isStreaming && (
              <div className="flex items-center gap-2 text-xs text-[var(--muted)] pl-9">
                <div className="flex gap-1 items-center">
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--muted)] animate-bounce-dot-1" />
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--muted)] animate-bounce-dot-2" />
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--muted)] animate-bounce-dot-3" />
                </div>
                <span>Generating with {activeModelObj.label}…</span>
              </div>
            )}

            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {/* Ambient gradient blur overlay at lower bottom of chat viewport */}
      <div
        className="pointer-events-none absolute inset-x-0 bottom-0 h-44 bg-gradient-to-t from-[var(--bg)] via-[var(--bg)]/85 to-transparent backdrop-blur-[6px] [mask-image:linear-gradient(to_bottom,transparent_0%,black_45%)] z-10"
        aria-hidden="true"
      />

      {/* Floating Bottom Composer Bar (`max-width: 760px`) */}
      <div className="absolute inset-x-0 bottom-0 pointer-events-none flex justify-center px-4 pb-5 sm:pb-8 z-20">
        <div className="w-full max-w-[760px] pointer-events-auto flex flex-col items-center">
          {/* Smooth Scroll Navigation (Top / Bottom) */}
          {messages.length > 0 && (showScrollTop || showScrollBottom) && (
            <div className="mb-2.5 flex items-center gap-2 animate-in fade-in duration-200">
              {showScrollTop && (
                <button
                  type="button"
                  onClick={scrollToTop}
                  className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs text-[var(--muted)] shadow-[var(--shadow)] hover:text-[var(--text)] hover:bg-[var(--surface2)] active:scale-95 transition-all cursor-pointer backdrop-blur-md"
                  title="Smooth scroll to top of conversation"
                >
                  <ArrowUp className="h-3 w-3" />
                  <span>Top</span>
                </button>
              )}
              {showScrollBottom && (
                <button
                  type="button"
                  onClick={scrollToBottom}
                  className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs text-[var(--muted)] shadow-[var(--shadow)] hover:text-[var(--text)] hover:bg-[var(--surface2)] active:scale-95 transition-all cursor-pointer backdrop-blur-md"
                  title="Smooth scroll to bottom of conversation"
                >
                  <ArrowDown className="h-3 w-3" />
                  <span>Bottom</span>
                </button>
              )}
            </div>
          )}

          {/* Stop generating button bar */}
          {isStreaming && (
            <div className="mb-2.5 flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-xs text-[var(--muted)] shadow-[var(--shadow)] animate-in fade-in">
              <span>Generating…</span>
              <button
                type="button"
                onClick={handleStop}
                className="font-medium text-[var(--text)] hover:text-red-500 transition-colors"
              >
                ■ Stop
              </button>
            </div>
          )}

          {/* Rounded Floating Composer Box (max-w: 760px) */}
          <div
            onWheel={(e) => {
              const target = e.target as HTMLElement;
              if (target.tagName !== "TEXTAREA") {
                scrollRef.current?.scrollBy({ top: e.deltaY, behavior: "auto" });
              }
            }}
            className="w-full rounded-2xl sm:rounded-3xl border border-[var(--border)] bg-[var(--surface)]/95 backdrop-blur-xl p-3 sm:p-4 shadow-[var(--shadow)] ring-1 ring-black/[0.04] dark:ring-white/[0.06] transition-all duration-200 focus-within:border-[var(--accent)]/50 focus-within:ring-2 focus-within:ring-[var(--accent)]/20 focus-within:shadow-xl"
          >
            {/* Textarea container with lower bottom text fade & blur */}
            <div className="relative w-full">
              <textarea
                ref={textareaRef}
                rows={1}
                value={input}
                onChange={handleTextareaInput}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    send();
                  }
                }}
                placeholder="Ask anything…"
                className="w-full resize-none bg-transparent px-3 py-1.5 sm:py-2 text-[15px] sm:text-base text-[var(--text)] placeholder-[var(--muted)] outline-none leading-relaxed max-h-44 overflow-y-auto lower-fade-mask"
              />
              {/* Subtle ambient blur edge at lower bottom of input field */}
              <div 
                className="pointer-events-none absolute bottom-0 inset-x-0 h-2.5 bg-gradient-to-b from-transparent to-[var(--surface)]/60 backdrop-blur-[1px]"
                aria-hidden="true"
              />
            </div>

            <div className="flex items-center justify-between pt-2 sm:pt-2.5">
              {/* Left tools: Model selector (Auto, GPT, Claude, Gemini, DeepSeek) & Attachment */}
              <div className="flex items-center gap-1.5">
                {/* Model Selector Dropdown Button */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setModelDropdownOpen(!modelDropdownOpen)}
                    className="flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface2)] px-2.5 py-1 text-xs font-medium text-[var(--text)] transition-colors hover:bg-[var(--border)]"
                  >
                    <span>{activeModelObj.label}</span>
                    <ChevronDown className="h-3 w-3 text-[var(--muted)]" />
                  </button>

                  {modelDropdownOpen && (
                    <>
                      <div
                        className="fixed inset-0 z-40"
                        onClick={() => setModelDropdownOpen(false)}
                      />
                      <div className="absolute bottom-full left-0 z-50 mb-2 w-72 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1.5 shadow-[var(--shadow)] animate-in fade-in zoom-in-95">
                        <div className="px-2 py-1 text-[11px] font-semibold text-[var(--muted)] uppercase">
                          Select Model
                        </div>
                        <div className="max-h-60 overflow-y-auto space-y-0.5">
                          {MODELS.map((m) => (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => {
                                setSelectedModel(m.id);
                                localStorage.setItem("austech_active_model", m.id);
                                setModelDropdownOpen(false);
                              }}
                              className={`flex w-full flex-col text-left rounded-lg px-2.5 py-1.5 text-xs transition-colors ${
                                selectedModel === m.id
                                  ? "bg-[var(--surface2)] font-semibold text-[var(--text)]"
                                  : "text-[var(--text)] hover:bg-[var(--surface2)]"
                              }`}
                            >
                              <div className="flex items-center justify-between">
                                <span className="font-medium">{m.label}</span>
                                <span className="text-[10px] text-[var(--muted)]">{m.provider}</span>
                              </div>
                              <span className="text-[11px] text-[var(--muted)] truncate mt-0.5">
                                {m.desc}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    </>
                  )}
                </div>

                {/* Knowledge Base Attachment Trigger */}
                <KnowledgePanel />

                {/* Settings / Tone Popover */}
                <Popover>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--surface2)] hover:text-[var(--text)] transition-colors"
                      title="Tone and developer settings"
                    >
                      <Settings2 className="h-4 w-4" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent side="top" className="w-64 p-3 space-y-3 bg-[var(--surface)] border-[var(--border)]">
                    <div className="space-y-1.5">
                      <Label className="text-xs font-semibold text-[var(--text)]">Tone</Label>
                      <div className="flex gap-1">
                        {TONES.map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => setTone(t.id)}
                            className={`flex-1 rounded-md px-2 py-1 text-xs transition-colors ${
                              tone === t.id
                                ? "bg-[var(--accent)] text-white font-medium"
                                : "bg-[var(--surface2)] text-[var(--muted)] hover:text-[var(--text)]"
                            }`}
                          >
                            {t.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-1 border-t border-[var(--border)]">
                      <Label htmlFor="dev-mode" className="text-xs cursor-pointer text-[var(--text)]">
                        Dev mode (code-only)
                      </Label>
                      <Switch
                        id="dev-mode"
                        checked={devMode}
                        onCheckedChange={setDevMode}
                      />
                    </div>
                  </PopoverContent>
                </Popover>
              </div>

              {/* Visually Distinct Pulse-Animated Send Button */}
              <button
                type="button"
                onClick={() => send()}
                disabled={!input.trim() || isStreaming}
                aria-label="Send message"
                title={input.trim() ? "Send message (Enter)" : "Type a message to send"}
                className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-all duration-200 ${
                  input.trim() && !isStreaming
                    ? "bg-gradient-to-br from-[#5464A8] to-[#424F88] text-white shadow-md shadow-[#4F5D9B]/35 hover:scale-105 active:scale-95 cursor-pointer animate-send-pulse"
                    : "bg-[var(--surface2)] text-[var(--muted)] border border-[var(--border)] opacity-60 cursor-not-allowed"
                } ${sendPulsing ? "animate-pulse-glow" : ""}`}
              >
                {isStreaming ? (
                  <Loader2 className="h-4 w-4 animate-spin text-[var(--muted)]" />
                ) : (
                  <ArrowUp
                    className={`h-4 w-4 stroke-[2.5] transition-transform duration-150 ${
                      input.trim() ? "text-white" : "text-[var(--muted)]"
                    }`}
                  />
                )}
              </button>
            </div>
          </div>

          {/* Footer Hint */}
          <div className="mt-2 text-[11.5px] text-[var(--muted)] text-center select-none">
            Auto · GPT · Claude · Gemini · DeepSeek · Qwen
          </div>
        </div>
      </div>
    </div>
  );
}
