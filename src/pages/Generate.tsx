import { useState, FormEvent } from "react";
import {
  Sparkles, Download, Loader2, Wand2, ImageIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";

const IMAGE_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/generate-image`;

const IMAGE_PROVIDERS = [
  { id: "lovable", label: "Austech / Gemini AI" },
  { id: "qwen", label: "Qwen / Wanx Engine" },
] as const;

const LOVABLE_IMAGE_MODELS = [
  { id: "google/gemini-3.1-flash-image", label: "Gemini Flash Image (fast)" },
  { id: "google/gemini-3-pro-image", label: "Gemini Pro Image (high quality)" },
  { id: "openai/gpt-image-2", label: "GPT Image 2" },
];

const QWEN_IMAGE_MODELS = [
  { id: "wanx2.1-t2i-plus", label: "Wanx 2.1 Plus" },
  { id: "wanx2.1-t2i-turbo", label: "Wanx 2.1 Turbo" },
  { id: "wanx-v1", label: "Wanx v1" },
];

export default function GeneratePage() {
  return (
    <div className="max-w-4xl mx-auto p-6 sm:p-8 lg:p-10 space-y-8 pb-12">
      <header className="border-b border-[var(--border)] pb-6 space-y-1.5">
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent)] mb-1">
          <span>✦</span> Creative Engine
        </div>
        <h1 className="font-heading text-2xl sm:text-3xl font-bold tracking-tight text-[var(--text)]">
          AI Studio
        </h1>
        <p className="text-sm text-[var(--muted)] mt-1.5 leading-relaxed">
          Generate high-fidelity visual assets using Gemini Image and Qwen Wanx engines.
        </p>
      </header>

      <ImageGenerator />
    </div>
  );
}

function ImageGenerator() {
  const [prompt, setPrompt] = useState("");
  const [provider, setProvider] = useState("lovable");
  const [model, setModel] = useState(LOVABLE_IMAGE_MODELS[0].id);
  const [loading, setLoading] = useState(false);
  const [images, setImages] = useState<string[]>([]);
  const [usedProvider, setUsedProvider] = useState("");

  const models = provider === "qwen" ? QWEN_IMAGE_MODELS : LOVABLE_IMAGE_MODELS;

  const handleProviderChange = (p: string) => {
    setProvider(p);
    setModel(p === "qwen" ? QWEN_IMAGE_MODELS[0].id : LOVABLE_IMAGE_MODELS[0].id);
  };

  const generate = async (e: FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || loading) return;
    setLoading(true);
    setImages([]);

    try {
      const { data: { session } } = await supabase.auth.getSession();
      const resp = await fetch(IMAGE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session?.access_token ?? ""}`,
          apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
        },
        body: JSON.stringify({ prompt: prompt.trim(), provider, model }),
      });

      const data = await resp.json();
      if (!resp.ok) {
        toast.error(data.error || "Generation failed");
        return;
      }

      if (!Array.isArray(data.images) || data.images.length === 0) {
        toast.error("The image provider returned no image. Try an original, descriptive prompt.");
        return;
      }

      setImages(data.images);
      setUsedProvider(data.provider || provider);
      toast.success("Image generated!");
    } catch {
      toast.error("Generation service is busy or offline. Please retry in a moment.");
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
          placeholder="Describe the image you want to create in vivid detail…"
          className="min-h-[100px] resize-none bg-[var(--surface2)] border-[var(--border)] text-[var(--text)] placeholder-[var(--muted)]"
          maxLength={2000}
          disabled={loading}
        />

        <div className="flex flex-wrap gap-3 items-end justify-between pt-1">
          <div className="flex flex-wrap gap-3 items-end">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--muted)]">Engine</label>
              <Select value={provider} onValueChange={handleProviderChange}>
                <SelectTrigger className="w-[180px] h-9 text-xs bg-[var(--surface2)] border-[var(--border)] text-[var(--text)]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="bg-[var(--surface)] border-[var(--border)]">
                  {IMAGE_PROVIDERS.map((p) => (
                    <SelectItem key={p.id} value={p.id} className="text-xs text-[var(--text)]">{p.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--muted)]">Model</label>
              <Select value={model} onValueChange={setModel}>
                <SelectTrigger className="w-[230px] h-9 text-xs bg-[var(--surface2)] border-[var(--border)] text-[var(--text)]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="bg-[var(--surface)] border-[var(--border)]">
                  {models.map((m) => (
                    <SelectItem key={m.id} value={m.id} className="text-xs text-[var(--text)]">{m.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <Button
            type="submit"
            disabled={loading || !prompt.trim()}
            className="h-9 gap-2 bg-[var(--accent)] text-white hover:opacity-90 shadow-sm"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {loading ? "Synthesizing…" : "Generate Asset"}
          </Button>
        </div>
      </form>

      {/* Results */}
      {images.length > 0 && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <h3 className="font-heading text-sm font-semibold text-[var(--text)]">Generated Results</h3>
            <Badge variant="secondary" className="text-xs bg-[var(--surface2)] text-[var(--muted)]">{usedProvider}</Badge>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {images.map((src, i) => (
              <div key={i} className="relative group rounded-2xl border border-[var(--border)] overflow-hidden bg-[var(--surface2)] shadow-sm">
                <img src={src} alt={`Generated visual ${i + 1}`} className="w-full h-auto object-cover" />
                <a
                  href={src}
                  download={`austech-ai-gen-${i + 1}.png`}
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
          <span className="text-sm">
            {provider === "qwen" ? "Generating with Qwen Wanx…" : "Synthesizing visual with Gemini…"}
          </span>
        </div>
      )}
    </div>
  );
}
