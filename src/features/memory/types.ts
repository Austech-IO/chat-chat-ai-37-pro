export const MEMORY_TYPES = [
  "personal",
  "career",
  "education",
  "project",
  "preference",
  "conversation",
  "knowledge",
] as const;

export type MemoryType = (typeof MEMORY_TYPES)[number];

export type MemoryEntry = {
  id: string;
  user_id: string;
  memory_type: MemoryType;
  title: string;
  content: string;
  importance_score: number;
  pinned: boolean;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
};

export type CitationSource = {
  id: string;
  document_id: string;
  file_name: string;
  page_number: number | null;
  snippet: string;
  score: number;
  similarity: number;
  url?: string;
  source_type?: "document" | "web";
};

export type MemoryReference = {
  title: string;
  memory_type: MemoryType;
  similarity: number;
};

export type WebSearchStatusInfo = {
  status: "searching" | "success" | "failed";
  query: string;
  provider?: string;
  resultCount?: number;
  error?: string;
};

export type ChatContext = {
  memories: MemoryReference[];
  citations: CitationSource[];
  webSearch?: WebSearchStatusInfo;
};
