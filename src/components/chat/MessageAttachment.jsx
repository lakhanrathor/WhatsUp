import Icon from "../ui/Icon";
import useAttachment from "../../hooks/useAttachment";
import { usePhotoViewer } from "../../context/PhotoViewerContext";
import { fileExtension, formatBytes } from "../../lib/attachments";
import { useToast } from "../../context/ToastContext";

/**
 * The attachment part of a bubble: an inline picture, an inline video, or a row
 * for anything else.
 *
 * Sealed media has to be downloaded and unsealed before it can be shown, so a
 * placeholder holds the space until it is ready — see useAttachment for why that
 * only happens once the bubble is near the viewport.
 */
export default function MessageAttachment({ message }) {
  const { url, loading, error, save, saving, open, opening, ref } = useAttachment(message);
  const { openPhoto } = usePhotoViewer();
  const toast = useToast();

  const kind = message.attachmentKind || "file";
  const name = message.attachmentFileName || "file";
  const size = formatBytes(message.attachmentSize);

  /* Still uploading: the sender's own optimistic bubble, which already has the
     local file to show, so only a document row needs a spinner here. */
  const pending = Boolean(message.pending);

  const onSave = async (event) => {
    event.stopPropagation();
    const result = await save();
    if (result?.problem) toast.error("Couldn't save it", result.problem);
    else if (result?.folder) toast.success("Saved", `${name} is in ${result.folder}.`);
  };

  /* Photos and videos: a small button over the corner (the Gallery folder on a phone). */
  const saveMedia = url && !pending && (
    <button
      type="button"
      className="attach__save"
      onClick={onSave}
      disabled={saving}
      aria-label={`Save ${name}`}
      title="Save"
    >
      {saving ? <span className="spinner" /> : <Icon name="download" size={16} />}
    </button>
  );

  if (error) {
    return (
      <div className="attach attach--error" ref={ref}>
        <Icon name="alert" size={15} />
        <span>{error}</span>
      </div>
    );
  }

  /* A sticker is an image without the frame: no bubble, no crop, no zoom. */
  if (kind === "sticker") {
    return (
      <div className="attach attach--sticker" ref={ref}>
        {url ? (
          <img src={url} alt={name} className="attach__sticker" />
        ) : (
          <div className="attach__placeholder attach__placeholder--sticker">
            {loading ? <span className="spinner" /> : <Icon name="sticker" size={20} />}
          </div>
        )}
        {pending && <span className="attach__uploading">Sending…</span>}
      </div>
    );
  }

  if (kind === "image") {
    return (
      <div className="attach attach--image" ref={ref}>
        {url ? (
          <button
            type="button"
            className="attach__image-btn"
            onClick={(event) => {
              event.stopPropagation();
              // Reuses the same lightbox that profile photos open in.
              openPhoto({ src: url, name });
            }}
            title="View full size"
          >
            <img src={url} alt={name} className="attach__image" />
          </button>
        ) : (
          <div className="attach__placeholder">
            {loading ? <span className="spinner" /> : <Icon name="image" size={22} />}
          </div>
        )}
        {pending && <span className="attach__uploading">Uploading…</span>}
        {saveMedia}
      </div>
    );
  }

  if (kind === "video") {
    return (
      <div className="attach attach--video" ref={ref}>
        {url ? (
          <video className="attach__video" src={url} controls preload="metadata" />
        ) : (
          <div className="attach__placeholder">
            {loading ? <span className="spinner" /> : <Icon name="film" size={22} />}
          </div>
        )}
        {pending && <span className="attach__uploading">Uploading…</span>}
        {saveMedia}
      </div>
    );
  }

  return (
    <div className="attach attach--file" ref={ref}>
      <span className="attach__ext" data-ext={fileExtension(name).toLowerCase()}>{fileExtension(name)}</span>

      <span className="attach__file-body">
        <span className="attach__file-name">{name}</span>
        <span className="attach__file-meta">
          {pending ? "Uploading…" : size}
        </span>
      </span>

      <span className="attach__actions">
        <button
          type="button"
          className="attach__action"
          onClick={async (event) => {
            event.stopPropagation();
            const result = await open();
            if (result?.problem) toast.error("Couldn't open it", result.problem);
            else if (result === "saved") toast.info("Downloaded", "Your browser can't show this kind of file, so it was saved instead.");
          }}
          disabled={opening || saving || pending}
          aria-label={`Open ${name}`}
          title="Open"
        >
          {opening ? <span className="spinner" /> : "Open"}
        </button>
        <button
          type="button"
          className="attach__action"
          onClick={onSave}
          disabled={opening || saving || pending}
          aria-label={`Save ${name}`}
          title="Save"
        >
          {saving ? <span className="spinner" /> : "Save"}
        </button>
      </span>
    </div>
  );
}
