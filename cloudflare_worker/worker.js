/**
 * Cloudflare Worker Search & Reader Proxy (worker.js)
 *
 * Endpoints:
 *   - GET /search?q=<query>&limit=5
 *   - GET /read?url=<target_url>&max_chars=12000
 *
 * Security:
 *   - Requires `Authorization: Bearer <API_KEY>` matching `env.API_KEY`.
 *   - Validates URLs and blocks private/loopback/metadata IP ranges (SSRF guard).
 *
 * Timeouts:
 *   - Search requests are strictly capped at 5,000 ms.
 *   - Page-read requests (including fallback) are strictly capped at 8,000 ms.
 */

const SEARCH_TIMEOUT_MS = 5000;
const READ_TIMEOUT_MS = 8000;
const DEFAULT_SEARCH_LIMIT = 5;
const MAX_SEARCH_LIMIT = 15;
const DEFAULT_MAX_CHARS = 12000;

const USER_AGENTS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7_2) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
  "Mozilla/5.0 (X11; Linux x86_64; rv:135.0) Gecko/20100101 Firefox/135.0",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7_2) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Edg/133.0.0.0 Chrome/133.0.0.0 Safari/537.36",
];

function pickUserAgent() {
  return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
}

function buildHeaders(extra = {}) {
  return {
    "User-Agent": pickUserAgent(),
    Accept:
      "text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7",
    "Accept-Language": "en-US,en;q=0.9",
    "Cache-Control": "no-cache",
    Pragma: "no-cache",
    ...extra,
  };
}

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      ...extraHeaders,
    },
  });
}

function timingSafeEqual(a, b) {
  const encoder = new TextEncoder();
  const aBytes = encoder.encode(String(a || ""));
  const bBytes = encoder.encode(String(b || ""));
  if (aBytes.length !== bBytes.length || aBytes.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < aBytes.length; i += 1) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

function isAuthorized(request, env) {
  const expectedKey = String(env.API_KEY || env.WORKER_API_KEY || "").trim();
  if (!expectedKey) {
    return { ok: false, status: 500, error: "Worker API_KEY secret is not configured." };
  }
  const authHeader = request.headers.get("Authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) {
    return { ok: false, status: 401, error: "Missing Bearer token in Authorization header." };
  }
  if (!timingSafeEqual(match[1].trim(), expectedKey)) {
    return { ok: false, status: 403, error: "Invalid Bearer API key." };
  }
  return { ok: true };
}

function isPrivateOrBlockedHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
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

function validateTargetUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    return { ok: false, error: "Invalid URL format." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Only http and https URLs are supported." };
  }
  if (isPrivateOrBlockedHost(parsed.hostname)) {
    return { ok: false, error: "Target host is blocked for security reasons." };
  }
  return { ok: true, url: parsed.toString() };
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort("Request timed out"), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

function decodeHtmlEntities(input) {
  if (!input) return "";
  const named = {
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": '"',
    "&#39;": "'",
    "&apos;": "'",
    "&nbsp;": " ",
    "&ndash;": "-",
    "&mdash;": "--",
    "&hellip;": "...",
    "&laquo;": '"',
    "&raquo;": '"',
  };
  return String(input)
    .replace(
      /&(?:amp|lt|gt|quot|apos|nbsp|ndash|mdash|hellip|laquo|raquo|#39);/gi,
      (m) => named[m.toLowerCase()] || m
    )
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    });
}

function stripTags(html) {
  return decodeHtmlEntities(String(html || "").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function unwrapDuckDuckGoUrl(rawHref) {
  const href = decodeHtmlEntities(String(rawHref || "").trim());
  if (!href) return "";
  try {
    const resolved = href.startsWith("//")
      ? `https:${href}`
      : href.startsWith("/")
      ? `https://duckduckgo.com${href}`
      : href;
    const parsed = new URL(resolved);
    if (parsed.hostname.endsWith("duckduckgo.com") && parsed.searchParams.get("uddg")) {
      return decodeURIComponent(parsed.searchParams.get("uddg"));
    }
    return resolved;
  } catch {
    return href;
  }
}

function parseDuckDuckGoHtml(html, limit) {
  const results = [];
  const seen = new Set();

  // Primary: DuckDuckGo HTML endpoint (<a class="result__a" href="...">Title</a> ... <a class="result__snippet">Snippet</a>)
  const blockRegex =
    /<div[^>]*class="[^"]*\bresult\b[^"]*"[^>]*>([\s\S]*?)(?=<div[^>]*class="[^"]*\bresult\b|\s*<div[^>]*class="[^"]*nav-link|$)/gi;
  let blockMatch;
  while ((blockMatch = blockRegex.exec(html)) !== null && results.length < limit) {
    const block = blockMatch[1];
    if (/result--ad|badge--ad/i.test(block)) continue;

    const titleMatch =
      /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!titleMatch) continue;

    const url = unwrapDuckDuckGoUrl(titleMatch[1]);
    const title = stripTags(titleMatch[2]);
    if (!url || !url.startsWith("http") || seen.has(url)) continue;

    const snippetMatch =
      /<(?:a|div|span)[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/i.exec(
        block
      );
    const snippet = snippetMatch ? stripTags(snippetMatch[1]) : "";

    seen.add(url);
    results.push({ title: title || url, url, snippet });
  }

  // Fallback regex for DuckDuckGo HTML if outer container class differs
  if (results.length === 0) {
    const linkRegex =
      /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = linkRegex.exec(html)) !== null && results.length < limit) {
      const url = unwrapDuckDuckGoUrl(m[1]);
      const title = stripTags(m[2]);
      if (!url || !url.startsWith("http") || seen.has(url)) continue;
      seen.add(url);
      results.push({ title: title || url, url, snippet: "" });
    }
  }

  return results;
}

function parseDuckDuckGoLite(html, limit) {
  const results = [];
  const seen = new Set();
  const linkRegex =
    /<a[^>]*class=['"][^'"]*result-link[^'"]*['"][^>]*href=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRegex =
    /<td[^>]*class=['"][^'"]*result-snippet[^'"]*['"][^>]*>([\s\S]*?)<\/td>/gi;

  const snippets = [];
  let sMatch;
  while ((sMatch = snippetRegex.exec(html)) !== null) {
    snippets.push(stripTags(sMatch[1]));
  }

  let m;
  let idx = 0;
  while ((m = linkRegex.exec(html)) !== null && results.length < limit) {
    const url = unwrapDuckDuckGoUrl(m[1]);
    const title = stripTags(m[2]);
    const snippet = snippets[idx] || "";
    idx += 1;
    if (!url || !url.startsWith("http") || seen.has(url)) continue;
    seen.add(url);
    results.push({ title: title || url, url, snippet });
  }
  return results;
}

async function querySearxng(searxngBaseUrl, query, limit, timeoutMs) {
  const base = String(searxngBaseUrl).replace(/\/+$/, "");
  const endpoint = `${base}/search?q=${encodeURIComponent(query)}&format=json&language=en`;
  const resp = await fetchWithTimeout(
    endpoint,
    {
      headers: buildHeaders({ Accept: "application/json" }),
      redirect: "follow",
    },
    timeoutMs
  );
  if (!resp.ok) {
    throw new Error(`SearXNG returned HTTP ${resp.status}`);
  }
  const data = await resp.json();
  const rawResults = Array.isArray(data.results) ? data.results : [];
  const clean = [];
  const seen = new Set();
  for (const item of rawResults) {
    const url = String(item.url || "").trim();
    if (!url || !url.startsWith("http") || seen.has(url)) continue;
    seen.add(url);
    clean.push({
      title: String(item.title || url).trim(),
      url,
      snippet: String(item.content || item.snippet || "").trim(),
    });
    if (clean.length >= limit) break;
  }
  return clean;
}

async function queryDuckDuckGo(query, limit, deadlineMs) {
  const remaining = () => Math.max(500, deadlineMs - Date.now());

  // 1. DuckDuckGo HTML endpoint
  try {
    const htmlUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const resp = await fetchWithTimeout(
      htmlUrl,
      {
        method: "GET",
        headers: buildHeaders({ Referer: "https://duckduckgo.com/" }),
        redirect: "follow",
      },
      remaining()
    );
    if (resp.ok) {
      const html = await resp.text();
      const parsed = parseDuckDuckGoHtml(html, limit);
      if (parsed.length > 0) {
        return { provider: "duckduckgo-html", results: parsed };
      }
    }
  } catch {
    // Fall through to DuckDuckGo Lite if budget remains
  }

  if (deadlineMs - Date.now() < 400) {
    throw new Error("Search timed out while querying DuckDuckGo.");
  }

  // 2. DuckDuckGo Lite endpoint
  const liteUrl = `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`;
  const liteResp = await fetchWithTimeout(
    liteUrl,
    {
      method: "GET",
      headers: buildHeaders({ Referer: "https://lite.duckduckgo.com/" }),
      redirect: "follow",
    },
    remaining()
  );
  if (!liteResp.ok) {
    throw new Error(`DuckDuckGo Lite returned HTTP ${liteResp.status}`);
  }
  const liteHtml = await liteResp.text();
  const liteResults = parseDuckDuckGoLite(liteHtml, limit);
  return { provider: "duckduckgo-lite", results: liteResults };
}

function extractHtmlTitle(html) {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return m ? stripTags(m[1]) : "";
}

function looksLikeBotChallenge(status, html) {
  if (status === 403 || status === 429 || status === 451 || status === 503) {
    return true;
  }
  const sample = String(html || "").slice(0, 6000);
  return (
    /Just a moment\.\.\./i.test(sample) ||
    /cf-browser-verification/i.test(sample) ||
    /Attention Required!\s*\|\s*Cloudflare/i.test(sample) ||
    /Verify you are human/i.test(sample) ||
    /Access Denied/i.test(sample) ||
    /Please enable JS and disable any ad blocker/i.test(sample)
  );
}

function htmlToMarkdown(rawHtml, baseUrl, maxChars = DEFAULT_MAX_CHARS) {
  let html = String(rawHtml || "");
  const title = extractHtmlTitle(html);

  // Focus on <main> or <article> when available and substantial
  const mainMatch = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html);
  const articleMatch = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(html);
  if (mainMatch && mainMatch[1].length > 350) {
    html = mainMatch[1];
  } else if (articleMatch && articleMatch[1].length > 350) {
    html = articleMatch[1];
  } else {
    const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
    if (bodyMatch) html = bodyMatch[1];
  }

  // Strip non-content elements, navbars, footers, sidebars, forms, and common ad/cookie blocks
  html = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(
      /<(script|style|noscript|svg|canvas|template|iframe|nav|footer|aside|header|form|button|select|input|textarea)\b[^>]*>[\s\S]*?<\/\1>/gi,
      " "
    )
    .replace(
      /<(div|section|aside)\b[^>]*(?:class|id)=["'][^"']*(?:\bad(?:s|vertisement|sense)?\b|cookie|consent|newsletter|sidebar|promo|popup|modal|social-share|related-posts|breadcrumb)[^"']*["'][^>]*>[\s\S]*?<\/\1>/gi,
      " "
    );

  // Preserve preformatted code blocks first
  const codeBlocks = [];
  html = html.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, inner) => {
    const langMatch = /class=["'][^"']*language-([a-z0-9_+-]+)/i.exec(inner);
    const lang = langMatch ? langMatch[1] : "";
    const codeText = decodeHtmlEntities(inner.replace(/<[^>]+>/g, "")).trim();
    const token = `__CODE_BLOCK_${codeBlocks.length}__`;
    codeBlocks.push(`\n\`\`\`${lang}\n${codeText}\n\`\`\`\n`);
    return token;
  });

  // Convert structural HTML tags into compact Markdown
  html = html
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lvl, txt) => {
      const clean = stripTags(txt);
      return clean ? `\n\n${"#".repeat(Number(lvl))} ${clean}\n\n` : "";
    })
    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, txt) => {
      const label = stripTags(txt);
      if (!label) return "";
      const cleanHref = decodeHtmlEntities(href.trim());
      if (cleanHref.startsWith("javascript:") || cleanHref.startsWith("#")) return label;
      try {
        const absUrl = new URL(cleanHref, baseUrl).toString();
        return `[${label}](${absUrl})`;
      } catch {
        return label;
      }
    })
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, txt) => {
      const clean = stripTags(txt);
      return clean ? `\n- ${clean}` : "";
    })
    .replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, txt) => {
      const clean = stripTags(txt);
      return clean ? `\n> ${clean}\n` : "";
    })
    .replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, (_, txt) => {
      const clean = stripTags(txt);
      return clean ? `**${clean}**` : "";
    })
    .replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, (_, txt) => {
      const clean = stripTags(txt);
      return clean ? `*${clean}*` : "";
    })
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, txt) => {
      const clean = decodeHtmlEntities(txt.replace(/<[^>]+>/g, "")).trim();
      return clean ? `\`${clean}\`` : "";
    })
    .replace(/<hr\b[^>]*\/?>/gi, "\n---\n")
    .replace(/<br\b[^>]*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|section|tr|ul|ol|table|article|dl|dt|dd)>/gi, "\n")
    .replace(/<t[dh]\b[^>]*>/gi, " | ")
    .replace(/<[^>]+>/g, " ");

  let markdown = decodeHtmlEntities(html);
  codeBlocks.forEach((block, i) => {
    markdown = markdown.replace(`__CODE_BLOCK_${i}__`, block);
  });

  // Normalize whitespace without collapsing intentional Markdown line breaks
  markdown = markdown
    .split("\n")
    .map((line) => line.replace(/[ \t]{2,}/g, " ").trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  let truncated = false;
  if (markdown.length > maxChars) {
    markdown = `${markdown.slice(0, maxChars).trimEnd()}\n\n...[truncated]`;
    truncated = true;
  }

  return { title, markdown, truncated };
}

async function fetchViaCloudflareBrowserRendering(targetUrl, env, remainingMs) {
  if (!env.CF_ACCOUNT_ID || !env.CF_API_TOKEN) {
    return null;
  }
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
    env.CF_ACCOUNT_ID
  )}/browser-rendering/markdown`;
  const resp = await fetchWithTimeout(
    endpoint,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.CF_API_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ url: targetUrl }),
    },
    remainingMs
  );
  if (!resp.ok) {
    return null;
  }
  const data = await resp.json();
  const md = typeof data?.result === "string" ? data.result.trim() : "";
  return md || null;
}

async function fetchViaJinaReader(targetUrl, remainingMs) {
  const jinaUrl = `https://r.jina.ai/${targetUrl}`;
  const resp = await fetchWithTimeout(
    jinaUrl,
    {
      method: "GET",
      headers: buildHeaders({
        Accept: "text/markdown, text/plain;q=0.9, */*;q=0.8",
        "X-Return-Format": "markdown",
      }),
      redirect: "follow",
    },
    remainingMs
  );
  if (!resp.ok) {
    throw new Error(`Jina Reader fallback returned HTTP ${resp.status}`);
  }
  const text = (await resp.text()).trim();
  if (!text) {
    throw new Error("Jina Reader fallback returned empty content.");
  }
  return text;
}

async function handleSearch(requestUrl, env) {
  const query = (requestUrl.searchParams.get("q") || "").trim();
  if (!query) {
    return jsonResponse({ ok: false, error: "Missing required query parameter `q`." }, 400);
  }

  const rawLimit = parseInt(requestUrl.searchParams.get("limit") || String(DEFAULT_SEARCH_LIMIT), 10);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(rawLimit, 1), MAX_SEARCH_LIMIT)
    : DEFAULT_SEARCH_LIMIT;

  const deadlineMs = Date.now() + SEARCH_TIMEOUT_MS;

  try {
    if (env.SEARXNG_URL) {
      try {
        const searxResults = await querySearxng(
          env.SEARXNG_URL,
          query,
          limit,
          Math.max(500, deadlineMs - Date.now())
        );
        if (searxResults.length > 0) {
          return jsonResponse({
            ok: true,
            query,
            provider: "searxng",
            count: searxResults.length,
            results: searxResults,
          });
        }
      } catch {
        // Fall through to DuckDuckGo if SearXNG fails and budget remains
      }
    }

    const { provider, results } = await queryDuckDuckGo(query, limit, deadlineMs);
    return jsonResponse({
      ok: true,
      query,
      provider,
      count: results.length,
      results,
    });
  } catch (err) {
    const isTimeout =
      String(err?.name || "") === "AbortError" || /timed out/i.test(String(err?.message || err));
    return jsonResponse(
      {
        ok: false,
        query,
        error: isTimeout
          ? "Search request exceeded 5s timeout."
          : String(err?.message || "Search proxy failure."),
      },
      isTimeout ? 504 : 502
    );
  }
}

async function handleRead(requestUrl, env) {
  const rawTarget = requestUrl.searchParams.get("url") || "";
  const validated = validateTargetUrl(rawTarget);
  if (!validated.ok) {
    return jsonResponse({ ok: false, error: validated.error }, 400);
  }

  const rawMaxChars = parseInt(
    requestUrl.searchParams.get("max_chars") || String(DEFAULT_MAX_CHARS),
    10
  );
  const maxChars = Number.isFinite(rawMaxChars)
    ? Math.min(Math.max(rawMaxChars, 500), 40000)
    : DEFAULT_MAX_CHARS;

  const targetUrl = validated.url;
  const deadlineMs = Date.now() + READ_TIMEOUT_MS;
  const remaining = () => Math.max(400, deadlineMs - Date.now());

  try {
    let directStatus = 0;
    let directContentType = "";
    let directBody = "";
    let shouldFallback = false;

    try {
      const resp = await fetchWithTimeout(
        targetUrl,
        {
          method: "GET",
          headers: buildHeaders(),
          redirect: "follow",
        },
        Math.min(remaining(), 5000)
      );
      directStatus = resp.status;
      directContentType = resp.headers.get("content-type") || "";

      if (looksLikeBotChallenge(directStatus, "")) {
        shouldFallback = true;
      } else {
        directBody = await resp.text();
        if (
          directContentType.includes("text/plain") ||
          directContentType.includes("text/markdown")
        ) {
          const text = directBody.trim();
          const truncated = text.length > maxChars;
          const markdown = truncated
            ? `${text.slice(0, maxChars).trimEnd()}\n\n...[truncated]`
            : text;
          return jsonResponse({
            ok: true,
            url: targetUrl,
            title: targetUrl,
            method: "direct-text",
            contentType: directContentType,
            truncated,
            charCount: markdown.length,
            markdown,
          });
        }
        if (looksLikeBotChallenge(directStatus, directBody)) {
          shouldFallback = true;
        }
      }
    } catch {
      shouldFallback = true;
    }

    if (!shouldFallback && directBody) {
      const converted = htmlToMarkdown(directBody, targetUrl, maxChars);
      if (converted.markdown.length >= 120) {
        return jsonResponse({
          ok: true,
          url: targetUrl,
          title: converted.title || targetUrl,
          method: "direct-html",
          contentType: directContentType || "text/html",
          truncated: converted.truncated,
          charCount: converted.markdown.length,
          markdown: converted.markdown,
        });
      }
      // Sparse extraction (likely JS-rendered SPA); attempt reader fallback if budget remains
      shouldFallback = deadlineMs - Date.now() > 800;
      if (!shouldFallback) {
        return jsonResponse({
          ok: true,
          url: targetUrl,
          title: converted.title || targetUrl,
          method: "direct-html",
          contentType: directContentType || "text/html",
          truncated: converted.truncated,
          charCount: converted.markdown.length,
          markdown: converted.markdown,
        });
      }
    }

    if (deadlineMs - Date.now() < 400) {
      return jsonResponse(
        { ok: false, url: targetUrl, error: "Page read exceeded 8s timeout." },
        504
      );
    }

    // Fallback 1: Cloudflare Browser Rendering (if CF_ACCOUNT_ID + CF_API_TOKEN configured)
    const cfMarkdown = await fetchViaCloudflareBrowserRendering(
      targetUrl,
      env,
      remaining()
    ).catch(() => null);
    if (cfMarkdown) {
      const truncated = cfMarkdown.length > maxChars;
      const markdown = truncated
        ? `${cfMarkdown.slice(0, maxChars).trimEnd()}\n\n...[truncated]`
        : cfMarkdown;
      return jsonResponse({
        ok: true,
        url: targetUrl,
        title: targetUrl,
        method: "cf-browser-rendering",
        contentType: "text/markdown",
        truncated,
        charCount: markdown.length,
        markdown,
      });
    }

    // Fallback 2: Jina Reader API (https://r.jina.ai/<url>)
    const jinaMarkdown = await fetchViaJinaReader(targetUrl, remaining());
    const truncated = jinaMarkdown.length > maxChars;
    const markdown = truncated
      ? `${jinaMarkdown.slice(0, maxChars).trimEnd()}\n\n...[truncated]`
      : jinaMarkdown;

    return jsonResponse({
      ok: true,
      url: targetUrl,
      title: extractTitleFromReaderMarkdown(markdown) || targetUrl,
      method: "jina-reader",
      contentType: "text/markdown",
      truncated,
      charCount: markdown.length,
      markdown,
    });
  } catch (err) {
    const isTimeout =
      String(err?.name || "") === "AbortError" || /timed out/i.test(String(err?.message || err));
    return jsonResponse(
      {
        ok: false,
        url: targetUrl,
        error: isTimeout
          ? "Page read exceeded 8s timeout."
          : String(err?.message || "Failed to extract target page."),
      },
      isTimeout ? 504 : 502
    );
  }
}

function extractTitleFromReaderMarkdown(markdown) {
  const titleLine = /^Title:\s*(.+)$/m.exec(markdown);
  if (titleLine) return titleLine[1].trim();
  const h1Line = /^#\s+(.+)$/m.exec(markdown);
  return h1Line ? h1Line[1].trim() : "";
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "Authorization, Content-Type",
          "Access-Control-Max-Age": "86400",
        },
      });
    }

    if (request.method !== "GET") {
      return jsonResponse({ ok: false, error: "Method not allowed. Use GET." }, 405);
    }

    const auth = isAuthorized(request, env);
    if (!auth.ok) {
      return jsonResponse({ ok: false, error: auth.error }, auth.status);
    }

    const url = new URL(request.url);
    if (url.pathname === "/search") {
      return handleSearch(url, env);
    }
    if (url.pathname === "/read") {
      return handleRead(url, env);
    }
    if (url.pathname === "/health") {
      return jsonResponse({ ok: true, service: "web-search-reader-proxy" });
    }

    return jsonResponse(
      {
        ok: false,
        error: "Unknown route. Supported endpoints: GET /search?q=... and GET /read?url=...",
      },
      404
    );
  },
};
