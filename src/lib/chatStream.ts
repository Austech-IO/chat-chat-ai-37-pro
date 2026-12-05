import type { ChatContext } from "@/features/memory/types";
import type { MediaAttachment, MediaStatusEvent } from "@/types/media";

export interface ChatErrorBanner {
  title: string;
  message: string;
  code?: number;
  actionLabel?: string;
  actionPath?: string;
  retryText?: string;
}

/**
 * Parses non-OK HTTP responses from the chat backend into structured,
 * actionable UI error banners instead of silent mock text.
 */
export function parseChatErrorResponse(
  status: number,
  rawBody: string,
  retryText?: string
): ChatErrorBanner {
  let serverMessage = "";
  let limitReached = false;

  try {
    const parsed = JSON.parse(rawBody) as {
      error?: string | { message?: string; title?: string; code?: string };
      message?: string;
      limit_reached?: boolean;
    };
    if (typeof parsed.error === "string") {
      serverMessage = parsed.error;
    } else if (parsed.error && typeof parsed.error === "object" && parsed.error.message) {
      serverMessage = parsed.error.message;
    } else {
      serverMessage = parsed.message || "";
    }
    limitReached = Boolean(parsed.limit_reached);
  } catch {
    serverMessage = rawBody.trim();
  }

  if (status === 401) {
    return {
      title: "Authentication Required",
      message:
        serverMessage ||
        "Your session is missing or has expired. Please sign in to continue.",
      code: status,
      actionLabel: "Sign in",
      actionPath: "/auth",
    };
  }

  if (status === 403) {
    return {
      title: "Access Denied",
      message: serverMessage || "Your account does not have permission for this action.",
      code: status,
    };
  }

  if (status === 429 || limitReached) {
    return {
      title: "Rate Limit Reached",
      message:
        serverMessage ||
        "You have reached your request limit. Please wait a moment before trying again.",
      code: status,
      retryText,
    };
  }

  if (
    status === 400 &&
    /api key|dashscope|openrouter|openai|gemini|anthropic|settings|not configured/i.test(
      serverMessage
    )
  ) {
    return {
      title: "API Key Required",
      message: serverMessage,
      code: status,
      actionLabel: "Open Settings",
      actionPath: "/dashboard/settings",
    };
  }

  if (status >= 500) {
    return {
      title: "AI Service Unavailable",
      message:
        serverMessage ||
        `The upstream AI gateway returned an error (${status}). Please try again.`,
      code: status,
      retryText,
    };
  }

  return {
    title: `Request Failed (${status})`,
    message: serverMessage || `Unexpected server response (${status}).`,
    code: status,
    retryText,
  };
}

/**
 * Classifies network drops, aborted connections, or abrupt stream terminations
 * into user-friendly error banners.
 */
export function classifyStreamNetworkError(
  err: unknown,
  hadPartialContent: boolean,
  retryText?: string
): ChatErrorBanner {
  const rawMessage = err instanceof Error ? err.message : String(err || "");

  if (
    /failed to fetch|networkerror|network request failed|load failed/i.test(
      rawMessage
    )
  ) {
    return {
      title: "Network Connection Lost",
      message: hadPartialContent
        ? "Connection dropped mid-stream. Partial output above has been preserved."
        : "Unable to reach the AI service. Check your internet connection and retry.",
      retryText,
    };
  }

  return {
    title: hadPartialContent
      ? "Stream Interrupted"
      : "Unable to Complete Request",
    message:
      rawMessage ||
      "An unexpected error interrupted the response stream. Please retry.",
    retryText,
  };
}

export interface ConsumeSseHandlers {
  onContext?: (ctx: ChatContext) => void;
  onMedia?: (media: MediaAttachment[]) => void;
  onMediaStatus?: (status: MediaStatusEvent) => void;
  onReasoning?: (delta: string) => void;
  onToken: (token: string) => void;
  onDone?: () => void;
}

function sanitizeIncomingMediaArray(raw: unknown): MediaAttachment[] {
  const arr = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && "media" in raw && Array.isArray((raw as { media: unknown }).media)
    ? (raw as { media: unknown[] }).media
    : [];

  return arr.filter((item): item is MediaAttachment => {
    if (!item || typeof item !== "object") return false;
    const candidate = item as Record<string, unknown>;
    return (
      (candidate.type === "image" || candidate.type === "video") &&
      typeof candidate.url === "string" &&
      candidate.url.trim().length > 0 &&
      typeof candidate.title === "string" &&
      (candidate.source === "mcp" || candidate.source === "generated" || candidate.source === "web")
    );
  });
}

/**
 * Reads an SSE ReadableStream cleanly across arbitrary TCP chunk boundaries,
 * emitting context events, reasoning deltas, token deltas, media attachments, and explicit [DONE] completion.
 */
export async function consumeSseStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  handlers: ConsumeSseHandlers
): Promise<{ receivedDone: boolean }> {
  const decoder = new TextDecoder();
  let buffer = "";
  let receivedDone = false;
  let currentEvent = "message";

  const processLine = (rawLine: string) => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;

    if (!line) {
      currentEvent = "message";
      return;
    }
    if (line.startsWith(":")) return;
    if (line.startsWith("event: ")) {
      currentEvent = line.slice(7).trim();
      return;
    }
    if (!line.startsWith("data: ")) return;

    const json = line.slice(6).trim();
    if (!json) return;

    if (json === "[DONE]") {
      receivedDone = true;
      return;
    }

    if (currentEvent === "context") {
      try {
        const ctx = JSON.parse(json) as ChatContext;
        handlers.onContext?.(ctx);
      } catch {
        // Ignore malformed context metadata
      }
      return;
    }

    if (currentEvent === "reasoning") {
      try {
        const parsed = JSON.parse(json) as { delta?: string };
        if (parsed.delta) {
          handlers.onReasoning?.(parsed.delta);
        }
      } catch {
        // Ignore malformed reasoning metadata
      }
      return;
    }

    if (currentEvent === "media") {
      try {
        const parsedMedia = sanitizeIncomingMediaArray(JSON.parse(json));
        handlers.onMedia?.(parsedMedia);
      } catch {
        // Ignore malformed media payload
      }
      return;
    }

    if (currentEvent === "sources") {
      try {
        const parsed = JSON.parse(json) as {
          provider?: string;
          query?: string;
          sources?: Array<{
            index?: number;
            title?: string;
            url?: string;
            snippet?: string;
            markdown?: string | null;
          }>;
        };
        const list = Array.isArray(parsed.sources) ? parsed.sources : [];
        if (list.length > 0) {
          const validSources = list.filter(
            (s) => typeof s.url === "string" && s.url.trim().length > 0
          );
          handlers.onContext?.({
            memories: [],
            citations: validSources.map((s, idx) => ({
              id: `web-cit-${s.index ?? idx + 1}`,
              document_id: String(s.url),
              file_name: String(s.title || s.url),
              page_number: s.index ?? idx + 1,
              snippet: String(s.markdown || s.snippet || s.url).slice(0, 800),
              score: 0.95,
              similarity: 0.95,
              url: String(s.url),
              source_type: "web",
            })),
            webSearch: {
              status: validSources.length > 0 ? "success" : "failed",
              query: parsed.query || "",
              ...(parsed.provider ? { provider: parsed.provider } : {}),
              resultCount: validSources.length,
              ...(validSources.length === 0 ? { error: "No live sources returned." } : {}),
            },
          });
        }
      } catch {
        // Ignore malformed sources metadata
      }
      return;
    }

    if (currentEvent === "media_status") {
      try {
        const parsedStatus = JSON.parse(json) as MediaStatusEvent;
        if (parsedStatus && typeof parsedStatus.phase === "string" && typeof parsedStatus.message === "string") {
          handlers.onMediaStatus?.(parsedStatus);
        }
      } catch {
        // Ignore malformed media status payload
      }
      return;
    }

    try {
      const parsed = JSON.parse(json) as {
        choices?: Array<{
          delta?: { content?: string; reasoning_content?: string };
          finish_reason?: string | null;
        }>;
        media?: unknown[];
        error?: { message?: string };
      };

      if (parsed.error?.message) {
        throw new Error(parsed.error.message);
      }

      if (Array.isArray(parsed.media)) {
        const parsedMedia = sanitizeIncomingMediaArray(parsed.media);
        if (parsedMedia.length > 0) {
          handlers.onMedia?.(parsedMedia);
        }
      }

      const rDelta = parsed.choices?.[0]?.delta?.reasoning_content;
      if (rDelta) {
        handlers.onReasoning?.(rDelta);
      }

      const delta = parsed.choices?.[0]?.delta?.content;
      if (delta) {
        handlers.onToken(delta);
      }

      if (parsed.choices?.[0]?.finish_reason) {
        receivedDone = true;
      }
    } catch (e) {
      // Surface explicit JSON error events; skip incomplete trailing fragments
      if (e instanceof Error && !/JSON|Unexpected/i.test(e.message)) {
        throw e;
      }
    }
  };

  while (!receivedDone) {
    const { value, done } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });

    let nl: number;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      processLine(line);
      if (receivedDone) break;
    }
  }

  // Flush remaining decoded text if stream closed cleanly without trailing newline
  buffer += decoder.decode();
  if (buffer.trim()) {
    for (const trailingLine of buffer.split("\n")) {
      if (trailingLine.trim()) {
        processLine(trailingLine);
      }
    }
  }

  handlers.onDone?.();
  return { receivedDone };
}
