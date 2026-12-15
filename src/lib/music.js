import { useMemo, useSyncExternalStore } from "react";
import api from "./api";
import { activeMembersOf, chatDisplayName, chatPartner } from "./chat";
import { id, sameId } from "./format";

/**
 * The song playing in the mini player, shared by the search results, song
 * cards in chats and the player itself. It lives in memory: it keeps playing
 * while you move between chats and stops when the app closes.
 */
let current = null; // { id, title, channel } | null
const listeners = new Set();

const set = (song) => {
  current = song;
  listeners.forEach((fn) => fn());
};

/** The list a song was picked from (search results), for previous / next. */
let queue = [];

/** Picking a song yourself stops following anyone. */
export const playSong = (song, list) => {
  setTogether(null);
  queue = song ? (list?.some((s) => s.id === song.id) ? list : [song]) : [];
  set(song);
};
export const stopSong = () => playSong(null);

/** Where the current song sits in its list: { hasPrev, hasNext }. */
export function queueInfo() {
  const i = current ? queue.findIndex((s) => s.id === current.id) : -1;
  return { hasPrev: i > 0, hasNext: i >= 0 && i < queue.length - 1 };
}

/** Previous (-1) or next (+1) song in the list. False at either end. */
export function stepSong(step) {
  const i = current ? queue.findIndex((s) => s.id === current.id) : -1;
  const song = i >= 0 ? queue[i + step] : null;
  if (song) set(song);
  return Boolean(song);
}
/** The host moved to another song: follow without leaving. */
export const followSong = (song) => set(song);

export const useCurrentSong = () =>
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => current
  );

/* ---- "Listening to …": what your 1:1 contacts are playing (from the socket) ---- */

let friends = new Map(); // userId -> { id, title }
const friendListeners = new Set();

export function setFriendSong(userId, song) {
  friends = new Map(friends);
  if (song) friends.set(String(userId), song);
  else friends.delete(String(userId));
  friendListeners.forEach((fn) => fn());
}

export const clearFriendSongs = () => {
  friends = new Map();
  friendListeners.forEach((fn) => fn());
};

export const useFriendSong = (userId) =>
  useSyncExternalStore(
    (fn) => {
      friendListeners.add(fn);
      return () => friendListeners.delete(fn);
    },
    () => (userId ? friends.get(String(userId)) || null : null)
  );

const useFriendSongs = () =>
  useSyncExternalStore(
    (fn) => {
      friendListeners.add(fn);
      return () => friendListeners.delete(fn);
    },
    () => friends
  );

/**
 * Who in this chat is playing music: the partner in a 1:1, or the other current
 * members of a group. [{ userId, name, song }], the one you're listening with first.
 */
export function usePlayingIn(chat, userId) {
  const all = useFriendSongs();
  const with$ = useTogether();
  return useMemo(() => {
    if (!chat || !all.size) return [];
    const people =
      chat.type === "group"
        ? activeMembersOf(chat).filter((member) => !sameId(member, userId))
        : [chatPartner(chat, userId)].filter(Boolean);
    const list = people
      .map((member) => {
        const song = all.get(String(id(member)));
        if (!song) return null;
        const name = chat.type === "group" ? member.username || "Someone" : chatDisplayName(chat, userId);
        return { userId: String(id(member)), name, song };
      })
      .filter(Boolean);
    return list.sort((a, b) => (b.userId === with$) - (a.userId === with$));
  }, [chat, userId, all, with$]);
}

/* ---- Whether your own song is shown to them. On unless you turn it off. ---- */

const SHARE_KEY = "whatsup:musicShare";
let share = localStorage.getItem(SHARE_KEY) !== "off";
const shareListeners = new Set();

export function setMusicShare(on) {
  share = on;
  localStorage.setItem(SHARE_KEY, on ? "on" : "off");
  shareListeners.forEach((fn) => fn());
}

export const useMusicShare = () =>
  useSyncExternalStore(
    (fn) => {
      shareListeners.add(fn);
      return () => shareListeners.delete(fn);
    },
    () => share
  );

/* ---- Listen together ---- */

const tinyStore = (initial) => {
  let value = initial;
  const fns = new Set();
  return {
    get: () => value,
    set(next) {
      if (next === value) return;
      value = next;
      fns.forEach((fn) => fn());
    },
    use: () =>
      useSyncExternalStore(
        (fn) => {
          fns.add(fn);
          return () => fns.delete(fn);
        },
        () => value
      ),
  };
};

/** The host you're listening with (their user id), or null. */
const together = tinyStore(null);
export const setTogether = (hostId) => together.set(hostId ? String(hostId) : null);
export const useTogether = together.use;

/** Who is listening with you, as host (user ids). */
const withMe = tinyStore([]);
export const setListenersWithMe = (ids) => withMe.set(Array.isArray(ids) ? ids.map(String) : []);
export const useListenersWithMe = withMe.use;

export const searchSongs = (q) => api.get(`/music/search?${new URLSearchParams({ q })}`);

/** YouTube ids are exactly 11 of these. Anything else never reaches a URL. */
const ID = /^[\w-]{11}$/;

export const thumbOf = (id) => (ID.test(id) ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : "");

export const embedOf = (id) =>
  ID.test(id) ? `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&playsinline=1&rel=0` : "";

/** A song sent in a chat is an ordinary message: "🎵 Title\nhttps://youtu.be/ID". */
export const songText = (song) => `🎵 ${song.title}\nhttps://youtu.be/${song.id}`;

const SONG_MESSAGE = /^🎵 (.{1,200})\nhttps:\/\/youtu\.be\/([\w-]{11})$/u;

export function parseSong(text) {
  const match = typeof text === "string" && text.match(SONG_MESSAGE);
  return match ? { title: match[1], id: match[2], channel: "" } : null;
}
