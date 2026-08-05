import { useEffect, useRef, useState } from "react";
import Icon from "../ui/Icon";
import SavedSticker from "./SavedSticker";
import { useDismiss } from "../../hooks";
import { useStickers } from "../../context/StickerContext";
import { CATEGORIES, STICKERS, recentEmoji, rememberEmoji } from "../../lib/emoji";

/**
 * Emoji and sticker tray for the composer.
 *
 * Deliberately plain: it opens straight onto the emoji, with no search box and no
 * row of category tabs to aim at. Everything is one scroll with sticky headings,
 * and the emoji you've used most recently sit at the top — which is the shortest
 * path for the picks people actually repeat.
 *
 * `onPick` inserts into the draft; `onSendSticker` sends an emoji sticker on its
 * own; `onSendSaved` sends one from the user's own collection.
 */
export default function EmojiPicker({ open, onClose, onPick, onSendSticker, onSendSaved }) {
  const [mode, setMode] = useState("emoji");
  const [recent, setRecent] = useState(() => recentEmoji());
  const { stickers, saving, addFromFile, remove } = useStickers();

  const ref = useDismiss(open, onClose);
  const fileRef = useRef(null);

  /* Always come back to the emoji, and pick up recents saved since last time. */
  useEffect(() => {
    if (!open) return;
    setMode("emoji");
    setRecent(recentEmoji());
  }, [open]);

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
      <div className="emoji__head">
        <div className="seg emoji__seg">
          <button
            type="button"
            className={`seg__btn ${mode === "emoji" ? "seg__btn--active" : ""}`}
            onClick={() => setMode("emoji")}
          >
            <Icon name="smile" size={14} />
            Emoji
          </button>
          <button
            type="button"
            className={`seg__btn ${mode === "stickers" ? "seg__btn--active" : ""}`}
            onClick={() => setMode("stickers")}
          >
            <Icon name="sticker" size={14} />
            Stickers
          </button>
        </div>

        <button
          type="button"
          className="icon-btn icon-btn--sm"
          onClick={onClose}
          aria-label="Close emoji picker"
        >
          <Icon name="close" size={16} />
        </button>
      </div>

      <div className="emoji__body scroll-y">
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
              <>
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
              </>
            )}

            {CATEGORIES.map((category) => (
              <div key={category.id}>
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
    </div>
  );
}
