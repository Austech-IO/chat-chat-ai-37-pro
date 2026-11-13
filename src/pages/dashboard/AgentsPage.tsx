import { useState, useRef, useEffect, useCallback } from "react";
import {
  Briefcase, Search, Megaphone, Mail, Sparkles, Loader2, Copy, Check,
  RefreshCw, MessageSquare, AlertTriangle, X, Square,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase, getFunctionUrl, getFunctionHeaders } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { Link, useNavigate } from "react-router-dom";
import { useConversations } from "@/hooks/useConversations";
import { StreamingMarkdown } from "@/components/StreamingMarkdown";
import { useSmoothedStream } from "@/hooks/useSmoothedStream";
import {
  parseChatErrorResponse,
  classifyStreamNetworkError,
  type ChatErrorBanner,
} from "@/lib/chatStream";
import {
  buildAgentRequestPayload,
  consumePlainTextStream,
  type AgentType,
} from "@/lib/agentStream";

const AGENT_URL = getFunctionUrl("agent");

export default function AgentsPage() {
  const [activeAgent, setActiveAgent] = useState<AgentType>("career");

  return (
    <div className="max-w-6xl mx-auto p-6 sm:p-8 lg:p-10 space-y-8 pb-12">
      {/* Header */}
      <header className="border-b border-[var(--border)] pb-6 space-y-1.5">
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent)] mb-1">
          <span>✦</span> Autonomous Systems
        </div>
        <h1 className="font-heading text-2xl sm:text-3xl font-bold tracking-tight text-[var(--text)]">
          Specialized Agents Suite
        </h1>
        <p className="text-sm text-[var(--muted)] mt-1.5 leading-relaxed max-w-3xl">
          Targeted AI execution platforms engineered for domain-specific automation, research, career acceleration, and campaign generation.
        </p>
      </header>

      {/* Agent Selector Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4">
        <AgentTabButton
          title="Career Agent"
          desc="Resume audit, interview simulator & career pathing"
          icon={Briefcase}
          active={activeAgent === "career"}
          onClick={() => setActiveAgent("career")}
        />
        <AgentTabButton
          title="Research Agent"
          desc="Document synthesis, grounding & executive takeaways"
          icon={Search}
          active={activeAgent === "research"}
          onClick={() => setActiveAgent("research")}
        />
        <AgentTabButton
          title="Marketing Agent"
          desc="Omnichannel campaigns, brand voice & copy ideation"
          icon={Megaphone}
          active={activeAgent === "marketing"}
          onClick={() => setActiveAgent("marketing")}
        />
        <AgentTabButton
          title="Email Agent"
          desc="Tone adaptation, quick replies & follow-up cadences"
          icon={Mail}
          active={activeAgent === "email"}
          onClick={() => setActiveAgent("email")}
        />
      </div>

      {/* Sub-Dashboard Content */}
      <div className="pt-2">
        {activeAgent === "career" && <CareerAgentView />}
        {activeAgent === "research" && <ResearchAgentView />}
        {activeAgent === "marketing" && <MarketingAgentView />}
        {activeAgent === "email" && <EmailAgentView />}
      </div>
    </div>
  );
}

function AgentTabButton({
  title,
  desc,
  icon: Icon,
  active,
  onClick,
}: {
  title: string;
  desc: string;
  icon: React.ElementType;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-2xl border p-4 text-left transition-all duration-200 ${
        active
          ? "border-[var(--accent)] bg-[var(--surface)] shadow-[var(--shadow)] ring-1 ring-[var(--accent)]"
          : "border-[var(--border)] bg-[var(--surface)] hover:border-[var(--muted)] hover:bg-[var(--surface2)]"
      }`}
    >
      <div className="flex items-center justify-between mb-2">
        <div
          className={`flex h-9 w-9 items-center justify-center rounded-xl ${
            active ? "bg-[var(--accent)] text-white" : "bg-[var(--surface2)] text-[var(--muted)]"
          }`}
        >
          <Icon className="h-4 w-4" />
        </div>
        {active && (
          <span className="h-2 w-2 rounded-full bg-[var(--accent)]" />
        )}
      </div>
      <h3 className="font-heading text-sm font-semibold text-[var(--text)]">{title}</h3>
      <p className="text-xs text-[var(--muted)] mt-1 line-clamp-2 leading-relaxed">{desc}</p>
    </button>
  );
}

/* ========================================================================= */
/* 1. CAREER AGENT SUB-DASHBOARD                                              */
/* ========================================================================= */
function CareerAgentView() {
  const [task, setTask] = useState<"resume" | "interview" | "optimize">("resume");
  const [resumeText, setResumeText] = useState("");
  const [targetRole, setTargetRole] = useState("Staff Software Engineer");
  const [companyContext, setCompanyContext] = useState("");
  const runner = useAgentRunner();

  const buildPrompt = () => {
    if (task === "resume") {
      return `Role target: ${targetRole}\nCompany: ${companyContext}\n\nResume content:\n${resumeText}`;
    }
    if (task === "interview") {
      return `Conduct an interview prep simulator for target role: "${targetRole}" at company "${companyContext}". Include behavioral (STAR) and technical architecture questions with sample answers.`;
    }
    return `Provide a comprehensive 90-day career roadmap and positioning strategy for a candidate aiming for "${targetRole}" at "${companyContext || "top tech tier"}". Include skill gaps, positioning, and high-impact actions.`;
  };

  const handleExecute = async (overridePrompt?: string) => {
    await runner.runAgent("career", task, overridePrompt ?? buildPrompt());
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Control Panel */}
      <div className="lg:col-span-5 space-y-4">
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow)] space-y-4">
          <div>
            <h2 className="font-heading text-base font-bold text-[var(--text)]">Career Agent Modules</h2>
            <p className="text-xs text-[var(--muted)]">Select target workflow and parameters.</p>
          </div>

          <Tabs value={task} onValueChange={(v) => setTask(v as typeof task)}>
            <TabsList className="w-full bg-[var(--surface2)] border border-[var(--border)]">
              <TabsTrigger value="resume" className="flex-1 text-xs">Resume Audit</TabsTrigger>
              <TabsTrigger value="interview" className="flex-1 text-xs">Interview Prep</TabsTrigger>
              <TabsTrigger value="optimize" className="flex-1 text-xs">90-Day Plan</TabsTrigger>
            </TabsList>
          </Tabs>

          <div className="space-y-3">
            <div className="space-y-1">
              <Label className="text-xs text-[var(--muted)]">Target Role / Level</Label>
              <Input
                value={targetRole}
                onChange={(e) => setTargetRole(e.target.value)}
                placeholder="e.g. Senior Product Manager, Staff Engineer"
                className="bg-[var(--surface2)] border-[var(--border)] text-xs text-[var(--text)]"
              />
            </div>

            <div className="space-y-1">
              <Label className="text-xs text-[var(--muted)]">Company / Industry Context</Label>
              <Input
                value={companyContext}
                onChange={(e) => setCompanyContext(e.target.value)}
                placeholder="e.g. FinTech scale-up, Big Tech, AI Startup"
                className="bg-[var(--surface2)] border-[var(--border)] text-xs text-[var(--text)]"
              />
            </div>

            <div className="space-y-1">
              <Label className="text-xs text-[var(--muted)]">
                {task === "resume" ? "Paste Resume Text or Bullet Points" : "Experience Summary / Context"}
              </Label>
              <Textarea
                value={resumeText}
                onChange={(e) => setResumeText(e.target.value)}
                placeholder={
                  task === "resume"
                    ? "Paste your resume, LinkedIn summary, or current project bullets…"
                    : "Briefly describe your background, years of experience, and primary stack…"
                }
                className="min-h-[140px] bg-[var(--surface2)] border-[var(--border)] text-xs text-[var(--text)] resize-none"
              />
            </div>
          </div>

          <Button
            type="button"
            onClick={() => handleExecute()}
            disabled={runner.loading}
            className="w-full bg-[var(--accent)] text-white hover:opacity-90 shadow-sm gap-2"
          >
            {runner.loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {runner.loading ? "Running Career Agent…" : `Run ${task === "resume" ? "Resume Breakdown" : task === "interview" ? "Interview Simulator" : "Career Roadmap"}`}
          </Button>
        </div>
      </div>

      {/* Output Panel */}
      <div className="lg:col-span-7 min-w-0">
        <AgentOutputDisplay
          title="Career Strategy Output"
          content={runner.output}
          loading={runner.loading}
          error={runner.error}
          onDismissError={runner.clearError}
          onRetry={(retryPrompt) => handleExecute(retryPrompt)}
          onStop={runner.stop}
          placeholder="Select a module, configure your target role, and click Run to generate a tailored career analysis."
        />
      </div>
    </div>
  );
}

/* ========================================================================= */
/* 2. RESEARCH AGENT SUB-DASHBOARD                                            */
/* ========================================================================= */
function ResearchAgentView() {
  const [task, setTask] = useState<"synthesize" | "search" | "summary">("synthesize");
  const [topic, setTopic] = useState("");
  const [materials, setMaterials] = useState("");
  const runner = useAgentRunner();

  const handleExecute = async (overridePrompt?: string) => {
    const prompt = overridePrompt ?? `Topic / Hypothesis: ${topic}\n\nSource Materials & Notes:\n${materials}`;
    await runner.runAgent("research", task, prompt);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      <div className="lg:col-span-5 space-y-4">
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow)] space-y-4">
          <div>
            <h2 className="font-heading text-base font-bold text-[var(--text)]">Research Agent Modules</h2>
            <p className="text-xs text-[var(--muted)]">Deep synthesis, citation verification & executive briefings.</p>
          </div>

          <Tabs value={task} onValueChange={(v) => setTask(v as typeof task)}>
            <TabsList className="w-full bg-[var(--surface2)] border border-[var(--border)]">
              <TabsTrigger value="synthesize" className="flex-1 text-xs">Synthesis</TabsTrigger>
              <TabsTrigger value="search" className="flex-1 text-xs">Grounded Q&A</TabsTrigger>
              <TabsTrigger value="summary" className="flex-1 text-xs">Takeaways</TabsTrigger>
            </TabsList>
          </Tabs>

          <div className="space-y-3">
            <div className="space-y-1">
              <Label className="text-xs text-[var(--muted)]">Research Question / Hypothesis</Label>
              <Input
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="e.g. Comparative analysis of vector search engines: pgvector vs Qdrant"
                className="bg-[var(--surface2)] border-[var(--border)] text-xs text-[var(--text)]"
              />
            </div>

            <div className="space-y-1">
              <Label className="text-xs text-[var(--muted)]">Source Material / Input Notes</Label>
              <Textarea
                value={materials}
                onChange={(e) => setMaterials(e.target.value)}
                placeholder="Paste research excerpts, benchmark tables, interview transcripts, or literature notes…"
                className="min-h-[160px] bg-[var(--surface2)] border-[var(--border)] text-xs text-[var(--text)] resize-none"
              />
            </div>
          </div>

          <Button
            type="button"
            onClick={() => handleExecute()}
            disabled={runner.loading || (!topic.trim() && !materials.trim())}
            className="w-full bg-[var(--accent)] text-white hover:opacity-90 shadow-sm gap-2"
          >
            {runner.loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
            {runner.loading ? "Synthesizing Research…" : "Synthesize Deep Research"}
          </Button>
        </div>
      </div>

      <div className="lg:col-span-7 min-w-0">
        <AgentOutputDisplay
          title="Research Brief & Findings"
          content={runner.output}
          loading={runner.loading}
          error={runner.error}
          onDismissError={runner.clearError}
          onRetry={(retryPrompt) => handleExecute(retryPrompt)}
          onStop={runner.stop}
          placeholder="Provide a research topic and source materials to generate a structured synthesis with contradictions and key findings."
        />
      </div>
    </div>
  );
}

/* ========================================================================= */
/* 3. MARKETING AGENT SUB-DASHBOARD                                           */
/* ========================================================================= */
function MarketingAgentView() {
  const [task, setTask] = useState<"campaign" | "voice" | "copy">("campaign");
  const [productName, setProductName] = useState("Austech AI");
  const [targetAudience, setTargetAudience] = useState("Developers, CTOs, and Product Builders");
  const [coreOffer, setCoreOffer] = useState("A hybrid Qwen-Gemini workspace that runs models, memory, and specialized agents.");
  const [sampleVoice, setSampleVoice] = useState("Concise, technical, confident, zero fluff, elegant.");
  const runner = useAgentRunner();

  const handleExecute = async (overridePrompt?: string) => {
    let prompt = overridePrompt ?? `Product: ${productName}\nAudience: ${targetAudience}\nOffer/Message: ${coreOffer}`;
    if (!overridePrompt && task === "voice") {
      prompt += `\n\nBrand Voice Guidelines:\n${sampleVoice}`;
    }
    await runner.runAgent("marketing", task, prompt);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      <div className="lg:col-span-5 space-y-4">
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow)] space-y-4">
          <div>
            <h2 className="font-heading text-base font-bold text-[var(--text)]">Growth & Campaign Engine</h2>
            <p className="text-xs text-[var(--muted)]">Multi-channel campaigns, voice calibration, and conversion copy.</p>
          </div>

          <Tabs value={task} onValueChange={(v) => setTask(v as typeof task)}>
            <TabsList className="w-full bg-[var(--surface2)] border border-[var(--border)]">
              <TabsTrigger value="campaign" className="flex-1 text-xs">Full Campaign</TabsTrigger>
              <TabsTrigger value="voice" className="flex-1 text-xs">Voice Alignment</TabsTrigger>
              <TabsTrigger value="copy" className="flex-1 text-xs">10 Copy Angles</TabsTrigger>
            </TabsList>
          </Tabs>

          <div className="space-y-3">
            <div className="space-y-1">
              <Label className="text-xs text-[var(--muted)]">Product / Brand Name</Label>
              <Input
                value={productName}
                onChange={(e) => setProductName(e.target.value)}
                placeholder="e.g. Acme Cloud"
                className="bg-[var(--surface2)] border-[var(--border)] text-xs text-[var(--text)]"
              />
            </div>

            <div className="space-y-1">
              <Label className="text-xs text-[var(--muted)]">Target Audience Profile</Label>
              <Input
                value={targetAudience}
                onChange={(e) => setTargetAudience(e.target.value)}
                placeholder="e.g. B2B DevOps engineers and VP Eng"
                className="bg-[var(--surface2)] border-[var(--border)] text-xs text-[var(--text)]"
              />
            </div>

            <div className="space-y-1">
              <Label className="text-xs text-[var(--muted)]">Core Offer / Launch Pitch</Label>
              <Textarea
                value={coreOffer}
                onChange={(e) => setCoreOffer(e.target.value)}
                placeholder="What is being launched or promoted? What is the main differentiator?"
                className="min-h-[85px] bg-[var(--surface2)] border-[var(--border)] text-xs text-[var(--text)] resize-none"
              />
            </div>

            {task === "voice" && (
              <div className="space-y-1">
                <Label className="text-xs text-[var(--muted)]">Brand Voice Sample or Tone Rules</Label>
                <Textarea
                  value={sampleVoice}
                  onChange={(e) => setSampleVoice(e.target.value)}
                  placeholder="Paste existing brand copy or desired personality attributes…"
                  className="min-h-[70px] bg-[var(--surface2)] border-[var(--border)] text-xs text-[var(--text)] resize-none"
                />
              </div>
            )}
          </div>

          <Button
            type="button"
            onClick={() => handleExecute()}
            disabled={runner.loading || !productName.trim()}
            className="w-full bg-[var(--accent)] text-white hover:opacity-90 shadow-sm gap-2"
          >
            {runner.loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Megaphone className="h-4 w-4" />}
            {runner.loading ? "Generating Campaign Assets…" : "Generate Marketing Package"}
          </Button>
        </div>
      </div>

      <div className="lg:col-span-7 min-w-0">
        <AgentOutputDisplay
          title="Campaign Strategy & Copy Deliverables"
          content={runner.output}
          loading={runner.loading}
          error={runner.error}
          onDismissError={runner.clearError}
          onRetry={(retryPrompt) => handleExecute(retryPrompt)}
          onStop={runner.stop}
          placeholder="Configure product details to generate multi-channel assets including social posts, email sequences, and ad headlines."
        />
      </div>
    </div>
  );
}

/* ========================================================================= */
/* 4. EMAIL AGENT SUB-DASHBOARD                                              */
/* ========================================================================= */
function EmailAgentView() {
  const [task, setTask] = useState<"tone" | "reply" | "followup">("tone");
  const [selectedTone, setSelectedTone] = useState("Executive & Concise");
  const [emailBody, setEmailBody] = useState("");
  const [recipientContext, setRecipientContext] = useState("Potential Enterprise Client");
  const runner = useAgentRunner();

  const handleExecute = async (overridePrompt?: string) => {
    let prompt = overridePrompt ?? "";
    if (!overridePrompt) {
      if (task === "tone") {
        prompt = `Requested tone: ${selectedTone}\nRecipient context: ${recipientContext}\n\nEmail Draft:\n${emailBody}`;
      } else if (task === "reply") {
        prompt = `Draft 3 quick reply options (short, medium, detailed) for this incoming message:\n\n${emailBody}`;
      } else {
        prompt = `Generate a high-converting 3-stage automated follow-up sequence (Day 3, Day 7, Day 14) for:\n\nContext / Initial Pitch:\n${emailBody}`;
      }
    }

    await runner.runAgent("email", task, prompt);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      <div className="lg:col-span-5 space-y-4">
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow)] space-y-4">
          <div>
            <h2 className="font-heading text-base font-bold text-[var(--text)]">Executive Email Agent</h2>
            <p className="text-xs text-[var(--muted)]">Tone transformation, rapid replies & follow-up cadences.</p>
          </div>

          <Tabs value={task} onValueChange={(v) => setTask(v as typeof task)}>
            <TabsList className="w-full bg-[var(--surface2)] border border-[var(--border)]">
              <TabsTrigger value="tone" className="flex-1 text-xs">Tone Adapter</TabsTrigger>
              <TabsTrigger value="reply" className="flex-1 text-xs">Quick Reply</TabsTrigger>
              <TabsTrigger value="followup" className="flex-1 text-xs">Follow-ups</TabsTrigger>
            </TabsList>
          </Tabs>

          <div className="space-y-3">
            {task === "tone" && (
              <div className="space-y-1">
                <Label className="text-xs text-[var(--muted)]">Target Tone</Label>
                <Select value={selectedTone} onValueChange={setSelectedTone}>
                  <SelectTrigger className="w-full bg-[var(--surface2)] border-[var(--border)] text-xs text-[var(--text)]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-[var(--surface)] border-[var(--border)]">
                    <SelectItem value="Executive & Concise" className="text-xs">Executive & Concise</SelectItem>
                    <SelectItem value="Warm & Consultative" className="text-xs">Warm & Consultative</SelectItem>
                    <SelectItem value="Direct & Assertive" className="text-xs">Direct & Assertive</SelectItem>
                    <SelectItem value="High-Urgency & Persuasive" className="text-xs">High-Urgency & Persuasive</SelectItem>
                    <SelectItem value="Diplomatic & Formal" className="text-xs">Diplomatic & Formal</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="space-y-1">
              <Label className="text-xs text-[var(--muted)]">Recipient Role / Context</Label>
              <Input
                value={recipientContext}
                onChange={(e) => setRecipientContext(e.target.value)}
                placeholder="e.g. Prospective VP of Engineering, Hiring Manager"
                className="bg-[var(--surface2)] border-[var(--border)] text-xs text-[var(--text)]"
              />
            </div>

            <div className="space-y-1">
              <Label className="text-xs text-[var(--muted)]">
                {task === "reply" ? "Incoming Email Content" : "Draft or Core Bullet Points"}
              </Label>
              <Textarea
                value={emailBody}
                onChange={(e) => setEmailBody(e.target.value)}
                placeholder={
                  task === "reply"
                    ? "Paste the email you received to generate 3 reply variations…"
                    : "Paste your rough notes or draft message to polish…"
                }
                className="min-h-[140px] bg-[var(--surface2)] border-[var(--border)] text-xs text-[var(--text)] resize-none"
              />
            </div>
          </div>

          <Button
            type="button"
            onClick={() => handleExecute()}
            disabled={runner.loading || !emailBody.trim()}
            className="w-full bg-[var(--accent)] text-white hover:opacity-90 shadow-sm gap-2"
          >
            {runner.loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
            {runner.loading ? "Generating Email..." : `Generate ${task === "tone" ? "Polished Email" : task === "reply" ? "3 Reply Options" : "Follow-up Cadence"}`}
          </Button>
        </div>
      </div>

      <div className="lg:col-span-7 min-w-0">
        <AgentOutputDisplay
          title="Email Draft & Deliverables"
          content={runner.output}
          loading={runner.loading}
          error={runner.error}
          onDismissError={runner.clearError}
          onRetry={(retryPrompt) => handleExecute(retryPrompt)}
          onStop={runner.stop}
          placeholder="Paste draft notes or an email to produce formatted, ready-to-send messages with subject lines."
        />
      </div>
    </div>
  );
}

/* ========================================================================= */
/* SHARED OUTPUT DISPLAY & STREAMING RUNNER                                  */
/* ========================================================================= */
function AgentOutputDisplay({
  title,
  content,
  loading,
  error,
  onDismissError,
  onRetry,
  onStop,
  placeholder,
}: {
  title: string;
  content: string;
  loading: boolean;
  error: ChatErrorBanner | null;
  onDismissError: () => void;
  onRetry: (prompt: string) => void;
  onStop: () => void;
  placeholder: string;
}) {
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);
  const navigate = useNavigate();
  const convs = useConversations();

  const handleCopy = async () => {
    if (!content) return;
    await navigator.clipboard.writeText(content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
    toast({ title: "Copied to clipboard" });
  };

  const handleSendToChat = async () => {
    if (!content) return;
    const titleSnippet = content.slice(0, 45).replace(/[#*`\n]/g, "");
    await convs.create(`Agent Result: ${titleSnippet}`);
    navigate("/dashboard/chat");
  };

  return (
    <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6 shadow-[var(--shadow)] flex flex-col min-h-[460px] min-w-0">
      <div className="flex items-center justify-between border-b border-[var(--border)] pb-3 mb-4 gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[var(--accent)] font-bold">✦</span>
          <h3 className="font-heading text-sm font-semibold text-[var(--text)] truncate">{title}</h3>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {loading && (
            <button
              type="button"
              onClick={onStop}
              className="flex items-center gap-1 text-xs text-red-500 hover:bg-red-500/10 transition-colors px-2 py-1 rounded-md cursor-pointer"
            >
              <Square className="h-3 w-3 fill-current" />
              <span>Stop</span>
            </button>
          )}
          {content && (
            <>
              <button
                type="button"
                onClick={handleCopy}
                className="flex items-center gap-1 text-xs text-[var(--muted)] hover:text-[var(--text)] transition-colors px-2 py-1 rounded-md hover:bg-[var(--surface2)] cursor-pointer"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copied ? "Copied" : "Copy"}</span>
              </button>
              <button
                type="button"
                onClick={handleSendToChat}
                className="flex items-center gap-1 text-xs text-[var(--accent)] hover:underline px-2 py-1 cursor-pointer"
              >
                <MessageSquare className="h-3.5 w-3.5" />
                <span>Open in Chat</span>
              </button>
            </>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-4 rounded-xl border border-red-500/30 bg-red-500/5 p-3.5 text-sm text-[var(--text)]"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-500" />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="font-heading text-xs sm:text-sm font-semibold text-[var(--text)]">
                  {error.title}
                </p>
                <button
                  type="button"
                  onClick={onDismissError}
                  aria-label="Dismiss error"
                  className="rounded p-1 text-[var(--muted)] hover:bg-[var(--surface2)] hover:text-[var(--text)] transition-colors cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <p className="text-xs leading-relaxed text-[var(--muted)]">
                {error.message}
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                {error.actionLabel && error.actionPath && (
                  <Button
                    asChild
                    size="sm"
                    variant="outline"
                    className="h-7 px-3 text-xs border-[var(--border)] bg-[var(--surface)]"
                  >
                    <Link to={error.actionPath}>{error.actionLabel}</Link>
                  </Button>
                )}
                {error.retryText && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const retryPrompt = error.retryText;
                      onDismissError();
                      if (retryPrompt) onRetry(retryPrompt);
                    }}
                    className="h-7 gap-1.5 px-3 text-xs border-[var(--border)] bg-[var(--surface)]"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Retry
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="flex-1 overflow-y-auto min-w-0">
        {loading && !content ? (
          <div className="flex flex-col items-center justify-center h-64 text-[var(--muted)] gap-3">
            <Loader2 className="h-7 w-7 animate-spin text-[var(--accent)]" />
            <span className="text-xs">Agent synthesizing specialized solution…</span>
          </div>
        ) : content ? (
          <div className="text-sm text-[var(--text)] leading-relaxed space-y-3 min-w-0">
            <StreamingMarkdown content={content} isStreaming={loading} />
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center h-64 text-center px-6 text-[var(--muted)]">
            <div className="h-10 w-10 rounded-xl bg-[var(--surface2)] flex items-center justify-center mb-2 text-[var(--accent)]">
              ✦
            </div>
            <p className="text-xs max-w-sm leading-relaxed">{placeholder}</p>
          </div>
        )}
      </div>
    </div>
  );
}

// Streaming agent runner using requestAnimationFrame buffer and explicit error handling (zero silent mock fallback)
function useAgentRunner() {
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ChatErrorBanner | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const smoothed = useSmoothedStream({ frameIntervalMs: 15 });

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const stop = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    smoothed.abort();
    setLoading(false);
  }, [smoothed]);

  const clearError = useCallback(() => setError(null), []);

  const runAgent = useCallback(
    async (agent: AgentType, task: string, prompt: string) => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setError(null);
      setLoading(true);
      smoothed.start();

      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();

        const resp = await fetch(AGENT_URL, {
          method: "POST",
          headers: getFunctionHeaders(session?.access_token),
          body: JSON.stringify(buildAgentRequestPayload(agent, task, prompt)),
          signal: controller.signal,
        });

        if (!resp.ok) {
          const errBody = await resp.text().catch(() => "");
          const parsed = parseChatErrorResponse(resp.status, errBody, prompt);
          smoothed.abort();
          setError(parsed);
          toast({
            title: parsed.title,
            description: parsed.message,
            variant: "destructive",
          });
          return;
        }

        const reader = resp.body?.getReader();
        if (!reader) {
          throw new Error("Agent response stream is unavailable.");
        }

        await consumePlainTextStream(reader, (chunk) => smoothed.pushChunk(chunk));
        const finalOutput = smoothed.finish();

        if (!finalOutput && !controller.signal.aborted) {
          setError({
            title: "Agent Returned Empty Response",
            message: "The agent stream closed without output. Please retry.",
            retryText: prompt,
          });
        }
      } catch (err: unknown) {
        smoothed.abort();
        if (err instanceof Error && err.name === "AbortError") {
          return;
        }
        const hadPartial = smoothed.getFullText().length > 0;
        const banner = classifyStreamNetworkError(err, hadPartial, prompt);
        setError(banner);
        toast({
          title: banner.title,
          description: banner.message,
          variant: "destructive",
        });
      } finally {
        setLoading(false);
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    [smoothed, toast]
  );

  return {
    output: smoothed.streamedText,
    loading,
    error,
    clearError,
    stop,
    runAgent,
  };
}
