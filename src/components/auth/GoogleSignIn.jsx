import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import GoogleButton from "./GoogleButton";
import PasswordField from "./PasswordField";
import Modal from "../ui/Modal";
import Icon from "../ui/Icon";
import { useAuth } from "../../context/AuthContext";
import { useToast } from "../../context/ToastContext";

const MIN_PASSPHRASE = 8; // it guards the sealed key on the server; a short PIN could be guessed offline

/** A username suggestion from the Google profile name. */
const suggestName = (name) =>
  String(name || "").replace(/[^\p{L}\p{N}_. ]/gu, "").replace(/\s+/g, " ").trim().slice(0, 30);

/**
 * "Continue with Google" plus its follow-up: a new account picks a username and
 * an encryption passphrase; an existing one unlocks its messages with its
 * password (or passphrase) on this device.
 */
export default function GoogleSignIn() {
  const { googleAuth, finishGoogle, googleSignup } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();

  const [step, setStep] = useState(null); // { kind: "create", idToken, email } | { kind: "unlock", data }
  const [username, setUsername] = useState("");
  const [secret, setSecret] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const passwordWord = step?.kind === "unlock" && step.data.hasPassword ? "password" : "encryption passphrase";

  const close = () => {
    if (busy) return;
    setStep(null);
    setSecret("");
    setConfirm("");
    setError("");
  };

  const done = (user, welcome) => {
    toast.success(`${welcome}, ${user.username}`);
    navigate("/", { replace: true });
  };

  const onToken = async (idToken) => {
    setError("");
    setBusy(true);
    try {
      const data = await googleAuth(idToken);
      setSecret("");
      setConfirm("");
      if (data.newAccount) {
        setUsername(suggestName(data.name));
        setStep({ kind: "create", idToken, email: data.email });
      } else {
        setStep({ kind: "unlock", data });
      }
    } catch (err) {
      setError(err.message || "Google sign-in didn't go through.");
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (busy) return;
    const creating = step.kind === "create";
    if (creating && !username.trim()) return setError("Choose a username.");
    if (creating && secret.length < MIN_PASSPHRASE) {
      return setError(`Use a passphrase of at least ${MIN_PASSPHRASE} characters.`);
    }
    if (creating && secret !== confirm) return setError("The two passphrases don't match.");
    if (!secret) return setError(`Enter your ${passwordWord}.`);

    setError("");
    setBusy(true);
    try {
      const user = creating
        ? await googleSignup(step.idToken, username.trim(), secret)
        : await finishGoogle(step.data, secret);
      done(user, creating ? "Welcome" : "Welcome back");
    } catch (err) {
      // An expired Google token: start over with the button.
      setError(err.status === 401 ? "That took a while. Tap Continue with Google again." : err.message);
      if (err.status === 401) setStep(null);
      setBusy(false);
    }
  };

  return (
    <>
      {error && !step && (
        <div className="auth__error" role="alert">
          <Icon name="alert" size={16} />
          <span>{error}</span>
        </div>
      )}
      <GoogleButton onToken={onToken} onError={setError} disabled={busy} divider />

      <Modal
        open={Boolean(step)}
        onClose={close}
        closeOnBackdrop={false}
        icon={step?.kind === "create" ? "lock" : "key"}
        title={step?.kind === "create" ? "Create your account" : "Unlock your messages"}
        desc={
          step?.kind === "create"
            ? `Signing up as ${step.email}.`
            : `Enter your ${passwordWord} to open your encrypted messages on this device.`
        }
        width="440px"
        footer={
          <>
            <button type="button" className="btn btn--secondary" onClick={close} disabled={busy}>
              Cancel
            </button>
            <button type="button" className="btn btn--primary" onClick={submit} disabled={busy}>
              {busy ? <span className="spinner" /> : <Icon name="chevronRight" size={16} />}
              {step?.kind === "create" ? "Create account" : "Unlock"}
            </button>
          </>
        }
      >
        {error && step && (
          <div className="auth__error" role="alert">
            <Icon name="alert" size={16} />
            <span>{error}</span>
          </div>
        )}

        {step?.kind === "create" && (
          <div className="field">
            <label className="field__label" htmlFor="google-username">
              Username
            </label>
            <input
              id="google-username"
              className="input"
              data-autofocus
              value={username}
              maxLength={30}
              autoComplete="username"
              onChange={(event) => setUsername(event.target.value)}
            />
          </div>
        )}

        <PasswordField
          id="google-secret"
          value={secret}
          onChange={setSecret}
          label={step?.kind === "create" ? "Encryption passphrase" : passwordWord[0].toUpperCase() + passwordWord.slice(1)}
          placeholder={step?.kind === "create" ? `At least ${MIN_PASSPHRASE} characters` : `Your ${passwordWord}`}
          autoComplete={step?.kind === "create" ? "new-password" : "current-password"}
          showMeter={step?.kind === "create"}
          onEnter={submit}
        />

        {step?.kind === "create" ? (
          <>
            <PasswordField
              id="google-secret-confirm"
              value={confirm}
              onChange={setConfirm}
              label="Confirm passphrase"
              placeholder="Type it again"
              autoComplete="new-password"
              onEnter={submit}
            />
            <span className="auth__hint">
              Your messages are encrypted with this passphrase, on your device. You'll need it when you sign in on a
              new phone or browser. Nobody, including WhatsNew, can recover it, so keep it somewhere safe.
            </span>
          </>
        ) : (
          <Link to="/forgot-password" className="auth__forgot" onClick={close}>
            Forgot it? Reset with an email code
          </Link>
        )}
      </Modal>
    </>
  );
}
