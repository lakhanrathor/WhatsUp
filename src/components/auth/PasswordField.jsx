import { useState } from "react";
import Icon from "../ui/Icon";

export function passwordStrength(value) {
  let score = 0;
  if (value.length >= 6) score += 1;
  if (value.length >= 10) score += 1;
  if (/[^a-zA-Z0-9]/.test(value) || (/[a-zA-Z]/.test(value) && /\d/.test(value))) {
    score += 1;
  }
  return Math.min(score, 3);
}

export default function PasswordField({
  value,
  onChange,
  label = "Password",
  placeholder = "Enter your password",
  autoComplete = "current-password",
  showMeter = false,
  hint,
  onEnter,
  id = "password-field", // unique per field when a page has two
}) {
  const [visible, setVisible] = useState(false);
  const score = showMeter ? passwordStrength(value) : 0;

  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      <div className="input-wrap">
        <span className="input-wrap__icon">
          <Icon name="key" size={16} />
        </span>
        <input
          id={id}
          className="input input--with-icon"
          style={{ paddingRight: 46 }}
          type={visible ? "text" : "password"}
          value={value}
          placeholder={placeholder}
          autoComplete={autoComplete}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") onEnter?.();
          }}
        />
        <button
          type="button"
          className="icon-btn icon-btn--sm input-wrap__action"
          onClick={() => setVisible((current) => !current)}
          aria-label={visible ? "Hide password" : "Show password"}
          tabIndex={-1}
        >
          <Icon name={visible ? "eyeOff" : "eye"} size={16} />
        </button>
      </div>

      {showMeter && value.length > 0 && (
        <div className="auth__meter" aria-hidden="true">
          {[1, 2, 3].map((step) => (
            <span
              key={step}
              className={`auth__meter-seg ${
                score >= step ? `auth__meter-seg--${score}` : ""
              }`}
            />
          ))}
        </div>
      )}

      {hint && <span className="auth__hint">{hint}</span>}
    </div>
  );
}
