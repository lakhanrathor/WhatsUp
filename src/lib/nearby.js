import api from "./api";

/** Nearby: who's available close by. The server never sends anyone's location, only distance. */
export const nearbyApi = {
  activities: () => api.get("/nearby/activities"),
  mine: () => api.get("/nearby/live"),
  goLive: (details) => api.post("/nearby/live", details),
  goOffline: () => api.del("/nearby/live"),
  search: ({ activity, lat, lng, km = 3 }) =>
    api.get(`/nearby/search?${new URLSearchParams({ activity, lat, lng, km })}`),
  request: (to, { lat, lng }) => api.post("/nearby/requests", { to, lat, lng }),
  incoming: () => api.get("/nearby/requests/incoming"),
  accept: (requestId) => api.post(`/nearby/requests/${requestId}/accept`),
  decline: (requestId) => api.post(`/nearby/requests/${requestId}/decline`),
};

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

/** "until 7:40 pm", or "until turned off". */
export const liveUntil = (expiresAt) =>
  expiresAt
    ? `until ${new Date(expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
    : "until turned off";

/** "cricket" → "Cricket" for display. */
export const titleCase = (text = "") => text.replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase());
