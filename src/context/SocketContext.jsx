import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { io } from "socket.io-client";
import { useAuth } from "./AuthContext";

const SocketContext = createContext(null);

/**
 * One shared Socket.IO connection for the signed-in session.
 * Also tracks live presence so avatars can show a real online dot.
 */
export function SocketProvider({ children }) {
  const { user } = useAuth();
  const userId = user?.id;
  const socketRef = useRef(null);
  const [socket, setSocket] = useState(null);
  const [connected, setConnected] = useState(false);
  const [onlineIds, setOnlineIds] = useState(() => new Set());

  useEffect(() => {
    if (!userId) {
      socketRef.current?.disconnect();
      socketRef.current = null;
      setSocket(null);
      setConnected(false);
      setOnlineIds(new Set());
      return undefined;
    }

    // Vite proxies /socket.io (ws) to the API server in dev; same-origin in prod.
    // The Android build sets VITE_API_URL; undefined keeps the website same-origin.
    const instance = io(import.meta.env.VITE_API_URL || undefined, {
      transports: ["websocket", "polling"],
      reconnectionDelay: 600,
      reconnectionDelayMax: 4000,
      /* The server derives the account from this rather than trusting an id we
         send after connecting. Read at connect time so a reconnect after a
         re-login picks up the new token. */
      auth: (cb) => cb({ token: localStorage.getItem("whatsup:token") }),
    });

    socketRef.current = instance;
    setSocket(instance);

    // Not using WhatsNew (hidden tab, another window in front, app in background) for a minute: show Offline to others.
    let away = false;
    let idleTimer = null;
    const setAway = (value) => {
      if (away !== value) instance.emit("presence:away", (away = value));
    };
    const onActivity = () => {
      clearTimeout(idleTimer);
      if (document.hidden || !document.hasFocus()) idleTimer = setTimeout(() => setAway(true), 60 * 1000);
      else setAway(false);
    };
    const activityEvents = ["visibilitychange", "focus", "blur"];
    activityEvents.forEach((name) => (name === "visibilitychange" ? document : window).addEventListener(name, onActivity));
    onActivity(); // opened in the background: start the minute now

    const onConnect = () => {
      setConnected(true);
      instance.emit("register", userId);
      if (away) instance.emit("presence:away", true); // a new connection starts as online
    };
    const onDisconnect = () => setConnected(false);
    const onPresence = (ids) => setOnlineIds(new Set((ids || []).map(String)));
    const onPresenceUp = (id) =>
      setOnlineIds((current) => new Set(current).add(String(id)));
    const onPresenceDown = (id) =>
      setOnlineIds((current) => {
        const next = new Set(current);
        next.delete(String(id));
        return next;
      });

    instance.on("connect", onConnect);
    instance.on("disconnect", onDisconnect);
    instance.on("presence:list", onPresence);
    instance.on("presence:online", onPresenceUp);
    instance.on("presence:offline", onPresenceDown);

    return () => {
      instance.off("connect", onConnect);
      instance.off("disconnect", onDisconnect);
      instance.off("presence:list", onPresence);
      instance.off("presence:online", onPresenceUp);
      instance.off("presence:offline", onPresenceDown);
      clearTimeout(idleTimer);
      activityEvents.forEach((name) => (name === "visibilitychange" ? document : window).removeEventListener(name, onActivity));
      instance.disconnect();
      socketRef.current = null;
    };
  }, [userId]);

  const value = useMemo(
    () => ({
      socket,
      connected,
      onlineIds,
      isOnline: (id) => onlineIds.has(String(id)),
    }),
    [socket, connected, onlineIds]
  );

  return <SocketContext.Provider value={value}>{children}</SocketContext.Provider>;
}

export function useSocket() {
  const ctx = useContext(SocketContext);
  if (!ctx) throw new Error("useSocket must be used inside <SocketProvider>");
  return ctx;
}
