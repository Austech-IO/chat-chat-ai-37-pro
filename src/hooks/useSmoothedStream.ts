import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface UseSmoothedStreamOptions {
  /** Minimum interval in ms between UI flushes (~15ms caps flushes at ~60fps cleanly on 60Hz+ displays). */
  frameIntervalMs?: number;
  /** Optional callback invoked on each rAF flush with the cumulative text so far. */
  onFlush?: (fullText: string) => void;
}

export interface UseSmoothedStreamReturn {
  /** Latest flushed text rendered by UI state. */
  streamedText: string;
  /** True while a stream session is active. */
  isStreaming: boolean;
  /** True once finish() has been called cleanly for the current stream. */
  isDone: boolean;
  /** Begin a fresh stream, clearing any previous buffer and pending rAF. */
  start: () => void;
  /** Push an incoming token/chunk from SSE or stream reader into the rAF buffer. */
  pushChunk: (chunk: string) => void;
  /** Immediately flush any buffered tokens and mark the stream complete ([DONE]). */
  finish: () => string;
  /** Cancel pending frames, flush whatever arrived so far, and stop streaming. */
  abort: () => string;
  /** Reset all state back to idle empty string. */
  reset: () => void;
  /** Read full cumulative text synchronously (including un-flushed buffer). */
  getFullText: () => string;
}

/**
 * Buffers high-frequency streaming chunks and flushes UI state updates via
 * requestAnimationFrame (capped at ~60fps) to prevent jittery re-render loops.
 */
export function useSmoothedStream(
  options: UseSmoothedStreamOptions = {}
): UseSmoothedStreamReturn {
  const { frameIntervalMs = 15, onFlush } = options;

  const [streamedText, setStreamedText] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [isDone, setIsDone] = useState(false);

  const pendingBufferRef = useRef("");
  const fullTextRef = useRef("");
  const rafIdRef = useRef<number | null>(null);
  const lastFlushTimeRef = useRef<number>(0);
  const onFlushRef = useRef(onFlush);
  onFlushRef.current = onFlush;

  const cancelScheduledFrame = useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  const flushPending = useCallback(() => {
    if (!pendingBufferRef.current) return;
    fullTextRef.current += pendingBufferRef.current;
    pendingBufferRef.current = "";
    const snapshot = fullTextRef.current;
    setStreamedText(snapshot);
    onFlushRef.current?.(snapshot);
  }, []);

  const scheduleFlush = useCallback(() => {
    if (rafIdRef.current !== null) return;

    const tick = (timestamp: number) => {
      rafIdRef.current = null;

      if (!pendingBufferRef.current) return;

      if (
        lastFlushTimeRef.current > 0 &&
        timestamp - lastFlushTimeRef.current < frameIntervalMs
      ) {
        rafIdRef.current = requestAnimationFrame(tick);
        return;
      }

      lastFlushTimeRef.current = timestamp;
      flushPending();

      if (pendingBufferRef.current) {
        rafIdRef.current = requestAnimationFrame(tick);
      }
    };

    rafIdRef.current = requestAnimationFrame(tick);
  }, [frameIntervalMs, flushPending]);

  const start = useCallback(() => {
    cancelScheduledFrame();
    pendingBufferRef.current = "";
    fullTextRef.current = "";
    lastFlushTimeRef.current = 0;
    setStreamedText("");
    setIsDone(false);
    setIsStreaming(true);
  }, [cancelScheduledFrame]);

  const pushChunk = useCallback(
    (chunk: string) => {
      if (!chunk) return;
      pendingBufferRef.current += chunk;
      scheduleFlush();
    },
    [scheduleFlush]
  );

  const finish = useCallback(() => {
    cancelScheduledFrame();
    flushPending();
    setIsStreaming(false);
    setIsDone(true);
    return fullTextRef.current;
  }, [cancelScheduledFrame, flushPending]);

  const abort = useCallback(() => {
    cancelScheduledFrame();
    flushPending();
    setIsStreaming(false);
    return fullTextRef.current;
  }, [cancelScheduledFrame, flushPending]);

  const reset = useCallback(() => {
    cancelScheduledFrame();
    pendingBufferRef.current = "";
    fullTextRef.current = "";
    lastFlushTimeRef.current = 0;
    setStreamedText("");
    setIsStreaming(false);
    setIsDone(false);
  }, [cancelScheduledFrame]);

  const getFullText = useCallback(() => {
    return fullTextRef.current + pendingBufferRef.current;
  }, []);

  useEffect(() => {
    return () => {
      cancelScheduledFrame();
    };
  }, [cancelScheduledFrame]);

  return useMemo(
    () => ({
      streamedText,
      isStreaming,
      isDone,
      start,
      pushChunk,
      finish,
      abort,
      reset,
      getFullText,
    }),
    [
      streamedText,
      isStreaming,
      isDone,
      start,
      pushChunk,
      finish,
      abort,
      reset,
      getFullText,
    ]
  );
}
