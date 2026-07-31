import Avatar from "./Avatar";
import Icon from "./Icon";

/** One person in a search result / member list. */
export default function UserRow({
  user,
  subtitle,
  selected,
  selectable,
  badge,
  action,
  onClick,
  presence,
}) {
  const Tag = onClick ? "button" : "div";

  return (
    <Tag
      type={onClick ? "button" : undefined}
      className={`user-row ${selected ? "user-row--selected" : ""}`}
      onClick={onClick}
    >
      <Avatar
        name={user.username}
        src={user.profilePic}
        seed={user._id || user.username}
        size={38}
        presence={presence}
      />
      <span className="user-row__body">
        <span className="user-row__name">
          {user.username}
          {badge}
        </span>
        <span className="user-row__meta">{subtitle ?? user.email}</span>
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
