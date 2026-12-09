import { useCallback, useEffect, useRef, useState } from "react";

/** Closes a floating element on outside pointer-down or Escape. */
export function useDismiss(open, onDismiss) {
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;

    const onPointerDown = (event) => {
      if (ref.current && !ref.current.contains(event.target)) onDismiss?.();
    };
    const onKeyDown = (event) => {
      if (event.key !== "Escape") return;
      event.stopPropagation(); // so the window-level Escape doesn't also close the chat
      onDismiss?.();
    };

    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("touchstart", onPointerDown);
    document.addEventListener("keydown", onKeyDown);

    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("touchstart", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onDismiss]);

  return ref;
}

export function useMediaQuery(query) {
  const [matches, setMatches] = useState(() =>
    typeof window === "undefined" ? false : window.matchMedia(query).matches
  );

  useEffect(() => {
    const list = window.matchMedia(query);
    const onChange = (event) => setMatches(event.matches);
    setMatches(list.matches);
    list.addEventListener("change", onChange);
    return () => list.removeEventListener("change", onChange);
  }, [query]);

  return matches;
}

/** True on phone-sized viewports (matches the CSS single-pane breakpoint). */
export function useIsMobile() {
  return useMediaQuery("(max-width: 860px)");
}

export function useDebouncedValue(value, delay = 280) {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);

  return debounced;
}

/** Latest-value ref — lets stable callbacks read fresh state without re-binding. */
export function useLatest(value) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

/** setInterval that survives re-renders and pauses when delay is null. */
export function useInterval(callback, delay) {
  const ref = useLatest(callback);

  useEffect(() => {
    if (delay === null || delay === undefined) return undefined;
    const timer = window.setInterval(() => ref.current?.(), delay);
    return () => window.clearInterval(timer);
  }, [delay, ref]);
}

/**
 * Keeps mobile layout usable when the on-screen keyboard opens: exposes the
 * real visual-viewport height as a CSS-consumable pixel value.
 */
export function useViewportHeight() {
  useEffect(() => {
    const viewport = window.visualViewport;

    let fullHeight = 0;
    let width = 0;
    const apply = () => {
      const height = viewport ? viewport.height : window.innerHeight;
      document.documentElement.style.setProperty("--vvh", `${height}px`);
      // Remember the keyboard's height (--kb-h) so the emoji panel can take its exact place on phones.
      if (window.innerWidth !== width) {
        width = window.innerWidth; // rotated: start over
        fullHeight = 0;
      }
      fullHeight = Math.max(fullHeight, height);
      const keyboard = fullHeight - height > 150 ? Math.round(fullHeight - height) : 0; // smaller gaps: browser bars
      // --kb-open: how much keyboard is on screen right now (the docked emoji panel gives up that much).
      document.documentElement.style.setProperty("--kb-open", `${keyboard}px`);
      if (keyboard) document.documentElement.style.setProperty("--kb-h", `${keyboard}px`);
    };

    apply();
    window.addEventListener("resize", apply);
    window.addEventListener("orientationchange", apply);
    viewport?.addEventListener("resize", apply);
    viewport?.addEventListener("scroll", apply);

    return () => {
      window.removeEventListener("resize", apply);
      window.removeEventListener("orientationchange", apply);
      viewport?.removeEventListener("resize", apply);
      viewport?.removeEventListener("scroll", apply);
    };
  }, []);
}

/** Async action runner with pending + error state, safe after unmount. */
export function useAsyncAction() {
  const [pending, setPending] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const run = useCallback(async (fn) => {
    setPending(true);
    try {
      return await fn();
    } finally {
      if (alive.current) setPending(false);
    }
  }, []);

  return { pending, run };
}
