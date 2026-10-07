// Admin API: user management + analytics. Requires the caller to hold the 'admin' role.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
const ROLES = ["user", "editor", "admin"];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Not authenticated" }, 401);
    const url = Deno.env.get("SUPABASE_URL")!;
    const userClient = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: u } = await userClient.auth.getUser();
    if (!u.user) return json({ error: "Not authenticated" }, 401);
    const { data: isAdmin } = await userClient.rpc("has_role", { _user_id: u.user.id, _role: "admin" });
    if (!isAdmin) return json({ error: "Admin access required" }, 403);

    const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const body = await req.json().catch(() => ({}));
    const action = body?.action;

    if (action === "list_users") {
      const { data: list, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 500 });
      if (error) throw error;
      const [{ data: roles }, { data: profiles }, { data: usage }] = await Promise.all([
        admin.from("user_roles").select("user_id, role"),
        admin.from("profiles").select("user_id, display_name, suspended"),
        admin.from("daily_usage").select("user_id, request_count"),
      ]);
      const users = list.users.map((x) => ({
        id: x.id,
        email: x.email,
        created_at: x.created_at,
        last_sign_in_at: x.last_sign_in_at,
        display_name: profiles?.find((p) => p.user_id === x.id)?.display_name ?? null,
        suspended: profiles?.find((p) => p.user_id === x.id)?.suspended ?? false,
        roles: (roles ?? []).filter((r) => r.user_id === x.id).map((r) => r.role),
        requests: (usage ?? []).filter((r) => r.user_id === x.id).reduce((s, r) => s + r.request_count, 0),
      }));
      return json({ users });
    }

    const target = typeof body?.user_id === "string" ? body.user_id : "";
    if (["set_role", "suspend", "delete"].includes(action) && !target) return json({ error: "user_id required" }, 400);
    if (["suspend", "delete"].includes(action) && target === u.user.id) {
      return json({ error: "You cannot suspend or delete your own account" }, 400);
    }

    if (action === "set_role") {
      const role = body?.role;
      if (!ROLES.includes(role)) return json({ error: "Invalid role" }, 400);
      if (target === u.user.id && role !== "admin") return json({ error: "You cannot remove your own admin role" }, 400);
      await admin.from("user_roles").delete().eq("user_id", target).in("role", ROLES);
      const { error } = await admin.from("user_roles").insert({ user_id: target, role });
      if (error) throw error;
      return json({ ok: true });
    }

    if (action === "suspend") {
      const suspended = !!body?.suspended;
      const { error } = await admin.from("profiles").update({ suspended }).eq("user_id", target);
      if (error) throw error;
      await admin.auth.admin.updateUserById(target, { ban_duration: suspended ? "876000h" : "none" });
      return json({ ok: true });
    }

    if (action === "delete") {
      const { error } = await admin.auth.admin.deleteUser(target);
      if (error) throw error;
      return json({ ok: true });
    }

    if (action === "analytics") {
      const today = new Date().toISOString().slice(0, 10);
      const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
      const [usageWeek, msgs, keys, docs] = await Promise.all([
        admin.from("daily_usage").select("user_id, usage_date, request_count").gte("usage_date", weekAgo),
        admin.from("messages").select("content, role, created_at").gte("created_at", new Date(Date.now() - 30 * 864e5).toISOString()).limit(10000),
        admin.from("user_api_keys").select("provider, updated_at"),
        admin.from("documents").select("status"),
      ]);
      const uw = usageWeek.data ?? [];
      const activeToday = new Set(uw.filter((r) => r.usage_date === today && r.request_count > 0).map((r) => r.user_id)).size;
      const activeWeek = new Set(uw.filter((r) => r.request_count > 0).map((r) => r.user_id)).size;
      const requestsWeek = uw.reduce((s, r) => s + r.request_count, 0);
      const byDay: Record<string, number> = {};
      for (const r of uw) byDay[r.usage_date] = (byDay[r.usage_date] ?? 0) + r.request_count;
      const tokens = Math.round((msgs.data ?? []).reduce((s, m) => s + (m.content?.length ?? 0), 0) / 4);
      const providers: Record<string, number> = {};
      for (const k of keys.data ?? []) providers[k.provider] = (providers[k.provider] ?? 0) + 1;
      const d = docs.data ?? [];
      const docErrors = d.filter((x) => x.status === "error").length;
      return json({
        active_today: activeToday,
        active_week: activeWeek,
        requests_week: requestsWeek,
        requests_by_day: Object.entries(byDay).sort().map(([date, count]) => ({ date, count })),
        estimated_tokens_30d: tokens,
        api_keys_by_provider: providers,
        documents_total: d.length,
        document_error_rate: d.length ? docErrors / d.length : 0,
      });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Unknown error" }, 500);
  }
});
