import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import Icon from "./Icon";

/**
 * Accessible dialog: portalled, ESC to close, click-outside to close,
 * scroll-locked, focus moved inside on open and restored on close.
 * Renders as a centred card on desktop and a bottom sheet on mobile (CSS).
 */
export default function Modal({
  open,
  onClose,
  title,
  desc,
  icon,
  iconTone = "brand",
  width,
  children,
  footer,
  closeOnBackdrop = true,
  labelledBy = "modal-title",
}) {
  const cardRef = useRef(null);
  const restoreFocusRef = useRef(null);

  /**
   * Read onClose through a ref so the setup effect below depends only on `open`.
   * Callers usually pass an inline arrow, and re-running the effect on every
   * render would re-fire the focus logic and yank focus out of the field the
   * user is typing in.
   */
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return undefined;

    restoreFocusRef.current = document.activeElement;

    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        // A photo viewer on top owns Escape until it closes.
        if (document.documentElement.dataset.lightbox === "open") return;
        event.stopPropagation();
        onCloseRef.current?.();
        return;
      }

      if (event.key !== "Tab" || !cardRef.current) return;

      // Minimal focus trap so keyboard users can't tab behind the dialog.
      const focusables = cardRef.current.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      if (!focusables.length) return;

      const first = focusables[0];
      const last = focusables[focusables.length - 1];

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const focusTimer = window.setTimeout(() => {
      // Don't yank focus if the user is already interacting with the dialog.
      if (cardRef.current?.contains(document.activeElement)) return;

      const target = cardRef.current?.querySelector(
        "[data-autofocus], input:not([type='file']), textarea, button"
      );
      target?.focus?.();
    }, 60);

    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.body.style.overflow = previousOverflow;
      window.clearTimeout(focusTimer);
      restoreFocusRef.current?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  return createPortal(
    <div
      className="overlay"
      onMouseDown={(event) => {
        if (closeOnBackdrop && event.target === event.currentTarget) onClose?.();
      }}
    >
      <div
        className="modal"
        style={width ? { "--modal-w": width } : undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? labelledBy : undefined}
        ref={cardRef}
      >
        {/* Dialogs without a header still need a way out, and it must stay put
            while the body scrolls. */}
        {!title && !icon && (
          <button
            type="button"
            className="modal__floating-close"
            onClick={onClose}
            aria-label="Close dialog"
          >
            <Icon name="close" size={17} />
          </button>
        )}

        {(title || icon) && (
          <div className="modal__head">
            {icon && (
              <div className={`modal__head-icon modal__head-icon--${iconTone}`}>
                <Icon name={icon} size={19} />
              </div>
            )}
            <div className="modal__head-text">
              {title && (
                <h2 className="modal__title" id={labelledBy}>
                  {title}
                </h2>
              )}
              {desc && <p className="modal__desc">{desc}</p>}
            </div>
            <button
              type="button"
              className="icon-btn icon-btn--sm"
              onClick={onClose}
              aria-label="Close dialog"
            >
              <Icon name="close" size={17} />
            </button>
          </div>
        )}

        <div className="modal__body">{children}</div>

        {footer && <div className="modal__foot">{footer}</div>}
      </div>
    </div>,
    document.body
  );
}
