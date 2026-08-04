import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { createPortal } from "react-dom";
import Avatar from "../components/ui/Avatar";
import Icon from "../components/ui/Icon";

const PhotoViewerContext = createContext(null);

/**
 * Did this click land on an avatar?
 *
 * Chat rows and header identities are themselves buttons, and nesting a button
 * inside a button is invalid HTML — so instead of adding a real button over each
 * avatar, the container checks where the click came from.
 */
export function isAvatarTarget(event) {
  return Boolean(event.target?.closest?.(".avatar"));
}

/**
 * Is there an actual photo to enlarge?
 *
 * Avatars only become clickable when this is true, so tapping a chat row's
 * generated-initials avatar still opens the chat instead of dead-ending on a
 * blank viewer.
 */
export function hasPhoto(src) {
  return Boolean(src) && src !== "/images/default-avatar.png";
}

/** Full-screen look at somebody's profile photo, the way messengers do it. */
export function PhotoViewerProvider({ children }) {
  const [photo, setPhoto] = useState(null);
  const [broken, setBroken] = useState(false);

  const openPhoto = useCallback((details) => {
    if (!details) return;
    setBroken(false);
    setPhoto(details);
  }, []);

  const close = useCallback(() => setPhoto(null), []);

  useEffect(() => {
    if (!photo) return undefined;

    /**
     * Marks the document while open so an underlying dialog's Escape handler
     * stands down — Escape should close the photo first, not the dialog behind
     * it (this can be opened from inside group info, for instance).
     */
    document.documentElement.dataset.lightbox = "open";

    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      delete document.documentElement.dataset.lightbox;
      document.removeEventListener("keydown", onKeyDown, true);
      document.body.style.overflow = previousOverflow;
    };
  }, [photo, close]);

  const value = useMemo(() => ({ openPhoto, closePhoto: close }), [openPhoto, close]);

  /* A stored URL can still 404 — fall back to the initials rather than to a
     broken-image glyph. */
  const hasImage = hasPhoto(photo?.src) && !broken;

  return (
    <PhotoViewerContext.Provider value={value}>
      {children}

      {photo &&
        createPortal(
          <div
            className="lightbox"
            role="dialog"
            aria-modal="true"
            aria-label={`${photo.name || "Profile"} photo`}
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) close();
            }}
          >
            <div className="lightbox__bar">
              <span className="lightbox__name">{photo.name || "Photo"}</span>
              <button
                type="button"
                className="lightbox__close"
                onClick={close}
                aria-label="Close photo"
              >
                <Icon name="close" size={20} />
              </button>
            </div>

            {hasImage ? (
              <img
                className="lightbox__img"
                src={photo.src}
                alt={photo.name || ""}
                onMouseDown={(event) => event.stopPropagation()}
                onError={() => setBroken(true)}
              />
            ) : (
              <div
                className="lightbox__placeholder"
                onMouseDown={(event) => event.stopPropagation()}
              >
                <Avatar
                  name={photo.name}
                  seed={photo.seed || photo.name}
                  group={photo.group}
                  size={200}
                />
                <p>No photo yet</p>
              </div>
            )}
          </div>,
          document.body
        )}
    </PhotoViewerContext.Provider>
  );
}

export function usePhotoViewer() {
  const ctx = useContext(PhotoViewerContext);
  if (!ctx) throw new Error("usePhotoViewer must be used inside <PhotoViewerProvider>");
  return ctx;
}
