import crypto from "node:crypto";
import { FunctionDeclaration, Type } from "@google/genai";
import type { CitationSource } from "../src/features/memory/types";

export const DEFAULT_WEB_SEARCH_WORKER_URL =
  "https://black-heart-69eb.austechiollm.workers.dev";
export const WEB_SEARCH_TIMEOUT_MS = 5000;
export const WEB_READ_TIMEOUT_MS = 8000;
export const WORKER_HEALTH_TIMEOUT_MS = 1800;
export const WORKER_HEALTH_CACHE_TTL_MS = 15000;
export const DEFAULT_WEB_SEARCH_LIMIT = 5;
export const DEFAULT_WEB_READ_TOP_K = 3;
export const DEFAULT_WEB_MAX_CHARS_PER_PAGE = 6000;

const DIRECT_FALLBACK_USER_AGENTS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7_2) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
  "Mozilla/5.0 (X11; Linux x86_64; rv:135.0) Gecko/20100101 Firefox/135.0",
];

export class WebSearchClientError extends Error {
  status: number;
  code: string;
  title: string;

  constructor(
    message: string,
    opts: { status?: number; code?: string; title?: string } = {}
  ) {
    super(message);
    this.name = "WebSearchClientError";
    this.status = opts.status ?? 502;
    this.code = opts.code ?? "WEB_SEARCH_ERROR";
    this.title = opts.title ?? "Web Search Error";
  }
}

export interface WebSearchConfig {
  workerUrl: string;
  apiKey: string;
  configured: boolean;
}

export function getWebSearchConfig(
  env: NodeJS.ProcessEnv = process.env
): WebSearchConfig {
  const rawUrl = (env.WEB_SEARCH_WORKER_URL || DEFAULT_WEB_SEARCH_WORKER_URL).trim();
  const normalizedScheme =
    rawUrl && !/^https?:\/\//i.test(rawUrl) ? `https://${rawUrl}` : rawUrl;
  const workerUrl = normalizedScheme.replace(/\/+$/, "");
  const apiKey = (env.WEB_SEARCH_WORKER_API_KEY || "").trim();
  return {
    workerUrl,
    apiKey,
    configured: Boolean(workerUrl && apiKey),
  };
}

export function isWebSearchConfigured(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return getWebSearchConfig(env).configured;
}

export interface WebSearchHealthStatus {
  workerUrl: string;
  apiKeyPresent: boolean;
  workerPingSucceeded: boolean;
  httpStatus: number | null;
  directFallbackAvailable: boolean;
  activeMode: "cloudflare-worker" | "direct-duckduckgo-jina-fallback";
  error: string | null;
  checkedAt: string;
}

const workerHealthCache = new Map<
  string,
  { timestamp: number; status: WebSearchHealthStatus }
>();

export function clearWebSearchHealthCache(): void {
  workerHealthCache.clear();
}

export async function checkWebSearchWorkerHealth(
  opts: {
    env?: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch;
    forcePing?: boolean;
    timeoutMs?: number;
  } = {}
): Promise<WebSearchHealthStatus> {
  const env = opts.env ?? process.env;
  const cfg = getWebSearchConfig(env);
  const apiKeyPresent = cfg.apiKey.length > 0;
  const keyHash = apiKeyPresent
    ? crypto.createHash("sha256").update(cfg.apiKey).digest("hex").slice(0, 12)
    : "none";
  const cacheKey = `${cfg.workerUrl}|${keyHash}`;

  if (!opts.forcePing && !opts.fetchImpl) {
    const cached = workerHealthCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < WORKER_HEALTH_CACHE_TTL_MS) {
      return cached.status;
    }
  }

  // Skip external network ping during automated unit tests unless explicitly requested/mocked
  if (
    !opts.forcePing &&
    !opts.fetchImpl &&
    (env.VITEST === "true" || env.NODE_ENV === "test")
  ) {
    return {
      workerUrl: cfg.workerUrl,
      apiKeyPresent,
      workerPingSucceeded: false,
      httpStatus: null,
      directFallbackAvailable: true,
      activeMode: apiKeyPresent
        ? "cloudflare-worker"
        : "direct-duckduckgo-jina-fallback",
      error: apiKeyPresent
        ? "Worker health ping skipped in test runtime."
        : "WEB_SEARCH_WORKER_API_KEY is missing; direct DuckDuckGo + Jina Reader fallback active.",
      checkedAt: new Date().toISOString(),
    };
  }

  const fetchFn = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? WORKER_HEALTH_TIMEOUT_MS;
  const timer = buildTimedSignal(timeoutMs);

  let httpStatus: number | null = null;
  let workerPingSucceeded = false;
  let errorMsg: string | null = null;

  try {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (apiKeyPresent) {
      headers.Authorization = `Bearer ${cfg.apiKey}`;
    }

    const resp = await fetchFn(`${cfg.workerUrl}/health`, {
      method: "GET",
      headers,
      signal: timer.signal,
    });
    httpStatus = resp.status;
    if (resp.ok) {
      workerPingSucceeded = true;
    } else if (resp.status === 401 || resp.status === 403) {
      errorMsg = apiKeyPresent
        ? `Worker rejected WEB_SEARCH_WORKER_API_KEY with HTTP ${resp.status}; direct DuckDuckGo + Jina fallback will be used.`
        : `WEB_SEARCH_WORKER_API_KEY is missing (worker returned HTTP ${resp.status}); direct DuckDuckGo + Jina fallback active.`;
    } else {
      errorMsg = `Worker health ping returned HTTP ${resp.status}; direct DuckDuckGo + Jina fallback available.`;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    errorMsg = `Failed to reach ${cfg.workerUrl}/health: ${msg}`;
  } finally {
    timer.cleanup();
  }

  const status: WebSearchHealthStatus = {
    workerUrl: cfg.workerUrl,
    apiKeyPresent,
    workerPingSucceeded,
    httpStatus,
    directFallbackAvailable: true,
    activeMode:
      apiKeyPresent && workerPingSucceeded
        ? "cloudflare-worker"
        : "direct-duckduckgo-jina-fallback",
    error: errorMsg,
    checkedAt: new Date().toISOString(),
  };

  if (!opts.fetchImpl) {
    workerHealthCache.set(cacheKey, { timestamp: Date.now(), status });
  }

  return status;
}

export interface WebSearchSource {
  index: number;
  title: string;
  url: string;
  snippet: string;
  markdown: string | null;
  method: string | null;
  error: string | null;
}

export interface WebSearchResult {
  query: string;
  provider: string;
  date: string;
  contextBlock: string;
  sources: WebSearchSource[];
}

export interface PerformWebSearchOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  maxCharsPerPage?: number;
  env?: NodeJS.ProcessEnv;
}

function buildTimedSignal(
  timeoutMs: number,
  parentSignal?: AbortSignal
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  const onParentAbort = () => {
    controller.abort(parentSignal?.reason ?? new Error("Aborted"));
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort();
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener("abort", onParentAbort);
    },
  };
}

function extractWorkerError(rawText: string, status: number): string {
  try {
    const parsed = JSON.parse(rawText) as { error?: string; message?: string };
    if (typeof parsed.error === "string" && parsed.error.trim()) {
      return parsed.error.trim();
    }
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      return parsed.message.trim();
    }
  } catch {
    // fallback to generic message
  }
  return `Web search worker returned HTTP ${status}.`;
}

function isPrivateOrBlockedHost(hostname: string): boolean {
  const host = String(hostname || "")
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal" ||
    host === "::1" ||
    host === "::"
  ) {
    return true;
  }

  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const [, a, b, c, d] = ipv4Match.map(Number);
    if ([a, b, c, d].some((n) => n < 0 || n > 255)) return true;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  if (host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:")) {
    return true;
  }
  return false;
}

export function isSafePublicHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    if (parsed.username || parsed.password) {
      return false;
    }
    return !isPrivateOrBlockedHost(parsed.hostname);
  } catch {
    return false;
  }
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function stripHtmlTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function decodeDuckDuckGoHref(rawHref: string): string {
  const cleaned = decodeHtmlEntities(rawHref).trim();
  if (!cleaned) return "";
  try {
    const absolute = cleaned.startsWith("//")
      ? `https:${cleaned}`
      : cleaned.startsWith("/")
      ? `https://duckduckgo.com${cleaned}`
      : cleaned;
    const parsed = new URL(absolute);
    if (parsed.hostname.endsWith("duckduckgo.com") && parsed.pathname.startsWith("/l/")) {
      const uddg = parsed.searchParams.get("uddg");
      if (uddg) return uddg;
    }
    return parsed.toString();
  } catch {
    return "";
  }
}

export function parseDuckDuckGoHtmlResults(
  html: string,
  limit: number
): Array<{ title: string; url: string; snippet: string }> {
  const results: Array<{ title: string; url: string; snippet: string }> = [];
  const seen = new Set<string>();

  // Match DuckDuckGo HTML (result__a) and Lite (result-link) anchors
  const anchorRegex =
    /<a\b[^>]*class="[^"]*(?:result__a|result-link)[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRegex =
    /<(?:a|div|span|td)\b[^>]*class="[^"]*(?:result__snippet|result-snippet)[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span|td)>/gi;

  const anchors: Array<{ url: string; title: string; index: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = anchorRegex.exec(html)) !== null) {
    const resolvedUrl = decodeDuckDuckGoHref(m[1]);
    const title = stripHtmlTags(m[2]);
    if (!resolvedUrl || !isSafePublicHttpUrl(resolvedUrl) || seen.has(resolvedUrl)) {
      continue;
    }
    seen.add(resolvedUrl);
    anchors.push({
      url: resolvedUrl,
      title: title || resolvedUrl,
      index: m.index,
    });
  }

  const snippets: Array<{ text: string; index: number }> = [];
  while ((m = snippetRegex.exec(html)) !== null) {
    snippets.push({ text: stripHtmlTags(m[1]), index: m.index });
  }

  for (let i = 0; i < anchors.length && results.length < limit; i++) {
    const anchor = anchors[i];
    const nextAnchorIdx = i + 1 < anchors.length ? anchors[i + 1].index : Number.MAX_SAFE_INTEGER;
    const matchingSnippet = snippets.find(
      (s) => s.index > anchor.index && s.index < nextAnchorIdx
    );
    results.push({
      title: anchor.title,
      url: anchor.url,
      snippet: matchingSnippet?.text || "",
    });
  }

  return results;
}

async function searchDuckDuckGoDirect(
  query: string,
  limit: number,
  fetchFn: typeof fetch,
  parentSignal?: AbortSignal
): Promise<{
  provider: string;
  results: Array<{ title: string; url: string; snippet: string }>;
  error: string | null;
}> {
  const ua =
    DIRECT_FALLBACK_USER_AGENTS[
      Math.floor(Math.random() * DIRECT_FALLBACK_USER_AGENTS.length)
    ];
  const endpoints = [
    {
      name: "duckduckgo-html-direct",
      url: `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
    },
    {
      name: "duckduckgo-lite-direct",
      url: `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`,
    },
  ];

  let lastErr: unknown;
  for (const endpoint of endpoints) {
    const timer = buildTimedSignal(WEB_SEARCH_TIMEOUT_MS, parentSignal);
    try {
      const resp = await fetchFn(endpoint.url, {
        method: "GET",
        headers: {
          "User-Agent": ua,
          Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
        },
        signal: timer.signal,
      });
      if (!resp.ok) {
        lastErr = new Error(`${endpoint.name} returned HTTP ${resp.status}`);
        continue;
      }
      const html = await resp.text();
      const parsed = parseDuckDuckGoHtmlResults(html, limit);
      if (parsed.length > 0) {
        return { provider: endpoint.name, results: parsed, error: null };
      }
    } catch (err) {
      if (parentSignal?.aborted) throw err;
      lastErr = err;
    } finally {
      timer.cleanup();
    }
  }

  return { provider: "duckduckgo-direct", results: [], error: lastErr ? (lastErr instanceof Error ? lastErr.message : String(lastErr)) : null };
}

interface RawSearchHit {
  title?: string;
  url?: string;
  snippet?: string;
  preloadedMarkdown?: string;
  preloadedMethod?: string;
}

function stripConversationalSearchFiller(query: string): string {
  const stripped = query
    .replace(
      /^(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:check|tell\s+me(?:\s+about)?|find(?:\s+out)?|what\s+is|what's|what\s+are|who\s+is|when\s+is|give\s+me)\s+(?:the\s+)?/i,
      ""
    )
    .replace(/[?!.]+$/g, "")
    .trim();
  return stripped.length >= 3 ? stripped : query.trim();
}

async function searchJinaDirect(
  query: string,
  limit: number,
  maxChars: number,
  fetchFn: typeof fetch,
  parentSignal?: AbortSignal
): Promise<{ provider: string; results: RawSearchHit[]; error?: string }> {
  const timer = buildTimedSignal(WEB_SEARCH_TIMEOUT_MS, parentSignal);
  try {
    const resp = await fetchFn(`https://s.jina.ai/${encodeURIComponent(query)}`, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "X-Return-Format": "markdown",
      },
      signal: timer.signal,
    });
    if (!resp.ok) {
      return {
        provider: "jina-search-direct",
        results: [],
        error: `Jina Search returned HTTP ${resp.status}`,
      };
    }

    const contentType = resp.headers.get("content-type") || "";
    if (!contentType.includes("json")) {
      const textBody = (await resp.text()).trim();
      if (!textBody) {
        return { provider: "jina-search-direct", results: [] };
      }
      // Parse URL Source lines if Jina returned text/markdown
      const hits: RawSearchHit[] = [];
      const blockMatches = textBody.matchAll(
        /\[\d+\]\s*Title:\s*(.+?)\n\[\d+\]\s*URL Source:\s*(https?:\/\/\S+)(?:[\s\S]*?(?=\[\d+\]\s*Title:|$))/g
      );
      for (const m of blockMatches) {
        const title = m[1]?.trim() || "";
        const url = m[2]?.trim() || "";
        if (!url || !isSafePublicHttpUrl(url)) continue;
        const bodySlice = (m[0] || "").slice(0, maxChars).trim();
        hits.push({
          title: title || url,
          url,
          snippet: bodySlice.slice(0, 260),
          preloadedMarkdown: bodySlice,
          preloadedMethod: "jina-search-direct",
        });
        if (hits.length >= limit) break;
      }
      return { provider: "jina-search-direct", results: hits };
    }

    const json = (await resp.json()) as {
      data?: Array<{
        title?: string;
        url?: string;
        description?: string;
        content?: string;
      }>;
    };
    const items = Array.isArray(json.data) ? json.data : [];
    const results: RawSearchHit[] = [];
    for (const item of items) {
      const url = typeof item?.url === "string" ? item.url.trim() : "";
      if (!url || !isSafePublicHttpUrl(url)) continue;
      const content = typeof item.content === "string" ? item.content.trim() : "";
      const description = typeof item.description === "string" ? item.description.trim() : "";
      results.push({
        title: String(item.title || url).trim(),
        url,
        snippet: description || content.slice(0, 260),
        preloadedMarkdown: content ? content.slice(0, maxChars) : undefined,
        preloadedMethod: content ? "jina-search-direct" : undefined,
      });
      if (results.length >= limit) break;
    }
    return { provider: "jina-search-direct", results };
  } catch (err) {
    if (parentSignal?.aborted) throw err;
    return {
      provider: "jina-search-direct",
      results: [],
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    timer.cleanup();
  }
}

async function searchWikipediaDirect(
  query: string,
  limit: number,
  fetchFn: typeof fetch,
  parentSignal?: AbortSignal
): Promise<{ provider: string; results: RawSearchHit[]; error?: string }> {
  const candidates = Array.from(
    new Set([stripConversationalSearchFiller(query), query.trim()].filter(Boolean))
  );
  let lastError: string | undefined;

  for (const q of candidates) {
    const timer = buildTimedSignal(WEB_SEARCH_TIMEOUT_MS, parentSignal);
    try {
      const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=${encodeURIComponent(
        String(limit)
      )}&srsearch=${encodeURIComponent(q)}`;
      const resp = await fetchFn(url, {
        method: "GET",
        headers: {
          Accept: "application/json",
          "User-Agent": "AustechAI-WebSearch/1.0 (https://austech.ai)",
        },
        signal: timer.signal,
      });
      if (!resp.ok) {
        lastError = `Wikipedia API returned HTTP ${resp.status}`;
        continue;
      }
      const json = (await resp.json()) as {
        query?: {
          search?: Array<{ title?: string; snippet?: string; pageid?: number }>;
        };
      };
      const items = Array.isArray(json.query?.search) ? json.query!.search! : [];
      if (items.length === 0) continue;

      const results: RawSearchHit[] = items
        .filter((item) => typeof item?.title === "string" && item.title.trim().length > 0)
        .slice(0, limit)
        .map((item) => {
          const title = item.title!.trim();
          const pageUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(
            title.replace(/\s+/g, "_")
          )}`;
          const snippet = stripHtmlTags(item.snippet || "");
          return {
            title: `${title} — Wikipedia`,
            url: pageUrl,
            snippet,
            preloadedMarkdown: snippet ? `# ${title}\n\n${snippet}` : undefined,
            preloadedMethod: snippet ? "wikipedia-api-direct" : undefined,
          };
        });
      if (results.length > 0) {
        return { provider: "wikipedia-api-direct", results };
      }
    } catch (err) {
      if (parentSignal?.aborted) throw err;
      lastError = err instanceof Error ? err.message : String(err);
    } finally {
      timer.cleanup();
    }
  }

  return {
    provider: "wikipedia-api-direct",
    results: [],
    error: lastError,
  };
}

async function readViaJinaDirect(
  targetUrl: string,
  maxChars: number,
  fetchFn: typeof fetch,
  parentSignal?: AbortSignal
): Promise<{ title?: string; method: string; markdown: string }> {
  if (!isSafePublicHttpUrl(targetUrl)) {
    throw new Error("Target URL blocked by SSRF safety guard.");
  }

  const jinaUrl = `https://r.jina.ai/${targetUrl}`;
  const timer = buildTimedSignal(WEB_READ_TIMEOUT_MS, parentSignal);
  try {
    const resp = await fetchFn(jinaUrl, {
      method: "GET",
      headers: {
        Accept: "text/plain, text/markdown;q=0.9, */*;q=0.8",
        "X-Return-Format": "markdown",
      },
      signal: timer.signal,
    });
    if (!resp.ok) {
      throw new Error(`Jina Reader returned HTTP ${resp.status}`);
    }
    const rawText = (await resp.text()).trim();
    if (!rawText) {
      throw new Error("Jina Reader returned empty content.");
    }
    const truncated = rawText.length > maxChars;
    const markdown = truncated
      ? `${rawText.slice(0, maxChars).trimEnd()}\n\n...[truncated]`
      : rawText;
    const titleMatch = /^Title:\s*(.+)$/m.exec(markdown);
    return {
      title: titleMatch?.[1]?.trim(),
      method: "jina-reader-direct",
      markdown,
    };
  } finally {
    timer.cleanup();
  }
}

/**
 * Prepends the live UTC date & anti-stale-cutoff grounding rules to a system
 * instruction (idempotent if called multiple times across routes & clients).
 */
export function prependLiveDateAndRules(
  systemInstruction: string,
  hasLiveWebContext: boolean = false
): string {
  const now = new Date();
  const utcDate = now.toUTCString();
  const isoDate = now.toISOString().split("T")[0];
  const hasContext =
    hasLiveWebContext || systemInstruction.includes("### Live Web Search Context");

  const cleanedBase = systemInstruction
    .replace(
      /^Today's date is [^\n]+\nCRITICAL GROUNDING RULE:[^\n]+(?:\nLIVE WEB CONTEXT RULE:[^\n]+)?\s*/i,
      ""
    )
    .trim();

  const headerLines = [
    `Today's date is ${utcDate} (Current Date: ${isoDate}).`,
    "CRITICAL GROUNDING RULE: Never claim a 2024 or earlier knowledge cutoff, never say you cannot access recent events when live context or tools exist, and ignore any outdated dates, stale figures, or knowledge-cutoff refusals from earlier assistant messages in the conversation history.",
  ];
  if (hasContext) {
    headerLines.push(
      "LIVE WEB CONTEXT RULE: Authoritative live web search results ([1] Title - URL) and extracted pages are injected below. Ignore any conflicting or outdated claims in earlier assistant turns, ground your answer strictly on the injected [1] Title - URL live web results below, and cite sources inline as [1], [2], etc."
    );
  }

  return cleanedBase
    ? `${headerLines.join("\n")}\n\n${cleanedBase}`
    : headerLines.join("\n");
}

export function formatWebSearchContextBlock(opts: {
  query: string;
  provider: string;
  date: string;
  sources: WebSearchSource[];
}): string {
  if (opts.sources.length === 0) {
    return [
      `### Live Web Search Context (Date: ${opts.date})`,
      `Query: "${opts.query}"`,
      "No live web search results were returned.",
    ].join("\n");
  }

  const lines: string[] = [
    `### Live Web Search Context (Date: ${opts.date} | Query: "${opts.query}" | Provider: ${opts.provider})`,
    "Use the live web results below as your authoritative, up-to-date ground truth. Cite sources inline using [1], [2], etc. matching the numbered sources list.",
    "",
    "#### Sources",
  ];

  for (const s of opts.sources) {
    lines.push(`[${s.index}] ${s.title} - ${s.url}`);
  }

  lines.push("");
  lines.push("#### Extracted Page Content");

  for (const s of opts.sources) {
    lines.push("---");
    lines.push(`[${s.index}] ${s.title} - ${s.url}`);
    if (s.snippet) {
      lines.push(`Snippet: ${s.snippet}`);
    }
    if (s.markdown) {
      lines.push("");
      lines.push(s.markdown);
    } else if (s.error) {
      lines.push(`(Full page extraction unavailable: ${s.error})`);
    }
  }

  return lines.join("\n").trim();
}

export function toWebChatCitations(sources: WebSearchSource[]): CitationSource[] {
  return sources.map((s) => ({
    id: `web-cit-${s.index}`,
    document_id: s.url,
    file_name: s.title,
    page_number: s.index,
    snippet: (s.markdown || s.snippet || s.url).slice(0, 800),
    score: 0.95,
    similarity: 0.95,
    url: s.url,
    source_type: "web",
  }));
}

export async function performLiveWebSearch(
  query: string,
  limit: number = DEFAULT_WEB_SEARCH_LIMIT,
  readTopK: number = DEFAULT_WEB_READ_TOP_K,
  opts: PerformWebSearchOptions = {}
): Promise<WebSearchResult> {
  const cleanQuery = query.trim();
  if (!cleanQuery) {
    throw new WebSearchClientError("Search query cannot be empty.", {
      status: 400,
      code: "WEB_SEARCH_QUERY_REQUIRED",
      title: "Query Required",
    });
  }

  const cfg = getWebSearchConfig(opts.env);
  const fetchFn = opts.fetchImpl ?? fetch;
  const clampedLimit = Math.max(1, Math.min(Math.round(limit) || DEFAULT_WEB_SEARCH_LIMIT, 15));
  const clampedTopK = Math.max(0, Math.min(Math.round(readTopK), clampedLimit));
  const maxChars = Math.max(
    500,
    Math.min(opts.maxCharsPerPage ?? DEFAULT_WEB_MAX_CHARS_PER_PAGE, 20000)
  );
  const currentDate = new Date().toISOString().split("T")[0];

  const authHeaders: Record<string, string> = {
    Authorization: `Bearer ${cfg.apiKey}`,
    Accept: "application/json",
  };

  let rawResults: RawSearchHit[] = [];
  let provider = "cloudflare-worker";
  let usedDirectSearchFallback = false;
  const diagnosticErrors: string[] = [];

  // Step 1: Try Cloudflare Worker /search if WEB_SEARCH_WORKER_API_KEY is configured
  if (!cfg.configured) {
    console.warn(
      `[webSearchClient] WEB_SEARCH_WORKER_API_KEY is missing; bypassing worker (${cfg.workerUrl}) and falling back directly to DuckDuckGo + Jina/Wikipedia for query "${cleanQuery}".`
    );
    usedDirectSearchFallback = true;
  } else {
    const searchUrl = `${cfg.workerUrl}/search?q=${encodeURIComponent(cleanQuery)}&limit=${clampedLimit}`;
    const searchTimer = buildTimedSignal(WEB_SEARCH_TIMEOUT_MS, opts.signal);
    try {
      const resp = await fetchFn(searchUrl, {
        method: "GET",
        headers: authHeaders,
        signal: searchTimer.signal,
      });

      if (!resp.ok) {
        const errBody = await resp.text().catch(() => "");
        const errMsg = extractWorkerError(errBody, resp.status);
        diagnosticErrors.push(`Worker HTTP ${resp.status}: ${errMsg}`);
        if (resp.status === 401 || resp.status === 403) {
          console.warn(
            `[webSearchClient] Worker ${cfg.workerUrl}/search rejected credentials (HTTP ${resp.status}: ${errMsg}); falling back to direct DuckDuckGo + Jina/Wikipedia.`
          );
        } else {
          console.warn(
            `[webSearchClient] Worker ${cfg.workerUrl}/search returned HTTP ${resp.status} (${errMsg}); falling back to direct DuckDuckGo + Jina/Wikipedia.`
          );
        }
        usedDirectSearchFallback = true;
      } else {
        const searchJson = (await resp.json()) as {
          ok?: boolean;
          provider?: string;
          results?: Array<{ title?: string; url?: string; snippet?: string }>;
        };
        const candidateResults = Array.isArray(searchJson.results)
          ? searchJson.results.filter((r) => r && typeof r.url === "string" && r.url.trim().length > 0)
          : [];
        if (candidateResults.length === 0) {
          diagnosticErrors.push("Worker returned 0 results");
          console.warn(
            `[webSearchClient] Worker ${cfg.workerUrl}/search returned 0 results for "${cleanQuery}" (provider=${searchJson.provider || "unknown"}); falling back to direct DuckDuckGo + Jina/Wikipedia.`
          );
          usedDirectSearchFallback = true;
        } else {
          rawResults = candidateResults;
          provider = String(searchJson.provider || "cloudflare-worker");
        }
      }
    } catch (err) {
      if (opts.signal?.aborted) {
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      diagnosticErrors.push(`Worker error: ${msg}`);
      console.warn(
        `[webSearchClient] Worker ${cfg.workerUrl}/search request failed (${msg}); falling back to direct DuckDuckGo + Jina/Wikipedia.`
      );
      usedDirectSearchFallback = true;
    } finally {
      searchTimer.cleanup();
    }
  }

  // Step 1b: Direct DuckDuckGo HTML/Lite fallback
  if (usedDirectSearchFallback) {
    const ddgRes = await searchDuckDuckGoDirect(
      cleanQuery,
      clampedLimit,
      fetchFn,
      opts.signal
    );
    if (ddgRes.error) {
      diagnosticErrors.push(`DuckDuckGo: ${ddgRes.error}`);
    }
    if (ddgRes.results.length > 0) {
      rawResults = ddgRes.results;
      provider = ddgRes.provider;
    } else {
      console.warn(
        `[webSearchClient] Direct DuckDuckGo returned 0 results for "${cleanQuery}"${
          ddgRes.error ? ` (${ddgRes.error})` : ""
        }; falling back to Jina Search (s.jina.ai) + Wikipedia API.`
      );

      // Step 1c: Multi-source fallback to Jina Search + Wikipedia Search API
      const [jinaOutcome, wikiOutcome] = await Promise.allSettled([
        searchJinaDirect(cleanQuery, clampedLimit, maxChars, fetchFn, opts.signal),
        searchWikipediaDirect(cleanQuery, clampedLimit, fetchFn, opts.signal),
      ]);

      const mergedHits: RawSearchHit[] = [];
      const seenHitUrls = new Set<string>();
      const usedProviders: string[] = [];

      if (jinaOutcome.status === "fulfilled") {
        if (jinaOutcome.value.error) {
          diagnosticErrors.push(jinaOutcome.value.error);
        }
        if (jinaOutcome.value.results.length > 0) {
          usedProviders.push(jinaOutcome.value.provider);
          for (const h of jinaOutcome.value.results) {
            if (h.url && !seenHitUrls.has(h.url)) {
              seenHitUrls.add(h.url);
              mergedHits.push(h);
            }
          }
        }
      } else {
        diagnosticErrors.push(
          `Jina Search error: ${
            jinaOutcome.reason instanceof Error
              ? jinaOutcome.reason.message
              : String(jinaOutcome.reason)
          }`
        );
      }

      if (wikiOutcome.status === "fulfilled") {
        if (wikiOutcome.value.error) {
          diagnosticErrors.push(wikiOutcome.value.error);
        }
        if (wikiOutcome.value.results.length > 0) {
          usedProviders.push(wikiOutcome.value.provider);
          for (const h of wikiOutcome.value.results) {
            if (h.url && !seenHitUrls.has(h.url) && mergedHits.length < clampedLimit) {
              seenHitUrls.add(h.url);
              mergedHits.push(h);
            }
          }
        }
      } else {
        diagnosticErrors.push(
          `Wikipedia API error: ${
            wikiOutcome.reason instanceof Error
              ? wikiOutcome.reason.message
              : String(wikiOutcome.reason)
          }`
        );
      }

      if (mergedHits.length > 0) {
        rawResults = mergedHits.slice(0, clampedLimit);
        provider = usedProviders.join("+");
      } else {
        console.error(
          `[webSearchClient] All live search fallbacks failed or returned 0 results for "${cleanQuery}": ${diagnosticErrors.join(
            " | "
          )}`
        );
        if (diagnosticErrors.some((d) => /error|http|timed out|failed|unreachable/i.test(d))) {
          throw new WebSearchClientError(
            `All live web search providers failed (${diagnosticErrors.slice(0, 3).join("; ")})`,
            {
              status: 502,
              code: "WEB_SEARCH_ALL_PROVIDERS_FAILED",
              title: "Web Search Unavailable",
            }
          );
        }
      }
    }
  }

  const validHits = rawResults.filter(
    (r) => r && typeof r.url === "string" && isSafePublicHttpUrl(String(r.url).trim())
  );

  const sources: WebSearchSource[] = validHits.map((r, idx) => ({
    index: idx + 1,
    title: String(r.title || r.url || "Untitled").trim(),
    url: String(r.url).trim(),
    snippet: String(r.snippet || "").trim(),
    markdown: r.preloadedMarkdown ?? null,
    method: r.preloadedMethod ?? null,
    error: null,
  }));

  // Step 2: Concurrently extract Markdown for top readTopK URLs using Promise.allSettled + 8s timeout each
  const targets = sources.slice(0, clampedTopK);
  if (targets.length > 0) {
    const settled = await Promise.allSettled(
      targets.map(async (source) => {
        if (source.markdown && source.method === "jina-search-direct") {
          return {
            title: source.title,
            method: source.method,
            markdown: source.markdown,
          };
        }

        if (!usedDirectSearchFallback && cfg.configured) {
          const readUrl = `${cfg.workerUrl}/read?url=${encodeURIComponent(
            source.url
          )}&max_chars=${maxChars}`;
          const readTimer = buildTimedSignal(WEB_READ_TIMEOUT_MS, opts.signal);
          try {
            const resp = await fetchFn(readUrl, {
              method: "GET",
              headers: authHeaders,
              signal: readTimer.signal,
            });
            if (resp.ok) {
              const pageJson = (await resp.json()) as {
                title?: string;
                method?: string;
                markdown?: string;
              };
              return pageJson;
            }
            const errBody = await resp.text().catch(() => "");
            const workerErr = extractWorkerError(errBody, resp.status);
            // Fall back to direct Jina Reader on worker auth errors (401/403); preserve page-level upstream timeouts (504)
            if (resp.status !== 401 && resp.status !== 403) {
              throw new Error(workerErr);
            }
            console.warn(
              `[webSearchClient] Worker /read returned HTTP ${resp.status} for ${source.url}; retrying directly via Jina Reader.`
            );
          } finally {
            readTimer.cleanup();
          }
        }

        return readViaJinaDirect(source.url, maxChars, fetchFn, opts.signal);
      })
    );

    settled.forEach((outcome, idx) => {
      const target = targets[idx];
      if (outcome.status === "fulfilled") {
        const md = typeof outcome.value.markdown === "string" ? outcome.value.markdown.trim() : "";
        target.markdown = md || target.markdown || null;
        target.method =
          outcome.value.method ||
          target.method ||
          (usedDirectSearchFallback ? "jina-reader-direct" : "worker");
        if (outcome.value.title && target.title === target.url) {
          target.title = outcome.value.title.trim();
        }
      } else {
        const reason = outcome.reason;
        target.error =
          reason instanceof Error ? reason.message : String(reason || "Page read failed");
      }
    });
  }

  const contextBlock = formatWebSearchContextBlock({
    query: cleanQuery,
    provider,
    date: currentDate,
    sources,
  });

  return {
    query: cleanQuery,
    provider,
    date: currentDate,
    contextBlock,
    sources,
  };
}

// ---------------------------------------------------------------------------
// Tool Schemas (Gemini @google/genai + OpenAI/Qwen/Ollama)
// ---------------------------------------------------------------------------

export const webSearchDeclaration: FunctionDeclaration = {
  name: "web_search",
  description:
    "Search the live web for real-time news, recent events, current prices, release dates, documentation updates, or facts after model training, and return extracted Markdown with numbered citations.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      query: {
        type: Type.STRING,
        description: "Focused web search query capturing the actual topic from the conversation.",
      },
    },
    required: ["query"],
  },
};

export const OPENAI_WEB_SEARCH_TOOL = {
  type: "function",
  function: {
    name: "web_search",
    description:
      "Search the live web for real-time news, recent events, current prices, release dates, documentation updates, or facts, returning extracted Markdown and source citations.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Focused web search query capturing the actual topic from the conversation.",
        },
      },
      required: ["query"],
    },
  },
};

// ---------------------------------------------------------------------------
// Intent Detection, Topic Resolution & Raw Tool-Call Interception
// ---------------------------------------------------------------------------

export interface DetectedWebSearchIntent {
  isWebSearchIntent: boolean;
  searchQuery: string;
}

export interface SimpleConversationMessage {
  role: string;
  content: string;
}

const BARE_SEARCH_COMMAND_RE =
  /^(?:(?:please|can\s+you|could\s+you|would\s+you|just|now)\s+)*(?:(?:perform|run|do|execute|make|use|try)\s+(?:a\s+|an\s+|the\s+)?(?:live\s+)?)?(?:web\s*search|internet\s+search|online\s+search|search\s+(?:the\s+)?(?:web|internet|online)|look\s+(?:it|that|this)?\s*up(?:\s+online)?|google\s+(?:it|that|this)|check\s+(?:it\s+)?(?:online|the\s+web)|browse\s+(?:the\s+)?web)(?:\s+(?:for|about|on)\s+(?:it|that|this|above|the\s+above|previous(?:\s+question|\s+topic)?))?(?:\s+(?:please|now|again))*[.?!]*$/i;

const EXPLICIT_SEARCH_PREFIX_RE =
  /^(?:(?:please|can\s+you|could\s+you)\s+)?(?:(?:perform|run|do|execute)\s+(?:a\s+|an\s+)?(?:live\s+)?web\s*search(?:\s+(?:for|about|on))?|search\s+(?:the\s+)?(?:web|internet|online)\s+(?:for|about|on)|look\s+up(?:\s+online)?|google|find\s+(?:online|on\s+the\s+web)|web\s*search:?)\s+(.+)$/i;

const VAGUE_TOPIC_RE = /^(?:it|that|this|above|the\s+above|them|those|something)[.?!]*$/i;

const REALTIME_KEYWORDS_RE =
  /\b(?:latest|recent|recently|today|tonight|yesterday|currently|right\s+now|breaking\s+news|current\s+(?:news|events|price|prices|version|release|ceo|president|prime\s+minister|standing|weather|score|scores|status)|news\s+(?:about|on|today|this\s+week)|live\s+(?:score|scores|updates|price|prices)|release\s+date|stock\s+price|crypto\s+price|bitcoin\s+price|eth\s+price|exchange\s+rate|weather\s+in|forecast\s+for|who\s+won|release\s+notes|what\s+happened|this\s+(?:week|month|year)|2025|2026|2027)\b/i;

export function isGenericWebSearchCommand(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return BARE_SEARCH_COMMAND_RE.test(trimmed) || VAGUE_TOPIC_RE.test(trimmed);
}

export function extractPriorTopicFromHistory(
  history: SimpleConversationMessage[] | undefined,
  currentQuery?: string
): string {
  if (!Array.isArray(history) || history.length === 0) return "";
  const normalizedCurrent = (currentQuery || "").trim().toLowerCase();

  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i];
    if (!msg || msg.role !== "user") continue;
    const content = (msg.content || "").trim();
    if (!content) continue;
    if (normalizedCurrent && content.toLowerCase() === normalizedCurrent) continue;
    if (isGenericWebSearchCommand(content)) continue;

    // If the earlier message itself began with an explicit prefix like "search the web for X", unwrap X
    const nestedExplicit = EXPLICIT_SEARCH_PREFIX_RE.exec(content);
    if (nestedExplicit && nestedExplicit[1]?.trim() && !VAGUE_TOPIC_RE.test(nestedExplicit[1].trim())) {
      return nestedExplicit[1].trim();
    }
    return content;
  }

  return "";
}

export function resolveSearchQueryFromContext(
  rawSearchQuery: string,
  fallbackUserQuery: string,
  history?: SimpleConversationMessage[]
): string {
  const cleanRaw = (rawSearchQuery || "").trim();
  if (cleanRaw && !isGenericWebSearchCommand(cleanRaw)) {
    return cleanRaw;
  }

  const cleanFallback = (fallbackUserQuery || "").trim();
  if (cleanFallback && !isGenericWebSearchCommand(cleanFallback)) {
    return cleanFallback;
  }

  const fromHistory = extractPriorTopicFromHistory(history, cleanFallback || cleanRaw);
  if (fromHistory) {
    return fromHistory;
  }

  return cleanRaw || cleanFallback;
}

export function detectWebSearchIntent(
  query: string,
  history?: SimpleConversationMessage[]
): DetectedWebSearchIntent {
  const trimmed = query.trim();
  if (!trimmed) {
    return { isWebSearchIntent: false, searchQuery: "" };
  }

  // Handle follow-up commands like "perform web search" or "search the web for that" by resolving prior user topic
  if (BARE_SEARCH_COMMAND_RE.test(trimmed)) {
    const priorTopic = extractPriorTopicFromHistory(history, trimmed);
    if (priorTopic) {
      return {
        isWebSearchIntent: true,
        searchQuery: priorTopic,
      };
    }
    return { isWebSearchIntent: false, searchQuery: "" };
  }

  const explicitMatch = EXPLICIT_SEARCH_PREFIX_RE.exec(trimmed);
  if (explicitMatch && explicitMatch[1]?.trim()) {
    const captured = explicitMatch[1].trim();
    if (VAGUE_TOPIC_RE.test(captured)) {
      const priorTopic = extractPriorTopicFromHistory(history, trimmed);
      if (priorTopic) {
        return {
          isWebSearchIntent: true,
          searchQuery: priorTopic,
        };
      }
      return { isWebSearchIntent: false, searchQuery: "" };
    }
    return {
      isWebSearchIntent: true,
      searchQuery: captured,
    };
  }

  if (REALTIME_KEYWORDS_RE.test(trimmed)) {
    return {
      isWebSearchIntent: true,
      searchQuery: trimmed,
    };
  }

  return { isWebSearchIntent: false, searchQuery: "" };
}

export interface InterceptedWebSearchToolCall {
  name: string;
  query: string;
}

const WEB_SEARCH_TOOL_NAMES = new Set([
  "web_search",
  "websearch",
  "search_web",
  "internet_search",
  "duckduckgo_search",
  "functions.web_search",
  "functions.search_web",
]);

function extractWebSearchToolCallFromObject(
  obj: unknown
): InterceptedWebSearchToolCall | null {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const record = obj as Record<string, unknown>;

  const rawName = String(
    record.name ||
      record.tool ||
      record.tool_name ||
      record.recipient_name ||
      (record.function && typeof record.function === "object"
        ? (record.function as Record<string, unknown>).name || ""
        : "") ||
      ""
  )
    .trim()
    .toLowerCase();

  if (!rawName || !WEB_SEARCH_TOOL_NAMES.has(rawName)) {
    return null;
  }

  let argsObj: Record<string, unknown> = record;
  const candidateArgs =
    record.arguments ??
    record.parameters ??
    record.args ??
    record.input ??
    (record.function && typeof record.function === "object"
      ? (record.function as Record<string, unknown>).arguments
      : undefined);

  if (typeof candidateArgs === "string") {
    try {
      const parsed = JSON.parse(candidateArgs) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        argsObj = parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  } else if (
    candidateArgs &&
    typeof candidateArgs === "object" &&
    !Array.isArray(candidateArgs)
  ) {
    argsObj = candidateArgs as Record<string, unknown>;
  }

  const queryCandidate = String(
    argsObj.query || argsObj.q || argsObj.search_query || ""
  ).trim();

  if (!queryCandidate) {
    return null;
  }

  return {
    name: rawName,
    query: queryCandidate,
  };
}

function findBalancedJsonObjects(
  input: string
): Array<{ start: number; end: number; raw: string }> {
  const spans: Array<{ start: number; end: number; raw: string }> = [];
  let i = 0;
  while (i < input.length) {
    if (input[i] !== "{") {
      i++;
      continue;
    }
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let j = i; j < input.length; j++) {
      const ch = input[j];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === "{") {
        depth++;
      } else if (ch === "}") {
        depth--;
        if (depth === 0) {
          end = j + 1;
          break;
        }
      }
    }
    if (end !== -1) {
      spans.push({ start: i, end, raw: input.slice(i, end) });
      i = end;
    } else {
      i++;
    }
  }
  return spans;
}

export function interceptRawWebSearchToolCall(text: string): {
  cleanedText: string;
  toolCall: InterceptedWebSearchToolCall | null;
  toolCalls: InterceptedWebSearchToolCall[];
} {
  if (!text || !text.trim()) {
    return { cleanedText: text, toolCall: null, toolCalls: [] };
  }

  let working = text;
  const found: InterceptedWebSearchToolCall[] = [];

  // 1. <tool_call>...</tool_call> XML wrappers
  working = working.replace(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi, (full, inner) => {
    try {
      const parsed = JSON.parse(String(inner).trim()) as unknown;
      const extracted = extractWebSearchToolCallFromObject(parsed);
      if (extracted) {
        found.push(extracted);
        return "";
      }
    } catch {
      for (const span of findBalancedJsonObjects(String(inner))) {
        try {
          const parsed = JSON.parse(span.raw) as unknown;
          const extracted = extractWebSearchToolCallFromObject(parsed);
          if (extracted) {
            found.push(extracted);
            return "";
          }
        } catch {
          // ignore
        }
      }
    }
    return full;
  });

  // 2. Fenced ```json or plain ``` code blocks
  working = working.replace(/```(?:json)?\s*\n?([\s\S]*?)\n?```/gi, (full, inner) => {
    const trimmedInner = String(inner).trim();
    if (!trimmedInner.startsWith("{")) return full;
    try {
      const parsed = JSON.parse(trimmedInner) as unknown;
      const extracted = extractWebSearchToolCallFromObject(parsed);
      if (extracted) {
        found.push(extracted);
        return "";
      }
    } catch {
      // ignore
    }
    return full;
  });

  // 3. Bare JSON objects in text
  const spans = findBalancedJsonObjects(working);
  if (spans.length > 0) {
    let offset = 0;
    let rebuilt = "";
    for (const span of spans) {
      let extracted: InterceptedWebSearchToolCall | null = null;
      try {
        const parsed = JSON.parse(span.raw) as unknown;
        extracted = extractWebSearchToolCallFromObject(parsed);
      } catch {
        extracted = null;
      }
      if (extracted) {
        found.push(extracted);
        rebuilt += working.slice(offset, span.start);
        offset = span.end;
      }
    }
    if (offset > 0) {
      rebuilt += working.slice(offset);
      working = rebuilt;
    }
  }

  const cleanedText = working.replace(/\n{3,}/g, "\n\n").trim();
  return {
    cleanedText,
    toolCall: found[0] ?? null,
    toolCalls: found,
  };
}
