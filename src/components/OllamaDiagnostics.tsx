import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Cpu,
  Layers,
  RefreshCw,
  Server,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  fetchOllamaDiagnostics,
  type LocalOllamaApiEntry,
  type OllamaDiagnosticsResult,
} from "@/lib/providers";

function formatBytes(bytes?: number): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) {
    return null;
  }
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  const mb = bytes / (1024 * 1024);
  return `${Math.round(mb)} MB`;
}

export interface OllamaDiagnosticsProps {
  compact?: boolean;
  onDiagnosticsUpdate?: (result: OllamaDiagnosticsResult) => void;
}

export function OllamaDiagnostics({
  compact = false,
  onDiagnosticsUpdate,
}: OllamaDiagnosticsProps) {
  const [diagnostics, setDiagnostics] = useState<OllamaDiagnosticsResult | null>(null);
  const [checking, setChecking] = useState<boolean>(true);

  const runCheck = useCallback(async () => {
    setChecking(true);
    try {
      const res = await fetchOllamaDiagnostics(true);
      setDiagnostics(res);
      onDiagnosticsUpdate?.(res);
    } finally {
      setChecking(false);
    }
  }, [onDiagnosticsUpdate]);

  useEffect(() => {
    void runCheck();
  }, [runCheck]);

  const chatModels: LocalOllamaApiEntry[] = diagnostics?.models ?? [];
  const embedModels: LocalOllamaApiEntry[] = diagnostics?.embeddingModels ?? [];
  const discoveredCount =
    diagnostics?.allModels.filter((m) => m.discovered).length ?? 0;

  return (
    <section
      aria-label="Ollama Diagnostics"
      className={
        compact
          ? "space-y-4 text-xs"
          : "rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6 space-y-4 shadow-[var(--shadow)]"
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Server className="h-4 w-4 text-[var(--accent)] shrink-0" />
          <div>
            <h3 className="font-heading text-sm font-semibold text-[var(--text)]">
              Local Ollama Daemon Diagnostics
            </h3>
            <p className="text-[11px] text-[var(--muted)]">
              Checks connectivity to <code className="font-mono">OLLAMA_BASE_URL</code> and lists models from{" "}
              <code className="font-mono">/api/tags</code>.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {diagnostics && (
            <span
              className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                diagnostics.online
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                  : "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400"
              }`}
            >
              {diagnostics.online ? (
                <CheckCircle2 className="h-3 w-3" />
              ) : (
                <AlertCircle className="h-3 w-3" />
              )}
              <span>{diagnostics.online ? "Daemon Online" : "Daemon Offline"}</span>
            </span>
          )}

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void runCheck()}
            disabled={checking}
            className="h-8 text-xs gap-1.5 border-[var(--border)] bg-[var(--surface2)]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checking ? "animate-spin" : ""}`} />
            <span>{checking ? "Checking…" : "Check Connectivity"}</span>
          </Button>
        </div>
      </div>

      {diagnostics && (
        <>
          {/* Connection Metadata Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 py-2 space-y-0.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                OLLAMA_BASE_URL
              </div>
              <div className="font-mono text-xs text-[var(--text)] truncate">
                {diagnostics.baseUrl}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 py-2 space-y-0.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                Probe Latency & Source
              </div>
              <div className="flex items-center gap-2 text-xs text-[var(--text)]">
                <Clock className="h-3 w-3 text-[var(--muted)]" />
                <span className="font-mono">{diagnostics.latencyMs ?? 0} ms</span>
                <span className="text-[11px] text-[var(--muted)]">
                  · {diagnostics.online ? `${discoveredCount} live /api/tags` : "Configured defaults"}
                </span>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 py-2 space-y-0.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                Default Chat Model
              </div>
              <div className="font-mono text-xs text-[var(--text)] truncate">
                {diagnostics.defaultModel}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 py-2 space-y-0.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                Default Embed Model
              </div>
              <div className="font-mono text-xs text-[var(--text)] truncate">
                {diagnostics.embedModel}
              </div>
            </div>
          </div>

          {/* Offline Notice */}
          {!diagnostics.online && diagnostics.error && (
            <div
              role="status"
              className="rounded-xl border border-amber-500/30 bg-amber-500/5 px-3 py-2.5 text-xs text-[var(--text)] space-y-1"
            >
              <div className="font-medium text-amber-600 dark:text-amber-400">
                Unable to connect to local Ollama daemon
              </div>
              <p className="text-[11px] text-[var(--muted)] leading-relaxed">
                {diagnostics.error}
              </p>
            </div>
          )}

          {/* Available Local Chat / Code Models */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                <Cpu className="h-3.5 w-3.5 text-[var(--accent)]" />
                Chat & Code Models ({chatModels.length})
              </span>
              {diagnostics.fallbackToDefaults && (
                <span className="text-[10px] text-[var(--muted)]">
                  Showing configured defaults while offline
                </span>
              )}
            </div>

            {chatModels.length === 0 ? (
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 py-2 text-[11px] text-[var(--muted)]">
                No chat models returned from <code className="font-mono">/api/tags</code>. Pull one with{" "}
                <code className="font-mono">ollama pull {diagnostics.defaultModel}</code>.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {chatModels.map((m) => {
                  const formattedSize = formatBytes(m.size);
                  const paramSize =
                    m.details && typeof m.details.parameter_size === "string"
                      ? m.details.parameter_size
                      : null;
                  return (
                    <div
                      key={m.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 py-2"
                    >
                      <div className="min-w-0">
                        <div className="font-mono text-xs font-medium text-[var(--text)] truncate">
                          {m.model}
                        </div>
                        <div className="text-[10px] text-[var(--muted)] truncate">
                          {m.discovered ? "Fetched from /api/tags" : "Default registry"}
                          {paramSize ? ` · ${paramSize}` : ""}
                          {formattedSize ? ` · ${formattedSize}` : ""}
                        </div>
                      </div>
                      <span className="shrink-0 rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                        Local (Ollama)
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Embedding Models Separated */}
          {embedModels.length > 0 && (
            <div className="space-y-1.5">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                <Layers className="h-3.5 w-3.5 text-[var(--muted)]" />
                Embedding-Only Models ({embedModels.length})
              </span>
              <div className="flex flex-wrap gap-2">
                {embedModels.map((m) => (
                  <div
                    key={m.id}
                    className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface2)] px-2.5 py-1 text-[11px]"
                  >
                    <span className="font-mono text-[var(--text)]">{m.model}</span>
                    <span className="text-[10px] text-[var(--muted)]">
                      {m.discovered ? "/api/tags" : "default"}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
