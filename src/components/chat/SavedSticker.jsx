import Icon from "../ui/Icon";
import useAttachment from "../../hooks/useAttachment";

/**
 * One sticker from the user's own collection, in the tray.
 *
 * Stickers are stored sealed to their owner, so the thumbnail is fetched and
 * unsealed the same way an encrypted attachment is — `useAttachment` handles that
 * because a Sticker record carries the same field names as one.
 */
export default function SavedSticker({ sticker, onSend, onRemove }) {
  const { url, loading, error, ref } = useAttachment({
    ...sticker,
    attachmentKind: "image",
  });

  return (
    <div className="saved-sticker" ref={ref}>
      <button
        type="button"
        className="emoji__sticker saved-sticker__send"
        onClick={onSend}
        disabled={!url}
        title={error || "Send this sticker"}
        aria-label="Send this sticker"
      >
        {url ? (
          <img src={url} alt="" className="saved-sticker__img" />
        ) : error ? (
          <Icon name="alert" size={16} />
        ) : (
          loading && <span className="spinner" />
        )}
      </button>

      <button
        type="button"
        className="saved-sticker__remove"
        onClick={(event) => {
          event.stopPropagation();
          onRemove?.();
        }}
        title="Remove from your stickers"
        aria-label="Remove from your stickers"
      >
        <Icon name="close" size={11} />
      </button>
    </div>
  );
}
