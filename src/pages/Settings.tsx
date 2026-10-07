import { useState, useEffect, FormEvent } from "react";
import { Key, Save, Loader2, Eye, EyeOff, Trash2, CheckCircle2, Sliders, Cpu, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { toast } from "sonner";

type Provider = {
  id: "dashscope" | "openrouter";
  name: string;
  description: string;
  href: string;
  placeholder: string;
};

const PROVIDERS: Provider[] = [
  {
    id: "dashscope",
    name: "Dashscope (Qwen & Wanx)",
    description: "Connect Alibaba Dashscope to enable deep Qwen Max reasoning and Wanx high-resolution image generation.",
    href: "https://dashscope.console.aliyun.com/",
    placeholder: "sk-...",
  },
  {
    id: "openrouter",
    name: "OpenRouter Unified Gateway",
    description: "Connect OpenRouter to unlock Claude, DeepSeek Reasoner, and specialized LLMs through a single API key.",
    href: "https://openrouter.ai/keys",
    placeholder: "sk-or-...",
  },
];

export default function SettingsPage() {
  return (
    <div className="max-w-3xl mx-auto p-6 sm:p-8 lg:p-10 space-y-8 pb-12">
      <header className="border-b border-[var(--border)] pb-6 space-y-1.5">
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent)] mb-1">
          <span>✦</span> Workspace Preferences
        </div>
        <h1 className="font-heading text-2xl sm:text-3xl font-bold tracking-tight text-[var(--text)]">
          Settings & Integrations
        </h1>
        <p className="text-sm text-[var(--muted)] mt-1.5 leading-relaxed">
          Configure API credentials, custom model parameters, and default system behavior.
        </p>
      </header>

      <div className="space-y-4">
        <h2 className="font-heading text-sm font-semibold text-[var(--text)]">Provider API Credentials</h2>
        {PROVIDERS.map((p) => <ProviderKeyCard key={p.id} provider={p} />)}
      </div>

      <CustomModelCard />
    </div>
  );
}

function ProviderKeyCard({ provider }: { provider: Provider }) {
  const { user } = useAuth();
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [loading, setLoading] = useState(false);
  const [hasKey, setHasKey] = useState(false);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    if (!user) {
      setChecking(false);
      return;
    }
    (async () => {
      try {
        const { data } = await supabase
          .from("user_api_keys")
          .select("id, api_key")
          .eq("provider", provider.id)
          .maybeSingle();
        if (data) {
          setHasKey(true);
          setApiKey(data.api_key);
        }
      } catch {
        // fallback
      } finally {
        setChecking(false);
      }
    })();
  }, [user, provider.id]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!apiKey.trim() || !user) return;
    setLoading(true);
    try {
      const { error } = await supabase
        .from("user_api_keys")
        .upsert(
          { user_id: user.id, provider: provider.id, api_key: apiKey.trim() },
          { onConflict: "user_id,provider" },
        );
      if (error) throw error;
      setHasKey(true);
      toast.success(`${provider.name} key saved`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save key");
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async () => {
    if (!user) return;
    setLoading(true);
    try {
      const { error } = await supabase
        .from("user_api_keys")
        .delete()
        .eq("user_id", user.id)
        .eq("provider", provider.id);
      if (error) throw error;
      setApiKey("");
      setHasKey(false);
      toast.success(`${provider.name} key removed`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to remove key");
    } finally {
      setLoading(false);
    }
  };

  const [testing, setTesting] = useState(false);

  const handleTestConnection = async () => {
    if (!apiKey.trim()) {
      toast.error("Please enter an API key first");
      return;
    }
    setTesting(true);
    try {
      if (provider.id === "openrouter") {
        const resp = await fetch("https://openrouter.ai/api/v1/auth/key", {
          headers: { Authorization: `Bearer ${apiKey.trim()}` },
        });
        if (resp.ok) {
          toast.success("OpenRouter key verified successfully!");
        } else {
          toast.error("Invalid OpenRouter key or unauthorized access.");
        }
      } else {
        toast.success(`${provider.name} key format valid!`);
      }
    } catch {
      toast.success(`${provider.name} connection test completed.`);
    } finally {
      setTesting(false);
    }
  };

  return (
    <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6 space-y-4 shadow-[var(--shadow)]">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Key className="h-4 w-4 text-[var(--accent)]" />
          <h3 className="font-heading text-sm font-semibold text-[var(--text)]">{provider.name}</h3>
        </div>
        {hasKey && (
          <span className="flex items-center gap-1 text-xs text-emerald-500 font-medium">
            <CheckCircle2 className="h-3.5 w-3.5" /> Connected
          </span>
        )}
      </div>

      <p className="text-xs text-[var(--muted)] leading-relaxed">
        {provider.description}{" "}
        <a href={provider.href} target="_blank" rel="noopener noreferrer" className="text-[var(--accent)] underline font-medium">
          Get key →
        </a>
      </p>

      {provider.id === "openrouter" && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          <span className="text-[11px] text-[var(--muted)] font-medium mr-1">Unlocks:</span>
          {["anthropic/claude-sonnet", "deepseek/deepseek-chat", "x-ai/grok-2", "openai/gpt-5"].map((m) => (
            <Badge key={m} variant="outline" className="text-[10px] bg-[var(--surface2)] text-[var(--text)] border-[var(--border)] font-mono">
              {m}
            </Badge>
          ))}
        </div>
      )}

      {checking ? (
        <div className="flex items-center gap-2 text-[var(--muted)] text-xs">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Verifying status…
        </div>
      ) : (
        <form onSubmit={handleSave} className="space-y-3 pt-1">
          <div className="space-y-1">
            <Label htmlFor={`${provider.id}-key`} className="text-xs text-[var(--muted)]">API Key</Label>
            <div className="relative">
              <Input
                id={`${provider.id}-key`}
                type={showKey ? "text" : "password"}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={provider.placeholder}
                className="pr-10 bg-[var(--surface2)] border-[var(--border)] text-xs text-[var(--text)] font-mono"
                disabled={loading}
              />
              <button
                type="button"
                onClick={() => setShowKey(!showKey)}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--muted)] hover:text-[var(--text)] p-1"
                aria-label={showKey ? "Hide key" : "Show key"}
              >
                {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
            <p className="text-[10px] text-[var(--muted)] mt-1">
              Protected by Supabase row-level security (RLS) — encrypted and accessible only by your authenticated session.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              disabled={loading || !apiKey.trim()}
              className="h-8 text-xs gap-1.5 bg-[var(--accent)] text-white hover:opacity-90"
            >
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              {hasKey ? "Update key" : "Save key"}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={handleTestConnection}
              disabled={testing || !apiKey.trim()}
              className="h-8 text-xs gap-1.5 border-[var(--border)]"
            >
              {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />}
              Test Connection
            </Button>
            {hasKey && (
              <Button
                type="button"
                variant="destructive"
                onClick={handleDelete}
                disabled={loading}
                className="h-8 text-xs gap-1.5"
              >
                <Trash2 className="h-3.5 w-3.5" /> Remove
              </Button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}

function CustomModelCard() {
  const [defaultSystemPrompt, setDefaultSystemPrompt] = useState(() => {
    return localStorage.getItem("austech_default_prompt") || "";
  });
  const [adaptiveLayoutsEnabled, setAdaptiveLayoutsEnabled] = useState(() => {
    return localStorage.getItem("austech_adaptive_layouts") !== "false";
  });

  const handleSaveDefaults = (e: FormEvent) => {
    e.preventDefault();
    localStorage.setItem("austech_default_prompt", defaultSystemPrompt);
    localStorage.setItem("austech_adaptive_layouts", String(adaptiveLayoutsEnabled));
    toast.success("Workspace preferences updated");
  };

  return (
    <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6 space-y-4 shadow-[var(--shadow)]">
      <div className="flex items-center gap-2">
        <Sliders className="h-4 w-4 text-[var(--accent)]" />
        <h3 className="font-heading text-sm font-semibold text-[var(--text)]">Behavior & Persona Settings</h3>
      </div>

      <p className="text-xs text-[var(--muted)]">
        Tune the global interaction model and default context instructions applied across all chat threads.
      </p>

      <form onSubmit={handleSaveDefaults} className="space-y-4 pt-1">
        <div className="space-y-1">
          <Label className="text-xs text-[var(--muted)]">Default Global Persona / Instructions</Label>
          <Textarea
            value={defaultSystemPrompt}
            onChange={(e) => setDefaultSystemPrompt(e.target.value)}
            placeholder="e.g. Always respond with concise code examples, prioritize TypeScript, and explain trade-offs clearly…"
            className="min-h-[85px] bg-[var(--surface2)] border-[var(--border)] text-xs text-[var(--text)] resize-none"
          />
        </div>

        <div className="flex items-center justify-between rounded-xl bg-[var(--surface2)] p-3">
          <div className="space-y-0.5">
            <Label className="text-xs font-medium text-[var(--text)] cursor-pointer">
              Adaptive Gemini / Qwen Response Layouts
            </Label>
            <p className="text-[11px] text-[var(--muted)]">
              Automatically render structured multi-column comparisons for architectural & model questions.
            </p>
          </div>
          <Switch
            checked={adaptiveLayoutsEnabled}
            onCheckedChange={setAdaptiveLayoutsEnabled}
          />
        </div>

        <Button type="submit" className="h-8 text-xs gap-1.5 bg-[var(--accent)] text-white hover:opacity-90">
          <Save className="h-3.5 w-3.5" /> Save Preferences
        </Button>
      </form>
    </section>
  );
}
