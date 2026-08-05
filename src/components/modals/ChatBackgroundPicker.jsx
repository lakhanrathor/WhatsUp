import Icon from "../ui/Icon";
import { useTheme } from "../../context/ThemeContext";

/**
 * The backdrop gallery.
 *
 * Each tile renders the real pattern at real scale on the real canvas colour, so
 * the swatch is the thing itself rather than an illustration of it. A miniature
 * bubble sits on top as a readability check — if the pattern fights the message in
 * the swatch, it will fight it in the conversation.
 */
export default function ChatBackgroundPicker() {
  const { chatBackground, setChatBackground, backgrounds, theme } = useTheme();

  return (
    <div className="theme-grid" role="radiogroup" aria-label="Chat background">
      {backgrounds.map((background) => {
        const active = background.id === chatBackground;
        const { image, size } = background.build(theme);

        return (
          <button
            type="button"
            key={background.id}
            role="radio"
            aria-checked={active}
            className={`theme-card ${active ? "theme-card--on" : ""}`}
            onClick={() => setChatBackground(background.id)}
            title={background.hint}
          >
            <span
              className="theme-card__preview theme-card__preview--bg"
              style={{ backgroundImage: image, backgroundSize: size }}
            >
              <span className="theme-card__bubble theme-card__bubble--out" />
              {active && (
                <span className="theme-card__tick">
                  <Icon name="check" size={12} strokeWidth={3} />
                </span>
              )}
            </span>
            <span className="theme-card__name">{background.name}</span>
          </button>
        );
      })}
    </div>
  );
}
