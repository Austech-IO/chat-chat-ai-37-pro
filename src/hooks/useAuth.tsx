import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { User, Session } from "@supabase/supabase-js";

export type AppRole = "user" | "pro" | "admin" | "editor";

type AuthCtx = {
  user: User | null;
  session: Session | null;
  loading: boolean;
  role: AppRole;
  isAdmin: boolean;
  signOut: () => Promise<void>;
  refreshRole: () => Promise<void>;
};

const Ctx = createContext<AuthCtx>({
  user: null,
  session: null,
  loading: true,
  role: "user",
  isAdmin: false,
  signOut: async () => {},
  refreshRole: async () => {},
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [role, setRole] = useState<AppRole>("user");

  const fetchRole = async (currentUser: User | null) => {
    if (!currentUser) {
      setRole("user");
      return;
    }

    // Default primary admin email
    if (currentUser.email === "austechiollm@gmail.com") {
      setRole("admin");
      return;
    }

    // Check user metadata
    if (currentUser.user_metadata?.role === "admin" || currentUser.app_metadata?.role === "admin") {
      setRole("admin");
      return;
    }

    try {
      const { data } = await supabase
        .from("user_roles")
        .select("role")
        .eq("user_id", currentUser.id)
        .maybeSingle();

      if (data?.role) {
        setRole(data.role as AppRole);
      } else {
        setRole((currentUser.user_metadata?.role as AppRole) || "user");
      }
    } catch {
      // Fallback
      setRole((currentUser.user_metadata?.role as AppRole) || "user");
    }
  };

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_e, s) => {
      setSession(s);
      setUser(s?.user ?? null);
      fetchRole(s?.user ?? null);
      setLoading(false);
    });

    supabase.auth.getSession().then(({ data: { session: currentSession } }) => {
      setSession(currentSession);
      setUser(currentSession?.user ?? null);
      fetchRole(currentSession?.user ?? null);
      setLoading(false);
    });

    return () => subscription.unsubscribe();
  }, []);

  const refreshRole = async () => {
    await fetchRole(user);
  };

  const signOut = async () => {
    await supabase.auth.signOut();
  };

  const isAdmin = role === "admin" || user?.email === "austechiollm@gmail.com";

  return (
    <Ctx.Provider value={{ user, session, loading, role, isAdmin, signOut, refreshRole }}>
      {children}
    </Ctx.Provider>
  );
}

export const useAuth = () => useContext(Ctx);
