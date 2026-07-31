import Icon from "./Icon";

/** Radio / checkbox row with a title + optional description. */
export default function Choice({
  type = "radio",
  name,
  value,
  checked,
  onChange,
  title,
  desc,
  icon,
}) {
  return (
    <label className={`choice ${checked ? "choice--selected" : ""}`}>
      <input
        type={type}
        name={name}
        value={value}
        checked={checked}
        onChange={() => onChange?.(value)}
      />
      <span
        className={`choice__mark ${
          type === "radio" ? "choice__mark--radio" : "choice__mark--check"
        }`}
      >
        {type === "checkbox" && <Icon name="check" size={13} strokeWidth={3} />}
      </span>
      <span className="choice__body">
        <span className="choice__title">
          {icon && (
            <Icon
              name={icon}
              size={14}
              style={{ display: "inline", verticalAlign: "-2px", marginRight: 6 }}
            />
          )}
          {title}
        </span>
        {desc && <span className="choice__desc">{desc}</span>}
      </span>
    </label>
  );
}
