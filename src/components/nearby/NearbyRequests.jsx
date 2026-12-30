import { useCallback, useEffect, useState } from "react";
import Modal from "../ui/Modal";
import Avatar from "../ui/Avatar";
import { useChat } from "../../context/ChatContext";
import { useSocket } from "../../context/SocketContext";
import { useToast } from "../../context/ToastContext";
import { currentPosition, formatDistance, nearbyApi, titleCase } from "../../lib/nearby";

/**
 * Nearby requests, wherever you are in the app:
 *  - someone asks to join you → "Accept / Decline" (also after opening the app from the notification);
 *  - your request was answered → a toast (tap it to message them);
 *  - someone nearby went live for the same thing as you → a toast (tap it to send them a request).
 */
export default function NearbyRequests() {
  const { socket } = useSocket();
  const { startDraftChat, openChat } = useChat();
  const toast = useToast();

  const [queue, setQueue] = useState([]); // incoming requests, oldest first
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0); // re-render each second for the countdown

  const add = useCallback(
    (requests) =>
      setQueue((current) => {
        const known = new Set(current.map((r) => String(r._id)));
        return [...current, ...requests.filter((r) => !known.has(String(r._id)))];
      }),
    []
  );
  const drop = (id) => setQueue((current) => current.filter((r) => String(r._id) !== String(id)));

  useEffect(() => {
    if (!socket) return undefined;
    const load = () => nearbyApi.incoming().then(add).catch(() => {});
    const onRequest = (request) => add([request]);
    const onUpdate = (update) => {
      if (update.handled) {
        drop(update._id); // answered on another of my devices
        return;
      }
      const name = update.by?.username || "They";
      if (update.status === "accepted") {
        toast.push({
          title: `${name} accepted`,
          text: `Tap to message them about ${titleCase(update.activity)}.`,
          tone: "success",
          duration: 10000,
          // Group game: they added me to its group chat.
          onClick: () => (update.chatId ? openChat({ _id: update.chatId }) : startDraftChat(update.by)),
        });
      } else if (update.status === "declined") {
        toast.info(`${name} can't make it`, "Try someone else nearby.");
      }
    };
    const onMatch = (match) => {
      const name = match.user?.username || "Someone";
      toast.push({
        title: `${name} is also looking for ${titleCase(match.activity)}`,
        text: `${formatDistance(match.meters)} away. Tap to send a request.`,
        tone: "info",
        duration: 15000,
        onClick: async () => {
          try {
            await nearbyApi.request(match.user._id, match.activity, await currentPosition());
            toast.success("Request sent", `${name} has 2 minutes to accept.`);
          } catch (error) {
            toast.error("Couldn't send the request", error.message);
          }
        },
      });
    };
    load();
    socket.on("connect", load);
    socket.on("nearby:match", onMatch); // e.g. the app was opened from the notification
    socket.on("nearby:request", onRequest);
    socket.on("nearby:request-update", onUpdate);
    return () => {
      socket.off("connect", load);
      socket.off("nearby:match", onMatch);
      socket.off("nearby:request", onRequest);
      socket.off("nearby:request-update", onUpdate);
    };
  }, [socket, add, toast, startDraftChat, openChat]);

  const current = queue[0];
  const secondsLeft = current ? Math.max(0, Math.round((new Date(current.expiresAt) - Date.now()) / 1000)) : 0;

  useEffect(() => {
    if (!current) return undefined;
    if (secondsLeft <= 0) {
      drop(current._id); // expired while waiting
      return undefined;
    }
    const timer = window.setTimeout(() => tick((n) => n + 1), 1000);
    return () => window.clearTimeout(timer);
  });

  const respond = async (accept) => {
    if (!current || busy) return;
    setBusy(true);
    try {
      if (accept) {
        const { from, chatId } = await nearbyApi.accept(current._id);
        if (chatId) openChat({ _id: chatId }); // group game: everyone accepted is in one group
        else startDraftChat(from);
      } else {
        await nearbyApi.decline(current._id);
      }
    } catch (error) {
      toast.error(accept ? "Couldn't accept" : "Couldn't decline", error.message);
    } finally {
      drop(current._id);
      setBusy(false);
    }
  };

  if (!current) return null;
  return (
    <Modal
      open
      onClose={() => respond(false)}
      title={`${current.from?.username || "Someone"} wants to join you`}
      desc={`For ${titleCase(current.activity)} · ${formatDistance(current.meters)} away`}
      icon="nearby"
      width="400px"
      closeOnBackdrop={false}
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={() => respond(false)} disabled={busy}>
            Decline
          </button>
          <button type="button" className="btn btn--primary" onClick={() => respond(true)} disabled={busy}>
            {busy ? <span className="spinner" /> : "Accept"}
          </button>
        </>
      }
    >
      <div className="nearby-request">
        <Avatar name={current.from?.username} src={current.from?.profilePic} seed={current.from?._id} size={56} />
        <span className="nearby-request__text">Accept to start chatting. Expires in {secondsLeft}s.</span>
      </div>
    </Modal>
  );
}
