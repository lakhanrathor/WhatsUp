/**
 * Chat backdrops — the surface the messages sit on.
 *
 * Separate from the accent themes in chatThemes.js: that one colours the bubbles
 * and buttons, this one dresses the space behind them. They're chosen
 * independently and compose.
 *
 * Everything here is generated — CSS gradients, or SVG inlined as a data URI —
 * rather than shipped as images. That keeps the whole set at a few hundred bytes,
 * makes it razor-sharp at any zoom or pixel density, and lets a backdrop pick up
 * the current accent through `var(--brand-*)`, which a flat PNG could never do.
 *
 * The one hard rule: a backdrop must never fight the text on top of it. Patterns
 * are kept near the threshold of visibility, and each one is given separate
 * light/dark treatment — ink that reads as a whisper on a near-black canvas turns
 * into grime on a white one.
 */

export const DEFAULT_CHAT_BACKGROUND = "plain";

/** Faint ink for line work, per mode. */
const ink = (mode, alpha) =>
  mode === "light" ? `rgba(15, 21, 35, ${alpha})` : `rgba(255, 255, 255, ${alpha})`;

/** Wraps an SVG as a background-image data URI. */
const svg = (markup) =>
  `url("data:image/svg+xml,${encodeURIComponent(markup.replace(/\s+/g, " ").trim())}")`;

/** A tint derived from the live accent, so backdrop and theme stay in step. */
const accent = (stop, amount) =>
  `color-mix(in srgb, var(--brand-${stop}) ${amount}%, transparent)`;

export const CHAT_BACKGROUNDS = [
  {
    id: "plain",
    name: "Plain",
    hint: "Just the canvas",
    build: () => ({ image: "none", size: "auto" }),
  },

  {
    id: "aurora",
    name: "Aurora",
    hint: "Soft accent glow",
    build: () => ({
      image: [
        `radial-gradient(620px 440px at 12% 8%, ${accent(500, 16)}, transparent 70%)`,
        `radial-gradient(680px 480px at 88% 92%, ${accent(400, 13)}, transparent 72%)`,
      ].join(", "),
      size: "auto",
    }),
  },

  {
    id: "mesh",
    name: "Mesh",
    hint: "Blended blobs",
    build: () => ({
      image: [
        `radial-gradient(420px 320px at 78% 14%, ${accent(400, 15)}, transparent 68%)`,
        `radial-gradient(460px 340px at 18% 34%, ${accent(600, 13)}, transparent 70%)`,
        `radial-gradient(520px 380px at 62% 88%, ${accent(500, 14)}, transparent 70%)`,
      ].join(", "),
      size: "auto",
    }),
  },

  {
    id: "dots",
    name: "Dots",
    hint: "Fine dot grid",
    build: (mode) => ({
      image: `radial-gradient(${ink(mode, mode === "light" ? 0.1 : 0.08)} 1.2px, transparent 1.2px)`,
      size: "22px 22px",
    }),
  },

  {
    id: "grid",
    name: "Grid",
    hint: "Graph paper",
    build: (mode) => {
      const line = ink(mode, mode === "light" ? 0.055 : 0.05);
      return {
        image: [
          `linear-gradient(${line} 1px, transparent 1px)`,
          `linear-gradient(90deg, ${line} 1px, transparent 1px)`,
        ].join(", "),
        size: "28px 28px",
      };
    },
  },

  {
    id: "weave",
    name: "Weave",
    hint: "Diagonal hatch",
    build: (mode) => {
      const line = ink(mode, mode === "light" ? 0.05 : 0.045);
      return {
        image: [
          `repeating-linear-gradient(45deg, ${line} 0 1px, transparent 1px 13px)`,
          `repeating-linear-gradient(-45deg, ${line} 0 1px, transparent 1px 13px)`,
        ].join(", "),
        size: "auto",
      };
    },
  },

  {
    id: "waves",
    name: "Waves",
    hint: "Rolling lines",
    build: (mode) => ({
      image: svg(`
        <svg xmlns="http://www.w3.org/2000/svg" width="120" height="40" viewBox="0 0 120 40">
          <path d="M0 30 Q 15 14 30 30 T 60 30 T 90 30 T 120 30"
                fill="none" stroke="${ink(mode, mode === "light" ? 0.07 : 0.06)}" stroke-width="1.4"/>
          <path d="M0 12 Q 15 -4 30 12 T 60 12 T 90 12 T 120 12"
                fill="none" stroke="${ink(mode, mode === "light" ? 0.045 : 0.04)}" stroke-width="1.4"/>
        </svg>`),
      size: "120px 40px",
    }),
  },

  {
    id: "bubbles",
    name: "Bubbles",
    hint: "Scattered circles",
    build: (mode) => {
      const soft = ink(mode, mode === "light" ? 0.055 : 0.05);
      const softer = ink(mode, mode === "light" ? 0.035 : 0.03);
      return {
        image: svg(`
          <svg xmlns="http://www.w3.org/2000/svg" width="140" height="140" viewBox="0 0 140 140">
            <circle cx="28" cy="34" r="13" fill="none" stroke="${soft}" stroke-width="1.3"/>
            <circle cx="104" cy="22" r="7" fill="${softer}"/>
            <circle cx="120" cy="86" r="16" fill="none" stroke="${softer}" stroke-width="1.3"/>
            <circle cx="62" cy="74" r="5" fill="${soft}"/>
            <circle cx="40" cy="116" r="9" fill="none" stroke="${soft}" stroke-width="1.3"/>
            <circle cx="88" cy="126" r="4" fill="${softer}"/>
          </svg>`),
        size: "140px 140px",
      };
    },
  },
];

export function findChatBackground(id) {
  return CHAT_BACKGROUNDS.find((bg) => bg.id === id) || CHAT_BACKGROUNDS[0];
}

/** Custom properties for a backdrop in the given light/dark mode. */
export function backgroundVars(background, mode) {
  const { image, size } = background.build(mode);
  return {
    "--chat-bg-image": image,
    "--chat-bg-size": size,
  };
}
