import { useSyncExternalStore } from "react";
import api from "./api";

/**
 * The bell: "notify me when this message is seen". The server keeps a hidden
 * flag that only fires the notification; which messages show a bell lives here,
 * on this device only, so nothing about it ever reaches the other person.
 */
const KEY = "whatsup:seenWatch";
const MAX = 300; // oldest dropped: a bell on a months-old message isn't worth keeping
const EVENT = "whatsup:seenwatch";

const read = () => {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || [];
  } catch {
    return [];
  }
};

let snapshot = read();

const write = (ids) => {
  snapshot = ids.slice(-MAX);
  localStorage.setItem(KEY, JSON.stringify(snapshot));
  window.dispatchEvent(new Event(EVENT));
};

const subscribe = (onChange) => {
  window.addEventListener(EVENT, onChange);
  return () => window.removeEventListener(EVENT, onChange);
};

/** Can this message get a bell? Yours, sent, not a call, not seen yet. */
export const canWatch = (message, userId) =>
  Boolean(message) &&
  String(message.senderId?._id ?? message.senderId) === String(userId) &&
  !message.pending &&
  !message.failed &&
  !message.callInfo &&
  message.status !== "read";

export function useSeenWatch() {
  const ids = useSyncExternalStore(subscribe, () => snapshot);
  return {
    /** Shows the bell only while it can still fire. */
    isWatching: (message) => message?.status !== "read" && ids.includes(String(message?._id)),
    /** Turn it on or off. Throws if the server refuses (e.g. it was seen meanwhile). */
    async toggle(message) {
      const messageId = String(message._id);
      const on = !ids.includes(messageId);
      await api.post("/chat/seen-watch", { messageId, on });
      write(on ? [...snapshot.filter((x) => x !== messageId), messageId] : snapshot.filter((x) => x !== messageId));
      return on;
    },
  };
}
