
SET LOCAL maintenance_work_mem = '128MB';

CREATE TYPE public.memory_type AS ENUM (
  'personal','career','education','project','preference','conversation','knowledge'
);

CREATE TABLE public.memory_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  memory_type public.memory_type NOT NULL DEFAULT 'knowledge',
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  embedding vector(1536),
  importance_score INTEGER NOT NULL DEFAULT 50 CHECK (importance_score BETWEEN 0 AND 100),
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.memory_entries TO authenticated;
GRANT ALL ON public.memory_entries TO service_role;

ALTER TABLE public.memory_entries ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users view own memories" ON public.memory_entries
  FOR SELECT TO authenticated USING (auth.uid() = user_id);
CREATE POLICY "Users insert own memories" ON public.memory_entries
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users update own memories" ON public.memory_entries
  FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users delete own memories" ON public.memory_entries
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

CREATE INDEX idx_memory_entries_user ON public.memory_entries(user_id);
CREATE INDEX idx_memory_entries_type ON public.memory_entries(memory_type);
CREATE INDEX idx_memory_entries_pinned ON public.memory_entries(user_id, pinned) WHERE pinned = TRUE;

CREATE TRIGGER trg_memory_entries_updated_at
  BEFORE UPDATE ON public.memory_entries
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.document_chunks
  ADD COLUMN IF NOT EXISTS page_number INTEGER,
  ADD COLUMN IF NOT EXISTS token_count INTEGER,
  ADD COLUMN IF NOT EXISTS fts tsvector
    GENERATED ALWAYS AS (to_tsvector('english', coalesce(content, ''))) STORED;

CREATE INDEX IF NOT EXISTS idx_document_chunks_fts ON public.document_chunks USING gin(fts);

CREATE OR REPLACE FUNCTION public.match_memories(
  query_embedding vector(1536),
  match_count INTEGER DEFAULT 5,
  min_similarity FLOAT DEFAULT 0.3
)
RETURNS TABLE (
  id UUID,
  memory_type public.memory_type,
  title TEXT,
  content TEXT,
  importance_score INTEGER,
  pinned BOOLEAN,
  similarity FLOAT
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid UUID := auth.uid();
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  RETURN QUERY
  SELECT m.id, m.memory_type, m.title, m.content, m.importance_score, m.pinned,
         (1 - (m.embedding <=> query_embedding))::FLOAT AS similarity
  FROM public.memory_entries m
  WHERE m.user_id = uid
    AND m.embedding IS NOT NULL
    AND (1 - (m.embedding <=> query_embedding)) >= min_similarity
  ORDER BY
    m.pinned DESC,
    (1 - (m.embedding <=> query_embedding)) * (0.5 + m.importance_score::float / 200.0) DESC
  LIMIT match_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.match_document_chunks(
  query_embedding vector(1536),
  query_text TEXT DEFAULT '',
  match_count INTEGER DEFAULT 6,
  min_similarity FLOAT DEFAULT 0.25
)
RETURNS TABLE (
  id UUID,
  document_id UUID,
  file_name TEXT,
  chunk_index INTEGER,
  page_number INTEGER,
  content TEXT,
  similarity FLOAT,
  fts_rank FLOAT,
  score FLOAT
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid UUID := auth.uid();
  ts_query tsquery;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  ts_query := CASE
    WHEN length(trim(query_text)) > 0
      THEN websearch_to_tsquery('english', query_text)
    ELSE NULL
  END;

  RETURN QUERY
  WITH vector_hits AS (
    SELECT c.id, c.document_id, c.file_name, c.chunk_index, c.page_number, c.content,
           (1 - (c.embedding <=> query_embedding))::FLOAT AS sim
    FROM public.document_chunks c
    WHERE c.user_id = uid AND c.embedding IS NOT NULL
    ORDER BY c.embedding <=> query_embedding
    LIMIT GREATEST(match_count * 4, 20)
  ),
  fts_hits AS (
    SELECT c.id, c.document_id, c.file_name, c.chunk_index, c.page_number, c.content,
           ts_rank(c.fts, ts_query)::FLOAT AS rank
    FROM public.document_chunks c
    WHERE c.user_id = uid
      AND ts_query IS NOT NULL
      AND c.fts @@ ts_query
    ORDER BY rank DESC
    LIMIT GREATEST(match_count * 4, 20)
  ),
  combined AS (
    SELECT id, document_id, file_name, chunk_index, page_number, content,
           COALESCE(sim, 0)::FLOAT AS similarity, 0::FLOAT AS fts_rank
    FROM vector_hits
    UNION ALL
    SELECT id, document_id, file_name, chunk_index, page_number, content,
           0::FLOAT, COALESCE(rank, 0)::FLOAT
    FROM fts_hits
  ),
  merged AS (
    SELECT id,
           (array_agg(document_id))[1] AS document_id,
           (array_agg(file_name))[1] AS file_name,
           (array_agg(chunk_index))[1] AS chunk_index,
           (array_agg(page_number))[1] AS page_number,
           (array_agg(content))[1] AS content,
           MAX(similarity) AS similarity,
           MAX(fts_rank) AS fts_rank
    FROM combined
    GROUP BY id
  )
  SELECT m.id, m.document_id, m.file_name, m.chunk_index, m.page_number, m.content,
         m.similarity, m.fts_rank,
         (0.7 * m.similarity + 0.3 * LEAST(m.fts_rank, 1.0))::FLOAT AS score
  FROM merged m
  WHERE m.similarity >= min_similarity OR m.fts_rank > 0
  ORDER BY score DESC
  LIMIT match_count;
END;
$$;
