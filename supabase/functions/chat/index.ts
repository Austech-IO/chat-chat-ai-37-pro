// Streaming chat edge function with memory retrieval, RAG hybrid search, and citations.
// Routes to: Lovable AI Gateway, Qwen (Dashscope), or OpenRouter (per-user key).
// Emits a single non-model SSE event `event: context` before model tokens with citations + memories.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { embedOne } from "../_shared/localEmbed.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
  "Access-Control-Expose-Headers":
    "X-Model-Used, X-Mode, X-Tone, X-Usage-Count, X-Usage-Limit, X-Provider",
};

// Provider routing —————————————————————————————————————————
type Provider = "lovable" | "qwen" | "openrouter";

const QWEN_MODELS = new Set(["qwen-plus", "qwen-turbo", "qwen-max"]);
const OPENROUTER_MODELS = new Set([
  "anthropic/claude-sonnet",
  "anthropic/claude-opus",
  "deepseek/deepseek-chat",
  "deepseek/deepseek-reasoner",
  "x-ai/grok-2",
  "google/gemini-pro-1.5",
  "openai/gpt-4o",
  "openai/gpt-4o-mini",
]);
const LOVABLE_MODELS = new Set([
  "google/gemini-3-flash-preview",
  "google/gemini-2.5-pro",
  "google/gemini-2.5-flash",
  "openai/gpt-5",
  "openai/gpt-5-mini",
]);

// Custom OpenRouter model IDs are sent as "or:<vendor/model>".
const CUSTOM_OR = /^or:[a-zA-Z0-9._-]+\/[a-zA-Z0-9._:-]+$/;

function pickProvider(model: string): Provider {
  if (QWEN_MODELS.has(model)) return "qwen";
  if (OPENROUTER_MODELS.has(model) || CUSTOM_OR.test(model)) return "openrouter";
  return "lovable";
}

function isAllowed(model: string): boolean {
  return LOVABLE_MODELS.has(model) || QWEN_MODELS.has(model) || OPENROUTER_MODELS.has(model) || CUSTOM_OR.test(model);
}

function buildSystemPrompt(
  mode: string,
  tone: string,
  memories: Array<{ title: string; content: string; memory_type: string }>,
  citations: Array<{ file_name: string; page_number: number | null; content: string }>,
) {
  const base =
    "You are a highly capable AI assistant with access to the user's long-term memory and their uploaded documents. Provide accurate, complete, and well-structured answers. Be specific. Cite documents when you use them.";
  const toneRules: Record<string, string> = {
    polite: "Tone: friendly, warm, helpful.",
    neutral: "Tone: concise, professional, neutral.",
    blunt: "Tone: direct and minimal. No pleasantries.",
  };
  const modeRules: Record<string, string> = {
    dev: "MODE: DEV. Return ONLY valid raw code. No prose, no markdown fences.",
    regular:
      "MODE: REGULAR. Clear, well-structured explanations with markdown when helpful. When using markdown tables, keep them compact with 2-3 essential columns or key-value pairs for narrow viewports.",
  };

  const memBlock = memories.length
    ? `\n\n## User Memory (long-term context — apply silently)\n${memories
        .map((m) => `- [${m.memory_type}] ${m.title}: ${m.content}`)
        .join("\n")}`
    : "";

  const docBlock = citations.length
    ? `\n\n## Document Context (cite as [Source N] when used)\n${citations
        .map(
          (c, i) =>
            `[Source ${i + 1}] ${c.file_name}${c.page_number ? ` (p.${c.page_number})` : ""}\n${c.content.slice(0, 1200)}`,
        )
        .join("\n\n")}`
    : "";

  return [base, modeRules[mode] ?? modeRules.regular, toneRules[tone] ?? toneRules.neutral, memBlock, docBlock].join(
    "\n\n",
  );
}

// ————————————————————————————————————————————————————————————

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const LOVABLE_API_KEY = Deno.env.get("LOVABLE_API_KEY");
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
    if (!LOVABLE_API_KEY) {
      return new Response(JSON.stringify({ error: "LOVABLE_API_KEY missing" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Not authenticated" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: userData, error: userErr } = await supabase.auth.getUser();
    if (userErr || !userData.user) {
      return new Response(JSON.stringify({ error: "Not authenticated" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const body = await req.json();
    const messages = Array.isArray(body?.messages) ? body.messages : [];
    const mode = typeof body?.mode === "string" ? body.mode : "regular";
    const tone = typeof body?.tone === "string" ? body.tone : "neutral";
    let model = typeof body?.model === "string" ? body.model : "google/gemini-3-flash-preview";
    const useMemory = body?.useMemory !== false;
    const useRag = body?.useRag !== false;
    if (!isAllowed(model)) model = "google/gemini-3-flash-preview";

    if (messages.length === 0) {
      return new Response(JSON.stringify({ error: "messages required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Suspended accounts cannot chat
    const { data: prof } = await supabase.from("profiles").select("suspended").eq("user_id", userData.user.id).maybeSingle();
    if (prof?.suspended) {
      return new Response(JSON.stringify({ error: "Your account is suspended. Contact an administrator." }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Usage limit
    const { data: usage, error: usageErr } = await supabase.rpc("check_and_increment_daily_usage");
    if (usageErr) {
      return new Response(JSON.stringify({ error: "Usage check failed" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const row = Array.isArray(usage) ? usage[0] : usage;
    if (!row?.allowed) {
      return new Response(
        JSON.stringify({
          error: `Daily limit reached (${row?.request_count}/${row?.daily_limit}).`,
          limit_reached: true,
          count: row?.request_count,
          limit: row?.daily_limit,
        }),
        { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // —— Retrieve memory + RAG context ——
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    const queryText: string = lastUser?.content ?? "";

    let memories: Array<{ title: string; content: string; memory_type: string; similarity: number }> = [];
    let citations: Array<{
      id: string;
      document_id: string;
      file_name: string;
      page_number: number | null;
      content: string;
      score: number;
      similarity: number;
    }> = [];

    if (queryText && (useMemory || useRag)) {
      try {
        const embedding = embedOne(queryText.slice(0, 8000));
        if (useMemory) {
          const { data: mem } = await supabase.rpc("match_memories", {
            query_embedding: JSON.stringify(embedding),
            match_count: 5,
            min_similarity: 0.3,
          });
          memories = (mem as typeof memories) ?? [];
        }
        if (useRag) {
          const { data: cit, error: citErr } = await supabase.rpc("match_document_chunks", {
            query_embedding: JSON.stringify(embedding),
            query_text: queryText.slice(0, 500),
            match_count: 6,
            min_similarity: 0.15,
          });
          if (citErr) console.warn("rag rpc error:", citErr.message);
          citations = (cit as typeof citations) ?? [];
        }
      } catch (e) {
        console.warn("retrieval failed:", e);
      }
    }

    const systemPrompt = buildSystemPrompt(mode, tone, memories, citations);
    const provider = pickProvider(model);

    // —— Provider call ——
    let upstream: Response | null = null;
    let lastErr = "";

    const tryFetch = async (url: string, headers: Record<string, string>, modelName: string) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        upstream = await fetch(url, {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: modelName,
            stream: true,
            messages: [{ role: "system", content: systemPrompt }, ...messages],
          }),
        });
        if (upstream.ok || upstream.status < 500) break;
        lastErr = await upstream.text().catch(() => "");
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
      }
    };

    const resolveUserProviderKey = async (keyProvider: "dashscope" | "openrouter"): Promise<string | null> => {
      const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
      if (serviceKey) {
        const adminClient = createClient(SUPABASE_URL, serviceKey);
        const { data: decryptedKey, error: rpcErr } = await adminClient.rpc(
          "get_decrypted_user_api_key",
          { p_user_id: userData.user.id, p_provider: keyProvider },
        );
        if (!rpcErr) {
          return typeof decryptedKey === "string" && decryptedKey.length > 0 ? decryptedKey : null;
        }
      }

      const { data: keyRow } = await supabase
        .from("user_api_keys")
        .select("api_key")
        .eq("user_id", userData.user.id)
        .eq("provider", keyProvider)
        .maybeSingle();
      return keyRow?.api_key || null;
    };

    if (provider === "qwen") {
      const dashscopeKey = await resolveUserProviderKey("dashscope");
      if (!dashscopeKey) {
        return new Response(
          JSON.stringify({ error: "Qwen requires a Dashscope API key. Add it in Settings." }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }
      await tryFetch(
        "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
        { Authorization: `Bearer ${dashscopeKey}` },
        model,
      );
    } else if (provider === "openrouter") {
      const openrouterKey = await resolveUserProviderKey("openrouter");
      if (!openrouterKey) {
        return new Response(
          JSON.stringify({ error: "This model requires an OpenRouter API key. Add it in Settings." }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }
      await tryFetch(
        "https://openrouter.ai/api/v1/chat/completions",
        {
          Authorization: `Bearer ${openrouterKey}`,
          "HTTP-Referer": "https://austech.ai",
          "X-Title": "Austech AI Workspace",
        },
        model.startsWith("or:") ? model.slice(3) : model,
      );
    } else {
      await tryFetch(
        "https://ai.gateway.lovable.dev/v1/chat/completions",
        { Authorization: `Bearer ${LOVABLE_API_KEY}` },
        model,
      );
    }

    if (!upstream || !upstream.ok) {
      const status = upstream?.status ?? 500;
      const friendly =
        status === 429
          ? "Rate limit exceeded. Please wait and try again."
          : status === 402
            ? "AI credits exhausted."
            : status >= 500
              ? "AI service is temporarily unavailable."
              : `AI gateway error (${status})`;
      return new Response(JSON.stringify({ error: friendly, upstream: lastErr.slice(0, 300) }), {
        status: 502,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // —— Compose stream: prepend a `context` SSE event with citations + memories, then forward model stream ——
    const contextPayload = JSON.stringify({
      memories: memories.map((m) => ({
        title: m.title,
        memory_type: m.memory_type,
        similarity: Number(m.similarity?.toFixed(3) ?? 0),
      })),
      citations: citations.map((c) => ({
        id: c.id,
        document_id: c.document_id,
        file_name: c.file_name,
        page_number: c.page_number,
        snippet: c.content.slice(0, 280),
        score: Number(c.score?.toFixed(3) ?? 0),
        similarity: Number(c.similarity?.toFixed(3) ?? 0),
      })),
    });

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        controller.enqueue(encoder.encode(`event: context\ndata: ${contextPayload}\n\n`));
        const reader = upstream!.body!.getReader();
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            controller.enqueue(value);
          }
        } catch (e) {
          controller.error(e);
          return;
        }
        controller.close();
      },
    });

    return new Response(stream, {
      headers: {
        ...corsHeaders,
        "Content-Type": "text/event-stream",
        "X-Model-Used": model,
        "X-Mode": mode,
        "X-Tone": tone,
        "X-Provider": provider,
        "X-Usage-Count": String(row.request_count),
        "X-Usage-Limit": String(row.daily_limit),
      },
    });
  } catch (e) {
    console.error("chat error:", e);
    return new Response(JSON.stringify({ error: e instanceof Error ? e.message : "Unknown error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
