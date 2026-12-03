import Avatar from "./Avatar";
import Icon from "./Icon";
import { hasPhoto, isAvatarTarget, usePhotoViewer } from "../../context/PhotoViewerContext";

/**
 * One person in a search result / member list.
 *
 * `viewPhoto` opts the row into enlarging the person's picture when their avatar
 * is tapped. It's off by default because most lists using this row are pickers,
 * where every tap should toggle the selection instead.
 */
export default function UserRow({
  user,
  subtitle,
  selected,
  selectable,
  badge,
  action,
  onClick,
  presence,
  viewPhoto = false,
}) {
  const { openPhoto } = usePhotoViewer();

  const Tag = onClick ? "button" : "div";
  const zoomable = viewPhoto && hasPhoto(user.profilePic);

  const showPhoto = () =>
    openPhoto({
      src: user.profilePic,
      name: user.username,
      seed: user._id || user.username,
    });

  const avatar = (
    <Avatar
      name={user.username}
      src={user.profilePic}
      seed={user._id || user.username}
      size={38}
      presence={presence}
      className={zoomable ? "avatar--zoomable" : ""}
    />
  );

  return (
    <Tag
      type={onClick ? "button" : undefined}
      className={`user-row ${selected ? "user-row--selected" : ""}`}
      onClick={(event) => {
        // A row that's already a button can't nest one, so it checks the target.
        if (zoomable && onClick && isAvatarTarget(event)) {
          showPhoto();
          return;
        }
        onClick?.(event);
      }}
    >
      {zoomable && !onClick ? (
        <button
          type="button"
          className="avatar-zoom"
          onClick={showPhoto}
          aria-label={`View ${user.username}'s photo`}
        >
          {avatar}
        </button>
      ) : (
        avatar
      )}

      <span className="user-row__body">
        <span className="user-row__name">
          {user.username}
          {badge}
        </span>
        <span className="user-row__meta">{subtitle ?? user.about}</span>
      </span>

      {action}

      {selectable && (
        <span className="user-row__check">
          <Icon name="check" size={13} strokeWidth={3} />
        </span>
      )}
    </Tag>
  );
}
