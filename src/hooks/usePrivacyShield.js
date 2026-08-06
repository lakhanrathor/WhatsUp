import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Covers private content when the app is no longer the thing being looked at.
 *
 * ------------------------------------------------------------------------------
 * What this can and cannot do — read before trusting it.
 *
 * A web page CANNOT block a screenshot. There is no browser API for it, on any
 * platform. Android's FLAG_SECURE (what WhatsApp uses to black out its own
 * window) is only available to a native app; iOS offers nothing equivalent even
 * natively. The OS capture path also never notifies the page, so a screenshot
 * can't reliably be *detected* either.
 *
 * What is genuinely detectable is the window losing focus or the tab being
 * hidden. That covers a real and common set of leaks:
 *
 *   - Windows' Snip overlay (Win+Shift+S) takes focus before the capture
 *   - switching apps, or sharing a *different* window while this one is behind
 *   - walking away with the tab in the background
 *
 * It does NOT cover a bare PrintScreen (the capture happens before any script
 * runs) or a phone's screenshot gesture. And nothing at all stops someone
 * photographing the screen with a second device. Treat this as protection against
 * accidental exposure, not against a participant who has decided to leak.
 * ------------------------------------------------------------------------------
 *
 * @param {boolean} active whether there is private content on screen at all
 */
export default function usePrivacyShield(active) {
  /** Auto-engaged because the window isn't focused / the tab is hidden. */
  const [away, setAway] = useState(false);
  /** Engaged by the user, and stays until they turn it off. */
  const [manual, setManual] = useState(false);
  /**
   * Engaged because a capture key was seen. Sticky: we cannot know when the
   * danger has passed, so only a deliberate click clears it.
   */
  const [captured, setCaptured] = useState(false);

  /* Focus fires on every dialog dismissal too; ignore the noise while inactive. */
  const activeRef = useRef(active);
  activeRef.current = active;

  useEffect(() => {
    if (!active) {
      setAway(false);
      setCaptured(false);
      return undefined;
    }

    const hide = () => setAway(true);
    const show = () => setAway(false);

    const onVisibility = () => setAway(document.hidden);

    /**
     * PrintScreen fires *after* the pixels are already taken, so this cannot
     * prevent that first capture. It's here for what follows: the content stays
     * covered so a second shot, or a bystander, gets nothing.
     */
    const onKey = (event) => {
      if (event.key === "PrintScreen" || event.code === "PrintScreen") setCaptured(true);
    };

    window.addEventListener("blur", hide);
    window.addEventListener("focus", show);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("keyup", onKey);
    window.addEventListener("keydown", onKey);

    // The window may already be in the background when the thread opens.
    if (document.hidden || !document.hasFocus()) setAway(true);

    return () => {
      window.removeEventListener("blur", hide);
      window.removeEventListener("focus", show);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("keydown", onKey);
    };
  }, [active]);

  const shielded = active && (away || manual || captured);

  /** Why it's covered, so the overlay can say something specific. */
  const reason = manual ? "manual" : captured ? "captured" : away ? "away" : null;

  const reveal = useCallback(() => {
    setCaptured(false);
    setManual(false);
  }, []);

  const toggleManual = useCallback(() => {
    setManual((current) => {
      if (current) setCaptured(false);
      return !current;
    });
  }, []);

  /**
   * Published on the root element so any private surface can respond in CSS,
   * without threading state through every component in between.
   */
  useEffect(() => {
    const root = document.documentElement;
    if (shielded) root.dataset.shield = "on";
    else delete root.dataset.shield;

    return () => {
      delete root.dataset.shield;
    };
  }, [shielded]);

  return { shielded, reason, manual, toggleManual, reveal };
}
