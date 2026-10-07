// Server-side embedding helper. Returns the same 1536-dim local embedding used for documents.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { embedOne } from "../_shared/localEmbed.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Not authenticated" }, 401);
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: u } = await supabase.auth.getUser();
    if (!u.user) return json({ error: "Not authenticated" }, 401);
    const body = await req.json();
    const text = typeof body?.text === "string" ? body.text.slice(0, 8000) : "";
    if (!text.trim()) return json({ error: "text required" }, 400);
    return json({ embedding: embedOne(text) });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Unknown" }, 500);
  }
});
