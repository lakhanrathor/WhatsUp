import Icon from "../ui/Icon";
import { useTheme } from "../../context/ThemeContext";
import { themeGradient } from "../../lib/chatThemes";

/**
 * The theme gallery.
 *
 * Each card previews the theme it applies rather than describing it: the same
 * gradient the outgoing bubbles will use, over the surface colours of the current
 * light/dark mode. Picking one applies it immediately — no Save step, because the
 * whole app is the preview.
 */
export default function ChatThemePicker() {
  const { chatTheme, setChatTheme, themes } = useTheme();

  return (
    <div className="theme-grid" role="radiogroup" aria-label="Chat theme">
      {themes.map((theme) => {
        const active = theme.id === chatTheme;
        return (
          <button
            type="button"
            key={theme.id}
            role="radio"
            aria-checked={active}
            className={`theme-card ${active ? "theme-card--on" : ""}`}
            onClick={() => setChatTheme(theme.id)}
            title={theme.hint}
          >
            <span
              className="theme-card__preview"
              style={{ "--preview-grad": themeGradient(theme) }}
            >
              {/* Miniature of the real thing: one incoming bubble, one outgoing. */}
              <span className="theme-card__bubble theme-card__bubble--in" />
              <span className="theme-card__bubble theme-card__bubble--out" />
              {active && (
                <span className="theme-card__tick">
                  <Icon name="check" size={12} strokeWidth={3} />
                </span>
              )}
            </span>
            <span className="theme-card__name">{theme.name}</span>
          </button>
        );
      })}
    </div>
  );
}
