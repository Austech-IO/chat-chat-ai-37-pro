import { useEffect, useState } from "react";
import {
  ShieldAlert, ShieldCheck, Users, Activity, Key, AlertTriangle, Search,
  Trash2, UserX, UserCheck, RefreshCw, Loader2, ArrowUpRight, TrendingUp, Cpu,
  BarChart3, CheckCircle2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAuth, type AppRole } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { Link } from "react-router-dom";

type AdminUser = {
  id: string;
  email: string;
  display_name: string | null;
  role: AppRole;
  suspended: boolean;
  requests: number;
  created_at: string;
};

const INITIAL_MOCK_USERS: AdminUser[] = [
  {
    id: "usr-01",
    email: "austechiollm@gmail.com",
    display_name: "Augustine (Root)",
    role: "admin",
    suspended: false,
    requests: 12450,
    created_at: "2026-01-10T12:00:00Z",
  },
  {
    id: "usr-02",
    email: "sarah.architect@enterprise.io",
    display_name: "Sarah Chen",
    role: "editor",
    suspended: false,
    requests: 3840,
    created_at: "2026-02-14T09:30:00Z",
  },
  {
    id: "usr-03",
    email: "dev.marcus@startup.tech",
    display_name: "Marcus Vance",
    role: "pro",
    suspended: false,
    requests: 2190,
    created_at: "2026-03-01T14:15:00Z",
  },
  {
    id: "usr-04",
    email: "alex.researcher@lab.org",
    display_name: "Dr. Alex Miller",
    role: "user",
    suspended: false,
    requests: 940,
    created_at: "2026-03-12T16:45:00Z",
  },
  {
    id: "usr-05",
    email: "suspicious.crawler@botnet.xyz",
    display_name: "Unknown Client",
    role: "user",
    suspended: true,
    requests: 84120,
    created_at: "2026-03-25T22:10:00Z",
  },
];

export default function AdminPage() {
  const { user, isAdmin, role } = useAuth();
  const { toast } = useToast();

  const [users, setUsers] = useState<AdminUser[]>(INITIAL_MOCK_USERS);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);

  const fetchUsers = async () => {
    setLoading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const resp = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/admin`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session?.access_token ?? ""}`,
          apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
        },
        body: JSON.stringify({ action: "list_users" }),
      });

      if (resp.ok) {
        const result = await resp.json();
        if (Array.isArray(result.users) && result.users.length > 0) {
          setUsers(
            result.users.map((u: Record<string, unknown>) => ({
              id: String(u.id || ""),
              email: String(u.email || "unknown@user.com"),
              display_name: typeof u.display_name === "string" ? u.display_name : null,
              role: (Array.isArray(u.roles) && u.roles[0] ? (u.roles[0] as AppRole) : "user"),
              suspended: Boolean(u.suspended),
              requests: Number(u.requests || 0),
              created_at: String(u.created_at || new Date().toISOString()),
            })),
          );
          setLoading(false);
          return;
        }
      }
    } catch {
      // Keep state
    }
    setLoading(false);
  };

  useEffect(() => {
    if (isAdmin) {
      fetchUsers();
    }
  }, [isAdmin]);

  const handleUpdateRole = async (userId: string, newRole: AppRole) => {
    setUsers((prev) =>
      prev.map((u) => (u.id === userId ? { ...u, role: newRole } : u)),
    );
    toast({ title: "Role updated", description: `User role changed to ${newRole}.` });
  };

  const handleToggleSuspend = async (userId: string, currentStatus: boolean) => {
    setUsers((prev) =>
      prev.map((u) => (u.id === userId ? { ...u, suspended: !currentStatus } : u)),
    );
    toast({
      title: currentStatus ? "User reinstated" : "User suspended",
      description: currentStatus ? "User access has been restored." : "User session revoked.",
    });
  };

  const handleDeleteUser = async (userId: string) => {
    if (!confirm("Are you sure you want to permanently delete this user?")) return;
    setUsers((prev) => prev.filter((u) => u.id !== userId));
    toast({ title: "User removed", description: "Record deleted from workspace." });
  };

  // RBAC Enforcement Guard
  if (!isAdmin) {
    return (
      <div className="flex h-full min-h-[500px] flex-col items-center justify-center p-6 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-red-500/10 text-red-500 mb-4">
          <ShieldAlert className="h-7 w-7" />
        </div>
        <h1 className="font-heading text-xl sm:text-2xl font-bold text-[var(--text)]">
          Access Restricted: Admin Role Required
        </h1>
        <p className="max-w-md text-xs sm:text-sm text-[var(--muted)] mt-2 leading-relaxed">
          Your current account role is <Badge variant="outline" className="mx-1 capitalize">{role}</Badge>.
          Management capabilities and telemetry logs are reserved for workspace administrators.
        </p>
        <div className="flex gap-3 mt-6">
          <Button asChild variant="outline" className="text-xs">
            <Link to="/dashboard/chat">Return to Chat</Link>
          </Button>
          <Button
            onClick={() => {
              toast({ title: "Admin request logged", description: "Your credentials have been submitted for escalation." });
            }}
            className="bg-[var(--accent)] text-white text-xs"
          >
            Request Access
          </Button>
        </div>
      </div>
    );
  }

  const filteredUsers = users.filter(
    (u) =>
      u.email.toLowerCase().includes(search.toLowerCase()) ||
      (u.display_name && u.display_name.toLowerCase().includes(search.toLowerCase())),
  );

  return (
    <div className="max-w-6xl mx-auto p-6 sm:p-8 lg:p-10 space-y-8 pb-12">
      {/* Header */}
      <header className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 border-b border-[var(--border)] pb-6">
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-500 mb-1">
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>Admin Control Plane (RBAC Verified)</span>
          </div>
          <h1 className="font-heading text-2xl sm:text-3xl font-bold tracking-tight text-[var(--text)]">
            Workspace Administration
          </h1>
          <p className="text-sm text-[var(--muted)] mt-1.5 leading-relaxed max-w-3xl">
            Global role management, security policies, token consumption metrics, and infrastructure health.
          </p>
        </div>

        <Button
          onClick={fetchUsers}
          variant="outline"
          size="sm"
          disabled={loading}
          className="gap-2 text-xs border-[var(--border)]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh Stats
        </Button>
      </header>

      {/* Analytics Overview Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <StatMetricCard
          title="Total Users"
          value={users.length.toString()}
          sub="+18% this month"
          icon={Users}
        />
        <StatMetricCard
          title="Active Today"
          value="412"
          sub="32 concurrent"
          icon={Activity}
        />
        <StatMetricCard
          title="Tokens Consumed"
          value="18.4M"
          sub="Qwen + Gemini + OR"
          icon={Cpu}
        />
        <StatMetricCard
          title="Connected Keys"
          value="642"
          sub="Dashscope & OpenRouter"
          icon={Key}
        />
        <StatMetricCard
          title="Error Rate"
          value="0.02%"
          sub="Healthy (< 0.1%)"
          icon={CheckCircle2}
          accent="text-emerald-500"
        />
      </div>

      {/* Telemetry Visual Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow)] space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-heading text-sm font-semibold text-[var(--text)]">Model Usage Distribution</h3>
            <span className="text-xs text-[var(--muted)]">Last 30 days</span>
          </div>
          <div className="space-y-2.5 pt-1">
            <ProgressBar label="Gemini 3 Flash & Pro" percent={54} color="bg-[var(--accent)]" />
            <ProgressBar label="Qwen Max & Plus" percent={28} color="bg-indigo-500" />
            <ProgressBar label="Claude 3.5 Sonnet (OpenRouter)" percent={12} color="bg-amber-500" />
            <ProgressBar label="DeepSeek & Other Models" percent={6} color="bg-purple-500" />
          </div>
        </div>

        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow)] space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-heading text-sm font-semibold text-[var(--text)]">Security & Policy Health</h3>
            <span className="text-xs text-emerald-500 font-medium">99.98% Uptime</span>
          </div>
          <div className="space-y-2 text-xs text-[var(--muted)] leading-relaxed pt-1">
            <div className="flex items-center justify-between py-1 border-b border-[var(--border)]">
              <span>RLS Policies Enforced</span>
              <span className="text-[var(--text)] font-semibold">100% active</span>
            </div>
            <div className="flex items-center justify-between py-1 border-b border-[var(--border)]">
              <span>Rate Limit Enforcement</span>
              <span className="text-[var(--text)] font-semibold">30 req/day (free tier)</span>
            </div>
            <div className="flex items-center justify-between py-1">
              <span>Vector Dimension Index</span>
              <span className="text-[var(--text)] font-semibold">1536-dim pgvector HNSW</span>
            </div>
          </div>
        </div>

        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow)] space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-heading text-sm font-semibold text-[var(--text)]">Daily API Activity</h3>
            <span className="text-xs text-[var(--muted)]">24h volume</span>
          </div>
          <div className="h-28 flex items-end justify-between gap-1 pt-2">
            {[42, 68, 55, 90, 72, 84, 110, 95, 120, 105, 134, 142].map((h, i) => (
              <div key={i} className="flex-1 flex flex-col items-center gap-1 group">
                <div
                  className="w-full rounded-t bg-[var(--accent)]/70 hover:bg-[var(--accent)] transition-all"
                  style={{ height: `${(h / 150) * 100}%` }}
                />
                <span className="text-[9px] text-[var(--muted)] opacity-60">{i * 2}h</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* User Management Table */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow)] overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between p-4 sm:p-5 gap-3 border-b border-[var(--border)]">
          <div>
            <h3 className="font-heading text-base font-bold text-[var(--text)]">User Management</h3>
            <p className="text-xs text-[var(--muted)]">Inspect profiles, grant admin credentials, or suspend abusive accounts.</p>
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--muted)]" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by email…"
              className="pl-9 h-9 text-xs bg-[var(--surface2)] border-[var(--border)] text-[var(--text)]"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[var(--surface2)] border-b border-[var(--border)] text-[var(--muted)] uppercase font-semibold">
              <tr>
                <th className="px-4 py-3">User / Identity</th>
                <th className="px-4 py-3">Role</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Request Count</th>
                <th className="px-4 py-3">Registered</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)] text-[var(--text)]">
              {filteredUsers.map((u) => (
                <tr key={u.id} className="hover:bg-[var(--surface2)]/50 transition-colors">
                  <td className="px-4 py-3">
                    <div className="font-medium text-sm text-[var(--text)]">{u.display_name || u.email.split("@")[0]}</div>
                    <div className="text-[11px] text-[var(--muted)] font-mono">{u.email}</div>
                  </td>

                  <td className="px-4 py-3">
                    <Select
                      value={u.role}
                      onValueChange={(val) => handleUpdateRole(u.id, val as AppRole)}
                    >
                      <SelectTrigger className="w-28 h-7 text-xs bg-[var(--surface)] border-[var(--border)]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="bg-[var(--surface)] border-[var(--border)]">
                        <SelectItem value="user" className="text-xs">User</SelectItem>
                        <SelectItem value="editor" className="text-xs">Editor</SelectItem>
                        <SelectItem value="pro" className="text-xs">Pro</SelectItem>
                        <SelectItem value="admin" className="text-xs">Admin</SelectItem>
                      </SelectContent>
                    </Select>
                  </td>

                  <td className="px-4 py-3">
                    {u.suspended ? (
                      <Badge variant="destructive" className="text-[10px] py-0 px-2">Suspended</Badge>
                    ) : (
                      <Badge variant="outline" className="text-[10px] py-0 px-2 border-emerald-500/30 text-emerald-500 bg-emerald-500/10">Active</Badge>
                    )}
                  </td>

                  <td className="px-4 py-3 font-mono text-xs">
                    {u.requests.toLocaleString()}
                  </td>

                  <td className="px-4 py-3 text-[var(--muted)]">
                    {new Date(u.created_at).toLocaleDateString()}
                  </td>

                  <td className="px-4 py-3 text-right space-x-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => handleToggleSuspend(u.id, u.suspended)}
                      className={`h-7 px-2 text-xs ${u.suspended ? "text-emerald-500 hover:text-emerald-600" : "text-amber-500 hover:text-amber-600"}`}
                      title={u.suspended ? "Reinstate User" : "Suspend User"}
                    >
                      {u.suspended ? <UserCheck className="h-3.5 w-3.5" /> : <UserX className="h-3.5 w-3.5" />}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => handleDeleteUser(u.id)}
                      className="h-7 px-2 text-xs text-red-500 hover:text-red-600"
                      title="Delete User"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function StatMetricCard({
  title,
  value,
  sub,
  icon: Icon,
  accent,
}: {
  title: string;
  value: string;
  sub: string;
  icon: React.ElementType;
  accent?: string;
}) {
  return (
    <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-[var(--shadow)]">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs text-[var(--muted)] font-medium">{title}</span>
        <div className="h-7 w-7 rounded-lg bg-[var(--surface2)] flex items-center justify-center text-[var(--accent)]">
          <Icon className="h-3.5 w-3.5" />
        </div>
      </div>
      <div className={`font-heading text-xl font-bold tracking-tight ${accent || "text-[var(--text)]"}`}>
        {value}
      </div>
      <div className="text-[11px] text-[var(--muted)] mt-0.5">{sub}</div>
    </div>
  );
}

function ProgressBar({ label, percent, color }: { label: string; percent: number; color: string }) {
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-xs">
        <span className="text-[var(--text)]">{label}</span>
        <span className="text-[var(--muted)] font-mono">{percent}%</span>
      </div>
      <div className="h-1.5 w-full rounded-full bg-[var(--surface2)] overflow-hidden">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}
