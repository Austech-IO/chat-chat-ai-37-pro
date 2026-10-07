import { useEffect, useState } from "react";
import { Plus, Pin, PinOff, Trash2, Search, Loader2, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { useToast } from "@/hooks/use-toast";
import {
  listMemories, createMemory, updateMemory, deleteMemory, togglePin,
} from "./api";
import { MEMORY_TYPES, type MemoryEntry, type MemoryType } from "./types";

const TYPE_COLORS: Record<MemoryType, string> = {
  personal: "bg-pink-500/15 text-pink-300 border-pink-500/30",
  career: "bg-blue-500/15 text-blue-300 border-blue-500/30",
  education: "bg-purple-500/15 text-purple-300 border-purple-500/30",
  project: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  preference: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  conversation: "bg-cyan-500/15 text-cyan-300 border-cyan-500/30",
  knowledge: "bg-slate-500/15 text-slate-300 border-slate-500/30",
};

export default function MemoryPage() {
  const { toast } = useToast();
  const [memories, setMemories] = useState<MemoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<MemoryEntry | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);

  const refresh = async () => {
    setLoading(true);
    try {
      setMemories(await listMemories(search));
    } catch (e) {
      toast({ title: "Failed to load memories", description: String(e), variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const t = setTimeout(refresh, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  return (
    <div className="max-w-5xl mx-auto p-6 sm:p-8 lg:p-10 space-y-8 pb-12">
      <header className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 border-b border-[var(--border)] pb-6">
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent)] mb-1">
            <span>✦</span> Context Memory
          </div>
          <h1 className="font-heading text-2xl sm:text-3xl font-bold tracking-tight text-[var(--text)]">
            Memory Workspace
          </h1>
          <p className="text-sm text-[var(--muted)] mt-1.5 leading-relaxed max-w-2xl">
            Long-term context and instructions Austech AI leverages across conversations. Pin what matters most.
          </p>
        </div>
        <Dialog open={dialogOpen} onOpenChange={(o) => { setDialogOpen(o); if (!o) setEditing(null); }}>
          <DialogTrigger asChild>
            <Button className="gap-2 bg-[var(--accent)] text-white hover:opacity-90 shadow-sm">
              <Plus className="h-4 w-4" /> New memory
            </Button>
          </DialogTrigger>
          <MemoryDialog
            editing={editing}
            onSaved={async () => { setDialogOpen(false); setEditing(null); await refresh(); }}
          />
        </Dialog>
      </header>

      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--muted)]" />
        <Input
          placeholder="Search memories..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="pl-10 bg-[var(--surface)] border-[var(--border)] text-[var(--text)] placeholder-[var(--muted)]"
        />
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-[var(--muted)]" />
        </div>
      ) : memories.length === 0 ? (
        <div className="text-center py-16 border border-dashed border-[var(--border)] rounded-2xl bg-[var(--surface)]/50">
          <p className="text-[var(--muted)] text-sm">No memories recorded yet. Create your first context entry.</p>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {memories.map((m) => (
            <Card key={m.id} className="p-4 space-y-3 bg-[var(--surface)] border-[var(--border)] shadow-sm hover:shadow-[var(--shadow)] hover:border-[var(--muted)] transition-all">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge variant="outline" className={TYPE_COLORS[m.memory_type]}>
                      {m.memory_type}
                    </Badge>
                    {m.pinned && <Pin className="h-3 w-3 text-[var(--accent)]" />}
                    <span className="text-xs text-[var(--muted)]">★ {m.importance_score}</span>
                  </div>
                  <h3 className="font-heading font-semibold mt-2 truncate text-[var(--text)]">{m.title}</h3>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <Button
                    size="icon" variant="ghost" className="h-8 w-8 text-[var(--muted)] hover:text-[var(--text)]"
                    onClick={async () => { await togglePin(m.id, !m.pinned); refresh(); }}
                    aria-label={m.pinned ? "Unpin" : "Pin"}
                  >
                    {m.pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                  </Button>
                  <Button
                    size="icon" variant="ghost" className="h-8 w-8 text-[var(--muted)] hover:text-[var(--text)]"
                    onClick={() => { setEditing(m); setDialogOpen(true); }}
                    aria-label="Edit"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    size="icon" variant="ghost" className="h-8 w-8 text-destructive"
                    onClick={async () => {
                      if (!confirm("Delete this memory?")) return;
                      await deleteMemory(m.id);
                      refresh();
                    }}
                    aria-label="Delete"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
              <p className="text-sm text-[var(--muted)] line-clamp-3 whitespace-pre-wrap leading-relaxed">{m.content}</p>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

function MemoryDialog({
  editing,
  onSaved,
}: {
  editing: MemoryEntry | null;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [title, setTitle] = useState(editing?.title ?? "");
  const [content, setContent] = useState(editing?.content ?? "");
  const [type, setType] = useState<MemoryType>(editing?.memory_type ?? "knowledge");
  const [importance, setImportance] = useState<number>(editing?.importance_score ?? 50);
  const [pinned, setPinned] = useState(editing?.pinned ?? false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setTitle(editing?.title ?? "");
    setContent(editing?.content ?? "");
    setType(editing?.memory_type ?? "knowledge");
    setImportance(editing?.importance_score ?? 50);
    setPinned(editing?.pinned ?? false);
  }, [editing]);

  const save = async () => {
    if (!title.trim() || !content.trim()) {
      toast({ title: "Title and content required", variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        await updateMemory(editing.id, { title, content, memory_type: type, importance_score: importance, pinned });
      } else {
        await createMemory({ title, content, memory_type: type, importance_score: importance, pinned });
      }
      toast({ title: editing ? "Memory updated" : "Memory created" });
      onSaved();
    } catch (e) {
      toast({ title: "Save failed", description: String(e), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <DialogContent className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{editing ? "Edit memory" : "New memory"}</DialogTitle>
      </DialogHeader>
      <div className="space-y-4">
        <div>
          <label className="text-xs font-medium text-muted-foreground">Title</label>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. My role at Acme" />
        </div>
        <div>
          <label className="text-xs font-medium text-muted-foreground">Content</label>
          <Textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="The fact, preference, or context to remember…"
            rows={6}
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-xs font-medium text-muted-foreground">Type</label>
            <Select value={type} onValueChange={(v) => setType(v as MemoryType)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {MEMORY_TYPES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <label className="text-xs font-medium text-muted-foreground">
              Importance: {importance}
            </label>
            <Slider
              value={[importance]}
              min={0} max={100} step={5}
              onValueChange={([v]) => setImportance(v)}
              className="mt-3"
            />
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm cursor-pointer">
          <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
          Pin (always inject into context)
        </label>
      </div>
      <DialogFooter>
        <Button onClick={save} disabled={saving} className="gap-2">
          {saving && <Loader2 className="h-4 w-4 animate-spin" />}
          {editing ? "Update" : "Create"}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
