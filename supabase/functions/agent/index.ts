// Specialized agent runner: each agent+task has its own system prompt.
// Streams plain text deltas from the Lovable AI Gateway Responses API.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
  "Access-Control-Expose-Headers": "X-Lovable-AIG-Run-ID",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const AGENTS: Record<string, { base: string; tasks: Record<string, string> }> = {
  career: {
    base: "You are an expert career coach and recruiter.",
    tasks: {
      resume: "Parse the resume provided. Output: a structured breakdown (contact, summary, experience, skills, education), then strengths, gaps, and 5 concrete improvements with rewritten bullet examples.",
      interview: "Run an interview prep simulation. Given the role/context, ask 5 realistic interview questions (mix behavioral and technical) with what a strong answer covers and a sample STAR answer for the first two.",
      optimize: "Give career optimization advice: positioning, target roles, skill roadmap for 90 days, and networking actions.",
    },
  },
  research: {
    base: "You are a rigorous research analyst. Distinguish facts from inference; flag uncertainty.",
    tasks: {
      synthesize: "Synthesize the provided material into a coherent brief with themes, agreements, contradictions, and open questions.",
      search: "Answer the research question using the user's documents (provided as context) and your knowledge. Cite documents as [Source N]. Note that live web results are not available and state your knowledge limits.",
      summary: "Produce an executive summary (5 bullets), key takeaways, and recommended next steps.",
    },
  },
  marketing: {
    base: "You are a senior growth marketer and copywriter.",
    tasks: {
      campaign: "Build a multi-channel campaign: goal, audience, core message, and assets for email, social (LinkedIn, X, Instagram), paid ads, and landing page headline, with a 2-week schedule.",
      voice: "Analyze the brand voice from the sample, define voice attributes (do/don't), then rewrite the provided copy aligned to that voice.",
      copy: "Generate 10 varied copy ideas (headlines, hooks, CTAs) for the brief, grouped by angle.",
    },
  },
  email: {
    base: "You are an expert business communicator who writes clear, effective emails.",
    tasks: {
      tone: "Rewrite the email in the requested tone. Return the subject line and body only.",
      reply: "Draft 3 quick reply options (short, medium, detailed) to the email provided.",
      followup: "Write an automated follow-up sequence of 3 emails (day 3, day 7, day 14) with subjects, each shorter and more direct than the last.",
    },
  },
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const KEY = Deno.env.get("LOVABLE_API_KEY");
    if (!KEY) return json({ error: "AI is not configured" }, 500);
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Not authenticated" }, 401);
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: u } = await supabase.auth.getUser();
    if (!u.user) return json({ error: "Not authenticated" }, 401);

    const { data: prof } = await supabase.from("profiles").select("suspended").eq("user_id", u.user.id).maybeSingle();
    if (prof?.suspended) return json({ error: "Your account is suspended." }, 403);

    const body = await req.json().catch(() => ({}));
    const agent = AGENTS[body?.agent];
    const task = agent?.tasks[body?.task];
    const input = typeof body?.input === "string" ? body.input.slice(0, 20000) : "";
    const extra = typeof body?.extra === "string" ? body.extra.slice(0, 500) : "";
    if (!agent || !task) return json({ error: "Unknown agent or task" }, 400);
    if (!input.trim()) return json({ error: "Please provide some input" }, 400);

    const { data: usage } = await supabase.rpc("check_and_increment_daily_usage");
    const row = Array.isArray(usage) ? usage[0] : usage;
    if (row && !row.allowed) return json({ error: `Daily limit reached (${row.request_count}/${row.daily_limit}).` }, 429);

    const upstream = await fetch("https://ai.gateway.lovable.dev/v1/responses", {
      method: "POST",
      signal: req.signal,
      headers: {
        "Content-Type": "application/json",
        "Lovable-API-Key": KEY,
        "X-Lovable-AIG-SDK": "fetch",
      },
      body: JSON.stringify({
        model: "openai/gpt-6-astra",
        stream: true,
        store: false,
        reasoning: { effort: "low" },
        instructions: `${agent.base}\n\nTask: ${task}\nUse clear markdown formatting.`,
        input: [{ role: "user", content: extra ? `${extra}\n\n${input}` : input }],
      }),
    });

    if (!upstream.ok || !upstream.body) {
      const t = await upstream.text().catch(() => "");
      let msg = "The AI service failed. Please try again.";
      try { msg = JSON.parse(t)?.message ?? JSON.parse(t)?.error?.message ?? msg; } catch { /* keep */ }
      if (upstream.status === 429) msg = "Too many requests right now. Please wait a moment.";
      if (upstream.status === 402) msg = "AI credits are exhausted for this workspace.";
      return json({ error: msg }, upstream.status >= 500 ? 502 : upstream.status);
    }

    const runId = upstream.headers.get("X-Lovable-AIG-Run-ID");
    const enc = new TextEncoder();
    const dec = new TextDecoder();
    const stream = new ReadableStream({
      async start(controller) {
        const reader = upstream.body!.getReader();
        let buf = "";
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let i;
            while ((i = buf.indexOf("\n")) >= 0) {
              const line = buf.slice(0, i).trim();
              buf = buf.slice(i + 1);
              if (!line.startsWith("data:")) continue;
              const data = line.slice(5).trim();
              if (!data || data === "[DONE]") continue;
              try {
                const ev = JSON.parse(data);
                if (ev.type === "response.output_text.delta" && ev.delta) controller.enqueue(enc.encode(ev.delta));
                if (ev.type === "error" || ev.type === "response.failed") {
                  controller.enqueue(enc.encode("\n\n⚠️ The AI could not complete this request."));
                }
              } catch { /* partial */ }
            }
          }
        } catch (e) {
          console.warn("agent stream aborted:", e);
        }
        controller.close();
      },
    });
    const headers: Record<string, string> = { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" };
    if (runId) headers["X-Lovable-AIG-Run-ID"] = runId;
    return new Response(stream, { headers });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Unknown error" }, 500);
  }
});
