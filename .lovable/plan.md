## Goal
Add semantic RAG (pgvector), persist sources & compare-mode results, and ship message + conversation UX controls — without redesigning the existing Index UI or touching auth/billing.

## Constraints (from spec)
- No UI redesign. No removed features. No auth/billing changes.
- Minimal, production-safe, incremental.
- Top 3–5 chunks per query. Async embedding generation. Don't block UI on ingest.

## Delivery in 4 turns

### Turn A — Foundation: storage + documents schema + uploads UI hook
1. **Migration:**
   - Enable `vector` extension.
   - `documents` table: `id, user_id, file_name, mime_type, size_bytes, status (queued|processing|ready|error), error, created_at, updated_at`.
   - `document_chunks` table: `id, document_id, user_id, file_name, chunk_index, content text, metadata jsonb, embedding vector(1536)`.
   - IVFFLAT index on `document_chunks.embedding` (cosine), partial filter on `user_id`.
   - RLS: owner-only on both tables.
   - Storage bucket `documents` (private). RLS on `storage.objects` keyed on first folder = `auth.uid()`.
2. **Edge function `process-upload`** (verify_jwt=true, service-role for writes):
   - Input: `{ document_id }`.
   - Loads file from storage, extracts text (txt/md/json natively; pdf via `pdf-parse` ESM; reject others for now).
   - Chunks (~800 tokens, 100 overlap).
   - Calls Lovable AI Gateway embeddings (`google/text-embedding-004` if available; otherwise `openai/text-embedding-3-small` 1536-dim).
   - Inserts chunks; sets document `status=ready`.
3. **Frontend hook**: `useDocuments` (list/upload/delete) + minimal "Knowledge" button in existing header opening a Sheet (no layout redesign — additive only). Drag-drop or file picker → uploads to `documents/{user_id}/{doc_id}/{filename}` → invokes `process-upload`.

### Turn B — RAG retrieval + persistent sources
4. **Migration:**
   - `match_document_chunks(query_embedding vector(1536), match_count int, owner uuid)` SECURITY DEFINER, returns top-k by cosine for that owner.
   - `message_sources` table: `id, message_id, document_id, file_name, chunk_index, snippet, similarity, created_at`. RLS via `messages → conversations → user_id`.
5. **Edge function `chat`** (extend existing):
   - If user has any `ready` documents, embed the latest user message, call `match_document_chunks` (k=5), build a "Context" block prepended to system prompt.
   - Return retrieved sources in a final SSE event `data: {"sources":[...]}` before `[DONE]`.
6. **Frontend**:
   - Parse `sources` event, persist to `message_sources` keyed to the just-inserted assistant message id.
   - Render small source chips under assistant messages; load from DB on conversation switch.

### Turn C — Compare mode persistence + message-level controls
7. **Migration:** `compare_results` table: `id, message_id (assistant placeholder), conversation_id, model, response, created_at`. RLS through conversation ownership.
8. **Frontend:**
   - When compare mode is active (assume existing toggle; if absent in current Index, add a single Switch in header — no layout change), `send()` fans out to N models in parallel, persists each to `compare_results`, restores on conversation load.
   - Per assistant message: **Copy** (already done), **Regenerate** (re-run last user turn, replaces this message), **Delete** (remove from DB + state), **Stop** (AbortController on the active stream).
9. Cancel button visible while `isStreaming`.

### Turn D — Conversation management + polish
10. Rename conversation (inline edit on hover; uses existing `convs.rename`).
11. Conversation search (client-side filter input above list).
12. Auto-title: after first assistant reply, if title is the truncated user prompt, call `chat` with a tiny "title this conversation in 5 words" prompt and `convs.rename`. Best-effort, non-blocking.
13. QA: dev build, smoke test upload → chat-with-context → sources persist after refresh; verify regenerate/delete/stop; verify compare results restore.

## Technical notes
- Embeddings model: try `google/text-embedding-004` (768-dim) first. If only OpenAI embeddings are reachable through Lovable Gateway, use `openai/text-embedding-3-small` (1536-dim). Lock the column dimension to whichever we choose **before** Turn A migration. Default plan assumes 1536; will confirm at Turn A and adjust.
- PDF parsing in Deno: use `npm:pdf-parse@1.1.1`. If unstable, fall back to txt/md/json only and surface a clear "PDF parsing unavailable" message.
- IVFFLAT requires `ANALYZE` after first inserts; we'll create the index with `lists=100` and document this.
- Sources delivered as a trailing SSE event keeps the existing token streaming intact.
- Compare mode persistence keys on a synthetic assistant `message_id` so a single conversation row can hold multiple model responses.
- Stop generation uses `AbortController` already-supported by `fetch`; partial assistant text is still saved.

## Out of scope (per spec "DO NOT")
- Auth/billing changes.
- UI redesign — all new controls are additive (chips, small icon buttons, Sheet panel).
- Click-source-to-highlight-knowledge-panel deep linking (basic chip + filename only in this pass; can be added later).

## Approval gates
I will pause for your OK after each turn before starting the next, since this touches DB schema and edge functions. Reply "go A" to start Turn A.
