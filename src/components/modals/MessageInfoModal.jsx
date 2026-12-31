import { useEffect, useState } from "react";
import Modal from "../ui/Modal";
import UserRow from "../ui/UserRow";
import api from "../../lib/api";
import { dayLabel, formatClock } from "../../lib/format";

/**
 * "Message info": who received my message and who read it, and when. Opened from a
 * message's Info button (computer) or the selection bar (phone) via showMessageInfo.
 */
const EVENT = "whatsup:message-info";
export const showMessageInfo = (message) => window.dispatchEvent(new CustomEvent(EVENT, { detail: message }));

/** Your own sent message that isn't a call record: those have info. */
export const hasInfo = (message, userId) =>
  Boolean(message) &&
  String(message.senderId?._id ?? message.senderId) === String(userId) &&
  !message.pending &&
  !message.failed &&
  !message.callInfo;

const when = (at) => (at ? `${dayLabel(at)}, ${formatClock(at)}` : "");

export default function MessageInfoModal() {
  const [message, setMessage] = useState(null);
  const [info, setInfo] = useState({ status: "idle" });

  useEffect(() => {
    const open = (event) => setMessage(event.detail);
    window.addEventListener(EVENT, open);
    return () => window.removeEventListener(EVENT, open);
  }, []);

  useEffect(() => {
    if (!message) return undefined;
    let current = true;
    setInfo({ status: "loading" });
    api
      .get(`/chat/message-info/${message._id}`)
      .then((data) => current && setInfo({ status: "done", ...data }))
      .catch((error) => current && setInfo({ status: "error", error: error.message }));
    return () => {
      current = false;
    };
  }, [message]);

  const recipients = info.recipients || [];
  const read = recipients.filter((r) => r.read);
  const delivered = recipients.filter((r) => !r.read && r.delivered);
  const waiting = recipients.filter((r) => !r.read && !r.delivered);
  // Times are recorded from this version on; older messages just say it happened.
  const section = (title, list, line) =>
    list.length > 0 && (
      <div className="msg-info__section">
        <span className="field__label">{title}</span>
        {list.map((r) => (
          <UserRow key={r.user._id} user={r.user} subtitle={line(r)} />
        ))}
      </div>
    );

  return (
    <Modal
      open={Boolean(message)}
      onClose={() => setMessage(null)}
      title="Message info"
      desc={info.sentAt ? `Sent ${when(info.sentAt)}` : undefined}
      icon="info"
      width="420px"
    >
      {info.status === "loading" && (
        <div className="empty-state">
          <span className="spinner" />
        </div>
      )}
      {info.status === "error" && <p className="msg-info__error">{info.error}</p>}
      {info.status === "done" && (
        <div className="user-list">
          {section("Read by", read, (r) => (r.readAt ? `Read ${when(r.readAt)}` : "Read"))}
          {section("Delivered to", delivered, (r) => (r.deliveredAt ? `Delivered ${when(r.deliveredAt)}` : "Delivered"))}
          {section("Not delivered yet", waiting, () => "Sent")}
          {recipients.length === 0 && <p className="msg-info__error">Only you can see this message.</p>}
        </div>
      )}
    </Modal>
  );
}
