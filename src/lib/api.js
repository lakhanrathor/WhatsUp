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

async function request(path, { method = "GET", body, formData, signal } = {}) {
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
    response = await fetch(`/api${path}`, init);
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
    const message =
      (payload && (payload.message || payload.error)) ||
      `Request failed (${response.status})`;
    throw new ApiError(message, response.status, payload);
  }

  return payload;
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
  authSalt: (email) => api.post("/auth/salt", { email }),

  /**
   * `payload` carries either { authSecret } (password never leaves the browser)
   * or { password } for accounts that predate that scheme, optionally with an
   * `upgradeCredential` to migrate them.
   */
  login: (email, payload) => api.post("/auth/login", { email, ...payload }),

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
  deleteGroup: (chatId, adminId) => api.del(`/chat/group/${chatId}`, { adminId }),
  leaveGroup: (chatId, userId) => api.put("/chat/leave-group", { chatId, userId }),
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
