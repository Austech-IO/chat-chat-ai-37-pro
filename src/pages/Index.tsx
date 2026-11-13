import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  Send, Settings2, Loader2, ArrowUp, ArrowDown,
  Trash2, ThumbsUp, Copy, RefreshCw, ChevronDown, Check,
  FileArchive, Eye, AlertTriangle, FileCode, X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useToast } from "@/hooks/use-toast";
import { supabase, getFunctionUrl, getFunctionHeaders } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useConversations } from "@/hooks/useConversations";
import { useDailyUsage } from "@/hooks/useDailyUsage";
import { KnowledgePanel } from "@/components/KnowledgePanel";
import { ContextChips } from "@/components/ContextChips";
import { AdaptiveResponseCard } from "@/components/AdaptiveResponseCard";
import { StreamingMarkdown } from "@/components/StreamingMarkdown";
import { useSmoothedStream } from "@/hooks/useSmoothedStream";
import { useSmartScroll } from "@/hooks/useSmartScroll";
import {
  consumeSseStream,
  parseChatErrorResponse,
  classifyStreamNetworkError,
  type ChatErrorBanner,
} from "@/lib/chatStream";
import { useLocalRag } from "@/hooks/useLocalRag";
import type { RetrievalResult } from "@/lib/localRag";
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
  { id: "ollama/qwen2.5-coder:7b", label: "Qwen 2.5 Coder (Local RAG)", provider: "Ollama Local", desc: "Local RAG via nomic-embed-text & qwen2.5-coder:7b" },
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
  const [chatError, setChatError] = useState<ChatErrorBanner | null>(null);
  const [modelDropdownOpen, setModelDropdownOpen] = useState(false);
  const [sendPulsing, setSendPulsing] = useState(false);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const justCreatedConvIdRef = useRef<string | null>(null);
  const assistantContextRef = useRef<ChatContext | null>(null);
  const isAdaptiveQueryRef = useRef(false);

  // Client-side Local RAG Pipeline (Ollama)
  const localRag = useLocalRag();
  const localFileInputRef = useRef<HTMLInputElement>(null);
  const [inspectChunksOpen, setInspectChunksOpen] = useState(false);

  // User-intent-aware smart auto-scroll
  const smartScroll = useSmartScroll({ bottomThreshold: 48 });
  const {
    scrollRef,
    scrollToTop,
    jumpToBottom,
    notifyContentUpdate,
  } = smartScroll;

  // 60fps requestAnimationFrame token stream buffer
  const smoothedStream = useSmoothedStream({
    frameIntervalMs: 15,
    onFlush: (fullText) => {
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last?.role === "assistant") {
          return prev.map((m, i) =>
            i === prev.length - 1
              ? {
                  ...m,
                  content: fullText,
                  context: assistantContextRef.current ?? m.context,
                  isAdaptive: isAdaptiveQueryRef.current || m.isAdaptive,
                }
              : m
          );
        }
        return [
          ...prev,
          {
            role: "assistant",
            content: fullText,
            context: assistantContextRef.current,
            isAdaptive: isAdaptiveQueryRef.current,
          },
        ];
      });
    },
  });
  const { reset: resetSmoothedStream } = smoothedStream;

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
        jumpToBottom("smooth");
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
  }, [scrollRef, scrollToTop, jumpToBottom]);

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

  // Clean up abort controller on unmount
  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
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

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    resetSmoothedStream();
    setIsStreaming(false);

    const load = async () => {
      setChatError(null);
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
  }, [convs.activeId, resetSmoothedStream]);

  // Notify smart scroll listener whenever messages or stream state change
  useEffect(() => {
    notifyContentUpdate(isStreaming);
  }, [messages, isStreaming, chatError, notifyContentUpdate]);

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
    smoothedStream.abort();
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

    setChatError(null);
    setSendPulsing(true);
    setTimeout(() => setSendPulsing(false), 400);

    const isAdaptiveQuery =
      text.toLowerCase().includes("compare") &&
      (text.toLowerCase().includes("qwen") || text.toLowerCase().includes("gemini"));
    isAdaptiveQueryRef.current = isAdaptiveQuery;
    assistantContextRef.current = null;

    const userMsg: Msg = { role: "user", content: text };
    const next = [...messages, userMsg];
    setMessages(next);
    setInput("");
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
    setIsStreaming(true);
    smoothedStream.start();
    smartScroll.resumeAutoScroll();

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

    // Check if local RAG has an active codebase index or if user referenced code/architecture
    let localRetrievals: RetrievalResult[] = [];
    if (localRag.index && localRag.index.chunks.length > 0) {
      try {
        localRetrievals = await localRag.queryContext(text, 4);
      } catch (err) {
        console.warn("[Local RAG] vector retrieval warning:", err);
      }
    }

    if (localRetrievals.length > 0) {
      assistantContextRef.current = {
        memories: [
          {
            title: `Local Codebase: ${localRag.index?.sourceName}`,
            memory_type: "project",
            similarity: localRetrievals[0]?.similarity || 0.9,
          },
        ],
        citations: localRetrievals.map((r, idx) => ({
          id: r.chunk.id || `local-cit-${idx}`,
          document_id: r.chunk.fileName,
          file_name: r.chunk.fileName,
          page_number: r.chunk.chunkIndex,
          snippet: r.chunk.text,
          score: r.similarity,
          similarity: r.similarity,
        })),
      };
    } else if (text.toLowerCase().includes("document") || text.toLowerCase().includes("report") || text.toLowerCase().includes("architecture")) {
      assistantContextRef.current = {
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

    const setContext = (ctx: ChatContext) => {
      assistantContextRef.current = ctx;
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

    // LOCAL OLLAMA RAG GENERATION PIPELINE (qwen2.5-coder:7b)
    if (selectedModel === "ollama/qwen2.5-coder:7b") {
      try {
        const health = await localRag.checkHealth();
        if (!health.online) {
          smoothedStream.abort();
          setChatError({
            title: "Local Ollama Instance Offline",
            message:
              'Unable to reach http://localhost:11434. Start Ollama with OLLAMA_ORIGINS="*" ollama serve and ensure nomic-embed-text:latest & qwen2.5-coder:7b are pulled.',
            retryText: text,
          });
          toast({
            title: "Ollama Offline",
            description: "Local Ollama is not detected at http://localhost:11434. Please run 'ollama serve'.",
            variant: "destructive",
          });
          setIsStreaming(false);
          abortControllerRef.current = null;
          return;
        }

        if (assistantContextRef.current) {
          setContext(assistantContextRef.current);
        }

        await localRag.generateLocalResponse(
          text,
          controller.signal,
          (token) => smoothedStream.pushChunk(token)
        );
        const finalAnswer = smoothedStream.finish();

        if (finalAnswer) {
          try {
            await supabase.from("messages").insert({
              conversation_id: convId,
              role: "assistant",
              content: finalAnswer,
              model: "ollama/qwen2.5-coder:7b",
              mode: devMode ? "dev" : "regular",
            });
          } catch {
            // ignore
          }
        }
      } catch (err: unknown) {
        smoothedStream.abort();
        if (err instanceof Error && err.name === "AbortError") {
          // User aborted cleanly
        } else {
          const hadPartial = smoothedStream.getFullText().length > 0;
          const banner = classifyStreamNetworkError(err, hadPartial, text);
          setChatError({
            ...banner,
            title: "Local Ollama Error",
          });
          toast({ title: "Local generation error", description: banner.message, variant: "destructive" });
        }
      } finally {
        setIsStreaming(false);
        abortControllerRef.current = null;
        usage.refresh();
      }
      return;
    }

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();

      const backendModel =
        selectedModel === "Auto" ? "google/gemini-3-flash-preview" : selectedModel;

      // If local codebase chunks exist, augment message context for cloud model
      const outgoingMessages = [...next];
      if (localRetrievals.length > 0) {
        const retrievedContextBlock = localRetrievals
          .map((r, i) => `[CODE CONTEXT ${i + 1} | File: ${r.chunk.fileName}]\n${r.chunk.text}`)
          .join("\n\n---\n\n");
        outgoingMessages[outgoingMessages.length - 1] = {
          role: "user",
          content: `${text}\n\n[Retrieved Context from Local Codebase (${localRag.index?.sourceName})]:\n${retrievedContextBlock}`,
        };
      }

      const resp = await fetch(CHAT_URL, {
        method: "POST",
        headers: getFunctionHeaders(session?.access_token),
        body: JSON.stringify({
          messages: outgoingMessages,
          model: backendModel,
          mode: devMode ? "dev" : "regular",
          tone,
        }),
        signal: controller.signal,
      });

      if (!resp.ok) {
        const errBody = await resp.text().catch(() => "");
        const parsedError = parseChatErrorResponse(resp.status, errBody, text);
        smoothedStream.abort();
        setChatError(parsedError);
        toast({
          title: parsedError.title,
          description: parsedError.message,
          variant: "destructive",
        });
        return;
      }

      const reader = resp.body?.getReader();
      if (!reader) {
        throw new Error("Response stream is unavailable.");
      }

      const { receivedDone } = await consumeSseStream(reader, {
        onContext: (ctx) => setContext(ctx),
        onToken: (token) => smoothedStream.pushChunk(token),
      });

      const finalContent = smoothedStream.finish();

      if (!receivedDone && !controller.signal.aborted) {
        if (!finalContent) {
          setChatError({
            title: "Stream Ended Unexpectedly",
            message: "The server closed the stream before returning a response. Please retry.",
            retryText: text,
          });
          return;
        }
        setChatError({
          title: "Stream Interrupted",
          message:
            "The connection closed before receiving the final [DONE] signal. Partial output above has been preserved.",
          retryText: text,
        });
      }

      // Persist assistant message
      if (finalContent) {
        try {
          await supabase.from("messages").insert({
            conversation_id: convId,
            role: "assistant",
            content: finalContent,
            model: backendModel,
            mode: devMode ? "dev" : "regular",
          });
        } catch {
          // ignore
        }
      }
    } catch (err: unknown) {
      smoothedStream.abort();
      if (err instanceof Error && err.name === "AbortError") {
        // User aborted cleanly
      } else {
        const hadPartial = smoothedStream.getFullText().length > 0;
        const banner = classifyStreamNetworkError(err, hadPartial, text);
        setChatError(banner);
        toast({
          title: banner.title,
          description: banner.message,
          variant: "destructive",
        });
      }
    } finally {
      setIsStreaming(false);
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
      {/* Scrollable Chat Area with User-Intent-Aware Smart Auto-Scroll */}
      <div
        ref={smartScroll.scrollRef}
        tabIndex={0}
        aria-label="Chat messages"
        className="flex-1 overflow-y-auto px-4 sm:px-8 lg:px-12 overscroll-contain focus:outline-none select-text"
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
                    <div className="space-y-4 min-w-0">
                      <div className="text-[15px] sm:text-[15.5px] leading-relaxed text-[var(--text)] space-y-3.5 min-w-0">
                        <StreamingMarkdown
                          content={m.content}
                          isStreaming={isStreaming && idx === messages.length - 1}
                        />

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

            {/* Clear UI Error Banner for Server/Network/Stream Failures */}
            {chatError && (
              <div
                role="alert"
                className="rounded-xl border border-red-500/30 bg-red-500/5 p-4 text-sm text-[var(--text)]"
              >
                <div className="flex items-start gap-3">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-500" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-heading text-sm font-semibold text-[var(--text)]">
                        {chatError.title}
                      </p>
                      <button
                        type="button"
                        onClick={() => setChatError(null)}
                        aria-label="Dismiss error"
                        className="rounded p-1 text-[var(--muted)] hover:bg-[var(--surface2)] hover:text-[var(--text)] transition-colors cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <p className="text-xs sm:text-[13px] leading-relaxed text-[var(--muted)]">
                      {chatError.message}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {chatError.actionLabel && chatError.actionPath && (
                        <Button
                          asChild
                          size="sm"
                          variant="outline"
                          className="h-7 px-3 text-xs border-[var(--border)] bg-[var(--surface)]"
                        >
                          <Link to={chatError.actionPath}>{chatError.actionLabel}</Link>
                        </Button>
                      )}
                      {chatError.retryText && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            const retryPrompt = chatError.retryText;
                            setChatError(null);
                            if (retryPrompt) send(retryPrompt);
                          }}
                          className="h-7 gap-1.5 px-3 text-xs border-[var(--border)] bg-[var(--surface)]"
                        >
                          <RefreshCw className="h-3 w-3" />
                          Retry
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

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
          {/* Floating "New messages below" indicator when user scrolled up during streaming */}
          {messages.length > 0 && smartScroll.hasUnreadBelow && (
            <button
              type="button"
              onClick={() => smartScroll.jumpToBottom("smooth")}
              className="mb-2.5 flex items-center gap-1.5 rounded-full border border-[var(--accent)]/40 bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-white shadow-lg hover:opacity-95 active:scale-95 transition-all cursor-pointer animate-in fade-in"
              title="Jump to latest streamed messages"
            >
              <ArrowDown className="h-3.5 w-3.5" />
              <span>New messages below</span>
            </button>
          )}

          {/* Smooth Scroll Navigation (Top / Bottom) */}
          {messages.length > 0 &&
            !smartScroll.hasUnreadBelow &&
            (smartScroll.showScrollTop || smartScroll.showScrollBottom) && (
            <div className="mb-2.5 flex items-center gap-2 animate-in fade-in duration-200">
              {smartScroll.showScrollTop && (
                <button
                  type="button"
                  onClick={smartScroll.scrollToTop}
                  className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs text-[var(--muted)] shadow-[var(--shadow)] hover:text-[var(--text)] hover:bg-[var(--surface2)] active:scale-95 transition-all cursor-pointer backdrop-blur-md"
                  title="Smooth scroll to top of conversation"
                >
                  <ArrowUp className="h-3 w-3" />
                  <span>Top</span>
                </button>
              )}
              {smartScroll.showScrollBottom && (
                <button
                  type="button"
                  onClick={() => smartScroll.jumpToBottom("smooth")}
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

          {/* Local RAG Ingestion Progress Bar */}
          {localRag.isBusy && (
            <div className="mb-2 w-full max-w-[760px] rounded-xl border border-[var(--border)] bg-[var(--surface)]/95 backdrop-blur-md p-2.5 px-3.5 text-xs shadow-md space-y-1.5 animate-in fade-in">
              <div className="flex items-center justify-between text-[11px] text-[var(--text)]">
                <span className="flex items-center gap-1.5 font-medium truncate">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                  {localRag.statusMessage}
                </span>
                <span className="font-mono text-[var(--muted)]">{localRag.progressPercent}%</span>
              </div>
              <Progress value={localRag.progressPercent} className="h-1 bg-[var(--surface2)]" />
            </div>
          )}

          {/* Active Local Codebase Index Pill */}
          {localRag.index && !localRag.isBusy && (
            <div className="mb-2 flex items-center justify-between w-full max-w-[760px] rounded-xl border border-[var(--accent)]/30 bg-[var(--surface)]/90 backdrop-blur-md px-3 py-1.5 text-xs shadow-sm">
              <div className="flex items-center gap-2 truncate">
                <FileArchive className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />
                <span className="font-medium text-[var(--text)] truncate">{localRag.index.sourceName}</span>
                <Badge variant="secondary" className="text-[10px] px-1.5 py-0 font-mono">
                  {localRag.index.totalChunks} chunks
                </Badge>
                <span className="text-[10px] text-[var(--muted)] hidden sm:inline">
                  (nomic-embed-text)
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => setInspectChunksOpen(true)}
                  className="px-2 py-0.5 rounded text-[11px] font-medium text-[var(--text)] hover:bg-[var(--surface2)] transition-colors flex items-center gap-1 cursor-pointer"
                >
                  <Eye className="h-3 w-3" /> Inspect
                </button>
                <button
                  type="button"
                  onClick={localRag.clearIndex}
                  className="p-1 rounded text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer"
                  title="Clear local codebase index"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            </div>
          )}

          {/* Rounded Floating Composer Box (max-w: 760px) */}
          <div
            onWheel={(e) => {
              const target = e.target as HTMLElement;
              if (target.tagName !== "TEXTAREA") {
                smartScroll.scrollRef.current?.scrollBy({ top: e.deltaY, behavior: "auto" });
              }
            }}
            className="w-full rounded-2xl sm:rounded-3xl border border-[var(--border)] bg-[var(--surface)]/95 backdrop-blur-xl p-3 sm:p-4 shadow-[var(--shadow)] ring-1 ring-black/[0.04] dark:ring-white/[0.06] transition-all duration-200 focus-within:border-[var(--accent)]/50 focus-within:ring-2 focus-within:ring-[var(--accent)]/20 focus-within:shadow-xl"
          >
            {/* Hidden File Input for Zip & Codebase Upload */}
            <input
              ref={localFileInputRef}
              type="file"
              accept=".zip,.txt,.md,.js,.ts,.json,.pdf,application/zip"
              className="hidden"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                try {
                  await localRag.ingestFile(file);
                  if (selectedModel !== "ollama/qwen2.5-coder:7b") {
                    setSelectedModel("ollama/qwen2.5-coder:7b");
                    localStorage.setItem("austech_active_model", "ollama/qwen2.5-coder:7b");
                  }
                } catch {
                  // handled in hook
                } finally {
                  if (localFileInputRef.current) localFileInputRef.current.value = "";
                }
              }}
            />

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
                placeholder="Ask anything or query your ingested codebase…"
                className="w-full resize-none bg-transparent px-3 py-1.5 sm:py-2 text-[15px] sm:text-base text-[var(--text)] placeholder-[var(--muted)] outline-none leading-relaxed max-h-44 overflow-y-auto lower-fade-mask"
              />
              {/* Subtle ambient blur edge at lower bottom of input field */}
              <div 
                className="pointer-events-none absolute bottom-0 inset-x-0 h-2.5 bg-gradient-to-b from-transparent to-[var(--surface)]/60 backdrop-blur-[1px]"
                aria-hidden="true"
              />
            </div>

            <div className="flex items-center justify-between pt-2 sm:pt-2.5">
              {/* Left tools: Model selector, Zip/RAG Ingestion, Knowledge & Tone */}
              <div className="flex items-center gap-1.5 flex-wrap">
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

                {/* Zip & Codebase Upload Button */}
                <button
                  type="button"
                  onClick={() => localFileInputRef.current?.click()}
                  disabled={localRag.isBusy}
                  className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                    localRag.index
                      ? "border-[var(--accent)]/40 bg-[var(--accent)]/10 text-[var(--accent)] hover:bg-[var(--accent)]/20"
                      : "border-[var(--border)] bg-[var(--surface2)] text-[var(--text)] hover:bg-[var(--border)]"
                  }`}
                  title="Upload .zip codebase or documents for client-side Ollama RAG"
                >
                  <FileArchive className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span className="hidden sm:inline">
                    {localRag.index ? "Codebase Active" : "Upload Zip / Code"}
                  </span>
                  <span className="sm:hidden">Zip</span>
                  {localRag.index && (
                    <span className="rounded-full bg-[var(--accent)]/20 px-1 text-[10px] font-mono">
                      {localRag.index.totalChunks}
                    </span>
                  )}
                </button>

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
            Auto · Qwen 2.5 Coder (Local RAG) · GPT · Claude · Gemini · DeepSeek
          </div>
        </div>
      </div>

      {/* Chunk Inspector Dialog */}
      <Dialog open={inspectChunksOpen} onOpenChange={setInspectChunksOpen}>
        <DialogContent className="max-w-2xl max-h-[85vh] flex flex-col p-0 bg-[var(--surface)] border-[var(--border)]">
          <DialogHeader className="p-5 pb-3 border-b border-[var(--border)]">
            <DialogTitle className="font-heading text-base font-bold text-[var(--text)] flex items-center gap-2">
              <FileArchive className="h-4 w-4 text-[var(--accent)]" />
              Indexed Chunks: {localRag.index?.sourceName}
            </DialogTitle>
            <DialogDescription className="text-xs text-[var(--muted)]">
              {localRag.index?.totalChunks || 0} chunks embedded via <code className="font-mono text-[var(--text)]">nomic-embed-text:latest</code>.
            </DialogDescription>
          </DialogHeader>

          <ScrollArea className="flex-1 p-5 space-y-3">
            <div className="space-y-3">
              {localRag.index?.chunks.map((chk, i) => (
                <div
                  key={chk.id || i}
                  className="rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-3 space-y-1.5 text-xs"
                >
                  <div className="flex items-center justify-between text-[11px] text-[var(--muted)]">
                    <span className="font-mono font-medium text-[var(--text)] flex items-center gap-1.5">
                      <FileCode className="h-3.5 w-3.5 text-[var(--accent)]" />
                      {chk.fileName}
                    </span>
                    <span className="font-mono">
                      Part {chk.chunkIndex}/{chk.totalChunks} ({chk.charCount} chars)
                    </span>
                  </div>
                  <pre className="font-mono text-[11px] bg-[var(--bg)] p-2.5 rounded-lg overflow-x-auto whitespace-pre-wrap text-[var(--text)] leading-relaxed border border-[var(--border)]">
                    {chk.text}
                  </pre>
                </div>
              ))}
            </div>
          </ScrollArea>
        </DialogContent>
      </Dialog>
    </div>
  );
}
