// Image generation edge function
// Supports: Lovable AI (Gemini image models) and Qwen (Dashscope API)
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const LOVABLE_IMAGE_MODELS = new Set([
  "openai/gpt-image-2",
  "google/gemini-3-pro-image",
  "google/gemini-3.1-flash-image",
  "google/gemini-3.1-flash-lite-image",
]);
const DEFAULT_IMAGE_MODEL = "openai/gpt-image-2";

function jsonRes(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function imageBody(prompt: string, model: string) {
  if (model === "google/gemini-3.1-flash-lite-image") {
    return {
      model,
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
    };
  }
  if (model.startsWith("google/")) {
    return {
      model,
      messages: [{ role: "user", content: prompt }],
      modalities: ["image", "text"],
    };
  }
  return { model, prompt, size: "1024x1024", quality: "low", n: 1 };
}

async function generateWithLovable(prompt: string, model: string, apiKey: string) {
  const resp = await fetch("https://ai.gateway.lovable.dev/v1/images/generations", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(imageBody(prompt, model)),
  });

  if (!resp.ok) {
    const txt = await resp.text().catch(() => "");
    if (resp.status === 429) throw { status: 429, message: "Rate limit exceeded. Please try again later." };
    if (resp.status === 402) throw { status: 402, message: "AI credits exhausted. Add credits in Settings → Workspace → Usage." };
    let gatewayMessage = "";
    try {
      const parsed = JSON.parse(txt) as { error?: { message?: string }; message?: string };
      gatewayMessage = parsed.error?.message || parsed.message || "";
    } catch {
      gatewayMessage = txt;
    }
    throw {
      status: resp.status,
      message: gatewayMessage.slice(0, 500) || `Image provider failed (${resp.status}).`,
    };
  }

  const data = await resp.json() as {
    data?: Array<{ b64_json?: string; url?: string }>;
    error?: { message?: string };
    message?: string;
    choices?: Array<{ message?: { content?: string } }>;
  };
  const images: string[] = (data.data ?? [])
    .map((d: { b64_json?: string; url?: string }) =>
      d.b64_json ? `data:image/png;base64,${d.b64_json}` : d.url,
    )
    .filter(Boolean);

  if (!images.length) {
    const providerMessage =
      data.error?.message ||
      data.message ||
      data.choices?.[0]?.message?.content;
    throw {
      status: 400,
      message: providerMessage ||
        "The image provider returned no image. The prompt may have been blocked by its safety or copyrighted-content policy; try describing an original scene without named characters, franchises, or real people.",
    };
  }

  return { images, text: "", provider: "lovable", model };
}

async function generateWithQwen(prompt: string, model: string, apiKey: string, size: string, n: number) {
  // Dashscope API — compatible REST endpoint
  const resp = await fetch("https://dashscope.aliyuncs.com/api/v1/services/aigc/text2image/image-synthesis", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "X-DashScope-Async": "enable",
    },
    body: JSON.stringify({
      model: model || "wanx-v1",
      input: { prompt },
      parameters: { size: size || "1024*1024", n: Math.min(n || 1, 4) },
    }),
  });

  if (!resp.ok) {
    const txt = await resp.text().catch(() => "");
    throw { status: resp.status, message: `Qwen API error: ${txt.slice(0, 300)}` };
  }

  const data = await resp.json();
  const taskId = data.output?.task_id;
  if (!taskId) throw { status: 500, message: "No task ID returned from Qwen API" };

  // Poll for result (max 120s)
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const poll = await fetch(`https://dashscope.aliyuncs.com/api/v1/tasks/${taskId}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!poll.ok) continue;
    const result = await poll.json();
    const status = result.output?.task_status;
    if (status === "SUCCEEDED") {
      const results = result.output?.results || [];
      return {
        images: results.map((r: { url: string }) => r.url),
        text: "",
        provider: "qwen",
        model: model || "wanx-v1",
      };
    }
    if (status === "FAILED") {
      throw { status: 500, message: result.output?.message || "Qwen image generation failed" };
    }
  }
  throw { status: 504, message: "Qwen image generation timed out" };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
    const LOVABLE_API_KEY = Deno.env.get("LOVABLE_API_KEY");
    const DASHSCOPE_API_KEY = Deno.env.get("DASHSCOPE_API_KEY");

    // Auth
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return jsonRes({ error: "Not authenticated" }, 401);
    const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: userData, error: userErr } = await supabase.auth.getUser();
    if (userErr || !userData.user) return jsonRes({ error: "Not authenticated" }, 401);

    // Rate limit
    const { data: usage, error: usageErr } = await supabase.rpc("check_and_increment_daily_usage");
    if (usageErr) return jsonRes({ error: "Usage check failed" }, 500);
    const row = Array.isArray(usage) ? usage[0] : usage;
    if (!row?.allowed) {
      return jsonRes({
        error: `Daily limit reached (${row?.request_count}/${row?.daily_limit}).`,
        limit_reached: true,
      }, 429);
    }

    const body = await req.json();
    const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt) return jsonRes({ error: "prompt is required" }, 400);
    if (prompt.length > 2000) return jsonRes({ error: "Prompt too long (max 2000 chars)" }, 400);

    const provider = typeof body?.provider === "string" ? body.provider : "lovable";
    const size = typeof body?.size === "string" ? body.size : "1024*1024";
    const n = typeof body?.n === "number" ? body.n : 1;

    if (provider === "qwen") {
      if (!DASHSCOPE_API_KEY) {
        return jsonRes({ error: "Qwen/Dashscope API key not configured. Add it in project settings." }, 400);
      }
      const model = typeof body?.model === "string" ? body.model : "wanx-v1";
      const result = await generateWithQwen(prompt, model, DASHSCOPE_API_KEY, size, n);
      return jsonRes(result);
    }

    // Default: Lovable AI
    if (!LOVABLE_API_KEY) return jsonRes({ error: "LOVABLE_API_KEY not configured" }, 500);
    let model = typeof body?.model === "string" ? body.model : DEFAULT_IMAGE_MODEL;
    if (!LOVABLE_IMAGE_MODELS.has(model)) model = DEFAULT_IMAGE_MODEL;
    const result = await generateWithLovable(prompt, model, LOVABLE_API_KEY);
    return jsonRes(result);
  } catch (e: unknown) {
    const err = e as { status?: number; message?: string };
    console.error("generate-image error:", err);
    return jsonRes(
      { error: err?.message || "Unknown error" },
      err?.status || 500,
    );
  }
});
