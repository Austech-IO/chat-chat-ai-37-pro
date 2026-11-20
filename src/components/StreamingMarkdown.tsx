import React, { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import hljs from "highlight.js";
import { Check, Copy, Columns3, LayoutGrid } from "lucide-react";
import { normalizeIncompleteMarkdown } from "@/lib/markdownStream";

interface CodeBlockProps {
  language: string;
  code: string;
  isStreaming: boolean;
}

const CodeBlock = React.memo(function CodeBlock({
  language,
  code,
  isStreaming,
}: CodeBlockProps) {
  const [copied, setCopied] = useState(false);

  const highlightedHtml = useMemo(() => {
    // Defer heavy syntax highlighting until final [DONE] signal (isStreaming === false)
    if (isStreaming) return null;
    try {
      if (language && hljs.getLanguage(language)) {
        return hljs.highlight(code, { language, ignoreIllegals: true }).value;
      }
      if (code.trim().length > 0 && code.length <= 20000) {
        return hljs.highlightAuto(code).value;
      }
    } catch {
      // Fallback to plain text if highlighting fails on exotic input
    }
    return null;
  }, [code, language, isStreaming]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="my-3 w-full max-w-full overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface2)]">
      <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs text-[var(--muted)]">
        <span className="font-mono text-[11px] lowercase">
          {language || "text"}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center gap-1 text-[11px] hover:text-[var(--text)] transition-colors cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-[var(--accent)]" />
              <span className="text-[var(--accent)]">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 font-mono text-xs sm:text-[13px] leading-relaxed text-[var(--text)]">
        {highlightedHtml !== null ? (
          <code
            className={`hljs ${language ? `language-${language}` : ""}`}
            dangerouslySetInnerHTML={{ __html: highlightedHtml }}
          />
        ) : (
          <code className={language ? `language-${language}` : undefined}>
            {code}
          </code>
        )}
      </pre>
    </div>
  );
});

interface ParsedTableData {
  headers: React.ReactNode[];
  rows: React.ReactNode[][];
  columnCount: number;
}

function extractRowCells(rowEl: React.ReactNode): React.ReactNode[] {
  if (!React.isValidElement<{ children?: React.ReactNode }>(rowEl)) return [];
  return React.Children.toArray(rowEl.props.children).map((cell) => {
    if (React.isValidElement<{ children?: React.ReactNode }>(cell)) {
      return cell.props.children;
    }
    return cell;
  });
}

function extractTableData(children: React.ReactNode): ParsedTableData {
  const headers: React.ReactNode[] = [];
  const rows: React.ReactNode[][] = [];

  React.Children.forEach(children, (section) => {
    if (!React.isValidElement<{ children?: React.ReactNode }>(section)) return;

    if (section.type === "thead") {
      React.Children.forEach(section.props.children, (tr) => {
        const cells = extractRowCells(tr);
        if (cells.length > 0 && headers.length === 0) {
          headers.push(...cells);
        }
      });
    } else if (section.type === "tbody") {
      React.Children.forEach(section.props.children, (tr) => {
        const cells = extractRowCells(tr);
        if (cells.length > 0) {
          rows.push(cells);
        }
      });
    } else if (section.type === "tr") {
      const cells = extractRowCells(section);
      if (cells.length > 0) {
        if (headers.length === 0) headers.push(...cells);
        else rows.push(cells);
      }
    }
  });

  const maxRowLen = rows.reduce((max, r) => Math.max(max, r.length), 0);
  const columnCount = Math.max(headers.length, maxRowLen);

  return { headers, rows, columnCount };
}

const NARROW_CONTAINER_BREAKPOINT = 440;

const ResponsiveMarkdownTable = React.memo(function ResponsiveMarkdownTable({
  children,
}: {
  children: React.ReactNode;
}) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [isNarrow, setIsNarrow] = useState(false);
  const [viewMode, setViewMode] = useState<"auto" | "table" | "cards">("auto");

  const { headers, rows, columnCount } = useMemo(
    () => extractTableData(children),
    [children]
  );

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;

    const updateWidth = () => {
      const width = el.clientWidth;
      if (width > 0) {
        setIsNarrow(width <= NARROW_CONTAINER_BREAKPOINT);
      }
    };

    updateWidth();

    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver((entries) => {
        const width = entries[0]?.contentRect.width ?? el.clientWidth;
        if (width > 0) {
          setIsNarrow(width <= NARROW_CONTAINER_BREAKPOINT);
        }
      });
      observer.observe(el);
      return () => observer.disconnect();
    }

    window.addEventListener("resize", updateWidth);
    return () => window.removeEventListener("resize", updateWidth);
  }, []);

  const canRenderCards = rows.length > 0 && headers.length > 0;
  // Auto-switch to compact key-value cards in constrained ~360-420px containers when table exceeds 3 columns
  const useCardLayout =
    canRenderCards &&
    (viewMode === "cards" ||
      (viewMode === "auto" && isNarrow && columnCount > 3));

  const showUtilityBar = canRenderCards && (isNarrow || columnCount > 3);

  return (
    <div
      ref={wrapperRef}
      data-testid="responsive-markdown-table"
      className="my-3 w-full max-w-full min-w-0 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]"
    >
      {showUtilityBar && (
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface2)]/70 px-2.5 py-1 text-[11px] text-[var(--muted)]">
          <span className="font-mono tabular-nums">
            {columnCount} cols · {rows.length} {rows.length === 1 ? "row" : "rows"}
          </span>
          <button
            type="button"
            onClick={() =>
              setViewMode((prev) =>
                prev === "cards" || (prev === "auto" && useCardLayout)
                  ? "table"
                  : "cards"
              )
            }
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium text-[var(--text)] hover:bg-[var(--surface)] transition-colors cursor-pointer"
          >
            {useCardLayout ? (
              <>
                <Columns3 className="h-3 w-3" />
                <span>Table</span>
              </>
            ) : (
              <>
                <LayoutGrid className="h-3 w-3" />
                <span>Cards</span>
              </>
            )}
          </button>
        </div>
      )}

      {useCardLayout ? (
        <div
          data-testid="markdown-table-cards"
          className="divide-y divide-[var(--border)]"
        >
          {rows.map((row, rowIdx) => (
            <div key={rowIdx} className="p-2.5 space-y-1.5 bg-[var(--surface)]">
              {Array.from({ length: columnCount }).map((_, colIdx) => (
                <div
                  key={colIdx}
                  className="flex items-start justify-between gap-3 text-xs leading-snug"
                >
                  <span className="shrink-0 max-w-[44%] font-medium text-[var(--muted)] break-words">
                    {headers[colIdx] ?? `Col ${colIdx + 1}`}
                  </span>
                  <span className="min-w-0 text-right text-[var(--text)] break-words tabular-nums">
                    {row[colIdx] ?? "—"}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
      ) : (
        <div className="w-full max-w-full overflow-x-auto">
          <table className="w-full text-left text-xs leading-relaxed border-collapse tabular-nums [&_tbody_tr:last-child_td]:border-b-0">
            {children}
          </table>
        </div>
      )}
    </div>
  );
});

export interface StreamingMarkdownProps {
  content: string;
  isStreaming?: boolean;
}

export const StreamingMarkdown = React.memo(function StreamingMarkdown({
  content,
  isStreaming = false,
}: StreamingMarkdownProps) {
  const safeContent = useMemo(
    () => normalizeIncompleteMarkdown(typeof content === "string" ? content : String(content ?? ""), isStreaming),
    [content, isStreaming]
  );

  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        p: ({ children }) => <p className="mb-2.5 last:mb-0 leading-relaxed">{children}</p>,
        h1: ({ children }) => (
          <h1 className="font-heading text-xl font-bold text-[var(--text)] mt-5 mb-2.5">
            {children}
          </h1>
        ),
        h2: ({ children }) => (
          <h2 className="font-heading text-lg font-bold text-[var(--text)] mt-4 mb-2">
            {children}
          </h2>
        ),
        h3: ({ children }) => (
          <h3 className="font-heading text-base font-semibold text-[var(--text)] mt-3 mb-1.5">
            {children}
          </h3>
        ),
        ul: ({ children }) => (
          <ul className="list-disc pl-5 mb-3 space-y-1">{children}</ul>
        ),
        ol: ({ children }) => (
          <ol className="list-decimal pl-5 mb-3 space-y-1">{children}</ol>
        ),
        li: ({ children }) => <li className="text-[var(--text)]">{children}</li>,
        blockquote: ({ children }) => (
          <blockquote className="my-3 rounded-lg border border-[var(--border)] bg-[var(--surface2)] px-4 py-2.5 text-sm text-[var(--muted)]">
            {children}
          </blockquote>
        ),
        a: ({ href, children }) => (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[var(--accent)] underline underline-offset-2 hover:opacity-80"
          >
            {children}
          </a>
        ),
        hr: () => <hr className="my-4 border-[var(--border)]" />,
        table: ({ children }) => (
          <ResponsiveMarkdownTable>{children}</ResponsiveMarkdownTable>
        ),
        th: ({ children }) => (
          <th className="border-b border-[var(--border)] bg-[var(--surface2)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--muted)] whitespace-nowrap">
            {children}
          </th>
        ),
        td: ({ children }) => (
          <td className="border-b border-[var(--border)] px-2.5 py-1.5 text-xs text-[var(--text)] align-top min-w-[84px] max-w-[240px] break-words">
            {children}
          </td>
        ),
        pre: ({ children }) => <>{children}</>,
        code: ({ className, children }) => {
          const langMatch = /language-([a-zA-Z0-9_+-]+)/.exec(className || "");
          const rawStr = String(children ?? "");
          const isMultilineBlock =
            Boolean(langMatch) || rawStr.includes("\n");

          if (!isMultilineBlock) {
            return (
              <code className="rounded bg-[var(--surface2)] border border-[var(--border)] px-1.5 py-0.5 font-mono text-xs text-[var(--text)]">
                {children}
              </code>
            );
          }

          const codeStr = rawStr.replace(/\n$/, "");
          return (
            <CodeBlock
              language={langMatch?.[1] || ""}
              code={codeStr}
              isStreaming={isStreaming}
            />
          );
        },
      }}
    >
      {safeContent}
    </ReactMarkdown>
  );
});
