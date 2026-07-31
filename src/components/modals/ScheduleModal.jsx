import { useEffect, useState } from "react";
import Modal from "../ui/Modal";
import Icon from "../ui/Icon";
import { useChat } from "../../context/ChatContext";
import { useToast } from "../../context/ToastContext";
import {
  fromDateTimeInputs,
  relativeFuture,
  scheduleStamp,
  toDateInputValue,
  toTimeInputValue,
} from "../../lib/format";

function presetDates() {
  const now = new Date();

  const inAnHour = new Date(now.getTime() + 60 * 60 * 1000);

  const tonight = new Date(now);
  tonight.setHours(20, 0, 0, 0);
  if (tonight <= now) tonight.setDate(tonight.getDate() + 1);

  const tomorrowMorning = new Date(now);
  tomorrowMorning.setDate(tomorrowMorning.getDate() + 1);
  tomorrowMorning.setHours(9, 0, 0, 0);

  return [
    { label: "In 1 hour", when: inAnHour },
    { label: "Tonight, 8 PM", when: tonight },
    { label: "Tomorrow, 9 AM", when: tomorrowMorning },
  ];
}

export default function ScheduleModal({ open, onClose }) {
  const { scheduleDraft, setScheduleDraft } = useChat();
  const toast = useToast();

  const [date, setDate] = useState("");
  const [time, setTime] = useState("");

  useEffect(() => {
    if (!open) return;

    // Default to one minute from now, or whatever is already staged/being edited.
    const base = scheduleDraft?.when
      ? new Date(scheduleDraft.when)
      : new Date(Date.now() + 60 * 1000);

    setDate(toDateInputValue(base));
    setTime(toTimeInputValue(base));
  }, [open, scheduleDraft]);

  const parsed = fromDateTimeInputs(date, time);
  const isFuture = parsed ? parsed.getTime() > Date.now() : false;

  const applyPreset = (when) => {
    setDate(toDateInputValue(when));
    setTime(toTimeInputValue(when));
  };

  const confirm = () => {
    if (!parsed) {
      toast.error("Pick a date and time", "Both fields are required.");
      return;
    }
    if (!isFuture) {
      toast.error("Choose a future time", "Scheduled messages must be at least a minute out.");
      return;
    }

    setScheduleDraft({
      when: parsed.toISOString(),
      editingId: scheduleDraft?.editingId || null,
    });
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={scheduleDraft?.editingId ? "Reschedule message" : "Schedule message"}
      desc="We'll deliver it automatically at the time you choose."
      icon="clock"
      width="440px"
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={confirm}
            disabled={!isFuture}
          >
            <Icon name="clock" size={16} />
            {scheduleDraft?.editingId ? "Update time" : "Set time"}
          </button>
        </>
      }
    >
      <div className="chip-row">
        {presetDates().map((preset) => (
          <button
            key={preset.label}
            type="button"
            className="btn btn--sm btn--secondary"
            onClick={() => applyPreset(preset.when)}
          >
            {preset.label}
          </button>
        ))}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--sp-3)" }}>
        <div className="field">
          <label className="field__label" htmlFor="schedule-date">
            Date
          </label>
          <input
            id="schedule-date"
            className="input"
            type="date"
            value={date}
            min={toDateInputValue(new Date())}
            onChange={(event) => setDate(event.target.value)}
          />
        </div>

        <div className="field">
          <label className="field__label" htmlFor="schedule-time">
            Time
          </label>
          <input
            id="schedule-time"
            className="input"
            type="time"
            value={time}
            onChange={(event) => setTime(event.target.value)}
          />
        </div>
      </div>

      <div
        className={`composer__banner ${
          isFuture ? "composer__banner--schedule" : "auth__error"
        }`}
        style={{ margin: "0 0 var(--sp-4)" }}
      >
        <Icon name={isFuture ? "clock" : "alert"} size={14} />
        <span className="composer__banner-text">
          {!parsed
            ? "Pick both a date and a time"
            : isFuture
              ? `Sends ${scheduleStamp(parsed)} · ${relativeFuture(parsed)}`
              : "That time has already passed"}
        </span>
      </div>
    </Modal>
  );
}
