// Qwen content generation — text and image via Dashscope API
// Uses the user's own API key stored in user_api_keys table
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

async function getUserApiKey(
  supabaseUrl: string,
  userClient: ReturnType<typeof createClient>,
  userId: string,
  provider: string,
): Promise<string | null> {
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (serviceKey) {
    const adminClient = createClient(supabaseUrl, serviceKey);
    const { data: decryptedKey, error: rpcErr } = await adminClient.rpc(
      "get_decrypted_user_api_key",
      { p_user_id: userId, p_provider: provider },
    );
    if (!rpcErr) {
      return typeof decryptedKey === "string" && decryptedKey.length > 0 ? decryptedKey : null;
    }
  }

  const { data } = await userClient
    .from("user_api_keys")
    .select("api_key")
    .eq("provider", provider)
    .maybeSingle();
  return data?.api_key || null;
}

// Text generation with Qwen
async function generateText(prompt: string, model: string, apiKey: string, systemPrompt?: string) {
  const messages: Array<{ role: string; content: string }> = [];
  if (systemPrompt) messages.push({ role: "system", content: systemPrompt });
  messages.push({ role: "user", content: prompt });

  const resp = await fetch("https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: model || "qwen-plus",
      messages,
    }),
  });

  if (!resp.ok) {
    const txt = await resp.text().catch(() => "");
    throw { status: resp.status, message: `Qwen API error: ${txt.slice(0, 300)}` };
  }

  const data = await resp.json();
  const content = data.choices?.[0]?.message?.content || "";
  return { text: content, model: model || "qwen-plus", provider: "qwen" };
}

// Image generation with Qwen (async polling)
async function generateImage(prompt: string, model: string, apiKey: string, size: string, n: number) {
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
    throw { status: resp.status, message: `Qwen image API error: ${txt.slice(0, 300)}` };
  }

  const data = await resp.json();
  const taskId = data.output?.task_id;
  if (!taskId) throw { status: 500, message: "No task ID returned from Qwen API" };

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

    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return jsonRes({ error: "Not authenticated" }, 401);

    const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: userData, error: userErr } = await supabase.auth.getUser();
    if (userErr || !userData.user) return jsonRes({ error: "Not authenticated" }, 401);

    // Get user's Dashscope key (decrypted server-side from pgcrypto ciphertext)
    const apiKey = await getUserApiKey(SUPABASE_URL, supabase, userData.user.id, "dashscope");
    if (!apiKey) {
      return jsonRes({ error: "Dashscope API key not configured. Go to Settings to add it." }, 400);
    }

    const body = await req.json();
    const type = typeof body?.type === "string" ? body.type : "text";
    const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt) return jsonRes({ error: "prompt is required" }, 400);
    if (prompt.length > 4000) return jsonRes({ error: "Prompt too long (max 4000 chars)" }, 400);

    if (type === "image") {
      const model = typeof body?.model === "string" ? body.model : "wanx-v1";
      const size = typeof body?.size === "string" ? body.size : "1024*1024";
      const n = typeof body?.n === "number" ? body.n : 1;
      const result = await generateImage(prompt, model, apiKey, size, n);
      return jsonRes(result);
    }

    // Default: text
    const model = typeof body?.model === "string" ? body.model : "qwen-plus";
    const systemPrompt = typeof body?.system === "string" ? body.system : undefined;
    const result = await generateText(prompt, model, apiKey, systemPrompt);
    return jsonRes(result);
  } catch (e: unknown) {
    const err = e as { status?: number; message?: string };
    console.error("qwen-generate error:", err);
    return jsonRes({ error: err?.message || "Unknown error" }, err?.status || 500);
  }
});
