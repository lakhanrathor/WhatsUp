/**
 * Thin fetch wrapper around the Express API.
 * In dev, Vite proxies /api and /socket.io to the Node server (see vite.config.mjs),
 * so relative URLs work in both dev and production.
 */

export class ApiError extends Error {
  constructor(message, status, payload) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.payload = payload;
  }
}

/**
 * Statuses worth trying again. All of them mean "not right now" rather than
 * "no": the request either never reached the app or arrived while it wasn't
 * ready, so it had no effect to duplicate.
 *
 * 500 is included only for requests explicitly marked `idempotent`. A hosted app
 * waking from idle answers the first request or two with a 500 or a proxy error
 * page — which is what made signing in need several attempts — but blindly
 * retrying any 500 could send a message twice.
 */
const RETRY_STATUSES = new Set([0, 502, 503, 504]);
/* Four tries over roughly three seconds. Long enough to cover a host waking from
   idle; short enough that the user isn't left watching a spinner if it's really
   down — at which point they get a sentence explaining it's worth retrying. */
const RETRY_ATTEMPTS = 4;
const RETRY_BASE_MS = 500;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function attempt(path, { method, body, formData, signal }) {
  const init = { method, signal, headers: {} };

  const token = localStorage.getItem("whatsup:token");
  if (token) init.headers.Authorization = `Bearer ${token}`;

  if (formData) {
    init.body = formData;
  } else if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }

  let response;
  try {
    // VITE_API_URL is set only for the Android build; the website stays same-origin.
    response = await fetch(`${import.meta.env.VITE_API_URL || ""}/api${path}`, init);
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new ApiError("Can't reach the server. Check your connection.", 0);
  }

  const text = await response.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }

  if (!response.ok) {
    /* A hosted app that is restarting answers with its platform's HTML error
       page, so there's no JSON message to show. "Request failed (500)" told the
       user nothing and read like a bug in the app; say what it actually means. */
    const stated =
      payload && typeof payload === "object" ? payload.message || payload.error : null;
    const message =
      stated ||
      (response.status >= 500
        ? "The server isn't responding properly right now. Please try again in a moment."
        : `Request failed (${response.status})`);

    throw new ApiError(message, response.status, payload);
  }

  return payload;
}

/**
 * `idempotent: true` marks a request that can safely be repeated — a lookup, or
 * something with no effect unless it succeeds. Those get retried through a
 * server that is still starting up instead of surfacing a bare error the user has
 * to clear by clicking again themselves.
 */
async function request(path, options = {}) {
  const { idempotent = false, retries = idempotent ? RETRY_ATTEMPTS : 1 } = options;
  const method = options.method || "GET";
  const safe = idempotent || method === "GET";

  let lastError;
  for (let tryNumber = 1; tryNumber <= Math.max(1, retries); tryNumber += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      return await attempt(path, { ...options, method });
    } catch (error) {
      lastError = error;
      if (error.name === "AbortError") throw error;

      const retryable =
        safe &&
        (RETRY_STATUSES.has(error.status) ||
          (idempotent && error.status === 500) ||
          error.payload?.retryable === true);

      if (!retryable || tryNumber === retries) throw error;

      // Linear backoff, honouring Retry-After when the server sent one.
      const hinted = Number(error.payload?.retryAfter) * 1000;
      // eslint-disable-next-line no-await-in-loop
      await sleep(Number.isFinite(hinted) && hinted > 0 ? Math.min(hinted, 3000) : RETRY_BASE_MS * tryNumber);
    }
  }

  throw lastError;
}

const api = {
  get: (path, opts) => request(path, { ...opts, method: "GET" }),
  post: (path, body, opts) => request(path, { ...opts, method: "POST", body }),
  put: (path, body, opts) => request(path, { ...opts, method: "PUT", body }),
  del: (path, body, opts) => request(path, { ...opts, method: "DELETE", body }),
  upload: (path, formData, opts) => request(path, { ...opts, method: "POST", formData }),
};

/* ==========================  Auth  ====================================== */

export const authApi = {
  /** Pre-auth: the salt the browser needs to derive its login credential. */
  authSalt: (email) => api.post("/auth/salt", { email }, { idempotent: true }),

  /**
   * `payload` carries either { authSecret } (password never leaves the browser)
   * or { password } for accounts that predate that scheme, optionally with an
   * `upgradeCredential` to migrate them.
   */
  /* Retryable: a rejected sign-in changes nothing, so repeating it is safe. */
  login: (email, payload) =>
    api.post("/auth/login", { email, ...payload }, { idempotent: true }),

  signup: (payload) => api.post("/auth/signup", payload),

  /* --- email ownership, proved before the account is created --- */
  /** Emails a 6-digit code. Resolves with { expiresIn, resendIn } in seconds. */
  requestEmailCode: (email, username) =>
    api.post("/auth/request-code", { email, username }),
  /** Trades a correct code for the short-lived token /signup demands. */
  verifyEmailCode: (email, code) => api.post("/auth/verify-code", { email, code }),
  searchUsers: (query, opts) =>
    api.get(`/auth/search/${encodeURIComponent(query)}`, opts),

  /* --- end-to-end encryption keys --- */
  uploadKeys: (keyBundle) => api.put("/auth/keys", { keyBundle }),
  myKeys: () => api.get("/auth/keys/me"),
  publicKeyOf: (userId) => api.get(`/auth/keys/${userId}`),

  /* --- push notifications (Android app) --- */
  /** ringing: this install rings natively for calls (Android app v1.0.4+). */
  registerPush: (token, ringing, nativeMessages) =>
    api.post(
      "/auth/push-token",
      { token, ringing: Boolean(ringing), nativeMessages: Boolean(nativeMessages) },
      { idempotent: true }
    ),
  unregisterPush: (token) => api.del("/auth/push-token", { token }),

  /* --- forgot password: code -> verify -> new password --- */
  /** Same reply whether or not the address has an account (no account guessing). */
  requestResetCode: (email) => api.post("/auth/request-code", { email, purpose: "reset" }),
  verifyResetCode: (email, code) => api.post("/auth/verify-code", { email, code, purpose: "reset" }),
  resetPassword: (payload) => api.post("/auth/reset-password", payload),

  /* --- sign in with Google --- */
  googleConfig: () => api.get("/auth/google/config"),
  /** { idToken } signs in (or replies { newAccount }); add { username, keyBundle } to create the account. */
  google: (payload) => api.post("/auth/google", payload),

  /** { username?, about? } -> { username, about, email, profilePic }. 409 when the username is taken. */
  updateProfile: (changes) => api.put("/auth/profile", changes),
  removeProfilePic: () => api.del("/auth/profile-pic"),
  /** Permanent. `credential` is what sign-in sends: { authSecret } or { password }. */
  deleteAccount: (credential) => api.del("/auth/account", credential),

  uploadProfilePic: (userId, file) => {
    const form = new FormData();
    form.append("profilePic", file);
    form.append("userId", userId);
    return api.upload("/auth/upload-profile", form);
  },
};

/* =====================  Personal sticker collection  ==================== */

export const stickerApi = {
  mine: (opts) => api.get("/stickers", opts),
  add: (payload) => api.post("/stickers", payload),
  remove: (id) => api.del(`/stickers/${id}`),
};

/* ==========================  Chats  ===================================== */

export const chatApi = {
  listForUser: (userId, opts) => api.get(`/chat/user/${userId}`, opts),
  /**
   * Newest page first. Pass `before` (the `cursor` from a previous response) to
   * walk back through history. Returns { messages, hasMore, cursor }.
   */
  messages: (chatId, userId, { before, limit, ...opts } = {}) => {
    const params = new URLSearchParams({ userId: String(userId) });
    if (before) params.set("before", new Date(before).toISOString());
    if (limit) params.set("limit", String(limit));
    return api.get(`/chat/messages/${chatId}?${params.toString()}`, opts);
  },
  sendMessage: (payload) => api.post("/chat/send-message", payload),
  /** { messageId, ...sealed emoji } to react, { messageId, remove: true } to take it back. */
  react: (payload) => api.post("/chat/react", payload),
  /**
   * Store an attachment's bytes and get back its URL.
   *
   * `encrypted` tells the server the bytes are already-sealed ciphertext, which
   * must be stored verbatim rather than run through Cloudinary's media pipeline.
   */
  uploadAttachment: ({ blob, fileName, mimeType, encrypted }) => {
    const form = new FormData();
    form.append("file", blob, fileName);
    form.append("mimeType", mimeType || "application/octet-stream");
    form.append("encrypted", encrypted ? "true" : "false");
    return api.upload("/chat/upload-attachment", form);
  },
  markRead: (chatId, userId) => api.put(`/chat/read/${chatId}/${userId}`),
  createPrivate: (user1, user2) => api.post("/chat/private-chat", { user1, user2 }),
  createGroup: (name, members, admin) =>
    api.post("/chat/group-chat", { name, members, admin }),
  /** scope: "me" hides them for this user only, "everyone" removes them for all. */
  deleteMessages: (messageIds, userId, scope = "me") =>
    api.del("/chat/messages", { messageIds, userId, scope }),
  hideChats: (chatIds, userId) => api.put("/chat/hide-chats", { chatIds, userId }),
  renameGroup: (chatId, name, adminId) =>
    api.put("/chat/rename-group", { chatId, name, adminId }),
  addMember: (chatId, memberId, adminId) =>
    api.put("/chat/add-member", { chatId, memberId, adminId }),
  removeMember: (chatId, memberId, adminId) =>
    api.put("/chat/remove-member", { chatId, memberId, adminId }),
  updatePermission: (chatId, adminId, mode, members) =>
    api.put("/chat/update-message-permission", { chatId, adminId, mode, members }),
  /** Set the group photo (a cropped image file); any member, or only the admin if limited. */
  uploadGroupPhoto: (chatId, file) => {
    const form = new FormData();
    form.append("photo", file);
    return api.upload(`/chat/group-photo?chatId=${encodeURIComponent(chatId)}`, form);
  },
  removeGroupPhoto: (chatId) => api.del(`/chat/group-photo/${chatId}`),
  /** Admin only. mode: "everyone" | "admins" — who may change the group photo. */
  setGroupPhotoPermission: (chatId, mode) => api.put("/chat/group-photo-permission", { chatId, mode }),
  deleteGroup: (chatId, adminId) => api.del(`/chat/group/${chatId}`, { adminId }),
  /** The last admin must name `newAdminId` (a member staying in the group). */
  leaveGroup: (chatId, userId, newAdminId) => api.put("/chat/leave-group", { chatId, userId, newAdminId }),
  /** Admins only: make a member admin (true) or dismiss an admin (false). */
  setGroupAdmin: (chatId, memberId, makeAdmin) => api.put("/chat/group-admin", { chatId, memberId, makeAdmin }),
};

/* ==========================  Threads  =================================== */

export const threadApi = {
  byMessage: (messageId) => api.get(`/thread/message/${messageId}`),
  create: (payload) => api.post("/thread/create", payload),
  /** userId so the server can hand back only this member's envelope. */
  messages: (threadId, userId, opts) =>
    api.get(`/thread/messages/${threadId}?userId=${userId}`, opts),
  /** `body` is either { text } or a sealed payload. */
  send: (threadId, senderId, body) =>
    api.post("/thread/send-message", { threadId, senderId, ...body }),
  /** Same payload as chatApi.react, for a private reply. */
  react: (payload) => api.post("/thread/react", payload),
  /** scope: "me" hides them for you only, "everyone" removes your own replies for all. */
  deleteMessages: (messageIds, scope = "me") => api.del("/thread/messages", { messageIds, scope }),
  /** [{ parentMessageId, threadId, unread }] for one chat's private replies you haven't read. */
  unread: (chatId) => api.get(`/thread/unread/${chatId}`),
};

/* ==========================  Scheduled  ================================= */

export const scheduleApi = {
  forChat: (chatId, userId, opts) =>
    api.get(`/scheduled/chat/${chatId}/${userId}`, opts),
  forUser: (userId, opts) => api.get(`/scheduled/${userId}`, opts),
  create: (payload) => api.post("/scheduled/schedule", payload),
  update: (id, payload) => api.put(`/scheduled/${id}`, payload),
  remove: (id) => api.del(`/scheduled/${id}`),
};

export default api;
