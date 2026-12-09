/**
 * Tagging someone in a group with "#Name" (WhatsApp uses @).
 * Names may contain spaces, so tags are matched against the group's real
 * member names rather than cut at the first space.
 */

/** The "#…" being typed just before the caret, or null. `start` is where the # is. */
export function tagQuery(value, caret) {
  const before = value.slice(0, caret);
  const match = before.match(/(?:^|\s)#([^#\n]{0,30})$/u);
  if (!match) return null;
  return { query: match[1], start: caret - match[1].length - 1 };
}

/** Members whose name fits what's been typed after the #: names starting with it first. */
export function tagCandidates(members, query, limit = 6) {
  const q = query.toLowerCase();
  const fits = members.filter((m) => m.username?.toLowerCase().includes(q));
  const starts = fits.filter((m) => m.username.toLowerCase().startsWith(q));
  return [...starts, ...fits.filter((m) => !starts.includes(m))].slice(0, limit);
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A pattern finding "#Name" for these names (longest first, so "#Ram Kumar" wins
 * over "#Ram"), not followed by more letters ("#Ramesh" isn't "#Ram").
 */
export function tagPattern(names) {
  const list = [...new Set(names.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!list.length) return null;
  return new RegExp(`#(${list.map(escape).join("|")})(?![\\p{L}\\p{N}_])`, "giu");
}
