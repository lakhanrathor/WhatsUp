import { useEffect } from "react";
import Modal from "../ui/Modal";
import Icon from "../ui/Icon";
import { useChat } from "../../context/ChatContext";
import { useDialog } from "../../context/DialogContext";
import { useToast } from "../../context/ToastContext";
import { scheduleApi } from "../../lib/api";
import { relativeFuture, scheduleStamp } from "../../lib/format";

export default function ScheduledListModal({ open, onClose, onEdit, onScheduleAnother }) {
  const { scheduledMessages, refreshScheduled, activeChatId } = useChat();
  const dialog = useDialog();
  const toast = useToast();

  useEffect(() => {
    if (open) refreshScheduled(activeChatId);
  }, [open, activeChatId, refreshScheduled]);

  const cancelOne = async (message) => {
    const ok = await dialog.confirm({
      title: "Delete scheduled message?",
      message: "It won't be sent. You can always schedule a new one.",
      confirmLabel: "Delete",
      tone: "danger",
      icon: "trash",
    });
    if (!ok) return;

    try {
      await scheduleApi.remove(message._id);
      await refreshScheduled(activeChatId);
      toast.success("Scheduled message deleted");
    } catch (error) {
      toast.error("Couldn't delete it", error.message);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Scheduled messages"
      desc="Queued for this conversation. Edit or cancel any time before they send."
      icon="clock"
      width="480px"
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={onClose}>
            Close
          </button>
          <button type="button" className="btn btn--primary" onClick={onScheduleAnother}>
            <Icon name="plus" size={16} />
            Schedule another
          </button>
        </>
      }
    >
      <div
        className="modal__stack"
        style={{ paddingBottom: "var(--sp-2)", gap: "var(--sp-3)" }}
      >
        {scheduledMessages.length === 0 ? (
          <div className="empty-state">
            <span className="empty-state__icon">
              <Icon name="clock" size={20} />
            </span>
            <span className="empty-state__title">Nothing scheduled</span>
            <span className="empty-state__text">
              Type a message, then pick a delivery time to queue it here.
            </span>
          </div>
        ) : (
          scheduledMessages.map((message) => (
            <div className="sched-card" key={message._id}>
              <p className="sched-card__text">
                {message.decryptError ? (
                  <em style={{ opacity: 0.7 }}>
                    Encrypted — can&apos;t be read on this device
                  </em>
                ) : (
                  message.text
                )}
              </p>

              <div className="sched-card__foot">
                <span className="sched-card__when">
                  <Icon name="calendar" size={11} />
                  {scheduleStamp(message.scheduledFor)}
                </span>
                <span className="badge badge--muted">{relativeFuture(message.scheduledFor)}</span>

                {message.visibilityType && message.visibilityType !== "all" && (
                  <span className="badge badge--lock">
                    <Icon name="lock" size={10} />
                    {message.visibilityType === "only" ? "Restricted" : "Hidden from some"}
                  </span>
                )}

                <span className="sched-card__actions">
                  <button
                    type="button"
                    className="icon-btn icon-btn--sm"
                    onClick={() => onEdit(message)}
                    aria-label="Edit scheduled message"
                    title="Edit"
                  >
                    <Icon name="pencil" size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn icon-btn--sm"
                    onClick={() => cancelOne(message)}
                    aria-label="Delete scheduled message"
                    title="Delete"
                  >
                    <Icon name="trash" size={15} />
                  </button>
                </span>
              </div>
            </div>
          ))
        )}
      </div>
    </Modal>
  );
}
