import { supabase } from "@/integrations/supabase/client";
import type { MemoryEntry, MemoryType } from "./types";

const EMBED_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/embed`;

async function getEmbedding(text: string): Promise<number[] | null> {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) return null;
    const resp = await fetch(EMBED_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
        apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
      },
      body: JSON.stringify({ text }),
    });
    if (!resp.ok) return null;
    const json = await resp.json();
    return Array.isArray(json?.embedding) ? json.embedding : null;
  } catch {
    return null;
  }
}

export async function listMemories(search?: string): Promise<MemoryEntry[]> {
  let q = supabase
    .from("memory_entries")
    .select("*")
    .order("pinned", { ascending: false })
    .order("updated_at", { ascending: false });
  if (search?.trim()) {
    q = q.or(`title.ilike.%${search}%,content.ilike.%${search}%`);
  }
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as MemoryEntry[];
}

export async function createMemory(input: {
  title: string;
  content: string;
  memory_type: MemoryType;
  importance_score?: number;
  pinned?: boolean;
}): Promise<MemoryEntry> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  const embedding = await getEmbedding(`${input.title}\n\n${input.content}`);

  const insert = {
    user_id: user.id,
    title: input.title,
    content: input.content,
    memory_type: input.memory_type,
    importance_score: input.importance_score ?? 50,
    pinned: input.pinned ?? false,
    embedding: embedding ? (embedding as unknown as string) : null,
  };

  const { data, error } = await supabase
    .from("memory_entries")
    .insert(insert)
    .select()
    .single();
  if (error) throw error;
  return data as MemoryEntry;
}

export async function updateMemory(
  id: string,
  input: Partial<Pick<MemoryEntry, "title" | "content" | "memory_type" | "importance_score" | "pinned">>,
): Promise<MemoryEntry> {
  const patch: {
    title?: string;
    content?: string;
    memory_type?: MemoryType;
    importance_score?: number;
    pinned?: boolean;
    embedding?: string;
  } = { ...input };
  if (input.title !== undefined || input.content !== undefined) {
    const { data: existing } = await supabase
      .from("memory_entries")
      .select("title, content")
      .eq("id", id)
      .single();
    const title = input.title ?? existing?.title ?? "";
    const content = input.content ?? existing?.content ?? "";
    const embedding = await getEmbedding(`${title}\n\n${content}`);
    if (embedding) patch.embedding = embedding as unknown as string;
  }


  const { data, error } = await supabase
    .from("memory_entries")
    .update(patch)
    .eq("id", id)
    .select()
    .single();
  if (error) throw error;
  return data as MemoryEntry;
}

export async function deleteMemory(id: string): Promise<void> {
  const { error } = await supabase.from("memory_entries").delete().eq("id", id);
  if (error) throw error;
}

export async function togglePin(id: string, pinned: boolean): Promise<void> {
  const { error } = await supabase.from("memory_entries").update({ pinned }).eq("id", id);
  if (error) throw error;
}
