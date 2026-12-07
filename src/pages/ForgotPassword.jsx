import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import AuthLayout from "../components/auth/AuthLayout";
import OtpField from "../components/auth/OtpField";
import PasswordField from "../components/auth/PasswordField";
import Icon from "../components/ui/Icon";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { authApi } from "../lib/api";

/**
 * Forgot password: email -> 6-digit code -> new password. Because messages are
 * end-to-end encrypted with a key sealed by the old password, a reset makes old
 * encrypted messages unreadable; the last step says so before anything changes.
 */
export default function ForgotPassword() {
  const { resetPassword } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();

  const [step, setStep] = useState("email"); // email | code | password
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [token, setToken] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const trimmedEmail = email.trim().toLowerCase();

  const run = async (work) => {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const sendCode = () =>
    run(async () => {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmedEmail)) throw new Error("Enter a valid email address.");
      await authApi.requestResetCode(trimmedEmail);
      setCode("");
      setStep("code");
    });

  const verify = (value = code) =>
    run(async () => {
      if (!/^\d{6}$/.test(value)) throw new Error("Enter the 6-digit code from your email.");
      const data = await authApi.verifyResetCode(trimmedEmail, value);
      setToken(data.verificationToken);
      setStep("password");
    });

  const save = () =>
    run(async () => {
      if (password.length < 6) throw new Error("Use a password of at least 6 characters.");
      if (password !== confirm) throw new Error("The two passwords don't match.");
      await resetPassword(trimmedEmail, password, token);
      toast.success("Password changed", "Sign in with your new password.");
      navigate("/login", { replace: true });
    });

  const errorBanner = error && (
    <div className="auth__error" role="alert">
      <Icon name="alert" size={16} />
      <span>{error}</span>
    </div>
  );
  const footer = (
    <>
      Remembered it? <Link to="/login">Sign in</Link>
    </>
  );
  const submit = (action) => (event) => {
    event.preventDefault();
    action();
  };

  if (step === "code") {
    return (
      <AuthLayout
        title="Check your email"
        subtitle={
          <>
            If <strong>{trimmedEmail}</strong> has a WhatsNew account, we've sent it a 6-digit code.
          </>
        }
        footer={footer}
      >
        <form className="auth__form" onSubmit={submit(() => verify())} noValidate>
          {errorBanner}
          <div className="field">
            <label className="field__label" htmlFor="reset-code">
              Reset code
            </label>
            <OtpField
              value={code}
              onChange={(next) => {
                setCode(next);
                if (error) setError("");
              }}
              onComplete={verify}
              disabled={busy}
              invalid={Boolean(error)}
            />
          </div>
          <button type="submit" className="btn btn--primary btn--lg btn--block" disabled={busy}>
            {busy ? <span className="spinner" /> : <Icon name="check" size={18} />}
            Verify code
          </button>
          <button type="button" className="btn btn--ghost btn--block" onClick={() => setStep("email")} disabled={busy}>
            Use a different email
          </button>
        </form>
      </AuthLayout>
    );
  }

  if (step === "password") {
    return (
      <AuthLayout title="Choose a new password" subtitle="This signs you out on every device." footer={footer}>
        <form className="auth__form" onSubmit={submit(save)} noValidate>
          {errorBanner}
          <div className="auth__error" role="note">
            <Icon name="lock" size={16} />
            <span>
              Your messages are end-to-end encrypted with a key only your old password could unlock.
              After the reset, <strong>your old encrypted messages can no longer be read</strong>.
              Your chats, groups and contacts stay, and new messages work normally.
            </span>
          </div>
          <PasswordField
            value={password}
            onChange={setPassword}
            label="New password"
            placeholder="At least 6 characters"
            autoComplete="new-password"
            showMeter
          />
          <PasswordField
            value={confirm}
            onChange={setConfirm}
            id="confirm-password"
            label="Confirm new password"
            placeholder="Type it again"
            autoComplete="new-password"
            onEnter={save}
          />
          <button type="submit" className="btn btn--primary btn--lg btn--block" disabled={busy}>
            {busy ? <span className="spinner" /> : <Icon name="key" size={18} />}
            Reset password
          </button>
        </form>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Forgot password?" subtitle="Enter your email and we'll send you a code to reset it." footer={footer}>
      <form className="auth__form" onSubmit={submit(sendCode)} noValidate>
        {errorBanner}
        <div className="field">
          <label className="field__label" htmlFor="reset-email">
            Email
          </label>
          <div className="input-wrap">
            <span className="input-wrap__icon">
              <Icon name="mail" size={16} />
            </span>
            <input
              id="reset-email"
              className="input input--with-icon"
              type="email"
              value={email}
              autoComplete="email"
              placeholder="you@example.com"
              onChange={(event) => setEmail(event.target.value)}
              data-autofocus
            />
          </div>
        </div>
        <button type="submit" className="btn btn--primary btn--lg btn--block" disabled={busy}>
          {busy ? <span className="spinner" /> : <Icon name="mail" size={18} />}
          Send code
        </button>
      </form>
    </AuthLayout>
  );
}
