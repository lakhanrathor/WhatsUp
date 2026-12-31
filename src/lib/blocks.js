import { useEffect, useSyncExternalStore } from "react";
import api from "./api";

/**
 * People I blocked (kept by the server; loaded once per session). Someone I blocked
 * can't reach me: their messages and calls never arrive. They aren't told.
 */
const EVENT = "whatsup:blocked";
let ids = [];
let loading = null;
let loadedFor = null; // the signed-in user the list belongs to (another sign-in reloads it)

const set = (next) => {
  ids = next;
  window.dispatchEvent(new Event(EVENT));
};
const subscribe = (onChange) => {
  window.addEventListener(EVENT, onChange);
  return () => window.removeEventListener(EVENT, onChange);
};
const load = () => {
  const me = localStorage.getItem("whatsup:userId");
  if (loadedFor !== me) {
    loadedFor = me;
    loading = null;
    set([]);
  }
  loading ??= api
    .get("/chat/blocked")
    .then((list) => set(list.map((u) => String(u._id))))
    .catch(() => {
      loading = null; // try again next time
    });
  return loading;
};

export function useBlocked() {
  const list = useSyncExternalStore(subscribe, () => ids);
  useEffect(() => {
    load();
  }, []);
  return {
    isBlocked: (userId) => Boolean(userId) && list.includes(String(userId)),
    async setBlocked(userId, blocked) {
      await api.put("/chat/block", { userId: String(userId), blocked });
      set(blocked ? [...ids.filter((x) => x !== String(userId)), String(userId)] : ids.filter((x) => x !== String(userId)));
    },
  };
}
