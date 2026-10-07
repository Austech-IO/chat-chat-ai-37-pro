import { useEffect, useState, FormEvent } from "react";
import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import {
  Sparkles, ArrowRight, Zap, Brain, Shield, Layers, Code2, Gauge, Cpu,
  Mail, CheckCircle2, ChevronLeft, ChevronRight,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import chatShowcase from "@/assets/chat-showcase.png";
import { APP_URL, appLink } from "@/lib/appUrl";

const SAMPLE_RESPONSE =
  "Analyzing your stack… I'd recommend a hybrid approach: edge-cached reads with a vector index for semantic queries, plus async background jobs for ingestion. This typically cuts p95 latency by 60–80%.";

const OG_IMAGE = "https://storage.googleapis.com/gpt-engineer-file-uploads/attachments/og-images/6e27439d-c6e6-4be1-8324-b3fb2ff2f3cc";

export default function Landing() {
  const { user } = useAuth();
  const [typed, setTyped] = useState("");

  useEffect(() => {
    let i = 0;
    const id = setInterval(() => {
      i++;
      setTyped(SAMPLE_RESPONSE.slice(0, i));
      if (i >= SAMPLE_RESPONSE.length) clearInterval(id);
    }, 18);
    return () => clearInterval(id);
  }, []);

  const ctaHref = user ? "/chat" : "/auth";

  return (
    <div className="min-h-[100dvh] bg-background text-foreground">
      <Helmet>
        <title>Austech AI — Qwen-Gemini Hybrid Platform</title>
        <meta name="description" content="Austech AI / Qwen-Gemini Hybrid - Multi-model AI chat, autonomous specialized agents, vector knowledge ingestion, and creative studio." />
        <link rel="canonical" href={appLink("/")} />
        <meta property="og:type" content="website" />
        <meta property="og:url" content={appLink("/")} />
        <meta property="og:title" content="Austech AI — Qwen-Gemini Hybrid Platform" />
        <meta property="og:description" content="Multi-model AI chat, autonomous specialized agents, vector knowledge ingestion, and creative studio." />
        <meta property="og:image" content={OG_IMAGE} />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content="Austech AI — Qwen-Gemini Hybrid Platform" />
        <meta name="twitter:description" content="Multi-model AI chat, autonomous specialized agents, vector knowledge ingestion, and creative studio." />
        <meta name="twitter:image" content={OG_IMAGE} />
      </Helmet>

      {/* Nav */}
      <header className="sticky top-0 z-20 border-b border-border/60 bg-background/70 backdrop-blur-xl">
        <nav className="max-w-6xl mx-auto px-4 sm:px-6 py-3 flex items-center justify-between">
          <Link to="/" className="flex items-center gap-2">
            <div className="h-8 w-8 rounded-md bg-primary text-primary-foreground flex items-center justify-center">
              <Sparkles className="h-4 w-4" />
            </div>
            <span className="font-semibold tracking-tight">AI Assist</span>
          </Link>
          <div className="hidden md:flex items-center gap-7 text-sm text-muted-foreground">
            <a href="#features" className="hover:text-foreground transition">Features</a>
            <a href="#showcase" className="hover:text-foreground transition">Showcase</a>
            <a href="#waitlist" className="hover:text-foreground transition">Waitlist</a>
          </div>
          <Button asChild size="sm" className="rounded-full px-4">
            <Link to={ctaHref}>{user ? "Open app" : "Start free"} <ArrowRight className="h-4 w-4 ml-1" /></Link>
          </Button>
        </nav>
      </header>

      {/* Hero */}
      <section className="relative overflow-hidden">
        <div
          className="absolute inset-0 -z-10 opacity-60"
          style={{
            background:
              "radial-gradient(60% 50% at 50% 0%, hsl(var(--primary) / 0.18) 0%, transparent 70%)",
          }}
        />
        <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-16 sm:pt-24 pb-12 text-center">
          <div className="inline-flex items-center gap-2 rounded-full border border-border bg-card/50 px-3 py-1 text-xs text-muted-foreground mb-6">
            <span className="h-1.5 w-1.5 rounded-full bg-primary animate-pulse" />
            gpt-4o-assist-v2 · now in preview
          </div>
          <h1 className="text-4xl sm:text-6xl font-semibold tracking-tight leading-[1.05] max-w-4xl mx-auto">
            Next-gen intelligence,
            <br className="hidden sm:block" />
            <span className="bg-gradient-to-r from-primary to-primary/60 bg-clip-text text-transparent">
              built for builders.
            </span>
          </h1>
          <p className="mt-5 text-base sm:text-lg text-muted-foreground max-w-2xl mx-auto">
            A faster, sharper assistant for code, knowledge and decisions. Stream answers,
            ground them in your own documents, and ship in minutes.
          </p>
          <div className="mt-8 flex items-center justify-center gap-3">
            <Button asChild size="lg" className="rounded-full px-6">
              <Link to={ctaHref}>Start free <ArrowRight className="h-4 w-4 ml-1" /></Link>
            </Button>
            <Button asChild size="lg" variant="outline" className="rounded-full px-6">
              <a href="#features">See features</a>
            </Button>
          </div>
        </div>
      </section>

      {/* Bento grid */}
      <section id="features" className="max-w-6xl mx-auto px-4 sm:px-6 pb-20">
        <div className="grid grid-cols-1 md:grid-cols-6 gap-4">
          {/* Live demo card */}
          <BentoCard className="md:col-span-4 md:row-span-2 p-6 sm:p-8">
            <div className="flex items-center gap-2 text-xs text-muted-foreground mb-4">
              <div className="flex gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-destructive/70" />
                <span className="h-2.5 w-2.5 rounded-full bg-yellow-500/70" />
                <span className="h-2.5 w-2.5 rounded-full bg-green-500/70" />
              </div>
              <span className="ml-2">ai-assist · live</span>
            </div>
            <div className="rounded-lg bg-muted/40 border border-border/60 p-4 text-sm">
              <span className="text-muted-foreground">› </span>
              Solve the data bottleneck for my SaaS.
            </div>
            <div className="mt-3 rounded-lg bg-card/60 border border-border/60 p-4 text-sm leading-relaxed min-h-[120px]">
              {typed}
              <span className="inline-block w-1.5 h-4 bg-primary align-middle ml-0.5 animate-pulse" />
            </div>
            <div className="mt-6 flex items-center gap-3 text-xs text-muted-foreground">
              <span className="rounded-full border border-border px-2.5 py-1">streaming</span>
              <span className="rounded-full border border-border px-2.5 py-1">grounded in your docs</span>
              <span className="rounded-full border border-border px-2.5 py-1">dev mode</span>
            </div>
          </BentoCard>

          {/* Speed */}
          <BentoCard className="md:col-span-2 p-6">
            <Gauge className="h-5 w-5 text-primary mb-4" />
            <div className="text-sm text-muted-foreground">Inference speed</div>
            <div className="text-4xl font-semibold mt-1">12<span className="text-lg text-muted-foreground ml-1">ms</span></div>
            <div className="text-xs text-primary mt-2">↑ 40% faster than v1</div>
          </BentoCard>

          {/* Context window */}
          <BentoCard className="md:col-span-2 p-6">
            <Brain className="h-5 w-5 text-primary mb-4" />
            <div className="flex items-center justify-between text-sm">
              <span>128k tokens</span>
              <span className="text-muted-foreground">85%</span>
            </div>
            <div className="mt-2 h-1.5 w-full rounded-full bg-muted overflow-hidden">
              <div className="h-full bg-gradient-to-r from-primary to-primary/50" style={{ width: "85%" }} />
            </div>
            <div className="text-xs text-muted-foreground mt-3">Deep reasoning enabled</div>
          </BentoCard>

          {/* Privacy */}
          <BentoCard className="md:col-span-2 p-6" id="enterprise">
            <Shield className="h-5 w-5 text-primary mb-4" />
            <div className="font-medium">Privacy first</div>
            <p className="text-sm text-muted-foreground mt-1">
              Zero-retention options for enterprise datasets.
            </p>
          </BentoCard>

          {/* Multi-modal */}
          <BentoCard className="md:col-span-2 p-6">
            <Layers className="h-5 w-5 text-primary mb-4" />
            <div className="font-medium">Multi-modal</div>
            <p className="text-sm text-muted-foreground mt-1">
              Process code, images and audio in a single stream.
            </p>
          </BentoCard>

          {/* SDK */}
          <BentoCard className="md:col-span-2 p-6">
            <Code2 className="h-5 w-5 text-primary mb-4" />
            <div className="font-medium">Native SDK</div>
            <p className="text-sm text-muted-foreground mt-1">
              TypeScript and Python support with zero dependencies.
            </p>
          </BentoCard>

          {/* Models row */}
          <BentoCard className="md:col-span-6 p-6 sm:p-8" id="models">
            <div className="flex items-center justify-between mb-6">
              <div>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Cpu className="h-4 w-4" /> Available models
                </div>
                <h3 className="text-2xl font-semibold mt-1">Pick the right brain for the job.</h3>
              </div>
              <Button asChild variant="outline" className="rounded-full hidden sm:inline-flex">
                <Link to={ctaHref}>Try them all <ArrowRight className="h-4 w-4 ml-1" /></Link>
              </Button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {[
                { name: "Gemini 3 Flash", tag: "Fast · default", icon: Zap },
                { name: "Gemini 2.5 Pro", tag: "Deep reasoning", icon: Brain },
                { name: "GPT-5", tag: "All-rounder", icon: Sparkles },
              ].map((m) => (
                <div key={m.name} className="rounded-lg border border-border/60 bg-card/40 p-4">
                  <m.icon className="h-4 w-4 text-primary mb-3" />
                  <div className="font-medium text-sm">{m.name}</div>
                  <div className="text-xs text-muted-foreground mt-0.5">{m.tag}</div>
                </div>
              ))}
            </div>
          </BentoCard>
        </div>
      </section>

      {/* Showcase gallery */}
      <section id="showcase" className="max-w-6xl mx-auto px-4 sm:px-6 pb-20">
        <div className="text-center mb-10">
          <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight">See it in action</h2>
          <p className="text-muted-foreground mt-2">A look at the AI Assist chat experience.</p>
        </div>
        <ShowcaseGallery />
      </section>

      {/* Waitlist */}
      <section id="waitlist" className="max-w-6xl mx-auto px-4 sm:px-6 pb-20">
        <BentoCard className="p-8 sm:p-12 text-center">
          <Mail className="h-8 w-8 text-primary mx-auto mb-4" />
          <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight">Join the waitlist</h2>
          <p className="text-muted-foreground mt-2 max-w-md mx-auto">
            Get early access to new models and features. No spam — just product updates.
          </p>
          <WaitlistForm />
        </BentoCard>
      </section>

      {/* Final CTA */}
      <section className="max-w-6xl mx-auto px-4 sm:px-6 pb-20 text-center">
        <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight">
          Ready to ship smarter?
        </h2>
        <p className="text-muted-foreground mt-2">Free to start. No credit card.</p>
        <Button asChild size="lg" className="rounded-full px-6 mt-6">
          <Link to={ctaHref}>{user ? "Open the app" : "Start free"} <ArrowRight className="h-4 w-4 ml-1" /></Link>
        </Button>
      </section>

      <footer className="border-t border-border/60">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 text-xs text-muted-foreground flex items-center justify-between">
          <span>Powered by AI Assist v4.2.0</span>
          <span>© {new Date().getFullYear()}</span>
        </div>
      </footer>
    </div>
  );
}

/* ── Waitlist Form ── */
function WaitlistForm() {
  const [email, setEmail] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) return;
    setLoading(true);
    try {
      const { error } = await supabase.from("waitlist").insert({ email: trimmed });
      if (error) {
        if (error.code === "23505") {
          toast.info("You're already on the waitlist!");
          setSubmitted(true);
        } else {
          toast.error("Something went wrong. Please try again.");
        }
      } else {
        setSubmitted(true);
        toast.success("You're on the list!");
      }
    } catch {
      toast.error("Network error. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  if (submitted) {
    return (
      <div className="mt-6 flex items-center justify-center gap-2 text-primary">
        <CheckCircle2 className="h-5 w-5" />
        <span className="font-medium">You're on the list — we'll be in touch!</span>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="mt-6 flex flex-col sm:flex-row items-center justify-center gap-3 max-w-md mx-auto">
      <Input
        type="email"
        required
        placeholder="you@company.com"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        className="rounded-full h-11"
        maxLength={255}
      />
      <Button type="submit" disabled={loading} className="rounded-full px-6 h-11 shrink-0">
        {loading ? "Joining…" : "Join waitlist"}
      </Button>
    </form>
  );
}

/* ── Showcase Gallery ── */
const SHOWCASE_IMAGES = [
  { src: chatShowcase, alt: "AI Assist chat interface — multi-model AI conversation view", caption: "Multi-model chat with conversation history" },
];

function ShowcaseGallery() {
  const [current, setCurrent] = useState(0);
  const img = SHOWCASE_IMAGES[current];

  return (
    <div className="relative">
      <div className="rounded-2xl border border-border/60 bg-card/40 overflow-hidden">
        <img
          src={img.src}
          alt={img.alt}
          className="w-full h-auto"
          loading="lazy"
        />
      </div>
      {img.caption && (
        <p className="text-sm text-muted-foreground text-center mt-4">{img.caption}</p>
      )}
      {SHOWCASE_IMAGES.length > 1 && (
        <div className="flex items-center justify-center gap-3 mt-4">
          <Button
            variant="outline"
            size="icon"
            className="rounded-full h-8 w-8"
            onClick={() => setCurrent((c) => (c - 1 + SHOWCASE_IMAGES.length) % SHOWCASE_IMAGES.length)}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="text-sm text-muted-foreground">{current + 1} / {SHOWCASE_IMAGES.length}</span>
          <Button
            variant="outline"
            size="icon"
            className="rounded-full h-8 w-8"
            onClick={() => setCurrent((c) => (c + 1) % SHOWCASE_IMAGES.length)}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      )}
      {/* Download link */}
      <div className="text-center mt-4">
        <a
          href={img.src}
          download="ai-assist-chat-preview.png"
          className="text-sm text-primary hover:underline inline-flex items-center gap-1"
        >
          Download screenshot
        </a>
      </div>
    </div>
  );
}

/* ── Bento Card ── */
function BentoCard({
  children,
  className = "",
  id,
}: {
  children: React.ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <div
      id={id}
      className={`rounded-2xl border border-border/60 bg-card/40 backdrop-blur-sm transition-all duration-300 hover:border-primary/40 hover:bg-card/60 ${className}`}
    >
      {children}
    </div>
  );
}
