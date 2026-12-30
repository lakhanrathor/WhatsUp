import { useEffect, useState } from "react";
import Modal from "../ui/Modal";
import Icon from "../ui/Icon";
import UserRow from "../ui/UserRow";
import { useChat } from "../../context/ChatContext";
import { useSocket } from "../../context/SocketContext";
import {
  currentPosition, formatDistance, liveUntil, nearbyApi, nextClockTime, titleCase, whenLive,
} from "../../lib/nearby";

const REQUEST_LABEL = {
  none: "Request",
  sending: "Sending…",
  pending: "Waiting…",
  declined: "Declined",
  expired: "No reply · Retry",
};

const DISTANCES = [1, 2, 3, 5, 10]; // km; the server allows up to 10

const DURATIONS = [
  { minutes: 30, label: "30 min" },
  { minutes: 60, label: "1 hr" },
  { minutes: 120, label: "2 hr" },
  { minutes: null, label: "Until I turn off" },
];

/**
 * Nearby: search who's available close by for something (cricket, puncture…),
 * and if nobody is, go live yourself so others find you.
 */
export default function NearbyModal({ open, onClose, lives = [], onLivesChange }) {
  /** The listing I'm live with for this activity, if any. */
  const liveFor = (activity) => lives.find((l) => l.activity === String(activity || "").trim().toLowerCase());
  const { startDraftChat, openChat } = useChat();
  // Errors are shown here, not as toasts: toasts sit under dialogs on purpose.
  const [notice, setNotice] = useState("");
  const [info, setInfo] = useState("");

  const [activities, setActivities] = useState([]);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState({ status: "idle", results: [], error: "", activity: "" });
  const [view, setView] = useState("search"); // "search" | "golive" | "admin"
  const [km, setKm] = useState(() => {
    const saved = Number(localStorage.getItem("whatsup:nearbyKm"));
    return DISTANCES.includes(saved) ? saved : 3;
  });

  // Go-live form
  const [minutes, setMinutes] = useState(() => (localStorage.getItem("whatsup:nearbyMinutes") === "off" ? null : 60));
  const [more, setMore] = useState(false);
  const [details, setDetails] = useState({ description: "", needPlayers: "", phone: "" });
  const [closeTime, setCloseTime] = useState(() => localStorage.getItem("whatsup:nearbyClose") || ""); // shops, "21:00"
  const [later, setLater] = useState(false); // people: plan for later
  const [laterAt, setLaterAt] = useState(""); // datetime-local value
  const [busy, setBusy] = useState(false);

  // Requests I've sent from this screen: userId → "sending" | "pending" | "accepted" | "declined" | "expired"
  const [sent, setSent] = useState({});
  const [chatIds, setChatIds] = useState({}); // userId → group chat they put me in (group games)
  const { socket } = useSocket();
  useEffect(() => {
    if (!socket) return undefined;
    const onUpdate = (update) => {
      if (!update.by?._id) return;
      setSent((s) => ({ ...s, [update.by._id]: update.status }));
      if (update.chatId) setChatIds((c) => ({ ...c, [update.by._id]: update.chatId }));
    };
    socket.on("nearby:request-update", onUpdate);
    return () => socket.off("nearby:request-update", onUpdate);
  }, [socket]);

  // Every time the screen opens it starts fresh (no old search, form or messages).
  const IDLE = { status: "idle", results: [], error: "", activity: "" };
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSearch(IDLE);
    setView("search");
    setNotice("");
    setInfo("");
    setMore(false);
    setLater(false);
    setLaterAt("");
    setDetails({ description: "", needPlayers: "", phone: "" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open || activities.length) return;
    nearbyApi.activities().then(setActivities).catch(() => {});
  }, [open, activities.length]);

  // The app owner's tools (reports, take offline, Verified badge).
  const [admin, setAdmin] = useState(false);
  const [reports, setReports] = useState({ status: "idle", list: [] });
  useEffect(() => {
    if (open) nearbyApi.adminMe().then(({ admin: yes }) => setAdmin(yes)).catch(() => {});
  }, [open]);
  const loadReports = async () => {
    setView("admin");
    setReports({ status: "loading", list: [] });
    try {
      setReports({ status: "done", list: await nearbyApi.adminReports() });
    } catch (error) {
      setReports({ status: "error", list: [] });
      setNotice(error.message);
    }
  };
  const setVerified = async (user, verified) => {
    try {
      await nearbyApi.adminVerify(user._id, verified);
      const mark = (u) => (String(u._id) === String(user._id) ? { ...u, verified } : u);
      setSearch((s) => ({ ...s, results: s.results.map((r) => ({ ...r, user: mark(r.user) })) }));
      setReports((r) => ({ ...r, list: r.list.map((item) => ({ ...item, user: mark(item.user) })) }));
    } catch (error) {
      setNotice(error.message);
    }
  };
  const adminOffline = async (user) => {
    try {
      await nearbyApi.adminOffline(user._id);
      setReports((r) => ({ ...r, list: r.list.map((item) => (String(item.user._id) === String(user._id) ? { ...item, live: false } : item)) }));
    } catch (error) {
      setNotice(error.message);
    }
  };

  const close = () => {
    setView("search");
    setNotice("");
    setInfo("");
    onClose();
  };

  /* While results are showing, the server tells us who goes live or offline for
     this activity around here, so the list stays current without searching again. */
  const watching = open && view === "search" && search.status === "done";
  useEffect(() => {
    if (!socket || !watching) return undefined;
    const query = { activity: search.activity, ...search.position, km: search.km };
    const watch = () => socket.emit("nearby:watch", query);
    const onAppeared = (item) =>
      setSearch((s) => ({
        ...s,
        results: [...s.results.filter((r) => String(r.user._id) !== String(item.user._id)), item].sort((a, b) => a.meters - b.meters),
      }));
    const onGone = ({ userId }) =>
      setSearch((s) => ({ ...s, results: s.results.filter((r) => String(r.user._id) !== String(userId)) }));
    watch();
    socket.on("connect", watch); // watching is forgotten when the connection drops
    socket.on("nearby:appeared", onAppeared);
    socket.on("nearby:gone", onGone);
    return () => {
      socket.emit("nearby:unwatch");
      socket.off("connect", watch);
      socket.off("nearby:appeared", onAppeared);
      socket.off("nearby:gone", onGone);
    };
  }, [socket, watching, search.activity, search.position, search.km]);

  // People whose time ran out drop off the list (the server forgets them silently).
  const [, setNow] = useState(0);
  useEffect(() => {
    if (!watching) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, [watching]);
  const shown = search.results.filter((r) => !r.expiresAt || new Date(r.expiresAt) > Date.now());

  const runSearch = async (activity, within = km) => {
    const what = (activity ?? query).trim();
    if (what.length < 2) return;
    setQuery(what);
    setView("search");
    setSearch({ status: "loading", results: [], error: "", activity: what });
    try {
      const position = await currentPosition();
      const results = await nearbyApi.search({ activity: what, ...position, km: within });
      setSearch({ status: "done", results, error: "", activity: what, position, km: within });
    } catch (error) {
      setSearch({ status: "error", results: [], error: error.message, activity: what });
    }
  };

  const changeKm = (next) => {
    setKm(next);
    localStorage.setItem("whatsup:nearbyKm", String(next));
    if (search.activity) runSearch(search.activity, next);
  };

  const goLive = async () => {
    const activity = query.trim();
    if (activity.length < 2) {
      setNotice("What are you available for? Type or pick something, like Cricket or Puncture.");
      return;
    }
    if (minutes !== null && later && !laterAt) {
      setNotice("Pick the day and time you'll play.");
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      const position = await currentPosition();
      const { live: next, lives: all } = await nearbyApi.goLive({
        activity,
        ...position,
        minutes,
        description: details.description,
        needPlayers: Number(details.needPlayers) || 0,
        phone: details.phone,
        closeAt: minutes === null && closeTime ? nextClockTime(closeTime) : undefined,
        startsAt: minutes !== null && later ? new Date(laterAt).toISOString() : undefined,
      });
      localStorage.setItem("whatsup:nearbyMinutes", minutes === null ? "off" : String(minutes));
      localStorage.setItem("whatsup:nearbyClose", closeTime);
      onLivesChange(all);
      // Show who's already live nearby for the same thing (shops don't need this).
      if (next.kind === "person") runSearch(titleCase(next.activity));
      else setView("search");
    } catch (error) {
      setNotice(`Couldn't go live. ${error.message}`);
    } finally {
      setBusy(false);
    }
  };

  const goOffline = async (activity) => {
    setBusy(true);
    try {
      const { lives: rest } = await nearbyApi.goOffline(activity);
      onLivesChange(rest);
    } catch (error) {
      setNotice(`Couldn't go offline. ${error.message}`);
    } finally {
      setBusy(false);
    }
  };

  const sendRequest = async (person) => {
    setNotice("");
    setSent((s) => ({ ...s, [person._id]: "sending" }));
    try {
      const { request } = await nearbyApi.request(person._id, search.activity, await currentPosition());
      setSent((s) => ({ ...s, [person._id]: "pending" }));
      // No answer in time: let them try again or pick someone else.
      window.setTimeout(
        () => setSent((s) => (s[person._id] === "pending" ? { ...s, [person._id]: "expired" } : s)),
        Math.max(0, new Date(request.expiresAt) - Date.now())
      );
    } catch (error) {
      setSent((s) => ({ ...s, [person._id]: undefined }));
      setNotice(`Couldn't send the request. ${error.message}`);
    }
  };

  const message = (person) => {
    if (chatIds[person._id]) openChat({ _id: chatIds[person._id] }); // group game they added me to
    else startDraftChat(person);
    close();
  };

  /** "Not there / was closed": it leaves my list; three reports in a day take it offline. */
  const report = async (person) => {
    setNotice("");
    try {
      const { removed } = await nearbyApi.report(person._id, search.activity);
      setSearch((s) => ({ ...s, results: s.results.filter((r) => String(r.user._id) !== String(person._id)) }));
      setInfo(removed ? `Thanks. ${person.username} has been taken offline.` : `Thanks for telling us about ${person.username}.`);
    } catch (error) {
      setNotice(`Couldn't report. ${error.message}`);
    }
  };

  return (
    <Modal open={open} onClose={close} title="Nearby" desc="Find who's available close by, or let others find you." icon="nearby" width="480px">
      {lives.length > 0 && (
        <div className="nearby-live">
          {lives.map((item) => (
            <div key={item.activity} className="nearby-live__row">
              <span className="nearby-live__dot" />
              <span className="nearby-live__text">
                You're live for <strong>{titleCase(item.activity)}</strong>, {whenLive(item)}
              </span>
              <button type="button" className="btn btn--secondary btn--sm" onClick={() => goOffline(item.activity)} disabled={busy}>
                Go offline
              </button>
            </div>
          ))}
        </div>
      )}

      {info && !notice && (
        <div className="nearby-notice nearby-notice--info" role="status">
          <Icon name="check" size={15} />
          <span>{info}</span>
        </div>
      )}

      {notice && (
        <div className="nearby-notice" role="alert">
          <Icon name="alert" size={15} />
          <span>{notice}</span>
        </div>
      )}

      <div className="modal__sticky">
        <form
          className="input-wrap"
          onSubmit={(event) => {
            event.preventDefault();
            if (view === "search") runSearch();
          }}
        >
          <span className="input-wrap__icon">
            <Icon name="search" size={16} />
          </span>
          <input
            className="input input--with-icon"
            data-autofocus
            value={query}
            maxLength={40}
            placeholder={view === "search" ? "What do you need? (cricket, puncture…)" : "What are you available for?"}
            onChange={(event) => {
              setQuery(event.target.value);
              // Clearing the box clears the results too.
              if (!event.target.value.trim() && view === "search") setSearch(IDLE);
            }}
            enterKeyHint={view === "search" ? "search" : "done"}
          />
        </form>
        <div className="nearby-chips">
          {activities.map((name) => (
            <button
              key={name}
              type="button"
              className={`chip nearby-chip ${query.toLowerCase() === name.toLowerCase() ? "nearby-chip--active" : ""}`}
              onClick={() => (view === "search" ? runSearch(name) : setQuery(name))}
            >
              {name}
            </button>
          ))}
        </div>
        {view === "search" && (
          <div className="nearby-distance">
            <span className="field__label">Within</span>
            <div className="seg">
              {DISTANCES.map((d) => (
                <button
                  key={d}
                  type="button"
                  className={`seg__btn ${km === d ? "seg__btn--active" : ""}`}
                  onClick={() => changeKm(d)}
                  aria-pressed={km === d}
                >
                  {d} km
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {view === "admin" ? (
        <div className="user-list user-list--scroll nearby-results" style={{ paddingBottom: 8 }}>
          <div className="nearby-admin-head">
            <span className="field__label">Reported in the last day</span>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setView("search")}>Back</button>
          </div>
          {reports.status === "loading" && <div className="empty-state"><span className="spinner" /></div>}
          {reports.status === "done" && reports.list.length === 0 && (
            <div className="empty-state"><span className="empty-state__text">No reports. All good.</span></div>
          )}
          {reports.list.map((item) => (
            <UserRow
              key={item.user._id}
              user={item.user}
              subtitle={`${item.reports} report${item.reports === 1 ? "" : "s"} · ${titleCase(item.activity || "")} · ${item.live ? "live now" : "offline"}${item.user.verified ? " · ✓ Verified" : ""}`}
              action={
                <span className="nearby-actions">
                  {item.live && (
                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => adminOffline(item.user)}>Take offline</button>
                  )}
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => setVerified(item.user, !item.user.verified)}>
                    {item.user.verified ? "Unverify" : "Verify"}
                  </button>
                </span>
              }
            />
          ))}
        </div>
      ) : view === "golive" ? (
        <div className="nearby-form">
          <span className="field__label">How long?</span>
          <div className="seg">
            {DURATIONS.map((d) => (
              <button
                key={d.label}
                type="button"
                className={`seg__btn ${minutes === d.minutes ? "seg__btn--active" : ""}`}
                onClick={() => setMinutes(d.minutes)}
              >
                {d.label}
              </button>
            ))}
          </div>
          {minutes === null ? (
            <label className="nearby-inline">
              <span className="field__label">Closes at (optional)</span>
              <input className="input nearby-time" type="time" value={closeTime} onChange={(e) => setCloseTime(e.target.value)} />
            </label>
          ) : (
            <div className="nearby-inline">
              <span className="field__label">When?</span>
              <div className="seg">
                <button type="button" className={`seg__btn ${!later ? "seg__btn--active" : ""}`} onClick={() => setLater(false)}>
                  Now
                </button>
                <button type="button" className={`seg__btn ${later ? "seg__btn--active" : ""}`} onClick={() => setLater(true)}>
                  Later
                </button>
              </div>
              {later && (
                <input
                  className="input nearby-time"
                  type="datetime-local"
                  value={laterAt}
                  min={new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16)}
                  onChange={(e) => setLaterAt(e.target.value)}
                />
              )}
            </div>
          )}
          <span className="field__hint">
            {minutes === null
              ? "Shops: you go offline at closing time, or when you leave the shop."
              : "You go offline when the time is up, or when you leave the area."}
          </span>

          <button type="button" className="nearby-more" onClick={() => setMore((m) => !m)} aria-expanded={more}>
            <Icon name={more ? "chevronDown" : "chevronRight"} size={14} /> More details (optional)
          </button>
          {more && (
            <div className="nearby-more__fields">
              <input
                className="input"
                maxLength={200}
                placeholder="Description (e.g. Bike & car, tubeless too)"
                value={details.description}
                onChange={(e) => setDetails({ ...details, description: e.target.value })}
              />
              <input
                className="input"
                inputMode="numeric"
                maxLength={2}
                placeholder="Players needed (e.g. 4)"
                value={details.needPlayers}
                onChange={(e) => setDetails({ ...details, needPlayers: e.target.value.replace(/\D/g, "") })}
              />
              <input
                className="input"
                inputMode="tel"
                maxLength={20}
                placeholder="Phone (optional, shown to people nearby)"
                value={details.phone}
                onChange={(e) => setDetails({ ...details, phone: e.target.value })}
              />
            </div>
          )}

          <div className="nearby-form__actions">
            <button type="button" className="btn btn--ghost" onClick={() => setView("search")} disabled={busy}>
              Back
            </button>
            <button type="button" className="btn btn--primary" onClick={goLive} disabled={busy}>
              {busy ? <span className="spinner" /> : liveFor(query) ? "Update" : "Go live"}
            </button>
          </div>
        </div>
      ) : (
        <div className="user-list user-list--scroll nearby-results" style={{ paddingBottom: 8 }}>
          {search.status === "loading" && (
            <div className="empty-state">
              <span className="spinner" />
              <span className="empty-state__text">Searching nearby…</span>
            </div>
          )}

          {search.status === "error" && (
            <div className="empty-state">
              <span className="empty-state__icon"><Icon name="alert" size={20} /></span>
              <span className="empty-state__title">Couldn't search</span>
              <span className="empty-state__text">{search.error}</span>
            </div>
          )}

          {search.status === "done" && shown.length === 0 && (
            <div className="empty-state">
              <span className="empty-state__icon"><Icon name="nearby" size={20} /></span>
              <span className="empty-state__title">Nobody nearby right now</span>
              {liveFor(search.activity) ? (
                <span className="empty-state__text">
                  You're live, so people nearby looking for {titleCase(search.activity)} can find you.
                </span>
              ) : (
                <>
                  <span className="empty-state__text">
                    No one within {km} km is live for {titleCase(search.activity)}. Go live, and people looking for it can find you.
                  </span>
                  <button type="button" className="btn btn--primary btn--sm" onClick={() => setView("golive")}>
                    Go live for {titleCase(search.activity)}
                  </button>
                </>
              )}
            </div>
          )}

          {search.status === "idle" && (
            <div className="empty-state">
              <span className="empty-state__icon"><Icon name="nearby" size={20} /></span>
              <span className="empty-state__title">What do you need?</span>
              <span className="empty-state__text">Pick or type something to see who's available within {km} km.</span>
              <button type="button" className="btn btn--secondary btn--sm" onClick={() => setView("golive")}>
                {lives.length ? "Go live for something else" : "Or go live yourself"}
              </button>
              {admin && (
                <button type="button" className="btn btn--ghost btn--sm" onClick={loadReports}>
                  Admin: reported listings
                </button>
              )}
            </div>
          )}

          {shown.map((item) => (
            <UserRow
              key={item.user._id}
              user={item.user}
              subtitle={[
                item.user.verified ? "✓ Verified" : "",
                `${formatDistance(item.meters)} away`,
                item.kind === "shop" ? (item.expiresAt ? `open ${liveUntil(item.expiresAt)}` : "open now") : whenLive(item),
                item.needPlayers ? `needs ${item.needPlayers} more` : "",
                item.description,
              ]
                .filter(Boolean)
                .join(" · ")}
              viewPhoto
              action={
                <span className="nearby-actions">
                  {admin && (
                    <button
                      type="button"
                      className={`icon-btn ${item.user.verified ? "icon-btn--active" : ""}`}
                      onClick={() => setVerified(item.user, !item.user.verified)}
                      aria-label={item.user.verified ? "Remove Verified badge" : "Mark as Verified"}
                      title={item.user.verified ? "Unverify" : "Verify"}
                    >
                      <Icon name="check" size={18} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => report(item.user)}
                    aria-label={`Report ${item.user.username}: not there`}
                    title="Not there? Report"
                  >
                    <Icon name="ban" size={16} />
                  </button>
                  {item.phone && (
                    <a className="icon-btn" href={`tel:${item.phone.replace(/[^\d+]/g, "")}`} aria-label={`Call ${item.user.username}`} title="Call">
                      <Icon name="phone" size={18} />
                    </a>
                  )}
                  {item.kind === "shop" || sent[item.user._id] === "accepted" ? (
                    <button type="button" className="icon-btn" onClick={() => message(item.user)} aria-label={`Message ${item.user.username}`} title="Message">
                      <Icon name="bubble" size={18} />
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={`btn btn--sm ${sent[item.user._id] ? "btn--secondary" : "btn--primary"}`}
                      onClick={() => sendRequest(item.user)}
                      disabled={sent[item.user._id] === "sending" || sent[item.user._id] === "pending"}
                    >
                      {REQUEST_LABEL[sent[item.user._id] || "none"]}
                    </button>
                  )}
                </span>
              }
            />
          ))}

          {search.status === "done" && shown.length > 0 && !liveFor(search.activity) && (
            <button type="button" className="btn btn--ghost btn--sm nearby-golive-link" onClick={() => setView("golive")}>
              Go live for {titleCase(search.activity)} too
            </button>
          )}
        </div>
      )}
    </Modal>
  );
}
