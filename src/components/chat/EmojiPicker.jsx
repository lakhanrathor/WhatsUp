import { useEffect, useRef, useState } from "react";
import Icon from "../ui/Icon";
import SavedSticker from "./SavedSticker";
import { useDismiss } from "../../hooks";
import { useStickers } from "../../context/StickerContext";
import { CATEGORIES, STICKERS, recentEmoji, rememberEmoji } from "../../lib/emoji";

/**
 * Emoji and sticker tray for the composer.
 *
 * One scroll with sticky headings, recently used first, and a tab bar along the
 * bottom that jumps to a category and follows along as you scroll.
 *
 * `onPick` inserts into the draft; `onSendSticker` sends an emoji sticker on its
 * own; `onSendSaved` sends one from the user's own collection; `onBackspace`
 * deletes from the draft (on phones the keyboard is hidden while this is open).
 */
export default function EmojiPicker({ open, onClose, onPick, onSendSticker, onSendSaved, onBackspace }) {
  const [mode, setMode] = useState("emoji");
  const [recent, setRecent] = useState(() => recentEmoji());
  const { stickers, saving, addFromFile, remove } = useStickers();

  const ref = useDismiss(open, onClose);
  const fileRef = useRef(null);
  const bodyRef = useRef(null);
  const [active, setActive] = useState(null);

  /* Always come back to the emoji, and pick up recents saved since last time. */
  useEffect(() => {
    if (!open) return;
    setMode("emoji");
    setRecent(recentEmoji());
    setActive(null);
  }, [open]);

  const sections = () => [...(bodyRef.current?.querySelectorAll("[data-section]") || [])];

  const jumpTo = (id) => {
    const target = sections().find((node) => node.dataset.section === id);
    if (target) bodyRef.current.scrollTo({ top: target.offsetTop });
    setActive(id);
  };

  /* The highlighted tab is the last section whose top has scrolled past. */
  const onScroll = () => {
    if (mode !== "emoji") return;
    const body = bodyRef.current;
    const top = body.scrollTop + 8;
    // At the very bottom the last (short) section can never reach the top, so pick it directly.
    const atEnd = body.scrollTop + body.clientHeight >= body.scrollHeight - 2;
    const current = atEnd ? sections().pop() : sections().filter((node) => node.offsetTop <= top).pop();
    if (current) setActive(current.dataset.section);
  };

  const tabs = [
    ...(recent.length ? [{ id: "recent", label: "Recently used", icon: "clock" }] : []),
    ...CATEGORIES,
  ];
  const activeId = active || tabs[0].id;

  const choose = (emoji) => {
    setRecent(rememberEmoji(emoji));
    onPick?.(emoji);
  };

  const sendSticker = (emoji) => {
    setRecent(rememberEmoji(emoji));
    onSendSticker?.(emoji);
  };

  if (!open) return null;

  return (
    <div className="emoji" ref={ref} role="dialog" aria-label="Emoji and stickers">
      {/* Picking a reaction (no sticker handlers): emoji only. */}
      {!onSendSticker ? (
        <div className="emoji__head">
          <span className="emoji__title">Add a reaction</span>
          <button type="button" className="icon-btn icon-btn--sm" onClick={onClose} aria-label="Close emoji picker">
            <Icon name="close" size={16} />
          </button>
        </div>
      ) : (
        <div className="emoji__head emoji__head--compact">
          <button type="button" className="icon-btn icon-btn--sm" onClick={onClose} aria-label="Close emoji picker">
            <Icon name="close" size={18} />
          </button>
          <div className="emoji__modes" role="tablist" aria-label="Emoji or stickers">
            {[
              ["emoji", "smile", "Emoji"],
              ["stickers", "sticker", "Stickers"],
            ].map(([id, icon, label]) => (
              <button
                type="button"
                key={id}
                role="tab"
                aria-selected={mode === id}
                aria-label={label}
                title={label}
                className={`emoji__mode ${mode === id ? "emoji__mode--active" : ""}`}
                onClick={() => setMode(id)}
              >
                <Icon name={icon} size={20} />
              </button>
            ))}
          </div>
          {onBackspace ? (
            <button
              type="button"
              className="icon-btn icon-btn--sm"
              onClick={onBackspace}
              aria-label="Delete last character"
              title="Delete"
            >
              <Icon name="backspace" size={20} />
            </button>
          ) : (
            <span className="icon-btn--sm" aria-hidden="true" />
          )}
        </div>
      )}

      <div className="emoji__body scroll-y" ref={bodyRef} onScroll={onScroll}>
        {mode === "stickers" ? (
          <>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="sr-only"
              tabIndex={-1}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) addFromFile(file);
              }}
            />

            <div className="emoji__label">My stickers</div>
            <div className="emoji__grid emoji__grid--stickers">
              <button
                type="button"
                className="emoji__sticker emoji__sticker--add"
                onClick={() => fileRef.current?.click()}
                disabled={saving}
                title="Add a sticker from an image"
                aria-label="Add a sticker"
              >
                {saving ? <span className="spinner" /> : <Icon name="plus" size={20} />}
              </button>

              {stickers.map((sticker) => (
                <SavedSticker
                  key={sticker._id}
                  sticker={sticker}
                  onSend={() => onSendSaved?.(sticker)}
                  onRemove={() => remove(sticker._id)}
                />
              ))}
            </div>

            {stickers.length === 0 && (
              <p className="emoji__hint">
                Add your own, or hover a photo or sticker someone sent and choose
                “Save sticker”.
              </p>
            )}

            <div className="emoji__label">Emoji stickers</div>
            <div className="emoji__grid emoji__grid--stickers">
              {STICKERS.map((sticker) => (
                <button
                  type="button"
                  key={sticker.emoji}
                  className="emoji__sticker"
                  onClick={() => sendSticker(sticker.emoji)}
                  title={sticker.label}
                  aria-label={`Send ${sticker.label} sticker`}
                >
                  {sticker.emoji}
                </button>
              ))}
            </div>
          </>
        ) : (
          <>
            {recent.length > 0 && (
              <div data-section="recent">
                <div className="emoji__label">Recently used</div>
                <div className="emoji__grid">
                  {recent.map((emoji) => (
                    <button
                      type="button"
                      key={`recent-${emoji}`}
                      className="emoji__btn"
                      onClick={() => choose(emoji)}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {CATEGORIES.map((category) => (
              <div key={category.id} data-section={category.id}>
                <div className="emoji__label">{category.label}</div>
                <div className="emoji__grid">
                  {category.emoji.map(([emoji, keywords]) => (
                    <button
                      type="button"
                      key={emoji}
                      className="emoji__btn"
                      onClick={() => choose(emoji)}
                      title={keywords.split(" ")[0]}
                      aria-label={keywords.split(" ")[0]}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </>
        )}
      </div>

      {mode === "emoji" && (
        <div className="emoji__tabs" role="tablist" aria-label="Emoji categories">
          {tabs.map((tab) => (
            <button
              type="button"
              key={tab.id}
              role="tab"
              aria-selected={activeId === tab.id}
              aria-label={tab.label}
              title={tab.label}
              className={`emoji__tab ${activeId === tab.id ? "emoji__tab--active" : ""}`}
              onClick={() => jumpTo(tab.id)}
            >
              <Icon name={tab.icon} size={18} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
