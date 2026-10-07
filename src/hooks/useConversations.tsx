import { createContext, useContext, useCallback, useEffect, useState, type ReactNode } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "./useAuth";

export interface Conversation {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

interface ConversationsContextType {
  conversations: Conversation[];
  activeId: string | null;
  setActiveId: (id: string | null) => void;
  loading: boolean;
  create: (title?: string) => Promise<string | null>;
  rename: (id: string, title: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  refresh: () => Promise<void>;
  touch: (id: string) => Promise<void>;
}

const ConversationsContext = createContext<ConversationsContextType | null>(null);

export function ConversationsProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      const { data } = await supabase
        .from("conversations")
        .select("id, title, created_at, updated_at")
        .eq("user_id", user.id)
        .order("updated_at", { ascending: false });
      setConversations(data ?? []);
    } catch {
      // offline / mock fallback
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const create = useCallback(async (title = "New Chat") => {
    if (!user) {
      const mockId = "mock-" + Date.now();
      const mockConvo: Conversation = {
        id: mockId,
        title,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      setConversations((prev) => [mockConvo, ...prev]);
      setActiveId(mockId);
      return mockId;
    }
    try {
      const { data } = await supabase
        .from("conversations")
        .insert({ user_id: user.id, title })
        .select("id, title, created_at, updated_at")
        .single();
      if (!data) return null;
      setConversations((prev) => [data, ...prev]);
      setActiveId(data.id);
      return data.id;
    } catch {
      const mockId = "mock-" + Date.now();
      const mockConvo: Conversation = {
        id: mockId,
        title,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      setConversations((prev) => [mockConvo, ...prev]);
      setActiveId(mockId);
      return mockId;
    }
  }, [user]);

  const rename = useCallback(async (id: string, title: string) => {
    try {
      await supabase.from("conversations").update({ title }).eq("id", id);
    } catch {
      // fallback
    }
    setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, title } : c)));
  }, []);

  const remove = useCallback(async (id: string) => {
    try {
      await supabase.from("conversations").delete().eq("id", id);
    } catch {
      // fallback
    }
    setConversations((prev) => prev.filter((c) => c.id !== id));
    setActiveId((cur) => (cur === id ? null : cur));
  }, []);

  const touch = useCallback(async (id: string) => {
    try {
      await supabase.from("conversations").update({ updated_at: new Date().toISOString() }).eq("id", id);
    } catch {
      // fallback
    }
  }, []);

  return (
    <ConversationsContext.Provider
      value={{
        conversations,
        activeId,
        setActiveId,
        loading,
        create,
        rename,
        remove,
        refresh,
        touch,
      }}
    >
      {children}
    </ConversationsContext.Provider>
  );
}

export function useConversations() {
  const ctx = useContext(ConversationsContext);
  if (!ctx) {
    throw new Error("useConversations must be used within a ConversationsProvider");
  }
  return ctx;
}
