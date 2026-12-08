import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import AuthLayout from "../components/auth/AuthLayout";
import GoogleSignIn from "../components/auth/GoogleSignIn";
import OtpField from "../components/auth/OtpField";
import PasswordField from "../components/auth/PasswordField";
import Icon from "../components/ui/Icon";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { authApi } from "../lib/api";

export default function Signup() {
  const { signup, login } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();

  /** "details" collects the account, "code" proves the email is real. */
  const [step, setStep] = useState("details");

  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  /** Seconds until "Resend code" becomes available again. */
  const [cooldown, setCooldown] = useState(0);
  const submittedCodeRef = useRef("");

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = window.setInterval(() => {
      setCooldown((left) => (left <= 1 ? 0 : left - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  const trimmedEmail = email.trim();
  const trimmedUsername = username.trim();

  /* ------------------------- step 1: send the code ------------------------ */

  const sendCode = async (event) => {
    event?.preventDefault();
    if (busy) return;

    if (trimmedUsername.length < 2) {
      setError("Pick a username with at least 2 characters.");
      return;
    }
    if (!/^\S+@\S+\.\S+$/.test(trimmedEmail)) {
      setError("Enter a valid email address.");
      return;
    }
    if (password.length < 6) {
      setError("Use a password of at least 6 characters.");
      return;
    }

    setError("");
    setBusy(true);
    try {
      const { resendIn } = await authApi.requestEmailCode(trimmedEmail, trimmedUsername);
      setCode("");
      submittedCodeRef.current = "";
      setStep("code");
      setCooldown(resendIn || 60);
      toast.success("Code sent", `Check ${trimmedEmail} for your 6-digit code.`);
    } catch (err) {
      setError(err.message || "Couldn't send the verification code.");
      if (err.payload?.retryAfter) setCooldown(err.payload.retryAfter);
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    if (busy || cooldown > 0) return;
    setError("");
    setBusy(true);
    try {
      const { resendIn } = await authApi.requestEmailCode(trimmedEmail, trimmedUsername);
      setCode("");
      submittedCodeRef.current = "";
      setCooldown(resendIn || 60);
      toast.success("New code sent", `Check ${trimmedEmail} again.`);
    } catch (err) {
      setError(err.message || "Couldn't send a new code.");
      if (err.payload?.retryAfter) setCooldown(err.payload.retryAfter);
    } finally {
      setBusy(false);
    }
  };

  /* ------------------ step 2: verify, then create the account ------------- */

  const verifyAndCreate = async (submitted) => {
    const entered = String(submitted ?? code).replace(/\D/g, "");
    if (busy || entered.length !== 6) {
      if (entered.length !== 6) setError("Enter the 6-digit code from your email.");
      return;
    }

    // Guards against the auto-submit firing twice for the same digits.
    if (submittedCodeRef.current === entered) return;
    submittedCodeRef.current = entered;

    setError("");
    setBusy(true);
    try {
      const { verificationToken } = await authApi.verifyEmailCode(trimmedEmail, entered);

      await signup(trimmedUsername, trimmedEmail, password, verificationToken);
      // Sign the new account straight in — no second form to fill.
      await login(trimmedEmail, password);
      toast.success("Account created", `You're signed in as ${trimmedUsername}.`);
      navigate("/", { replace: true });
    } catch (err) {
      setError(err.message || "Couldn't create your account.");
      submittedCodeRef.current = "";
      // A dead code needs a new one, so clear the boxes for a fresh attempt.
      if (err.payload?.expired) {
        setCode("");
        setCooldown(0);
      }
    } finally {
      setBusy(false);
    }
  };

  const errorBanner = error && (
    <div className="auth__error" role="alert">
      <Icon name="alert" size={16} />
      <span>{error}</span>
    </div>
  );

  /* ============================== code step ============================== */

  if (step === "code") {
    return (
      <AuthLayout
        title="Confirm your email"
        subtitle={
          <>
            We sent a 6-digit code to <strong>{trimmedEmail}</strong>. Enter it below to
            finish creating your account.
          </>
        }
        footer={
          <>
            Already have an account? <Link to="/login">Sign in</Link>
          </>
        }
      >
        <form
          className="auth__form"
          onSubmit={(event) => {
            event.preventDefault();
            verifyAndCreate();
          }}
          noValidate
        >
          {errorBanner}

          <div className="field">
            <label className="field__label" htmlFor="signup-code">
              Verification code
            </label>
            <OtpField
              value={code}
              onChange={(next) => {
                setCode(next);
                if (error) setError("");
              }}
              onComplete={verifyAndCreate}
              disabled={busy}
              invalid={Boolean(error)}
            />
            <p className="auth__hint">
              The code expires in 10 minutes. Check your spam folder if it hasn't
              arrived.
            </p>
          </div>

          <button
            type="submit"
            className="btn btn--primary btn--lg btn--block"
            disabled={busy || code.length !== 6}
          >
            {busy ? <span className="spinner" /> : <Icon name="check" size={17} />}
            {busy ? "Verifying…" : "Verify & create account"}
          </button>

          <div className="auth__resend">
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={resend}
              disabled={busy || cooldown > 0}
            >
              <Icon name="mail" size={14} />
              {cooldown > 0 ? `Resend code in ${cooldown}s` : "Resend code"}
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => {
                setStep("details");
                setError("");
                setCode("");
                submittedCodeRef.current = "";
              }}
              disabled={busy}
            >
              <Icon name="arrowLeft" size={14} />
              Change email
            </button>
          </div>
        </form>
      </AuthLayout>
    );
  }

  /* ============================ details step ============================= */

  return (
    <AuthLayout
      title="Create your account"
      subtitle="Two minutes to set up, then message on your own terms."
      footer={
        <>
          Already have an account? <Link to="/login">Sign in</Link>
        </>
      }
    >
      <form className="auth__form" onSubmit={sendCode} noValidate>
        {errorBanner}

        <div className="field">
          <label className="field__label" htmlFor="signup-username">
            Username
          </label>
          <div className="input-wrap">
            <span className="input-wrap__icon">
              <Icon name="user" size={16} />
            </span>
            <input
              id="signup-username"
              className="input input--with-icon"
              value={username}
              autoComplete="username"
              placeholder="How should people find you?"
              maxLength={32}
              onChange={(event) => setUsername(event.target.value)}
              data-autofocus
            />
          </div>
        </div>

        <div className="field">
          <label className="field__label" htmlFor="signup-email">
            Email
          </label>
          <div className="input-wrap">
            <span className="input-wrap__icon">
              <Icon name="mail" size={16} />
            </span>
            <input
              id="signup-email"
              className="input input--with-icon"
              type="email"
              value={email}
              autoComplete="email"
              placeholder="you@example.com"
              onChange={(event) => setEmail(event.target.value)}
            />
          </div>
          <p className="auth__hint">
            We'll email a 6-digit code to confirm it's yours.
          </p>
        </div>

        <PasswordField
          value={password}
          onChange={setPassword}
          label="Password"
          placeholder="At least 6 characters"
          autoComplete="new-password"
          showMeter
          onEnter={sendCode}
        />

        <button type="submit" className="btn btn--primary btn--lg btn--block" disabled={busy}>
          {busy ? <span className="spinner" /> : <Icon name="mail" size={17} />}
          {busy ? "Sending code…" : "Send verification code"}
        </button>
      </form>

      <GoogleSignIn />
    </AuthLayout>
  );
}
