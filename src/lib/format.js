/* ==========================================================================
   Display helpers
   ========================================================================== */

export function initials(name = "") {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** Stable hash so an identity always gets the same colour. */
function hash(seed = "") {
  let value = 0;
  const str = String(seed);
  for (let i = 0; i < str.length; i += 1) {
    value = (value << 5) - value + str.charCodeAt(i);
    value |= 0;
  }
  return Math.abs(value);
}

/**
 * A curated set of identity colours instead of a free-for-all 360° hue spin.
 * Every entry is harmonious with the indigo/violet brand and readable on both
 * themes — random hues produced clashing lime/magenta avatars.
 */
const IDENTITY_COLORS = [
  { from: 255, to: 268 }, // indigo → violet
  { from: 268, to: 288 }, // violet → purple
  { from: 210, to: 232 }, // sky → blue
  { from: 188, to: 205 }, // cyan → sky
  { from: 165, to: 182 }, // teal → cyan
  { from: 285, to: 320 }, // purple → fuchsia
  { from: 232, to: 250 }, // blue → indigo
  { from: 150, to: 170 }, // emerald → teal
  { from: 320, to: 342 }, // fuchsia → rose
  { from: 20, to: 38 }, //  amber → orange
];

export function identityHue(seed = "") {
  return IDENTITY_COLORS[hash(seed) % IDENTITY_COLORS.length].from;
}

export function avatarGradient(seed) {
  const { from, to } = IDENTITY_COLORS[hash(seed) % IDENTITY_COLORS.length];
  return `linear-gradient(135deg, hsl(${from} 62% 60%), hsl(${to} 58% 48%))`;
}

/** Sender-name colour, kept light enough to read on both bubble backgrounds. */
export function senderColor(seed) {
  const { from } = IDENTITY_COLORS[hash(seed) % IDENTITY_COLORS.length];
  return `hsl(${from} 62% 62%)`;
}

const pad = (n) => String(n).padStart(2, "0");

/**
 * Dates are written day-first throughout: 26/06/26, "26 Jun".
 *
 * These are composed by hand rather than left to `toLocaleDateString`. The order
 * of the option keys has no effect on the output — the *locale* decides it — so
 * `{ day: "2-digit", month: "2-digit" }` still rendered 06/26/26 for anyone whose
 * browser was set to en-US. Building the string here makes the order the same for
 * every visitor regardless of their locale, while the month *name* below is still
 * localised.
 */
const shortMonth = (d) => d.toLocaleDateString([], { month: "short" });

/** 26/06/26 */
function numericDate(d) {
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${String(d.getFullYear()).slice(-2)}`;
}

/** "26 Jun", or "26 Jun 2025" when the year is worth stating. */
function dayAndMonth(d, { withYear = false } = {}) {
  return `${d.getDate()} ${shortMonth(d)}${withYear ? ` ${d.getFullYear()}` : ""}`;
}

export function formatClock(date) {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function isSameDay(a, b) {
  const d1 = new Date(a);
  const d2 = new Date(b);
  return (
    d1.getFullYear() === d2.getFullYear() &&
    d1.getMonth() === d2.getMonth() &&
    d1.getDate() === d2.getDate()
  );
}

function startOfDay(value) {
  const d = new Date(value);
  d.setHours(0, 0, 0, 0);
  return d;
}

/** "Today" / "Yesterday" / "Monday" / "12 Mar" / "12 Mar 2025" */
export function dayLabel(date) {
  const target = startOfDay(date);
  const today = startOfDay(new Date());
  const diffDays = Math.round((today - target) / 86400000);

  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (diffDays > 1 && diffDays < 7) {
    return target.toLocaleDateString([], { weekday: "long" });
  }
  return dayAndMonth(target, {
    withYear: target.getFullYear() !== today.getFullYear(),
  });
}

/** Compact stamp for chat-list rows: 09:24 / Yesterday / Mon / 12/03/25 (day-first) */
export function listTimestamp(date) {
  if (!date) return "";
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return "";

  const target = startOfDay(d);
  const today = startOfDay(new Date());
  const diffDays = Math.round((today - target) / 86400000);

  if (diffDays === 0) return formatClock(d);
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) return d.toLocaleDateString([], { weekday: "short" });
  return numericDate(d);
}

/** Human-friendly "in 4 minutes" / "in 2 days" for scheduled messages. */
export function relativeFuture(date) {
  const diffMs = new Date(date).getTime() - Date.now();
  if (Number.isNaN(diffMs)) return "";
  if (diffMs <= 0) return "sending now";

  const minutes = Math.round(diffMs / 60000);
  if (minutes < 1) return "in less than a minute";
  if (minutes < 60) return `in ${minutes} min`;

  const hours = Math.round(minutes / 60);
  if (hours < 24) return `in ${hours} hr`;

  const days = Math.round(hours / 24);
  return days === 1 ? "tomorrow" : `in ${days} days`;
}

export function scheduleStamp(date) {
  const d = new Date(date);
  return `${dayAndMonth(d)} · ${formatClock(d)}`;
}

/** Local <input type="date"> / <input type="time"> values (never UTC-shifted). */
export function toDateInputValue(date) {
  const d = new Date(date);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function toTimeInputValue(date) {
  const d = new Date(date);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromDateTimeInputs(dateValue, timeValue) {
  if (!dateValue || !timeValue) return null;
  const [year, month, day] = dateValue.split("-").map(Number);
  const [hour, minute] = timeValue.split(":").map(Number);
  const d = new Date(year, month - 1, day, hour, minute, 0, 0);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function id(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  return String(value._id ?? value.id ?? value);
}

export function sameId(a, b) {
  return Boolean(a) && Boolean(b) && id(a) === id(b);
}

export function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}
