import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "./useAuth";

export function useDailyUsage() {
  const { user } = useAuth();
  const [count, setCount] = useState(0);
  const [limit, setLimit] = useState(30);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!user) return;
    const { data } = await supabase.rpc("get_daily_usage_status");
    if (data && data[0]) {
      setCount(data[0].request_count ?? 0);
      setLimit(data[0].daily_limit ?? 30);
    }
    setLoading(false);
  }, [user]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { count, limit, loading, refresh, setCount };
}
