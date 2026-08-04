import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import Modal from "../components/ui/Modal";

const DialogContext = createContext(null);

/**
 * Promise-based confirm/prompt dialogs — replaces window.confirm / window.prompt
 * with styled, accessible, mobile-friendly sheets.
 */
export function DialogProvider({ children }) {
  const [dialog, setDialog] = useState(null);
  const [value, setValue] = useState("");
  const resolver = useRef(null);

  const close = useCallback((result) => {
    resolver.current?.(result);
    resolver.current = null;
    setDialog(null);
    setValue("");
  }, []);

  const confirm = useCallback((options) => {
    setDialog({ kind: "confirm", ...options });
    return new Promise((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const prompt = useCallback((options) => {
    setValue(options?.defaultValue ?? "");
    setDialog({ kind: "prompt", ...options });
    return new Promise((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  /**
   * More than two ways forward — resolves with the chosen action's `id`, or null
   * if the user backs out. Used where "confirm or cancel" can't express the
   * choice, e.g. deleting a message for yourself versus for everyone.
   */
  const choose = useCallback((options) => {
    setDialog({ kind: "choose", ...options });
    return new Promise((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const api = useMemo(() => ({ confirm, prompt, choose }), [confirm, prompt, choose]);

  const isPrompt = dialog?.kind === "prompt";
  const isChoice = dialog?.kind === "choose";
  const trimmed = value.trim();
  const canSubmit = !isPrompt || trimmed.length > 0;

  const submit = () => {
    if (!canSubmit) return;
    close(isPrompt ? trimmed : true);
  };

  /** Cancelling resolves with the "nothing happened" value for each kind. */
  const dismissValue = () => {
    if (isPrompt) return null;
    if (isChoice) return null;
    return false;
  };

  return (
    <DialogContext.Provider value={api}>
      {children}

      <Modal
        open={Boolean(dialog)}
        onClose={() => close(dismissValue())}
        title={dialog?.title}
        desc={dialog?.message}
        icon={dialog?.icon || (dialog?.tone === "danger" ? "alert" : "info")}
        iconTone={dialog?.tone === "danger" ? "danger" : dialog?.tone || "brand"}
        width="420px"
        footer={
          isChoice ? (
            /* Stacked, so each option reads as its own decision. */
            <div className="modal__foot-stack">
              {(dialog.actions || []).map((action) => (
                <button
                  key={action.id}
                  type="button"
                  className={`btn btn--block btn--${action.tone || "secondary"}`}
                  onClick={() => close(action.id)}
                >
                  {action.label}
                </button>
              ))}
              <button
                type="button"
                className="btn btn--ghost btn--block"
                onClick={() => close(null)}
              >
                {dialog.cancelLabel || "Cancel"}
              </button>
            </div>
          ) : (
            <>
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => close(dismissValue())}
              >
                {dialog?.cancelLabel || "Cancel"}
              </button>
              <button
                type="button"
                className={`btn ${dialog?.tone === "danger" ? "btn--danger" : "btn--primary"}`}
                onClick={submit}
                disabled={!canSubmit}
              >
                {dialog?.confirmLabel || (isPrompt ? "Save" : "Confirm")}
              </button>
            </>
          )
        }
      >
        {isPrompt && (
          <div className="field" style={{ paddingBottom: 4 }}>
            {dialog.label && <label className="field__label">{dialog.label}</label>}
            <input
              className="input"
              data-autofocus
              value={value}
              maxLength={dialog.maxLength || 80}
              placeholder={dialog.placeholder}
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  submit();
                }
              }}
            />
          </div>
        )}
      </Modal>
    </DialogContext.Provider>
  );
}

export function useDialog() {
  const ctx = useContext(DialogContext);
  if (!ctx) throw new Error("useDialog must be used inside <DialogProvider>");
  return ctx;
}
