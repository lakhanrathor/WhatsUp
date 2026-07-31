import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import AuthLayout from "../components/auth/AuthLayout";
import PasswordField from "../components/auth/PasswordField";
import Icon from "../components/ui/Icon";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";

export default function Signup() {
  const { signup, login } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();

  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event) => {
    event?.preventDefault();
    if (busy) return;

    if (username.trim().length < 2) {
      setError("Pick a username with at least 2 characters.");
      return;
    }
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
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
      await signup(username.trim(), email.trim(), password);
      // Sign the new account straight in — no second form to fill.
      await login(email.trim(), password);
      toast.success("Account created", `You're signed in as ${username.trim()}.`);
      navigate("/", { replace: true });
    } catch (err) {
      setError(err.message || "Couldn't create your account.");
    } finally {
      setBusy(false);
    }
  };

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
      <form className="auth__form" onSubmit={submit} noValidate>
        {error && (
          <div className="auth__error" role="alert">
            <Icon name="alert" size={16} />
            <span>{error}</span>
          </div>
        )}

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
        </div>

        <PasswordField
          value={password}
          onChange={setPassword}
          label="Password"
          placeholder="At least 6 characters"
          autoComplete="new-password"
          showMeter
          onEnter={submit}
        />

        <button type="submit" className="btn btn--primary btn--lg btn--block" disabled={busy}>
          {busy ? <span className="spinner" /> : <Icon name="sparkle" size={17} />}
          {busy ? "Creating account…" : "Create account"}
        </button>
      </form>
    </AuthLayout>
  );
}
