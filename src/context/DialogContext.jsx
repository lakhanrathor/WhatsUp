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

  const api = useMemo(() => ({ confirm, prompt }), [confirm, prompt]);

  const isPrompt = dialog?.kind === "prompt";
  const trimmed = value.trim();
  const canSubmit = !isPrompt || trimmed.length > 0;

  const submit = () => {
    if (!canSubmit) return;
    close(isPrompt ? trimmed : true);
  };

  return (
    <DialogContext.Provider value={api}>
      {children}

      <Modal
        open={Boolean(dialog)}
        onClose={() => close(isPrompt ? null : false)}
        title={dialog?.title}
        desc={dialog?.message}
        icon={dialog?.icon || (dialog?.tone === "danger" ? "alert" : "info")}
        iconTone={dialog?.tone === "danger" ? "danger" : dialog?.tone || "brand"}
        width="420px"
        footer={
          <>
            <button
              type="button"
              className="btn btn--secondary"
              onClick={() => close(isPrompt ? null : false)}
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
