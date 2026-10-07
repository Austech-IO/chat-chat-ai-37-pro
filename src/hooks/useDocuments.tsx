import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "./useAuth";

export interface DocumentRow {
  id: string;
  file_name: string;
  mime_type: string | null;
  size_bytes: number | null;
  status: "queued" | "processing" | "ready" | "error";
  error: string | null;
  created_at: string;
}

const ALLOWED = [".txt", ".md", ".json", ".csv", ".pdf"];
const MAX_BYTES = 5 * 1024 * 1024;

export function useDocuments() {
  const { user } = useAuth();
  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    const { data } = await supabase
      .from("documents")
      .select("id, file_name, mime_type, size_bytes, status, error, created_at")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false });
    setDocuments((data ?? []) as DocumentRow[]);
    setLoading(false);
  }, [user]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Realtime status updates
  useEffect(() => {
    if (!user) return;
    const channel = supabase
      .channel(`documents:${user.id}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "documents", filter: `user_id=eq.${user.id}` },
        () => refresh(),
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [user, refresh]);

  const upload = useCallback(
    async (file: File) => {
      if (!user) throw new Error("Not signed in");
      const lower = file.name.toLowerCase();
      if (!ALLOWED.some((ext) => lower.endsWith(ext))) {
        throw new Error(`Unsupported type. Allowed: ${ALLOWED.join(", ")}`);
      }
      if (file.size > MAX_BYTES) {
        throw new Error("File too large (max 5MB)");
      }

      const { data: doc, error: insErr } = await supabase
        .from("documents")
        .insert({
          user_id: user.id,
          file_name: file.name,
          mime_type: file.type || null,
          size_bytes: file.size,
          status: "queued",
        })
        .select("id")
        .single();
      if (insErr || !doc) throw new Error(insErr?.message ?? "Could not create document");

      const path = `${user.id}/${doc.id}/${file.name}`;
      const { error: upErr } = await supabase.storage.from("documents").upload(path, file, {
        upsert: true,
        contentType: file.type || undefined,
      });
      if (upErr) {
        await supabase.from("documents").update({ status: "error", error: upErr.message }).eq("id", doc.id);
        throw new Error(upErr.message);
      }

      // Fire-and-forget ingestion (do not block UI)
      supabase.functions
        .invoke("process-upload", { body: { document_id: doc.id } })
        .catch((e) => console.error("process-upload invoke failed:", e));

      await refresh();
      return doc.id;
    },
    [user, refresh],
  );

  const remove = useCallback(
    async (id: string) => {
      if (!user) return;
      const doc = documents.find((d) => d.id === id);
      if (doc) {
        await supabase.storage.from("documents").remove([`${user.id}/${id}/${doc.file_name}`]);
      }
      await supabase.from("documents").delete().eq("id", id);
      setDocuments((prev) => prev.filter((d) => d.id !== id));
    },
    [user, documents],
  );

  return { documents, loading, upload, remove, refresh };
}
