import Icon from "./Icon";
import { useDismiss } from "../../hooks";

/**
 * Popover menu. Must be rendered inside a `position: relative` parent.
 * Dismisses on outside click / Escape.
 */
export default function Menu({ open, onClose, align = "right", offsetY = 46, children }) {
  const ref = useDismiss(open, onClose);

  if (!open) return null;

  return (
    <div
      className="menu"
      ref={ref}
      role="menu"
      style={{
        top: offsetY,
        [align]: 0,
        transformOrigin: align === "right" ? "top right" : "top left",
      }}
    >
      {children}
    </div>
  );
}

export function MenuItem({ icon, children, onClick, danger, hint, ...rest }) {
  return (
    <button
      type="button"
      role="menuitem"
      className={`menu__item ${danger ? "menu__item--danger" : ""}`}
      onClick={onClick}
      {...rest}
    >
      {icon && <Icon name={icon} size={16} />}
      <span className="truncate">{children}</span>
      {hint && <span className="menu__item-hint">{hint}</span>}
    </button>
  );
}

export function MenuLabel({ children }) {
  return <div className="menu__label">{children}</div>;
}

export function MenuSeparator() {
  return <div className="menu__sep" />;
}
