// Video generation edge function
// Supports: Qwen (Dashscope video API)
// Lovable AI doesn't have a video generation API, so video uses Qwen only
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

function jsonRes(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function generateVideoQwen(prompt: string, model: string, apiKey: string, size: string) {
  const resp = await fetch("https://dashscope.aliyuncs.com/api/v1/services/aigc/text2video/video-synthesis", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "X-DashScope-Async": "enable",
    },
    body: JSON.stringify({
      model: model || "wanx-video-v1",
      input: { prompt },
      parameters: { size: size || "1280*720" },
    }),
  });

  if (!resp.ok) {
    const txt = await resp.text().catch(() => "");
    throw { status: resp.status, message: `Qwen video API error: ${txt.slice(0, 300)}` };
  }

  const data = await resp.json();
  const taskId = data.output?.task_id;
  if (!taskId) throw { status: 500, message: "No task ID returned from Qwen video API" };

  // Poll for result (max 5 min)
  for (let i = 0; i < 150; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const poll = await fetch(`https://dashscope.aliyuncs.com/api/v1/tasks/${taskId}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!poll.ok) continue;
    const result = await poll.json();
    const status = result.output?.task_status;
    if (status === "SUCCEEDED") {
      const videoUrl = result.output?.video_url || result.output?.results?.[0]?.url;
      return {
        video_url: videoUrl,
        provider: "qwen",
        model: model || "wanx-video-v1",
      };
    }
    if (status === "FAILED") {
      throw { status: 500, message: result.output?.message || "Video generation failed" };
    }
  }
  throw { status: 504, message: "Video generation timed out (5 min)" };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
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
      return jsonRes({ error: `Daily limit reached (${row?.request_count}/${row?.daily_limit}).`, limit_reached: true }, 429);
    }

    const body = await req.json();
    const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt) return jsonRes({ error: "prompt is required" }, 400);
    if (prompt.length > 2000) return jsonRes({ error: "Prompt too long (max 2000 chars)" }, 400);

    if (!DASHSCOPE_API_KEY) {
      return jsonRes({
        error: "Video generation requires a Qwen/Dashscope API key. Please add your DASHSCOPE_API_KEY in project settings.",
      }, 400);
    }

    const model = typeof body?.model === "string" ? body.model : "wanx-video-v1";
    const size = typeof body?.size === "string" ? body.size : "1280*720";
    const result = await generateVideoQwen(prompt, model, DASHSCOPE_API_KEY, size);
    return jsonRes(result);
  } catch (e: unknown) {
    const err = e as { status?: number; message?: string };
    console.error("generate-video error:", err);
    return jsonRes({ error: err?.message || "Unknown error" }, err?.status || 500);
  }
});
