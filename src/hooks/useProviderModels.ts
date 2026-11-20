import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CLOUD_AND_HYBRID_MODELS,
  DEFAULT_LOCAL_OLLAMA_MODELS,
  fetchProvidersCatalog,
  type ModelOption,
} from "@/lib/providers";

export function useProviderModels() {
  const [localModels, setLocalModels] = useState<ModelOption[]>(
    DEFAULT_LOCAL_OLLAMA_MODELS
  );
  const [ollamaOnline, setOllamaOnline] = useState<boolean>(false);
  const [ollamaError, setOllamaError] = useState<string | null>(null);
  const [loadingOllama, setLoadingOllama] = useState<boolean>(false);

  const refresh = useCallback(async (force: boolean = false) => {
    setLoadingOllama(true);
    try {
      const res = await fetchProvidersCatalog(force);
      setLocalModels(res.localModels);
      setOllamaOnline(res.ollamaOnline);
      setOllamaError(res.ollamaError);
    } finally {
      setLoadingOllama(false);
    }
  }, []);

  useEffect(() => {
    void refresh(false);
  }, [refresh]);

  const allModels = useMemo(
    () => [...CLOUD_AND_HYBRID_MODELS, ...localModels],
    [localModels]
  );

  return {
    cloudModels: CLOUD_AND_HYBRID_MODELS,
    localModels,
    allModels,
    ollamaOnline,
    ollamaError,
    loadingOllama,
    refresh,
  };
}
