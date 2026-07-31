import { avatarGradient, initials } from "../../lib/format";

/**
 * Avatar with three fallback tiers: uploaded image → deterministic
 * gradient + initials. `presence` adds an online/offline dot.
 */
export default function Avatar({
  name = "",
  src,
  size = 44,
  seed,
  group = false,
  presence,
  className = "",
}) {
  const usableSrc = src && src !== "/images/default-avatar.png" ? src : null;

  return (
    <div
      className={`avatar ${group ? "avatar--group" : ""} ${className}`}
      style={{
        "--size": `${size}px`,
        "--avatar-bg": avatarGradient(seed || name),
      }}
      aria-hidden="true"
    >
      {usableSrc ? (
        <img
          src={usableSrc}
          alt=""
          loading="lazy"
          onError={(event) => {
            event.currentTarget.style.display = "none";
          }}
        />
      ) : (
        <span>{initials(name)}</span>
      )}

      {presence !== undefined && presence !== null && (
        <span
          className={`avatar__presence ${
            presence ? "avatar__presence--online" : ""
          }`}
        />
      )}
    </div>
  );
}
