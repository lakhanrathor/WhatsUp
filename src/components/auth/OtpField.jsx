import { useEffect, useRef } from "react";

const LENGTH = 6;

/**
 * Six single-character boxes that behave like one field.
 *
 * The value is owned by the parent as a plain string, so paste, autofill and the
 * browser's one-time-code suggestions all land correctly: the first box carries
 * `autoComplete="one-time-code"` and anything longer than one character that
 * arrives in any box is spread across the rest.
 */
export default function OtpField({ value, onChange, onComplete, disabled, invalid }) {
  const boxes = useRef([]);
  const digits = Array.from({ length: LENGTH }, (_, index) => value[index] || "");

  useEffect(() => {
    boxes.current[0]?.focus();
  }, []);

  const focusBox = (index) => {
    const box = boxes.current[Math.max(0, Math.min(LENGTH - 1, index))];
    box?.focus();
    box?.select?.();
  };

  const commit = (next) => {
    const clean = next.replace(/\D/g, "").slice(0, LENGTH);
    onChange(clean);
    if (clean.length === LENGTH) onComplete?.(clean);
    return clean;
  };

  const handleInput = (index, raw) => {
    const typed = raw.replace(/\D/g, "");
    if (!typed) return;

    if (typed.length > 1) {
      // A paste or an autofilled code — fill from this box onwards.
      const clean = commit(value.slice(0, index) + typed);
      focusBox(clean.length);
      return;
    }

    const chars = value.split("");
    if (index < chars.length) chars[index] = typed;
    else if (chars.length < LENGTH) chars.push(typed);
    else return;

    commit(chars.join(""));
    focusBox(index + 1);
  };

  const handleKeyDown = (index, event) => {
    if (event.key === "Backspace") {
      event.preventDefault();
      const chars = value.split("");

      if (chars[index]) {
        chars[index] = "";
        commit(chars.join(""));
        return;
      }

      // Already empty: clear the box before it and step back.
      if (index > 0) {
        chars[index - 1] = "";
        commit(chars.join(""));
        focusBox(index - 1);
      }
      return;
    }

    if (event.key === "ArrowLeft") {
      event.preventDefault();
      focusBox(index - 1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      focusBox(index + 1);
    }
  };

  return (
    <div
      className={`otp ${invalid ? "otp--invalid" : ""}`}
      role="group"
      aria-label="Verification code"
    >
      {digits.map((char, index) => (
        <input
          // eslint-disable-next-line react/no-array-index-key
          key={index}
          ref={(node) => {
            boxes.current[index] = node;
          }}
          className="otp__box"
          type="text"
          inputMode="numeric"
          autoComplete={index === 0 ? "one-time-code" : "off"}
          // Six, not one, so a pasted code isn't truncated by the browser.
          maxLength={LENGTH}
          value={char}
          disabled={disabled}
          aria-label={`Digit ${index + 1} of ${LENGTH}`}
          onChange={(event) => handleInput(index, event.target.value)}
          onKeyDown={(event) => handleKeyDown(index, event)}
          onFocus={(event) => event.target.select()}
        />
      ))}
    </div>
  );
}
