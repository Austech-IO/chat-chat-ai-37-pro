// Deterministic lexical embedding shared by ingestion, chat retrieval, and memory.
// Must stay identical to process-upload so query and chunk vectors live in the same space.
export const EMBED_DIM = 1536;

function fnv1a(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return h >>> 0;
}

export function embedOne(text: string): number[] {
  const vec = new Float64Array(EMBED_DIM);
  const tokens = text.toLowerCase().match(/[a-z0-9]{2,}/g) ?? [];
  for (const tok of tokens) {
    const h1 = fnv1a(tok);
    const h2 = fnv1a("\u0001" + tok);
    vec[h1 % EMBED_DIM] += (h1 & 1) === 0 ? 1 : -1;
    vec[h2 % EMBED_DIM] += (h2 & 1) === 0 ? 1 : -1;
  }
  let norm = 0;
  for (let i = 0; i < EMBED_DIM; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm) || 1;
  return Array.from(vec, (v) => v / norm);
}
