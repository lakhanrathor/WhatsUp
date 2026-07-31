import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import Icon from "../components/ui/Icon";

const ToastContext = createContext(null);

const TONE_ICON = {
  info: "info",
  success: "check",
  error: "alert",
  lock: "lock",
  message: "bubble",
};

let seq = 0;

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const timers = useRef(new Map());

  const dismiss = useCallback((toastId) => {
    setToasts((current) =>
      current.map((t) => (t.id === toastId ? { ...t, leaving: true } : t))
    );

    const timer = window.setTimeout(() => {
      setToasts((current) => current.filter((t) => t.id !== toastId));
      timers.current.delete(toastId);
    }, 220);

    timers.current.set(`leave-${toastId}`, timer);
  }, []);

  const push = useCallback(
    ({ title, text, tone = "info", duration = 4200, onClick, avatar }) => {
      seq += 1;
      const toastId = seq;

      setToasts((current) => [...current, { id: toastId, title, text, tone, onClick, avatar }].slice(-4));

      if (duration > 0) {
        const timer = window.setTimeout(() => dismiss(toastId), duration);
        timers.current.set(toastId, timer);
      }

      return toastId;
    },
    [dismiss]
  );

  useEffect(
    () => () => {
      timers.current.forEach((timer) => window.clearTimeout(timer));
      timers.current.clear();
    },
    []
  );

  const api = useMemo(
    () => ({
      push,
      dismiss,
      info: (title, text) => push({ title, text, tone: "info" }),
      success: (title, text) => push({ title, text, tone: "success" }),
      error: (title, text) => push({ title, text, tone: "error", duration: 5200 }),
      lock: (title, text) => push({ title, text, tone: "lock" }),
    }),
    [push, dismiss]
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      {createPortal(
        <div className="toast-stack" role="region" aria-live="polite" aria-label="Notifications">
          {toasts.map((toast) => {
            const Tag = toast.onClick ? "button" : "div";
            return (
              <Tag
                key={toast.id}
                type={toast.onClick ? "button" : undefined}
                className={`toast toast--${toast.tone} ${toast.leaving ? "toast--leaving" : ""}`}
                onClick={
                  toast.onClick
                    ? () => {
                        toast.onClick();
                        dismiss(toast.id);
                      }
                    : undefined
                }
              >
                <span className="toast__icon">
                  <Icon name={TONE_ICON[toast.tone] || "info"} size={17} />
                </span>
                <span className="toast__body">
                  {toast.title && <span className="toast__title">{toast.title}</span>}
                  {toast.text && <span className="toast__text">{toast.text}</span>}
                </span>
                <span
                  className="toast__close"
                  role="button"
                  tabIndex={-1}
                  aria-label="Dismiss"
                  onClick={(event) => {
                    event.stopPropagation();
                    dismiss(toast.id);
                  }}
                >
                  <Icon name="close" size={14} />
                </span>
              </Tag>
            );
          })}
        </div>,
        document.body
      )}
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
}
