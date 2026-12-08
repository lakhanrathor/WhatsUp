import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import AuthLayout from "../components/auth/AuthLayout";
import GoogleSignIn from "../components/auth/GoogleSignIn";
import PasswordField from "../components/auth/PasswordField";
import Icon from "../components/ui/Icon";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";

export default function Login() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event) => {
    event?.preventDefault();
    if (busy) return;

    if (!email.trim() || !password) {
      setError("Enter your email and password to continue.");
      return;
    }

    setError("");
    setBusy(true);
    try {
      const user = await login(email.trim(), password);
      toast.success(`Welcome back, ${user.username}`);
      navigate("/", { replace: true });
    } catch (err) {
      setError(err.message || "Couldn't sign you in.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      title="Welcome back"
      subtitle="Sign in to pick up your conversations."
      footer={
        <>
          New to WhatsNew? <Link to="/signup">Create an account</Link>
        </>
      }
    >
      <form className="auth__form" onSubmit={submit} noValidate>
        {error && (
          <div className="auth__error" role="alert">
            <Icon name="alert" size={16} />
            <span>{error}</span>
          </div>
        )}

        <div className="field">
          <label className="field__label" htmlFor="login-email">
            Email
          </label>
          <div className="input-wrap">
            <span className="input-wrap__icon">
              <Icon name="mail" size={16} />
            </span>
            <input
              id="login-email"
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

        <PasswordField
          value={password}
          onChange={setPassword}
          placeholder="Your password"
          onEnter={submit}
        />
        <Link to="/forgot-password" className="auth__forgot">
          Forgot password?
        </Link>

        <button type="submit" className="btn btn--primary btn--lg btn--block" disabled={busy}>
          {busy ? <span className="spinner" /> : <Icon name="chevronRight" size={17} />}
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>

      <GoogleSignIn />
    </AuthLayout>
  );
}
