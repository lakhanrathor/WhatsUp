/**
 * Chat themes.
 *
 * A theme re-skins the app's accent — outgoing bubbles, primary buttons, focus
 * rings, the ambient glow behind everything — while leaving light/dark mode
 * independent. The two settings compose: every theme is tuned for both.
 *
 * Defined here in JavaScript rather than as blocks of CSS so there is one source
 * of truth: the swatches in the picker and the values actually applied come from
 * the same objects and can't drift apart. ThemeContext writes them onto
 * `document.documentElement` as custom properties, which beat any stylesheet rule
 * and so need no `!important` or specificity games.
 *
 * Colours deliberately avoid three reserved hues: amber belongs to
 * privacy/selective visibility, emerald to "encrypted"/success, and red to
 * destructive actions. A brand that collided with those would make the app's own
 * signals ambiguous.
 */

export const DEFAULT_CHAT_THEME = "aurora";

export const CHAT_THEMES = [
  {
    id: "aurora",
    name: "Aurora",
    hint: "Indigo & violet",
    brand: { 400: "#818cf8", 500: "#6366f1", 600: "#4f46e5" },
    to: "#8b5cf6",
  },
  {
    id: "ocean",
    name: "Ocean",
    hint: "Sky & deep blue",
    brand: { 400: "#38bdf8", 500: "#0ea5e9", 600: "#0284c7" },
    to: "#2563eb",
  },
  {
    id: "lagoon",
    name: "Lagoon",
    hint: "Teal & cyan",
    brand: { 400: "#2dd4bf", 500: "#14b8a6", 600: "#0d9488" },
    to: "#06b6d4",
  },
  {
    id: "orchid",
    name: "Orchid",
    hint: "Purple & fuchsia",
    brand: { 400: "#c084fc", 500: "#a855f7", 600: "#9333ea" },
    to: "#d946ef",
  },
  {
    id: "blossom",
    name: "Blossom",
    hint: "Pink & rose",
    brand: { 400: "#f472b6", 500: "#ec4899", 600: "#db2777" },
    to: "#f43f5e",
  },
  {
    id: "sapphire",
    name: "Sapphire",
    hint: "Bright to deep blue",
    brand: { 400: "#60a5fa", 500: "#3b82f6", 600: "#2563eb" },
    to: "#4338ca",
  },
  {
    id: "midnight",
    name: "Midnight",
    hint: "Deep navy",
    brand: { 400: "#6480c8", 500: "#3f5aa6", 600: "#31447f" },
    to: "#312e81",
  },
  {
    id: "graphite",
    name: "Graphite",
    hint: "Quiet monochrome",
    brand: { 400: "#94a3b8", 500: "#64748b", 600: "#475569" },
    to: "#334155",
  },
];

export function findChatTheme(id) {
  return CHAT_THEMES.find((theme) => theme.id === id) || CHAT_THEMES[0];
}

/** #rrggbb → "r, g, b", so alpha can be varied per mode. */
function channels(hex) {
  const value = String(hex).replace("#", "");
  const full =
    value.length === 3
      ? value
          .split("")
          .map((c) => c + c)
          .join("")
      : value;
  const n = parseInt(full, 16);
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
}

/** The gradient every theme is built around. */
export function themeGradient(theme, soft = false) {
  const from = soft ? theme.brand[400] : theme.brand[500];
  return `linear-gradient(135deg, ${from} 0%, ${theme.to} 100%)`;
}

/**
 * The custom properties to set for a theme in a given light/dark mode.
 *
 * The ambient glow needs different alpha per mode — the same translucency that
 * reads as a soft wash on a near-black canvas turns muddy on a white one.
 */
export function themeVars(theme, mode) {
  const base = channels(theme.brand[500]);
  const accent = channels(theme.to);
  const dark = mode !== "light";

  return {
    "--brand-400": theme.brand[400],
    "--brand-500": theme.brand[500],
    "--brand-600": theme.brand[600],
    "--brand-to": theme.to, // the gradient's far end, for the tail on your bubbles
    "--grad-brand": themeGradient(theme),
    "--grad-brand-soft": themeGradient(theme, true),
    "--ring": `rgba(${base}, ${dark ? 0.55 : 0.45})`,
    "--shadow-brand": `0 8px ${dark ? "24px -8px" : "22px -8px"} rgba(${channels(
      theme.brand[600]
    )}, ${dark ? 0.6 : 0.45})`,
    "--canvas-glow-1": `rgba(${base}, ${dark ? 0.16 : 0.13})`,
    "--canvas-glow-2": `rgba(${accent}, ${dark ? 0.1 : 0.09})`,
  };
}

export const THEME_VAR_NAMES = Object.keys(themeVars(CHAT_THEMES[0], "dark"));
