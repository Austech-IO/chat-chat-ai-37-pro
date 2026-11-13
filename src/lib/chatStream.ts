import type { ChatContext } from "@/features/memory/types";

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
      error?: string;
      message?: string;
      limit_reached?: boolean;
    };
    serverMessage = parsed.error || parsed.message || "";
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
  onToken: (token: string) => void;
  onDone?: () => void;
}

/**
 * Reads an SSE ReadableStream cleanly across arbitrary TCP chunk boundaries,
 * emitting context events, token deltas, and explicit [DONE] completion.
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

    try {
      const parsed = JSON.parse(json) as {
        choices?: Array<{
          delta?: { content?: string };
          finish_reason?: string | null;
        }>;
        error?: { message?: string };
      };

      if (parsed.error?.message) {
        throw new Error(parsed.error.message);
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
