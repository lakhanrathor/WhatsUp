import api from "./api";

/** Nearby: who's available close by. The server never sends anyone's location, only distance. */
export const nearbyApi = {
  activities: () => api.get("/nearby/activities"),
  mine: () => api.get("/nearby/live"),
  goLive: (details) => api.post("/nearby/live", details),
  /** One activity, or everything when none is given. */
  goOffline: (activity) => api.del(activity ? `/nearby/live?activity=${encodeURIComponent(activity)}` : "/nearby/live"),
  search: ({ activity, lat, lng, km = 3 }) =>
    api.get(`/nearby/search?${new URLSearchParams({ activity, lat, lng, km })}`),
  request: (to, activity, { lat, lng }) => api.post("/nearby/requests", { to, activity, lat, lng }),
  incoming: () => api.get("/nearby/requests/incoming"),
  accept: (requestId) => api.post(`/nearby/requests/${requestId}/accept`),
  decline: (requestId) => api.post(`/nearby/requests/${requestId}/decline`),
  heartbeat: (position) => api.post("/nearby/heartbeat", position || {}),
  report: (userId, activity) => api.post("/nearby/report", { userId, activity }),
  adminMe: () => api.get("/nearby/admin/me"),
  adminReports: () => api.get("/nearby/admin/reports"),
  adminOffline: (userId) => api.post(`/nearby/admin/offline/${userId}`),
  adminVerify: (userId, verified) => api.post(`/nearby/admin/verify/${userId}`, { verified }),
};

/** Why Nearby took you offline, in words. */
export const OFFLINE_REASON = {
  left: "You left the area, so you're no longer live on Nearby.",
  time: "Your time on Nearby is up.",
  closed: "It's closing time, so your shop is no longer live on Nearby.",
  silent: "Your phone hadn't checked in for a long time, so you're no longer live on Nearby.",
  reported: "People nearby reported you weren't there, so you're no longer live on Nearby.",
  admin: "WhatsNew took your Nearby listing offline.",
};

/** The next time the clock shows "HH:MM" (today, or tomorrow if that's passed), as ISO. */
export function nextClockTime(hhmm) {
  const [h, m] = String(hhmm).split(":").map(Number);
  if (!Number.isInteger(h) || !Number.isInteger(m)) return null;
  const at = new Date();
  at.setHours(h, m, 0, 0);
  if (at <= new Date()) at.setDate(at.getDate() + 1);
  return at.toISOString();
}

/** "Sun 7:00 am" */
export const shortWhen = (date) =>
  new Date(date).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });

/** The phone's position. In the app, Android asks for permission the first time (v1.0.14+). */
export function currentPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("This device can't share its location."));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lng: coords.longitude }),
      (error) =>
        reject(
          new Error(
            error.code === error.PERMISSION_DENIED
              ? "Allow location for WhatsNew to see who's nearby. (On Android, update the app if it never asks.)"
              : "Couldn't find your location. Turn on location (GPS) and try again."
          )
        ),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
    );
  });
}

/** "600 m" / "1.2 km" */
export const formatDistance = (meters) =>
  meters < 1000 ? `${meters} m` : `${(meters / 1000).toFixed(meters < 10000 ? 1 : 0)} km`;

/** "planned Sun 7:00 am" for later games, else "until 7:40 pm" / "until turned off". */
export const whenLive = (item) =>
  item.startsAt && new Date(item.startsAt) > Date.now() ? `planned ${shortWhen(item.startsAt)}` : liveUntil(item.expiresAt);

/** "until 7:40 pm", or "until turned off". */
export const liveUntil = (expiresAt) =>
  expiresAt
    ? `until ${new Date(expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
    : "until turned off";

/** "cricket" → "Cricket" for display. */
export const titleCase = (text = "") => text.replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase());
