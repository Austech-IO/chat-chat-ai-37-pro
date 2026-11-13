import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface UseSmartScrollOptions {
  /** Distance from bottom (px) considered "near bottom". Default 48px. */
  bottomThreshold?: number;
}

export interface UseSmartScrollReturn {
  scrollRef: React.RefObject<HTMLDivElement>;
  /** True when user intentionally scrolled up away from the bottom. */
  isAutoScrollPaused: boolean;
  /** True when new tokens/messages arrived while auto-scroll was paused. */
  hasUnreadBelow: boolean;
  /** True when scrolled down far enough to show a "Top" button. */
  showScrollTop: boolean;
  /** True when container has overflow and user is not near the bottom. */
  showScrollBottom: boolean;
  /** Call when new messages or streamed tokens render. */
  notifyContentUpdate: (isActivelyStreaming: boolean) => void;
  /** Resume auto-scrolling and scroll smoothly to bottom. */
  jumpToBottom: (behavior?: ScrollBehavior) => void;
  /** Scroll smoothly to top of container. */
  scrollToTop: () => void;
  /** Force-resume auto-scroll (e.g., when user sends a new prompt). */
  resumeAutoScroll: () => void;
}

export function useSmartScroll(
  options: UseSmartScrollOptions = {}
): UseSmartScrollReturn {
  const { bottomThreshold = 48 } = options;

  const scrollRef = useRef<HTMLDivElement>(null);
  const isAutoScrollPausedRef = useRef(false);
  const isProgrammaticScrollRef = useRef(false);
  const programmaticTargetTopRef = useRef(0);
  const lastScrollTopRef = useRef(0);
  const touchStartYRef = useRef<number | null>(null);
  const clearGuardTimerRef = useRef<number | null>(null);

  const [isAutoScrollPaused, setIsAutoScrollPaused] = useState(false);
  const [hasUnreadBelow, setHasUnreadBelow] = useState(false);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const setPaused = useCallback((paused: boolean) => {
    if (isAutoScrollPausedRef.current !== paused) {
      isAutoScrollPausedRef.current = paused;
      setIsAutoScrollPaused(paused);
    }
    if (!paused) {
      setHasUnreadBelow(false);
    }
  }, []);

  const updateScrollIndicators = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const hasOverflow = el.scrollHeight > el.clientHeight + 40;
    setShowScrollTop(el.scrollTop > 80);
    setShowScrollBottom(hasOverflow && distanceFromBottom > 80);
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    lastScrollTopRef.current = el.scrollTop;
    updateScrollIndicators();

    const handleScroll = () => {
      const currentTop = el.scrollTop;
      const distanceFromBottom = el.scrollHeight - currentTop - el.clientHeight;
      const scrolledUp = currentTop < lastScrollTopRef.current - 2;
      const scrolledDown = currentTop > lastScrollTopRef.current + 2;
      lastScrollTopRef.current = currentTop;

      updateScrollIndicators();

      if (isProgrammaticScrollRef.current) {
        const matchesProgrammaticTarget =
          Math.abs(currentTop - programmaticTargetTopRef.current) <= 2;
        if (matchesProgrammaticTarget) {
          isProgrammaticScrollRef.current = false;
          return;
        }
        isProgrammaticScrollRef.current = false;
      }

      if (scrolledUp) {
        if (distanceFromBottom > 12 || currentTop > 0) {
          setPaused(true);
        }
      } else if (
        distanceFromBottom <= bottomThreshold &&
        (!isAutoScrollPausedRef.current || scrolledDown || distanceFromBottom <= 4)
      ) {
        setPaused(false);
      }
    };

    const handleWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) {
        const distanceFromBottom =
          el.scrollHeight - el.scrollTop - el.clientHeight;
        if (distanceFromBottom > 12 || el.scrollTop > 0) {
          setPaused(true);
        }
      }
    };

    const handleTouchStart = (e: TouchEvent) => {
      touchStartYRef.current = e.touches[0]?.clientY ?? null;
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (touchStartYRef.current === null) return;
      const currentY = e.touches[0]?.clientY ?? touchStartYRef.current;
      // Swiping down (finger moves down -> scrolling content upward)
      if (currentY - touchStartYRef.current > 8) {
        setPaused(true);
      }
    };

    const handleTouchEnd = () => {
      touchStartYRef.current = null;
    };

    el.addEventListener("scroll", handleScroll, { passive: true });
    el.addEventListener("wheel", handleWheel, { passive: true });
    el.addEventListener("touchstart", handleTouchStart, { passive: true });
    el.addEventListener("touchmove", handleTouchMove, { passive: true });
    el.addEventListener("touchend", handleTouchEnd, { passive: true });

    return () => {
      el.removeEventListener("scroll", handleScroll);
      el.removeEventListener("wheel", handleWheel);
      el.removeEventListener("touchstart", handleTouchStart);
      el.removeEventListener("touchmove", handleTouchMove);
      el.removeEventListener("touchend", handleTouchEnd);
    };
  }, [bottomThreshold, setPaused, updateScrollIndicators]);

  useEffect(() => {
    return () => {
      if (clearGuardTimerRef.current !== null) {
        window.clearTimeout(clearGuardTimerRef.current);
      }
    };
  }, []);

  const stickToBottomInstant = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    isProgrammaticScrollRef.current = true;
    el.scrollTop = el.scrollHeight;
    programmaticTargetTopRef.current = el.scrollTop;
    lastScrollTopRef.current = el.scrollTop;
    updateScrollIndicators();
    requestAnimationFrame(() => {
      isProgrammaticScrollRef.current = false;
    });
  }, [updateScrollIndicators]);

  const notifyContentUpdate = useCallback(
    (isActivelyStreaming: boolean) => {
      const el = scrollRef.current;
      if (!el) return;

      if (!isAutoScrollPausedRef.current) {
        stickToBottomInstant();
      } else if (isActivelyStreaming) {
        const distanceFromBottom =
          el.scrollHeight - el.scrollTop - el.clientHeight;
        if (distanceFromBottom > bottomThreshold) {
          setHasUnreadBelow(true);
        }
      }
      updateScrollIndicators();
    },
    [bottomThreshold, stickToBottomInstant, updateScrollIndicators]
  );

  const jumpToBottom = useCallback(
    (behavior: ScrollBehavior = "smooth") => {
      const el = scrollRef.current;
      if (!el) return;
      setPaused(false);
      isProgrammaticScrollRef.current = true;
      if (typeof el.scrollTo === "function") {
        el.scrollTo({ top: el.scrollHeight, behavior });
      } else {
        el.scrollTop = el.scrollHeight;
      }
      if (clearGuardTimerRef.current !== null) {
        window.clearTimeout(clearGuardTimerRef.current);
      }
      clearGuardTimerRef.current = window.setTimeout(() => {
        isProgrammaticScrollRef.current = false;
        if (scrollRef.current) {
          lastScrollTopRef.current = scrollRef.current.scrollTop;
        }
        updateScrollIndicators();
      }, behavior === "smooth" ? 350 : 32);
    },
    [setPaused, updateScrollIndicators]
  );

  const scrollToTop = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setPaused(true);
    if (typeof el.scrollTo === "function") {
      el.scrollTo({ top: 0, behavior: "smooth" });
    } else {
      el.scrollTop = 0;
    }
  }, [setPaused]);

  const resumeAutoScroll = useCallback(() => {
    setPaused(false);
    stickToBottomInstant();
  }, [setPaused, stickToBottomInstant]);

  return useMemo(
    () => ({
      scrollRef,
      isAutoScrollPaused,
      hasUnreadBelow,
      showScrollTop,
      showScrollBottom,
      notifyContentUpdate,
      jumpToBottom,
      scrollToTop,
      resumeAutoScroll,
    }),
    [
      isAutoScrollPaused,
      hasUnreadBelow,
      showScrollTop,
      showScrollBottom,
      notifyContentUpdate,
      jumpToBottom,
      scrollToTop,
      resumeAutoScroll,
    ]
  );
}
