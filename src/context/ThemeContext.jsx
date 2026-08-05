import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import {
  CHAT_THEMES,
  DEFAULT_CHAT_THEME,
  findChatTheme,
  themeVars,
} from "../lib/chatThemes";
import {
  CHAT_BACKGROUNDS,
  DEFAULT_CHAT_BACKGROUND,
  backgroundVars,
  findChatBackground,
} from "../lib/chatBackgrounds";

const ThemeContext = createContext(null);
const STORAGE_KEY = "whatsup:theme";
const CHAT_THEME_KEY = "whatsup:chat-theme";
const CHAT_BG_KEY = "whatsup:chat-background";

function initialTheme() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    /* storage unavailable — fall through to system preference */
  }
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function initialChatTheme() {
  try {
    const saved = localStorage.getItem(CHAT_THEME_KEY);
    if (saved && CHAT_THEMES.some((theme) => theme.id === saved)) return saved;
  } catch {
    /* ignore */
  }
  return DEFAULT_CHAT_THEME;
}

function initialChatBackground() {
  try {
    const saved = localStorage.getItem(CHAT_BG_KEY);
    if (saved && CHAT_BACKGROUNDS.some((bg) => bg.id === saved)) return saved;
  } catch {
    /* ignore */
  }
  return DEFAULT_CHAT_BACKGROUND;
}

export function ThemeProvider({ children }) {
  const [theme, setTheme] = useState(initialTheme);
  const [chatTheme, setChatTheme] = useState(initialChatTheme);
  const [chatBackground, setChatBackground] = useState(initialChatBackground);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      /* ignore */
    }

    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "light" ? "#ffffff" : "#07090e");
  }, [theme]);

  /**
   * The accent is written straight onto the root element. An inline custom
   * property outranks every stylesheet rule for that property, so a theme lands
   * over the token defaults with no `!important` and no specificity juggling.
   *
   * This depends on `theme` as well as `chatTheme` because the ambient glow is
   * tuned separately for light and dark — the alpha that reads as a soft wash on
   * a near-black canvas goes muddy on a white one.
   */
  useEffect(() => {
    const root = document.documentElement;
    const vars = themeVars(findChatTheme(chatTheme), theme);

    Object.entries(vars).forEach(([name, value]) => root.style.setProperty(name, value));
    root.dataset.chatTheme = chatTheme;

    try {
      localStorage.setItem(CHAT_THEME_KEY, chatTheme);
    } catch {
      /* ignore */
    }
  }, [chatTheme, theme]);

  /**
   * The backdrop behind the messages. Also mode-dependent: each pattern carries
   * separate light and dark ink, since one alpha can't read correctly on both.
   */
  useEffect(() => {
    const root = document.documentElement;
    const vars = backgroundVars(findChatBackground(chatBackground), theme);

    Object.entries(vars).forEach(([name, value]) => root.style.setProperty(name, value));
    root.dataset.chatBg = chatBackground;

    try {
      localStorage.setItem(CHAT_BG_KEY, chatBackground);
    } catch {
      /* ignore */
    }
  }, [chatBackground, theme]);

  const toggle = useCallback(
    () => setTheme((current) => (current === "dark" ? "light" : "dark")),
    []
  );

  const value = useMemo(
    () => ({
      theme,
      setTheme,
      toggle,
      chatTheme,
      setChatTheme,
      themes: CHAT_THEMES,
      chatBackground,
      setChatBackground,
      backgrounds: CHAT_BACKGROUNDS,
    }),
    [theme, toggle, chatTheme, chatBackground]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside <ThemeProvider>");
  return ctx;
}
