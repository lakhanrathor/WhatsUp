import { useEffect, useState, useSyncExternalStore } from "react";
import { Capacitor, registerPlugin } from "@capacitor/core";

/**
 * Translate and read aloud. Messages are end-to-end encrypted, so translating
 * happens on this device only: in the Android app with Google ML Kit (the
 * Language plugin, v1.0.12+), and in a browser only where the browser has its
 * own built-in translator. Message text is never sent to any server.
 */
const Native = registerPlugin("Language");
const hasNative = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("Language");

/** Languages ML Kit can translate that people here are likely to want. */
export const LANGUAGES = [
  { code: "en", name: "English" },
  { code: "hi", name: "हिन्दी (Hindi)" },
  { code: "bn", name: "বাংলা (Bengali)" },
  { code: "mr", name: "मराठी (Marathi)" },
  { code: "gu", name: "ગુજરાતી (Gujarati)" },
  { code: "ta", name: "தமிழ் (Tamil)" },
  { code: "te", name: "తెలుగు (Telugu)" },
  { code: "kn", name: "ಕನ್ನಡ (Kannada)" },
  { code: "ur", name: "اردو (Urdu)" },
  { code: "ar", name: "العربية (Arabic)" },
  { code: "es", name: "Español (Spanish)" },
  { code: "fr", name: "Français (French)" },
];

export const languageName = (code) => LANGUAGES.find((l) => l.code === code)?.name || code;

/* ---------------- settings (this device only) ---------------- */

const TO_KEY = "whatsup:translateTo"; // "" = off
const READ_KEY = "whatsup:readAloud"; // off | tap | auto
const EVENT = "whatsup:language";

const read = (key, fallback) => {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
};

let settings = { translateTo: read(TO_KEY, ""), readAloud: read(READ_KEY, "off") };

export function setLanguageSettings(next) {
  settings = { ...settings, ...next };
  try {
    localStorage.setItem(TO_KEY, settings.translateTo);
    localStorage.setItem(READ_KEY, settings.readAloud);
  } catch {
    /* private mode: the setting lasts until the page closes */
  }
  window.dispatchEvent(new Event(EVENT));
}

export const useLanguageSettings = () =>
  useSyncExternalStore(
    (fn) => {
      window.addEventListener(EVENT, fn);
      return () => window.removeEventListener(EVENT, fn);
    },
    () => settings
  );

/* ---------------- what this device can do ---------------- */

const browserTranslator = () => typeof window !== "undefined" && "Translator" in window && "LanguageDetector" in window;

/** "app" (ML Kit), "browser" (built-in), or null: translation isn't available here. */
export const translateSupport = () => (hasNative() ? "app" : browserTranslator() ? "browser" : null);

/** The old Android app (before v1.0.12) loads new web code but has no Language plugin. */
export const needsAppUpdate = () => Capacitor.isNativePlatform() && !Capacitor.isPluginAvailable("Language");

// The Android WebView's own speechSynthesis is unreliable, so the app reads aloud only through the plugin.
export const canSpeak = () =>
  hasNative() || (!Capacitor.isNativePlatform() && typeof window !== "undefined" && "speechSynthesis" in window);

/* ---------------- detect and translate ---------------- */

let detector = null;
const browserTranslators = new Map();

async function identify(text) {
  if (hasNative()) return (await Native.identify({ text })).language || "und";
  if (!detector) detector = await window.LanguageDetector.create();
  const [best] = await detector.detect(text);
  return best && best.confidence > 0.5 ? best.detectedLanguage : "und";
}

async function translateText(text, from, to) {
  if (hasNative()) return (await Native.translate({ text, from, to })).text;
  const key = `${from}>${to}`;
  if (!browserTranslators.has(key)) {
    browserTranslators.set(key, window.Translator.create({ sourceLanguage: from, targetLanguage: to }));
  }
  return (await browserTranslators.get(key)).translate(text);
}

/** Downloads the language up front (the app only), so the first message isn't slow. */
export async function prepareLanguage(code) {
  if (hasNative()) await Native.prepare({ language: code });
}

/* Cached per message for this session: { from, text } or { from } when nothing to do. */
const cache = new Map();
const pending = new Map();

// Not just emoji, numbers or a link. \p{M} too: Hindi and other Indian scripts put vowel signs between letters.
const worthTranslating = (text) => /[\p{L}\p{M}]{2,}/u.test(text || "");

/**
 * The message in your language, or null when it's already in it, can't be read,
 * or translation is off. `from` is the language it was written in.
 */
export function translateMessage(messageId, text, to) {
  const key = `${messageId}:${to}`;
  if (cache.has(key)) return Promise.resolve(cache.get(key));
  if (pending.has(key)) return pending.get(key);
  const job = (async () => {
    const from = await identify(text);
    // "und": unsure. "hi-Latn": Hindi typed in English letters, which can't be translated.
    if (from === "und" || from.includes("-") || from === to) return { from };
    try {
      return { from, text: await translateText(text, from, to) };
    } catch {
      return { from };
    }
  })()
    .then((result) => {
      cache.set(key, result);
      return result;
    })
    .finally(() => pending.delete(key));
  pending.set(key, job);
  return job;
}

/** React: the translation of one message, if any. */
export function useTranslation(message, enabled) {
  const { translateTo } = useLanguageSettings();
  const on = enabled && Boolean(translateTo) && Boolean(translateSupport()) && worthTranslating(message?.text);
  const key = on ? `${message._id}:${translateTo}` : null;
  const [result, setResult] = useState(() => (key ? cache.get(key) || null : null));

  useEffect(() => {
    if (!key) {
      setResult(null);
      return undefined;
    }
    let live = true;
    setResult(cache.get(key) || null);
    translateMessage(message._id, message.text, translateTo).then((r) => live && setResult(r));
    return () => {
      live = false;
    };
  }, [key, message?._id, message?.text, translateTo]);

  return { translated: result?.text || null, from: result?.from || null, to: translateTo };
}

/* ---------------- read aloud ---------------- */

// Emoji, skin tones, joiners and flags: voices read them out by name ("face with tears of joy").
const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u{1F3FB}-\u{1F3FF}‍️⃣]/gu;

/** The text a voice should read: without emoji. Empty when there's nothing left to read. */
export const speakable = (text) => (text || "").replace(EMOJI, " ").replace(/\s+/g, " ").trim();

export async function speak(text, language) {
  text = speakable(text);
  if (!text) return;
  if (hasNative()) {
    try {
      await Native.speak({ text, language: language || "" });
    } catch (error) {
      // No "en-IN" voice on this phone? Plain "en" is the next best thing.
      if (!language?.includes("-")) throw error;
      await Native.speak({ text, language: language.split("-")[0] });
    }
    return;
  }
  if (!("speechSynthesis" in window)) throw new Error("This browser can't read aloud.");
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  if (language && language !== "und") utterance.lang = language;
  window.speechSynthesis.speak(utterance);
}

export function stopSpeaking() {
  if (hasNative()) Native.stop().catch(() => {});
  else if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
}

/* Scripts that tell the language on their own, for when no detector is available. */
const SCRIPTS = [
  [/[\u0900-\u097F]/, "hi"],
  [/[\u0980-\u09FF]/, "bn"],
  [/[\u0A80-\u0AFF]/, "gu"],
  [/[\u0B80-\u0BFF]/, "ta"],
  [/[\u0C00-\u0C7F]/, "te"],
  [/[\u0C80-\u0CFF]/, "kn"],
];

/**
 * The voice to read a text with. Hinglish (Hindi typed in English letters, which
 * the detector reports as "hi-Latn") gets the Hindi voice, which is trained on
 * everyday Hindi mixed with English; the text itself is shown as typed. Other
 * romanized languages get the Indian English voice.
 */
export function voiceFor(text, detected) {
  if (detected === "hi-Latn") return "hi-IN";
  if (detected && detected !== "und") return detected.endsWith("-Latn") ? "en-IN" : detected;
  const hit = SCRIPTS.find(([re]) => re.test(text || ""));
  return hit ? hit[1] : "";
}

const detected = new Map(); // messageId -> language, for reading aloud with translation off

async function detectFor(message) {
  const key = String(message._id);
  if (detected.has(key)) return detected.get(key);
  let language = "und";
  try {
    if (translateSupport()) language = await identify(message.text);
  } catch {
    /* fall back to the script */
  }
  detected.set(key, language);
  return language;
}

/**
 * Reads a message aloud: in your language when it's been translated, otherwise
 * as written, in the voice for the language it's written in (translation on or off).
 */
export async function speakMessage(message) {
  const { translateTo } = settings;
  const text = message.text;
  if (translateTo && translateSupport() && worthTranslating(text)) {
    const r = await translateMessage(message._id, text, translateTo);
    if (r.text) {
      await speak(r.text, translateTo);
      return;
    }
    await speak(text, voiceFor(text, r.from));
    return;
  }
  await speak(text, voiceFor(text, await detectFor(message)));
}
