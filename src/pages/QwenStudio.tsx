import { useState, FormEvent } from "react";
import ReactMarkdown from "react-markdown";
import {
  ImageIcon, Type, Sparkles, Loader2, Download, Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";

const QWEN_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/qwen-generate`;

const TEXT_MODELS = [
  { id: "qwen-max", label: "Qwen Max (best reasoning)" },
  { id: "qwen-plus", label: "Qwen Plus (balanced)" },
  { id: "qwen-turbo", label: "Qwen Turbo (high speed)" },
  { id: "qwen-long", label: "Qwen Long (extended context)" },
];

const IMAGE_MODELS = [
  { id: "wanx2.1-t2i-plus", label: "Wanx 2.1 Plus" },
  { id: "wanx2.1-t2i-turbo", label: "Wanx 2.1 Turbo" },
  { id: "wanx-v1", label: "Wanx v1" },
];

export default function QwenStudioPage() {
  return (
    <div className="max-w-4xl mx-auto p-6 sm:p-8 lg:p-10 space-y-8 pb-12">
      <header className="border-b border-[var(--border)] pb-6 space-y-1.5">
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent)] mb-1">
          <span>✦</span> Alibaba Cloud Qwen
        </div>
        <h1 className="font-heading text-2xl sm:text-3xl font-bold tracking-tight text-[var(--text)]">
          Qwen Studio
        </h1>
        <p className="text-sm text-[var(--muted)] mt-1.5 leading-relaxed">
          Explore specialized Qwen reasoning and Wanx creative models for targeted text synthesis and image generation.
        </p>
      </header>

      <Tabs defaultValue="text">
        <TabsList className="mb-6 bg-[var(--surface2)] border border-[var(--border)] p-1">
          <TabsTrigger value="text" className="gap-2 text-xs data-[state=active]:bg-[var(--surface)] data-[state=active]:text-[var(--text)]">
            <Type className="h-3.5 w-3.5" /> Text Reasoning
          </TabsTrigger>
          <TabsTrigger value="image" className="gap-2 text-xs data-[state=active]:bg-[var(--surface)] data-[state=active]:text-[var(--text)]">
            <ImageIcon className="h-3.5 w-3.5" /> Wanx Image
          </TabsTrigger>
        </TabsList>

        <TabsContent value="text"><TextGenerator /></TabsContent>
        <TabsContent value="image"><QwenImageGenerator /></TabsContent>
      </Tabs>
    </div>
  );
}

function TextGenerator() {
  const [prompt, setPrompt] = useState("");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [model, setModel] = useState(TEXT_MODELS[0].id);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState("");

  const generate = async (e: FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || loading) return;
    setLoading(true);
    setResult("");

    try {
      const { data: { session } } = await supabase.auth.getSession();
      const resp = await fetch(QWEN_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session?.access_token ?? ""}`,
          apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
        },
        body: JSON.stringify({
          type: "text",
          prompt: prompt.trim(),
          model,
          system: systemPrompt.trim() || undefined,
        }),
      });

      const data = await resp.json();
      if (!resp.ok) {
        toast.error(data.error || "Generation failed");
        return;
      }
      setResult(data.text || "");
      toast.success("Text generated!");
    } catch {
      toast.error("Network error. Please check Dashscope API key configuration.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <form onSubmit={generate} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 shadow-[var(--shadow)] space-y-4">
        <div className="space-y-1">
          <label className="text-xs font-medium text-[var(--muted)]">System instruction (optional)</label>
          <Input
            value={systemPrompt}
            onChange={(e) => setSystemPrompt(e.target.value)}
            placeholder="e.g. You are an expert systems architect and technical writer…"
            disabled={loading}
            className="bg-[var(--surface2)] border-[var(--border)] text-[var(--text)] text-xs placeholder-[var(--muted)]"
          />
        </div>

        <div className="space-y-1">
          <label className="text-xs font-medium text-[var(--muted)]">Prompt</label>
          <Textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="What would you like Qwen to analyze, solve, or compose?"
            className="min-h-[120px] resize-none bg-[var(--surface2)] border-[var(--border)] text-[var(--text)] placeholder-[var(--muted)]"
            maxLength={4000}
            disabled={loading}
          />
        </div>

        <div className="flex flex-wrap gap-3 items-end justify-between pt-1">
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--muted)]">Model</label>
            <Select value={model} onValueChange={setModel}>
              <SelectTrigger className="w-[230px] h-9 text-xs bg-[var(--surface2)] border-[var(--border)] text-[var(--text)]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="bg-[var(--surface)] border-[var(--border)]">
                {TEXT_MODELS.map((m) => (
                  <SelectItem key={m.id} value={m.id} className="text-xs text-[var(--text)]">{m.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <Button
            type="submit"
            disabled={loading || !prompt.trim()}
            className="h-9 gap-2 bg-[var(--accent)] text-white hover:opacity-90 shadow-sm"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {loading ? "Reasoning…" : "Synthesize Response"}
          </Button>
        </div>
      </form>

      {result && (
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow)] text-sm leading-relaxed text-[var(--text)]">
          <ReactMarkdown>{result}</ReactMarkdown>
        </div>
      )}

      {loading && (
        <div className="flex items-center justify-center py-12 text-[var(--muted)] gap-3">
          <Loader2 className="h-5 w-5 animate-spin text-[var(--accent)]" />
          <span className="text-sm">Processing with Qwen reasoning engine…</span>
        </div>
      )}
    </div>
  );
}

function QwenImageGenerator() {
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState(IMAGE_MODELS[0].id);
  const [loading, setLoading] = useState(false);
  const [images, setImages] = useState<string[]>([]);

  const generate = async (e: FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || loading) return;
    setLoading(true);
    setImages([]);

    try {
      const { data: { session } } = await supabase.auth.getSession();
      const resp = await fetch(QWEN_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session?.access_token ?? ""}`,
          apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
        },
        body: JSON.stringify({
          type: "image",
          prompt: prompt.trim(),
          model,
        }),
      });

      const data = await resp.json();
      if (!resp.ok) {
        toast.error(data.error || "Generation failed");
        return;
      }
      setImages(data.images || []);
      toast.success("Image generated!");
    } catch {
      toast.error("Network error. Please check API credentials.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <form onSubmit={generate} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 shadow-[var(--shadow)] space-y-4">
        <Textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Describe the image prompt for Wanx generation…"
          className="min-h-[100px] resize-none bg-[var(--surface2)] border-[var(--border)] text-[var(--text)] placeholder-[var(--muted)]"
          maxLength={2000}
          disabled={loading}
        />
        <div className="flex flex-wrap gap-3 items-end justify-between pt-1">
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--muted)]">Model</label>
            <Select value={model} onValueChange={setModel}>
              <SelectTrigger className="w-[210px] h-9 text-xs bg-[var(--surface2)] border-[var(--border)] text-[var(--text)]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="bg-[var(--surface)] border-[var(--border)]">
                {IMAGE_MODELS.map((m) => (
                  <SelectItem key={m.id} value={m.id} className="text-xs text-[var(--text)]">{m.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button
            type="submit"
            disabled={loading || !prompt.trim()}
            className="h-9 gap-2 bg-[var(--accent)] text-white hover:opacity-90 shadow-sm"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {loading ? "Generating…" : "Generate Image"}
          </Button>
        </div>
      </form>

      {images.length > 0 && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <h3 className="font-heading text-sm font-semibold text-[var(--text)]">Wanx Image Result</h3>
            <Badge variant="secondary" className="text-xs bg-[var(--surface2)] text-[var(--muted)]">Qwen</Badge>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {images.map((src, i) => (
              <div key={i} className="relative group rounded-2xl border border-[var(--border)] overflow-hidden bg-[var(--surface2)] shadow-sm">
                <img src={src} alt={`Generated visual ${i + 1}`} className="w-full h-auto object-cover" />
                <a
                  href={src}
                  download
                  target="_blank"
                  rel="noopener noreferrer"
                  className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity"
                >
                  <Button size="icon" variant="secondary" className="h-8 w-8 bg-[var(--surface)] text-[var(--text)] shadow-md">
                    <Download className="h-4 w-4" />
                  </Button>
                </a>
              </div>
            ))}
          </div>
        </div>
      )}

      {loading && (
        <div className="flex items-center justify-center py-12 text-[var(--muted)] gap-3">
          <Loader2 className="h-5 w-5 animate-spin text-[var(--accent)]" />
          <span className="text-sm">Generating with Wanx diffusion engine…</span>
        </div>
      )}
    </div>
  );
}
