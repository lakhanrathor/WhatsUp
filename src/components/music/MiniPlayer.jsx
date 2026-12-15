import { useCallback, useEffect, useRef, useState } from "react";
import Icon from "../ui/Icon";
import { useAuth } from "../../context/AuthContext";
import { useChat } from "../../context/ChatContext";
import { useSocket } from "../../context/SocketContext";
import { useToast } from "../../context/ToastContext";
import { chatDisplayName, chatPartner } from "../../lib/chat";
import { sameId } from "../../lib/format";
import {
  clearFriendSongs,
  followSong,
  setFriendSong,
  setListenersWithMe,
  setMusicShare,
  setTogether,
  stepSong,
  queueInfo,
  stopSong,
  useCurrentSong,
  useListenersWithMe,
  useMusicShare,
  useTogether,
} from "../../lib/music";
import { BUFFERING, ENDED, PAUSED, PLAYING, loadYouTube } from "../../lib/youtube";
import { formatCallLength } from "../../lib/callHistory";

const POS_KEY = "whatsup:playerPos";
const EDGE = 8;
const TICK_MS = 5000; // host -> listeners position update while someone listens
const DRIFT_S = 2; // listeners re-seek when further off than this
const SEEK_GAP_MS = 4000;
const BIG_JUMP_S = 10;

const savedPos = () => {
  try {
    const pos = JSON.parse(localStorage.getItem(POS_KEY));
    return Number.isFinite(pos?.x) && Number.isFinite(pos?.y) ? pos : null;
  } catch {
    return null;
  }
};

/** Keeps the whole player on screen (after a drag, a rotation or a smaller window). */
function clamp(pos, el) {
  const w = el?.offsetWidth || 200;
  const h = el?.offsetHeight || 160;
  return {
    x: Math.min(Math.max(EDGE, pos.x), Math.max(EDGE, window.innerWidth - w - EDGE)),
    y: Math.min(Math.max(EDGE, pos.y), Math.max(EDGE, window.innerHeight - h - EDGE)),
  };
}

/**
 * YouTube's player (official API, kept visible per their rules). One player for
 * as long as music is on: a new song is loaded into it rather than remounting,
 * which keeps autoplay working when a host changes songs.
 */
function YouTubeFrame({ song, control, onState }) {
  const box = useRef(null);
  const onStateRef = useRef(onState);
  onStateRef.current = onState;

  useEffect(() => {
    let player = null;
    let cancelled = false;
    const el = document.createElement("div");
    box.current.appendChild(el);
    loadYouTube()
      .then((YT) => {
        if (cancelled) return;
        const start = control.current.pending;
        player = new YT.Player(el, {
          host: "https://www.youtube-nocookie.com",
          videoId: song.id,
          width: "100%",
          height: "100%",
          playerVars: { autoplay: 1, playsinline: 1, rel: 0, start: start ? Math.floor(start.target) : 0 },
          events: {
            onReady: () => {
              control.current.player = player;
              control.current.loadedId = song.id;
              onStateRef.current?.("ready");
            },
            onStateChange: (event) => onStateRef.current?.(event.data),
          },
        });
        box.current.__player = player; // lets tests read the position
      })
      .catch(() => onStateRef.current?.("error"));
    return () => {
      cancelled = true;
      control.current.player = null;
      control.current.loadedId = null;
      try {
        player?.destroy();
      } catch {
        /* already gone */
      }
      el.remove();
    };
    // Created once; song changes are loaded below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const { player, loadedId } = control.current;
    if (!player || loadedId === song.id) return;
    const start = control.current.pending;
    player.loadVideoById({ videoId: song.id, startSeconds: start ? start.target : 0 });
    control.current.loadedId = song.id;
  }, [song.id, control]);

  return <div ref={box} className="mini-player__video" />;
}

/**
 * A big, easy timeline (YouTube's own is a thin line in a player this small).
 * The host's moves everyone listening; a listener's only shows the position.
 */
function SeekBar({ control, readOnly }) {
  const [time, setTime] = useState(0);
  const [length, setLength] = useState(0);
  const scrub = useRef(null); // value while being dragged

  useEffect(() => {
    const timer = setInterval(() => {
      const player = control.current.player;
      if (!player?.getCurrentTime || scrub.current !== null) return;
      setTime(player.getCurrentTime() || 0);
      setLength(player.getDuration?.() || 0);
    }, 500);
    return () => clearInterval(timer);
  }, [control]);

  const finish = () => {
    if (scrub.current === null) return;
    control.current.player?.seekTo(scrub.current, true);
    scrub.current = null;
    control.current.scrubbing = false;
    // A jump while paused fires no player event, so tell listeners directly.
    setTimeout(() => control.current.report?.(), 300);
  };

  return (
    <div className="mini-player__seek">
      <span>{formatCallLength(time)}</span>
      <input
        type="range"
        min={0}
        max={Math.max(1, Math.floor(length))}
        step={1}
        value={Math.min(time, length || time)}
        disabled={readOnly || !length}
        aria-label="Song position"
        aria-valuetext={`${formatCallLength(time)} of ${formatCallLength(length)}`}
        onChange={(event) => {
          const value = Number(event.target.value);
          scrub.current = value;
          control.current.scrubbing = true; // listeners get the final spot, not every step
          setTime(value);
          control.current.player?.seekTo(value, false); // preview while dragging
        }}
        onPointerUp={finish}
        onKeyUp={finish}
        onBlur={finish}
      />
      <span>{formatCallLength(length)}</span>
    </div>
  );
}

/**
 * The socket side: "Listening to …" for your contacts, hosting (sending your
 * position to people listening with you) and following a host.
 */
function useMusicSync({ song, share, together, control, nameOf }) {
  const { socket, connected } = useSocket();
  const toast = useToast();
  const withMe = useListenersWithMe();

  /** What this player is doing now, for listeners. */
  const report = useCallback(() => {
    if (!socket || !connected || control.current.scrubbing) return;
    const player = control.current.player;
    if (!share || !song) {
      socket.emit("music:now", null);
      return;
    }
    // Until the player has this song loaded its position would read 0: send the song alone.
    if (!player || control.current.loadedId !== song.id) {
      socket.emit("music:now", { id: song.id, title: song.title });
      return;
    }
    const state = player.getPlayerState?.();
    socket.emit("music:now", {
      id: song.id,
      title: song.title,
      pos: player.getCurrentTime?.() || 0,
      playing: state !== PAUSED && state !== ENDED,
    });
  }, [socket, connected, share, song, control]);
  control.current.report = report;

  // A new song or sharing switched: tell them (after a moment, so tapping through songs sends one).
  useEffect(() => {
    const timer = setTimeout(report, 800);
    return () => clearTimeout(timer);
  }, [report]);

  // Someone listening with you: keep their position right.
  useEffect(() => {
    if (!withMe.length || !share || !song) return undefined;
    const timer = setInterval(report, TICK_MS);
    return () => clearInterval(timer);
  }, [withMe.length, share, song, report]);

  /** Bring this player to the host's state. */
  const apply = useCallback(() => {
    const want = control.current.pending;
    const player = control.current.player;
    if (!want || !player || control.current.loadedId !== want.id) return;
    const state = player.getPlayerState?.();
    if (!want.playing && (state === PLAYING || state === BUFFERING)) player.pauseVideo();
    if (want.playing && state !== PLAYING && state !== BUFFERING) player.playVideo();
    // Small corrections wait until it's playing or paused, and never twice within a few
    // seconds, so a slow connection catches up instead of being sent back to load again.
    // A real jump by the host (far off) goes through even while loading.
    if (Date.now() - (control.current.lastSeek || 0) < SEEK_GAP_MS) return;
    const target = want.target + (want.playing ? (Date.now() - want.at) / 1000 : 0);
    const off = Math.abs((player.getCurrentTime?.() || 0) - target);
    const settled = state === PLAYING || state === PAUSED;
    if (settled ? off > DRIFT_S : off > BIG_JUMP_S) {
      control.current.lastSeek = Date.now();
      player.seekTo(target, true);
    }
  }, [control]);
  control.current.apply = apply;

  // Phones don't always report a pause or play from the player, so check ourselves too.
  useEffect(() => {
    if (!together) return undefined;
    const timer = setInterval(apply, 2000);
    return () => clearInterval(timer);
  }, [together, apply]);

  useEffect(() => {
    if (!socket) return undefined;
    const onNow = ({ userId, song: theirs } = {}) => setFriendSong(userId, theirs);
    const onList = (list) => (list || []).forEach(({ userId, song: theirs }) => setFriendSong(userId, theirs));
    const onListeners = (ids) => setListenersWithMe(ids);
    const onSync = ({ hostId, state } = {}) => {
      if (!hostId || String(hostId) !== control.current.together) return;
      if (!state) {
        // The host stopped (or hid it, or went offline): the music stops for everyone.
        control.current.pending = null;
        stopSong();
        toast.info("Listening together ended", `${nameOf(hostId) || "They"} stopped the music.`);
        return;
      }
      control.current.pending = {
        id: state.id,
        target: Math.max(0, Number(state.pos) || 0),
        playing: state.playing,
        at: Date.now() - (Number(state.age) || 0),
      };
      if (control.current.song?.id !== state.id) followSong({ id: state.id, title: state.title, channel: "" });
      else apply();
    };
    socket.on("music:now", onNow);
    socket.on("music:list", onList);
    socket.on("music:listeners", onListeners);
    socket.on("music:sync", onSync);
    socket.on("disconnect", clearFriendSongs); // the server resends the list on reconnect
    return () => {
      socket.off("music:now", onNow);
      socket.off("music:list", onList);
      socket.off("music:listeners", onListeners);
      socket.off("music:sync", onSync);
      socket.off("disconnect", clearFriendSongs);
    };
  }, [socket, toast, apply, control, nameOf]);

  // Join or leave on the server (and join again after a reconnect).
  const joined = useRef(null);
  useEffect(() => {
    if (!socket || !connected) return;
    if (together) socket.emit("music:join", { hostId: together });
    else if (joined.current) socket.emit("music:leave");
    joined.current = together;
  }, [socket, connected, together]);
}

/**
 * The floating music player: drag it by its bar to anywhere on the screen.
 * Mounted once in ChatApp, so it keeps playing while you switch chats.
 */
export default function MiniPlayer({ onShare }) {
  const { user } = useAuth();
  const { chats } = useChat();
  const song = useCurrentSong();
  const share = useMusicShare();
  const together = useTogether();
  const withMe = useListenersWithMe();

  const control = useRef({ player: null, loadedId: null, pending: null });
  control.current.together = together;
  control.current.song = song;
  if (!together) control.current.pending = null;

  const nameOf = useCallback(
    (otherId) => {
      const chat = chats.find((c) => c.type !== "group" && sameId(chatPartner(c, user.id), otherId));
      if (chat) return chatDisplayName(chat, user.id);
      // Someone you only share a group with.
      for (const c of chats) {
        const member = (c.members || []).find((m) => sameId(m, otherId));
        if (member?.username) return member.username;
      }
      return "";
    },
    [chats, user.id]
  );

  useMusicSync({ song, share, together, control, nameOf });

  const [playing, setPlaying] = useState(false);
  const onPlayerState = useCallback((state) => {
    if (state === PLAYING) setPlaying(true);
    if (state === PAUSED || state === ENDED) setPlaying(false);
    if (control.current.together) {
      control.current.apply?.();
      return;
    }
    // A song ended: on to the next one in the list (listeners follow).
    if (state === ENDED && stepSong(1)) return;
    control.current.report?.(); // loaded, play, pause, seek: tell listeners now
  }, []);

  const togglePlay = () => {
    const player = control.current.player;
    if (!player) return;
    if (player.getPlayerState?.() === PLAYING) player.pauseVideo();
    else player.playVideo();
  };

  const ref = useRef(null);
  const drag = useRef(null);
  const [pos, setPos] = useState(savedPos);

  useEffect(() => {
    if (!pos) return undefined;
    const onResize = () => setPos((p) => (p ? clamp(p, ref.current) : p));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [pos]);

  // A position saved on a bigger screen is pulled back in once the player has a size.
  useEffect(() => {
    if (song && pos) setPos((p) => clamp(p, ref.current));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(song)]);

  if (!song) return null;

  const onPointerDown = (event) => {
    if (event.button !== 0 || event.target.closest("button, input")) return;
    const rect = ref.current.getBoundingClientRect();
    drag.current = { dx: event.clientX - rect.left, dy: event.clientY - rect.top };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event) => {
    if (!drag.current) return;
    setPos(clamp({ x: event.clientX - drag.current.dx, y: event.clientY - drag.current.dy }, ref.current));
  };
  const onPointerUp = () => {
    if (!drag.current) return;
    drag.current = null;
    setPos((p) => {
      if (p) localStorage.setItem(POS_KEY, JSON.stringify(p));
      return p;
    });
  };

  const withNames = withMe.map(nameOf).filter(Boolean);
  const status = together
    ? `Listening with ${nameOf(together) || "a friend"}`
    : withNames.length
      ? `${withNames.slice(0, 2).join(", ")}${withNames.length > 2 ? ` +${withNames.length - 2}` : ""} listening with you`
      : "";

  return (
    <div
      ref={ref}
      className="mini-player"
      // Drag from anywhere on the card. YouTube's video keeps its own touches (their rules forbid covering it).
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      title="Drag to move"
      style={pos ? { left: pos.x, top: pos.y, right: "auto", bottom: "auto" } : undefined}
      role="region"
      aria-label="Music player"
    >
      <YouTubeFrame song={song} control={control} onState={onPlayerState} />
      {status && (
        <div className="mini-player__together">
          <Icon name="users" size={12} />
          <span>{status}</span>
          {together && (
            <button type="button" className="mini-player__leave" onClick={() => setTogether(null)}>
              Leave
            </button>
          )}
        </div>
      )}
      <SeekBar control={control} readOnly={Boolean(together)} />
      {!together && (
        <div className="mini-player__controls">
          <button
            type="button"
            className="icon-btn icon-btn--sm"
            onClick={() => stepSong(-1)}
            disabled={!queueInfo().hasPrev}
            aria-label="Previous song"
            title="Previous"
          >
            <Icon name="skipBack" size={15} />
          </button>
          <button
            type="button"
            className="icon-btn mini-player__play"
            onClick={togglePlay}
            aria-label={playing ? "Pause" : "Play"}
            title={withMe.length ? `${playing ? "Pause" : "Play"} for everyone listening` : playing ? "Pause" : "Play"}
          >
            <Icon name={playing ? "pause" : "play"} size={16} />
          </button>
          <button
            type="button"
            className="icon-btn icon-btn--sm"
            onClick={() => stepSong(1)}
            disabled={!queueInfo().hasNext}
            aria-label="Next song"
            title="Next"
          >
            <Icon name="skipForward" size={15} />
          </button>
        </div>
      )}
      <div
        className="mini-player__bar"
      >
        <span className="mini-player__grip" aria-hidden="true" />
        <span className="mini-player__title">{song.title}</span>
        <button
          type="button"
          className={`icon-btn icon-btn--sm ${share ? "mini-player__shared" : ""}`}
          onClick={() => setMusicShare(!share)}
          aria-pressed={share}
          aria-label={share ? "Your chats can see what you're playing. Tap to hide it" : "Show your chats what you're playing"}
          title={share ? "Your chats see what you're playing" : "Hidden from your chats"}
        >
          <Icon name={share ? "eye" : "eyeOff"} size={14} />
        </button>
        <button
          type="button"
          className="icon-btn icon-btn--sm"
          onClick={() => onShare(song)}
          aria-label="Send this song to a chat"
          title="Send to a chat"
        >
          <Icon name="send" size={14} />
        </button>
        <button
          type="button"
          className="icon-btn icon-btn--sm"
          onClick={stopSong}
          aria-label="Close the music player"
          title="Close"
        >
          <Icon name="close" size={14} />
        </button>
      </div>
    </div>
  );
}
