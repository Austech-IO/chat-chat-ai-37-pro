import React from "react";

export function AdaptiveResponseCard() {
  return (
    <div className="space-y-4 my-2 animate-rise">
      <div className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)]/10 px-2.5 py-0.5 text-[11px] font-semibold text-[var(--accent)]">
        <span>✦</span> Adaptive layout
      </div>

      <div>
        <h3 className="font-heading text-lg sm:text-xl font-bold text-[var(--text)] tracking-tight">
          Two philosophies, one goal
        </h3>
        <p className="text-sm text-[var(--muted)] mt-0.5">
          Qwen and Gemini are solving AI-interface design from opposite ends.
        </p>
      </div>

      {/* Stat row */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-3 text-xs text-[var(--muted)]">
          <b className="block text-sm font-bold text-[var(--text)] mb-0.5">Multi-model</b>
          Qwen shows every model as a switchable option
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-3 text-xs text-[var(--muted)]">
          <b className="block text-sm font-bold text-[var(--text)] mb-0.5">Adaptive</b>
          Gemini reshapes layout per response
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-3 text-xs text-[var(--muted)]">
          <b className="block text-sm font-bold text-[var(--text)] mb-0.5">MD3 Elevation</b>
          Elevation & motion baked into Google's system
        </div>
      </div>

      {/* Compare Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-sm hover:border-[var(--muted)] transition-colors">
          <h4 className="flex items-center gap-1.5 font-heading text-sm font-bold text-[var(--text)] mb-2.5">
            <span className="text-[var(--accent)]">✦</span> Qwen
          </h4>
          <ul className="space-y-1.5 text-xs sm:text-[13px] text-[var(--muted)] leading-relaxed list-disc pl-4">
            <li>
              <strong className="text-[var(--text)] font-semibold">Transparent tools</strong> — model picker front and center
            </li>
            <li>
              <strong className="text-[var(--text)] font-semibold">Feature-dense</strong> — docs, vision, artifacts in one shell
            </li>
            <li>
              <strong className="text-[var(--text)] font-semibold">Consistent chrome</strong> — stable, predictable chat log
            </li>
          </ul>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-sm hover:border-[var(--muted)] transition-colors">
          <h4 className="flex items-center gap-1.5 font-heading text-sm font-bold text-[var(--text)] mb-2.5">
            <span className="text-[var(--accent)]">◐</span> Gemini
          </h4>
          <ul className="space-y-1.5 text-xs sm:text-[13px] text-[var(--muted)] leading-relaxed list-disc pl-4">
            <li>
              <strong className="text-[var(--text)] font-semibold">Content-first</strong> — format follows the answer, not a template
            </li>
            <li>
              <strong className="text-[var(--text)] font-semibold">Generative UI</strong> — layout dynamically shaped per interaction
            </li>
            <li>
              <strong className="text-[var(--text)] font-semibold">Systemic</strong> — every surface follows Material Design 3
            </li>
          </ul>
        </div>
      </div>

      {/* Callout */}
      <div className="rounded-r-xl border-l-[3px] border-[var(--accent)] bg-[var(--surface2)] px-4 py-3 text-xs sm:text-[13px] leading-relaxed text-[var(--text)]">
        <strong>For this workspace:</strong> Staying close to Qwen's stable multi-model chat pattern keeps trust and predictability — while borrowing Gemini's adaptive layouts for comparison-style answers makes dense answers effortless to scan.
      </div>
    </div>
  );
}
