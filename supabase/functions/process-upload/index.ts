// Ingest an uploaded document: extract text, chunk, embed, store chunks.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const EMBED_DIM = 1536;
const CHUNK_SIZE = 1200; // chars (~300 tokens)
const CHUNK_OVERLAP = 150;

function chunkText(text: string): string[] {
  const clean = text.replace(/\r\n/g, "\n").replace(/\u0000/g, "").trim();
  if (!clean) return [];
  const chunks: string[] = [];
  let i = 0;
  while (i < clean.length) {
    const end = Math.min(i + CHUNK_SIZE, clean.length);
    chunks.push(clean.slice(i, end));
    if (end >= clean.length) break;
    i = end - CHUNK_OVERLAP;
  }
  return chunks;
}

const TEXT_EXTENSIONS = [
  ".txt", ".md", ".markdown", ".json", ".csv", ".tsv",
  ".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts",
  ".py", ".html", ".htm", ".css", ".scss", ".sass", ".less",
  ".sql", ".sh", ".bash", ".zsh", ".yaml", ".yml", ".xml",
  ".toml", ".ini", ".cfg", ".conf", ".log", ".go", ".rs",
  ".java", ".c", ".cpp", ".h", ".hpp", ".php", ".rb",
  ".swift", ".kt", ".vue", ".svelte", ".astro", ".graphql",
  ".gql", ".prisma", ".env.example",
];

async function extractText(bytes: Uint8Array, mime: string, name: string): Promise<string> {
  const lower = name.toLowerCase();
  // PDF
  if (mime === "application/pdf" || lower.endsWith(".pdf")) {
    try {
      const mod = await import("npm:pdf-parse@1.1.1");
      const pdfParse = (mod as any).default ?? mod;
      const result = await pdfParse(bytes);
      return result.text ?? "";
    } catch (e) {
      throw new Error(`PDF parsing failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  // Plain text & source code family
  if (
    mime?.startsWith("text/") ||
    mime === "application/json" ||
    TEXT_EXTENSIONS.some((ext) => lower.endsWith(ext))
  ) {
    return new TextDecoder("utf-8").decode(bytes);
  }
  throw new Error(`Unsupported file type: ${mime || lower}`);
}

// Deterministic hashing-based embedding (bag-of-tokens with FNV-1a hashing
// projected onto EMBED_DIM, L2-normalized). Lovable AI Gateway does not
// currently expose an embeddings endpoint, so we use a local lexical embedding
// that works with pgvector cosine similarity.
function fnv1a(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return h >>> 0;
}

function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]{2,}/g) ?? [];
}

function embedOne(text: string): number[] {
  const vec = new Float64Array(EMBED_DIM);
  const tokens = tokenize(text);
  for (const tok of tokens) {
    const h1 = fnv1a(tok);
    const h2 = fnv1a("\u0001" + tok);
    const i1 = h1 % EMBED_DIM;
    const i2 = h2 % EMBED_DIM;
    const s1 = (h1 & 1) === 0 ? 1 : -1;
    const s2 = (h2 & 1) === 0 ? 1 : -1;
    vec[i1] += s1;
    vec[i2] += s2;
    // bigram
    // (kept lightweight; unigrams already work well with cosine)
  }
  // L2 normalize
  let norm = 0;
  for (let i = 0; i < EMBED_DIM; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm) || 1;
  const out = new Array<number>(EMBED_DIM);
  for (let i = 0; i < EMBED_DIM; i++) out[i] = vec[i] / norm;
  return out;
}

function embedBatch(texts: string[]): number[][] {
  return texts.map(embedOne);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
  const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  try {
    // Auth
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Not authenticated" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: userData, error: userErr } = await userClient.auth.getUser();
    if (userErr || !userData.user) {
      return new Response(JSON.stringify({ error: "Not authenticated" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const userId = userData.user.id;

    const body = await req.json().catch(() => ({}));
    const documentId = typeof body?.document_id === "string" ? body.document_id : null;
    if (!documentId) {
      return new Response(JSON.stringify({ error: "document_id required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Service-role client for trusted writes
    const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    // Fetch document, verify ownership
    const { data: doc, error: docErr } = await admin
      .from("documents")
      .select("id, user_id, file_name, mime_type")
      .eq("id", documentId)
      .single();
    if (docErr || !doc) throw new Error("Document not found");
    if (doc.user_id !== userId) throw new Error("Forbidden");

    await admin.from("documents").update({ status: "processing", error: null }).eq("id", documentId);

    // Download from storage
    const storagePath = `${userId}/${documentId}/${doc.file_name}`;
    const { data: file, error: dlErr } = await admin.storage.from("documents").download(storagePath);
    if (dlErr || !file) throw new Error(`Download failed: ${dlErr?.message ?? "no file"}`);
    const bytes = new Uint8Array(await file.arrayBuffer());

    // Extract + chunk
    const text = await extractText(bytes, doc.mime_type ?? "", doc.file_name);
    const chunks = chunkText(text);
    if (chunks.length === 0) throw new Error("No text extracted from document");

    // Wipe any prior chunks (re-ingest safety)
    await admin.from("document_chunks").delete().eq("document_id", documentId);

    // Embed in batches of 32
    const BATCH = 32;
    for (let i = 0; i < chunks.length; i += BATCH) {
      const slice = chunks.slice(i, i + BATCH);
      const embeddings = embedBatch(slice);
      const rows = slice.map((content, idx) => ({
        document_id: documentId,
        user_id: userId,
        file_name: doc.file_name,
        chunk_index: i + idx,
        content,
        embedding: embeddings[idx] as unknown as string, // pg accepts array; client will JSON-encode
        metadata: {},
      }));
      const { error: insErr } = await admin.from("document_chunks").insert(rows);
      if (insErr) throw new Error(`Insert chunks failed: ${insErr.message}`);
    }

    await admin.from("documents").update({ status: "ready", error: null }).eq("id", documentId);

    return new Response(JSON.stringify({ ok: true, chunks: chunks.length }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    console.error("process-upload error:", e);
    const msg = e instanceof Error ? e.message : "Unknown error";
    try {
      const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
      const SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
      const admin = createClient(SUPABASE_URL, SRK);
      const body = await req.clone().json().catch(() => ({}));
      if (body?.document_id) {
        await admin.from("documents").update({ status: "error", error: msg }).eq("id", body.document_id);
      }
    } catch {}
    return new Response(JSON.stringify({ error: msg }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
