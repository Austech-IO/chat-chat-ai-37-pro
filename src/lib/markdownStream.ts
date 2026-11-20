/**
 * Normalizes partially streamed Markdown so unclosed code fences, inline
 * backtick runs, or incomplete links/images never break layout or cause flicker.
 */
export function normalizeIncompleteMarkdown(
  content: string,
  isStreaming: boolean
): string {
  const safeInput = typeof content === "string" ? content : String(content ?? "");
  if (!isStreaming || !safeInput) return safeInput;

  let result = safeInput;

  // 1. Track fenced code blocks line-by-line (``` or ~~~)
  const lines = result.split("\n");
  let activeFenceChar: "`" | "~" | null = null;
  let activeFenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trimStart();
    if (!activeFenceChar) {
      const openMatch = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
      if (openMatch) {
        const fence = openMatch[1];
        const char = fence[0] as "`" | "~";
        // CommonMark: backtick fence info strings cannot contain backticks
        if (char === "`" && openMatch[2].includes("`")) {
          continue;
        }
        activeFenceChar = char;
        activeFenceLen = fence.length;
      }
    } else {
      const closeRegex = new RegExp(
        `^${activeFenceChar}{${activeFenceLen},}\\s*$`
      );
      if (closeRegex.test(trimmed)) {
        activeFenceChar = null;
        activeFenceLen = 0;
      }
    }
  }

  // If inside an unclosed fenced code block, close it cleanly so layout holds
  if (activeFenceChar) {
    const lastLine = lines[lines.length - 1];
    if (
      lastLine &&
      new RegExp(`^\\s*${activeFenceChar}{1,${activeFenceLen - 1}}$`).test(
        lastLine
      )
    ) {
      lines[lines.length - 1] = activeFenceChar.repeat(activeFenceLen);
      result = lines.join("\n");
    } else {
      result = `${result}\n${activeFenceChar.repeat(activeFenceLen)}`;
    }
    return result;
  }

  // 2. Balance unclosed inline backtick spans (`code` or ``code``) on the trailing line
  const lastLine = lines[lines.length - 1] ?? "";
  let openBacktickLen: number | null = null;
  let idx = 0;
  while (idx < lastLine.length) {
    if (lastLine[idx] === "`") {
      let runLen = 1;
      while (idx + runLen < lastLine.length && lastLine[idx + runLen] === "`") {
        runLen++;
      }
      if (openBacktickLen === null) {
        openBacktickLen = runLen;
      } else if (openBacktickLen === runLen) {
        openBacktickLen = null;
      }
      idx += runLen;
    } else {
      idx++;
    }
  }

  if (openBacktickLen !== null) {
    result += "`".repeat(openBacktickLen);
    return result;
  }

  // 3. Close partial markdown links `[label](partial` or images `![alt](partial`
  const partialLinkMatch = result.match(/(!?\[[^\]]+\]\([^)\n]*)$/);
  if (partialLinkMatch) {
    result += ")";
  }

  return result;
}
