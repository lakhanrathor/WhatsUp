import Icon from "../ui/Icon";
import { useTheme } from "../../context/ThemeContext";

const FEATURES = [
  {
    icon: "eyeOff",
    title: "Selective visibility",
    text: "Send a message inside a group that only the people you choose can see.",
  },
  {
    icon: "lock",
    title: "Private side threads",
    text: "Continue a restricted message in a thread that stays with its audience.",
  },
  {
    icon: "clock",
    title: "Scheduled messages",
    text: "Write now, deliver later — edit or cancel any time before it sends.",
  },
  {
    icon: "shieldLock",
    title: "Granular group control",
    text: "Decide exactly who may speak: everyone, admins only, or a hand-picked list.",
  },
];

export default function AuthLayout({ title, subtitle, children, footer }) {
  const { theme, toggle } = useTheme();

  return (
    <div className="auth">
      <aside className="auth__hero">
        <div className="auth__brand">
          <span className="auth__logo">
            <Icon name="bubbles" size={22} />
          </span>
          <span className="auth__brand-name">WhatsUp</span>
        </div>

        <div className="auth__pitch">
          <h1>
            Messaging where <em>you</em> control the audience.
          </h1>
          <p>
            Group chat that finally respects nuance — choose who sees each message,
            branch into private threads, and send on your own schedule.
          </p>
        </div>

        <div className="auth__features">
          {FEATURES.map((feature) => (
            <div className="auth__feature" key={feature.title}>
              <span className="auth__feature-icon">
                <Icon name={feature.icon} size={17} />
              </span>
              <div>
                <div className="auth__feature-title">{feature.title}</div>
                <div className="auth__feature-text">{feature.text}</div>
              </div>
            </div>
          ))}
        </div>
      </aside>

      <main className="auth__panel">
        <button
          type="button"
          className="icon-btn auth__theme-toggle"
          onClick={toggle}
          aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
          title={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
        >
          <Icon name={theme === "dark" ? "sun" : "moon"} size={18} />
        </button>

        <div className="auth__card">
          <div className="auth__mobile-brand">
            <span className="auth__logo">
              <Icon name="bubbles" size={20} />
            </span>
            <span className="auth__brand-name">WhatsUp</span>
          </div>

          <h1 className="auth__title">{title}</h1>
          <p className="auth__subtitle">{subtitle}</p>

          {children}

          {footer && <p className="auth__foot">{footer}</p>}
        </div>
      </main>
    </div>
  );
}
