import { useEffect, useRef, useState } from "react";
import { useLatest } from "../../hooks";
import { googleClientId, isNativeApp, loadGoogleScript, nativeGoogleToken } from "../../lib/google";

/**
 * "Continue with Google". Calls onToken(idToken) once the person picks an
 * account. Renders nothing when the server has Google sign-in off, or in an
 * Android app older than v1.0.11. On the web, Google draws the button itself.
 * `divider`: an "or" line above, for under a sign-in form.
 */
export default function GoogleButton({ onToken, onError, label = "Continue with Google", disabled, divider }) {
  const [clientId, setClientId] = useState(null);
  const slot = useRef(null);
  const onTokenRef = useLatest(onToken);
  const onErrorRef = useLatest(onError);

  useEffect(() => {
    let cancelled = false;
    googleClientId().then((id) => !cancelled && setClientId(id));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!clientId || isNativeApp()) return undefined;
    let cancelled = false;
    loadGoogleScript()
      .then((google) => {
        if (cancelled || !slot.current) return;
        google.initialize({ client_id: clientId, callback: (reply) => onTokenRef.current(reply.credential) });
        google.renderButton(slot.current, {
          theme: "outline",
          size: "large",
          shape: "pill",
          text: "continue_with",
          width: Math.min(400, slot.current.offsetWidth || 320),
        });
      })
      .catch((error) => onErrorRef.current?.(error.message));
    return () => {
      cancelled = true;
    };
  }, [clientId, onTokenRef, onErrorRef]);

  if (!clientId) return null;

  const or = divider && (
    <div className="auth__or">
      <span>or</span>
    </div>
  );

  if (!isNativeApp()) {
    return (
      <>
        {or}
        <div className={`google-btn-slot ${disabled ? "google-btn-slot--busy" : ""}`} ref={slot} />
      </>
    );
  }

  return (
    <>
    {or}
    <button
      type="button"
      className="btn btn--secondary btn--lg btn--block google-btn"
      disabled={disabled}
      onClick={async () => {
        try {
          const token = await nativeGoogleToken(clientId);
          if (token) onToken(token);
        } catch (error) {
          onError?.(error.message || "Google sign-in didn't go through.");
        }
      }}
    >
      <svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true">
        <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
        <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
        <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
        <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
      </svg>
      {label}
    </button>
    </>
  );
}
