import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * A menu that opens where the pointer is, rather than anchored to an element.
 *
 * Portalled to the body so no ancestor's `overflow` can clip it, and nudged back
 * inside the viewport when opened near an edge — a right-click at the bottom of
 * the window should still show the whole menu.
 *
 * Closes on outside click, Escape, scroll, resize or losing focus, since a stale
 * menu floating over a moved conversation looks broken.
 *
 * Note there is deliberately no `contextmenu` dismiss listener. React commits
 * this component synchronously inside the very `contextmenu` event that opens it,
 * so such a listener would be registered in time to receive that same event still
 * bubbling up to `document` — and would close the menu in the same breath as
 * opening it. `mousedown` covers the case anyway: it precedes `contextmenu`, so a
 * second right-click closes the old menu and then opens a fresh one in place.
 */
export default function ContextMenu({ x, y, onClose, children }) {
  const ref = useRef(null);
  const [spot, setSpot] = useState({ left: x, top: y, ready: false });

  /* Measure before paint so it never appears in the wrong place first. */
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;

    const { width, height } = node.getBoundingClientRect();
    const margin = 8;

    setSpot({
      left: Math.max(margin, Math.min(x, window.innerWidth - width - margin)),
      top: Math.max(margin, Math.min(y, window.innerHeight - height - margin)),
      ready: true,
    });
  }, [x, y]);

  useEffect(() => {
    const dismiss = (event) => {
      if (event?.type === "mousedown" && ref.current?.contains(event.target)) return;
      onClose?.();
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose?.();
      }
    };

    document.addEventListener("mousedown", dismiss);
    document.addEventListener("keydown", onKeyDown, true);
    // `capture` so a scroll inside the message list counts too.
    document.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);

    return () => {
      document.removeEventListener("mousedown", dismiss);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={ref}
      className="context-menu"
      role="menu"
      style={{
        left: spot.left,
        top: spot.top,
        // Hidden for the single frame between mount and measurement.
        visibility: spot.ready ? "visible" : "hidden",
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      {children}
    </div>,
    document.body
  );
}
