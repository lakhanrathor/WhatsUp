import { sameId } from "./format";

/**
 * Wording for a call record in the chat (a message with `callInfo`, written by
 * the server when a call ends). The record's sender is the caller, so each side
 * reads it from their own point of view: the caller sees "Voice call · No
 * answer", the person who didn't pick up sees "Missed voice call".
 */

/** 2:31, or 1:02:03 for an hour or more. */
export function formatCallLength(seconds) {
  const total = Math.max(0, Math.round(seconds || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

const CALLER_DETAIL = {
  missed: "No answer",
  declined: "Declined",
  busy: "Busy",
  failed: "Couldn't connect",
  unavailable: "Unavailable",
};

/** { title, detail, missed, video, outgoing } — or null if this isn't a call record. */
export function callSummary(message, userId) {
  const info = message?.callInfo;
  if (!info) return null;
  const video = info.media === "video";
  const kind = video ? "Video call" : "Voice call";
  const outgoing = sameId(message.senderId, userId);
  const { outcome } = info;

  if (outcome === "completed") {
    return { title: kind, detail: formatCallLength(info.duration), missed: false, video, outgoing };
  }
  if (!outgoing && (outcome === "missed" || outcome === "busy" || outcome === "unavailable")) {
    return { title: `Missed ${kind.toLowerCase()}`, detail: "", missed: true, video, outgoing };
  }
  return { title: kind, detail: CALLER_DETAIL[outcome] || "", missed: false, video, outgoing };
}

/** One line for the chat list: "📞 Missed voice call", "📹 Video call · 2:31". */
export function callPreview(message, userId) {
  const summary = callSummary(message, userId);
  if (!summary) return "";
  return `${summary.video ? "📹" : "📞"} ${summary.title}${summary.detail ? ` · ${summary.detail}` : ""}`;
}
