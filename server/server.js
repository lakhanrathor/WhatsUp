const dotenv = require("dotenv");
dotenv.config({ quiet: true });

const fs = require("fs");
const http = require("http");
const path = require("path");

const compression = require("compression");
const cors = require("cors");
const express = require("express");
const mongoose = require("mongoose");
const { Server } = require("socket.io");

const requireAuth = require("./middleware/auth");
const { sessionUserId } = requireAuth;
const Chat = require("./models/Chat");
const Thread = require("./models/Thread");
const { mailerStatus } = require("./lib/mailer");
const processScheduledMessages = require("./workers/scheduledMessageWorker");

const authRoutes = require("./routes/authRoutes");
const chatRoutes = require("./routes/chatRoutes");
const threadRoutes = require("./routes/threadRoutes");
const scheduledMessageRoutes = require("./routes/scheduledMessageRoutes");
const stickerRoutes = require("./routes/stickerRoutes");
const musicRoutes = require("./routes/musicRoutes");
const nearbyRoutes = require("./routes/nearbyRoutes");

const { userRoom } = require("./lib/realtime");
const { registerCallHandlers, declineFromNotification, ringingFromNotification } = require("./lib/calls");
const { registerLiveHandlers } = require("./lib/live");
const { registerMusicHandlers } = require("./lib/music");
const { registerNearbyHandlers, sweep: sweepNearby } = require("./lib/nearby");
const { markDelivered, markRead, markThreadDelivered, markThreadRead } = require("./lib/receipts");
const { hasBlocked, blockedEitherWay, hideBlockersProfiles } = require("./lib/blocks");
const { runMigrations } = require("./lib/migrations");
const { latestRelease, startUpdateWatcher } = require("./lib/appRelease");

const app = express();
const server = http.createServer(app);

const io = new Server(server, { cors: { origin: "*" } });
// Routes emit realtime events through this instance.
app.set("io", io);

// Render / Heroku / Fly terminate TLS in front of the app.
app.set("trust proxy", 1);

app.use(cors());
// Chat lists and message pages are JSON-heavy and compress 5-8x.
app.use(compression());
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

/* ------------------------------- health --------------------------------- */

const DB_STATES = ["disconnected", "connected", "connecting", "disconnecting"];

/** Registered before the database guard so it always answers. */
app.get("/api/health", (req, res) => {
  const state = mongoose.connection.readyState;
  res.status(state === 1 ? 200 : 503).json({
    ok: state === 1,
    db: DB_STATES[state] || "unknown",
  });
});

/** How long a request will wait for a connection that is still being made. */
const DB_WAIT_MS = 3000;

/** Resolves true as soon as Mongoose is connected, or false on timeout. */
function waitForDatabase(ms) {
  if (mongoose.connection.readyState === 1) return Promise.resolve(true);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      mongoose.connection.off("connected", onConnected);
      resolve(value);
    };
    const onConnected = () => finish(true);
    const timer = setTimeout(() => finish(false), ms);

    mongoose.connection.once("connected", onConnected);
    // Guard against connecting between the check above and the listener.
    if (mongoose.connection.readyState === 1) finish(true);
  });
}

/**
 * Nothing reaches a route without a live database.
 *
 * This used to wave `connecting` straight through on the theory that Mongoose's
 * buffer would cover the gap. It doesn't: on a cold start the buffer fills, times
 * out after five seconds and throws, so the visitor got a five-second hang
 * followed by a 500 reading "Operation `users.findOne()` buffering timed out".
 * Waiting for the connection turns the common case into a short pause, and the
 * uncommon one into a 503 the client is allowed to retry.
 */
app.use("/api", async (req, res, next) => {
  if (mongoose.connection.readyState === 1) return next();

  if (mongoose.connection.readyState === 2 && (await waitForDatabase(DB_WAIT_MS))) {
    return next();
  }

  res.set("Retry-After", "2");
  return res.status(503).json({
    message: "The server is still waking up. Please try again in a moment.",
    retryable: true,
  });
});

/* ----------------------------- API routes ------------------------------- */

app.use("/api", hideBlockersProfiles);
app.use("/api/auth", authRoutes);
app.use("/api/chat", chatRoutes);
app.use("/api/thread", threadRoutes);
app.use("/api/scheduled", scheduledMessageRoutes);
app.use("/api/stickers", stickerRoutes);
app.use("/api/music", musicRoutes);
app.use("/api/nearby", nearbyRoutes);

/**
 * Newest Android app release, for the in-app "Update available" prompt.
 * Read from GitHub releases (see lib/appRelease.js), so publishing a release is
 * all it takes. Set APP_UPDATE_PROMPT=off on the host to silence it everywhere.
 */
app.get("/api/app/latest", async (req, res) => {
  return res.json((await latestRelease()) || { version: null });
});

/**
 * Feature switches, flipped from the host's settings without a code change.
 * VIDEO_CALLS=off hides video calling in the app (the server refuses video
 * calls too — see lib/calls.js), e.g. to save the call relay's monthly data.
 */
app.get("/api/app/config", (req, res) => {
  res.set("Cache-Control", "no-store");
  return res.json({ videoCalls: process.env.VIDEO_CALLS !== "off" });
});

/** Decline from the phone's ringing notification, where the app may not be running. */
app.post("/api/calls/:callId/decline", requireAuth, (req, res) => {
  const declined = declineFromNotification(io, req.params.callId, req.userId);
  return res.status(declined ? 200 : 404).json({ ok: declined });
});

app.post("/api/calls/:callId/ringing", requireAuth, (req, res) => {
  const ringing = ringingFromNotification(io, req.params.callId, req.userId);
  return res.status(ringing ? 200 : 404).json({ ok: ringing });
});

/**
 * TURN relay settings for calls. Served to signed-in users rather than built into
 * the client, so the credential isn't in the public APK or website bundle and can
 * be rotated in the host's environment without shipping a new app.
 */
/* Host dashboards make it easy to paste a value with quotes or a trailing space;
   either would make every relay login fail, so they're stripped. */
const cleanEnv = (value) => String(value || "").trim().replace(/^["']+|["']+$/g, "").trim();

/* Metered (or any fixed TURN login): the same credential for everyone, no expiry. */
function staticTurn() {
  const urls = (process.env.TURN_URLS || "")
    .split(",")
    .map(cleanEnv)
    .filter(Boolean);
  const username = cleanEnv(process.env.TURN_USERNAME);
  const credential = cleanEnv(process.env.TURN_CREDENTIAL);
  return urls.length && username && credential ? [{ urls, username, credential }] : [];
}

const CLOUDFLARE_TTL_S = 24 * 60 * 60;

/* Cloudflare TURN: a fresh login per request that expires on its own, so a leaked
   one is useless after a day. Returns null when not set up or Cloudflare fails. */
async function cloudflareTurn() {
  const keyId = cleanEnv(process.env.CLOUDFLARE_TURN_KEY_ID);
  const token = cleanEnv(process.env.CLOUDFLARE_TURN_API_TOKEN);
  if (!keyId || !token) return null;
  try {
    const response = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ttl: CLOUDFLARE_TTL_S }),
        signal: AbortSignal.timeout(5000),
      }
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const servers = (Array.isArray(data?.iceServers) ? data.iceServers : [data?.iceServers])
      .filter((server) => server?.username && server?.credential)
      .map((server) => ({
        // Port 53 is often blocked and only slows browsers down (Cloudflare's own advice).
        urls: [].concat(server.urls).filter((url) => typeof url === "string" && !/:53(\?|$)/.test(url)),
        username: server.username,
        credential: server.credential,
      }))
      .filter((server) => server.urls.length);
    if (!servers.length) throw new Error("no TURN servers in the reply");
    return servers;
  } catch (error) {
    console.warn(`Cloudflare TURN failed, falling back: ${error.message}`);
    return null;
  }
}

app.get("/api/calls/ice-servers", requireAuth, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const cloudflare = await cloudflareTurn();
  if (cloudflare) {
    // Tell the app when to ask again: an hour before the login expires.
    return res.json({ iceServers: cloudflare, refreshAt: Date.now() + (CLOUDFLARE_TTL_S - 60 * 60) * 1000 });
  }
  return res.json({ iceServers: staticTurn() });
});

/* --------------------- Built React app (production) --------------------- */

/* Set REDIRECT_SITE_TO on a retired deployment (e.g. https://whatsup-sg.onrender.com)
   to send website visitors to the current one. The API keeps working here for
   app installs that still point at this server. */
const redirectSiteTo = (process.env.REDIRECT_SITE_TO || "").replace(/\/+$/, "");
if (redirectSiteTo) {
  app.get(/^(?!\/api\/|\/socket\.io\/).*/, (req, res) => {
    res.redirect(301, redirectSiteTo + req.originalUrl);
  });
}

const distPath = path.join(__dirname, "../dist");
const hasBuild = fs.existsSync(path.join(distPath, "index.html"));

if (hasBuild) {
  /* Vite emits content-hashed filenames, so the asset bundle can be cached
     indefinitely. index.html must not be, or clients would pin an old build. */
  app.use(
    "/assets",
    express.static(path.join(distPath, "assets"), {
      immutable: true,
      maxAge: "1y",
    })
  );

  app.use(express.static(distPath, { index: false, maxAge: "1h" }));

  // SPA fallback: every non-API GET renders index.html so client routes work.
  app.use((req, res, next) => {
    if (req.method !== "GET") return next();
    if (req.path.startsWith("/api") || req.path.startsWith("/socket.io")) return next();
    res.set("Cache-Control", "no-cache");
    return res.sendFile(path.join(distPath, "index.html"));
  });
} else {
  app.get("/", (req, res) => {
    res
      .status(200)
      .type("text/plain")
      .send(
        "WhatsNew API is running.\n\n" +
          "The React client isn't built yet. Run `npm run dev` for development " +
          "(client on http://localhost:5173) or `npm run serve` to build and serve it here."
      );
  });
}

/* ------------------------------- Database ------------------------------- */

/**
 * Hosting dashboards get named differently from project to project, and a key
 * that doesn't match leaves `MONGO_URI` undefined with no clue why. Accept the
 * common spellings and report which one was used.
 */
const MONGO_KEYS = ["MONGO_URI", "MONGO_URL", "MONGODB_URI", "MONGODB_URL", "DATABASE_URL"];

function resolveMongoUri() {
  for (const key of MONGO_KEYS) {
    const value = process.env[key];
    if (value && String(value).trim()) return { key, uri: String(value).trim() };
  }
  return { key: null, uri: "" };
}

/** Safe to log: keeps the shape, hides the password. */
function maskUri(uri) {
  return String(uri).replace(/(\/\/[^:/@]*:)[^@]*(@)/, "$1***$2");
}

/**
 * Check the connection string before handing it to the driver. A malformed URI
 * surfaces as an opaque DNS error ("querySrv ENOTFOUND _mongodb._tcp.5"), so
 * name the actual problem instead.
 */
function describeMongoUri(uri) {
  if (!uri) {
    return "MONGO_URI is not set. Add it to your host's environment variables.";
  }
  if (!/^mongodb(\+srv)?:\/\//.test(uri)) {
    return "MONGO_URI must start with mongodb:// or mongodb+srv://.";
  }
  if (/<[^>]*>/.test(uri)) {
    return "MONGO_URI still contains a <placeholder> — substitute the real value.";
  }
  if (/\s/.test(uri)) {
    return "MONGO_URI contains a space or line break — it was probably pasted with extra characters.";
  }

  const afterScheme = uri.slice(uri.indexOf("://") + 3);
  const credentialsEnd = afterScheme.lastIndexOf("@");
  const hostPart = credentialsEnd >= 0 ? afterScheme.slice(credentialsEnd + 1) : afterScheme;
  const host = hostPart.split(/[/?]/)[0];

  if (!host) return "MONGO_URI has no host.";

  if (uri.startsWith("mongodb+srv://")) {
    if (!host.includes(".")) {
      return (
        `MONGO_URI's host is "${host}", which isn't a real hostname. A +srv host looks ` +
        "like cluster0.xxxxx.mongodb.net. If your username or password contains " +
        "@ : / ? # or %, percent-encode it (@ becomes %40) — an unescaped one splits " +
        "the URI in the wrong place."
      );
    }
    if (/:\d+$/.test(host)) {
      return "A mongodb+srv:// URI must not include a port number.";
    }
  }

  return null;
}

const MONGO_OPTIONS = {
  // Fail in a few seconds rather than hanging on an unreachable cluster.
  serverSelectionTimeoutMS: 8000,
  // Cap how long a query waits for a connection before erroring.
  bufferTimeoutMS: 5000,
};

let dbAttempt = 0;

async function connectToMongo() {
  const { key, uri } = resolveMongoUri();

  if (!uri) {
    const present = MONGO_KEYS.filter((k) => k in process.env);
    console.error(
      `\n  CONFIG ERROR: no connection string found. Set one of: ${MONGO_KEYS.join(", ")}.`
    );
    console.error(
      present.length
        ? `  (${present.join(", ")} exist but are empty.)\n`
        : "  (None of those variables are defined in this environment.)\n"
    );
    return; // nothing to retry against
  }

  // Shows at a glance whether the server got the value you think it did.
  console.log(`Using ${key}=${maskUri(uri)}`);

  const problem = describeMongoUri(uri);
  if (problem) console.error(`\n  CONFIG ERROR: ${problem}\n`);

  try {
    await mongoose.connect(uri, MONGO_OPTIONS);
    dbAttempt = 0;
    console.log("MongoDB connected");
    runMigrations(); // e.g. make older duplicate usernames unique, then build the index
    startUpdateWatcher(); // pushes "Update available" once per new GitHub release
  } catch (error) {
    dbAttempt += 1;
    const delay = Math.min(30000, 2000 * dbAttempt);
    console.error(`MongoDB connection failed (attempt ${dbAttempt}): ${error.message}`);

    if (/ENOTFOUND|EAI_AGAIN|querySrv/.test(error.message)) {
      console.error(
        "  → DNS could not resolve the cluster. Check MONGO_URI's hostname, and that " +
          "any special characters in the password are percent-encoded."
      );
    } else if (/authentication failed|bad auth/i.test(error.message)) {
      console.error("  → The cluster was reached but rejected the credentials.");
    } else if (/timed out|ETIMEDOUT/i.test(error.message)) {
      console.error(
        "  → The cluster was found but wouldn't accept the connection. On MongoDB " +
          "Atlas, allow your host's IPs under Network Access (0.0.0.0/0 for a " +
          "platform with rotating IPs)."
      );
    }

    console.error(`  Retrying in ${delay / 1000}s…`);
    setTimeout(connectToMongo, delay);
  }
}

/* Recover automatically once the configuration or the cluster is fixed. */
mongoose.connection.on("disconnected", () => console.warn("MongoDB disconnected"));
mongoose.connection.on("reconnected", () => console.log("MongoDB reconnected"));

connectToMongo();

/* ------------------------------- Realtime ------------------------------- */

/** userId -> number of open sockets (a user can have several tabs/devices). */
const onlineUsers = new Map();
/** userId -> open sockets not idle (the app was in use within the last minute). What others see as "Online". */
const shownOnline = new Map();
app.set("shownOnline", shownOnline); // the block route updates online status right away

function markOnline(userId, map = onlineUsers) {
  const count = map.get(userId) || 0;
  map.set(userId, count + 1);
  return count === 0; // true => transitioned offline -> online
}

function markOffline(userId, map = onlineUsers) {
  const count = map.get(userId) || 0;
  if (count <= 1) {
    map.delete(userId);
    return true; // fully offline now
  }
  map.set(userId, count - 1);
  return false;
}

/**
 * Sockets prove who they are with the same token the REST API uses.
 *
 * `register` used to take the caller's word for it, which meant any client could
 * join another user's room by emitting their id — seeing their delivery and read
 * receipts, and forging typing notices as them. End-to-end encryption limited the
 * damage for message *content*, but call signalling is plaintext by nature: an
 * impostor could ring people as somebody else. The identity now comes from a
 * verified token and the client cannot influence it.
 */
io.use((socket, next) => {
  const token =
    socket.handshake.auth?.token ||
    socket.handshake.headers?.authorization?.replace(/^Bearer\s+/i, "");

  if (!token) return next(new Error("unauthorised"));

  // Same rules as requireAuth: a login session issued after the last password reset.
  sessionUserId(token)
    .then((userId) => {
      if (!userId) return next(new Error("unauthorised"));
      socket.data.userId = userId;
      return next();
    })
    .catch(() => next(new Error("unauthorised")));
});

io.on("connection", (socket) => {
  /* Taken from the verified token, never from a client message. */
  const currentUserId = socket.data.userId;

  socket.join(userRoom(currentUserId));
  /* Online status skips people I blocked and people who blocked me, both ways. */
  const hiddenFrom = () => blockedEitherWay(currentUserId).catch(() => []);
  const sendPresenceList = async () => {
    const hide = new Set(await hiddenFrom());
    socket.emit("presence:list", Array.from(shownOnline.keys()).filter((id) => !hide.has(String(id))));
  };
  const announce = (event) =>
    hiddenFrom().then((hide) => socket.broadcast.except(hide.map(userRoom)).emit(event, currentUserId));
  markOnline(currentUserId);
  if (markOnline(currentUserId, shownOnline)) announce("presence:online");
  sendPresenceList();

  /* The app wasn't used for a minute (or is back): still connected, so calls and
     messages arrive, but others see Offline. */
  socket.on("presence:away", (away) => {
    away = Boolean(away);
    if (away === Boolean(socket.data.away)) return;
    socket.data.away = away;
    if (away ? markOffline(currentUserId, shownOnline) : markOnline(currentUserId, shownOnline)) {
      announce(away ? "presence:offline" : "presence:online");
    }
  });

  /* Kept so older clients don't error; the id they send is ignored. */
  socket.on("register", sendPresenceList);

  /* Chat rooms and chat events are for members only. Membership is checked once
     per chat per connection and remembered. */
  const memberChats = new Set();
  const inChat = async (chatId) => {
    if (!chatId) return false;
    const key = String(chatId);
    if (memberChats.has(key)) return true;
    try {
      if (await Chat.exists({ _id: key, members: currentUserId })) {
        memberChats.add(key);
        return true;
      }
    } catch {
      /* malformed id */
    }
    return false;
  };

  socket.on("join-chat", async (chatId) => {
    if (await inChat(chatId)) socket.join(String(chatId));
  });

  /* Private threads are for their participants only; checked once per thread per connection. */
  const memberThreads = new Set();
  const inThread = async (threadId) => {
    if (!threadId) return false;
    const key = String(threadId);
    if (memberThreads.has(key)) return true;
    try {
      if (await Thread.exists({ _id: key, participants: currentUserId })) {
        memberThreads.add(key);
        return true;
      }
    } catch {
      /* malformed id */
    }
    return false;
  };

  socket.on("join-thread", async (threadId) => {
    if (await inThread(threadId)) socket.join(`thread:${String(threadId)}`);
  });

  socket.on("thread-delivered", async (data = {}) => {
    if (!data.messageId || !(await inThread(data.threadId))) return;
    try {
      await markThreadDelivered(io, { threadId: data.threadId, messageId: data.messageId, userId: currentUserId });
    } catch (error) {
      console.error("thread-delivered failed:", error.message);
    }
  });

  socket.on("thread-read", async (data = {}) => {
    if (!(await inThread(data.threadId))) return;
    try {
      await markThreadRead(io, { threadId: data.threadId, userId: currentUserId });
    } catch (error) {
      console.error("thread-read failed:", error.message);
    }
  });

  /**
   * Legacy client event kept for compatibility. Delivery to the right audience
   * is handled server-side in the send-message route, so this is a no-op beyond
   * keeping older clients working.
   */
  socket.on("send-message", () => {});

  socket.on("typing", async (data = {}) => {
    if (!(await inChat(data.chatId))) return;
    // Someone who blocked me doesn't see me typing.
    const chat = await Chat.findById(data.chatId).select("type members").lean().catch(() => null);
    const other = chat?.type === "private" && chat.members.map(String).find((m) => m !== String(currentUserId));
    if (other && (await hasBlocked(other, currentUserId))) return;
    socket.to(String(data.chatId)).emit("user-typing", {
      chatId: String(data.chatId),
      username: data.username,
    });
  });

  socket.on("stop-typing", async (data = {}) => {
    // Older clients sent a bare chatId string.
    const chatId = typeof data === "string" ? data : data.chatId;
    if (!(await inChat(chatId))) return;
    socket.to(String(chatId)).emit("user-stop-typing", {
      chatId: String(chatId),
      username: typeof data === "object" ? data.username : undefined,
    });
  });

  socket.on("message-delivered", async (data = {}) => {
    if (!data.messageId || !(await inChat(data.chatId))) return;
    try {
      // Only someone else's message, in a chat this socket was admitted to.
      await markDelivered(io, { chatId: data.chatId, messageId: data.messageId, userId: currentUserId });
    } catch (error) {
      console.error("message-delivered failed:", error.message);
    }
  });

  socket.on("message-read", async (data = {}) => {
    if (!(await inChat(data.chatId))) return;
    try {
      // The reader is whoever this socket is, not whoever the payload claims.
      await markRead(io, { chatId: data.chatId, userId: currentUserId });
    } catch (error) {
      console.error("message-read failed:", error.message);
    }
  });

  socket.on("disconnect", () => {
    markOffline(currentUserId);
    if (!socket.data.away && markOffline(currentUserId, shownOnline)) announce("presence:offline");
  });

  /* Registered last so its own disconnect handler sees the updated presence map. */
  registerCallHandlers(io, socket, onlineUsers);
  registerLiveHandlers(io, socket, onlineUsers);
  registerMusicHandlers(io, socket, onlineUsers);
  registerNearbyHandlers(io, socket);
});

/* --------------------- Scheduled message dispatcher --------------------- */

const SCHEDULE_TICK_MS = 5000;
setInterval(() => processScheduledMessages(io), SCHEDULE_TICK_MS);

/* Nearby: time's up, closing time and silent phones go offline, with everyone's lists updated. */
setInterval(() => {
  if (mongoose.connection.readyState === 1) sweepNearby(io).catch((error) => console.warn(`Nearby sweep failed: ${error.message}`));
}, 60 * 1000);

/* -------------------------------- Listen -------------------------------- */

const PORT = process.env.PORT || 5000;

server.listen(PORT, () => {
  console.log(`WhatsNew server running on port ${PORT}`);
  if (!hasBuild) {
    console.log("No client build found — run `npm run dev` or `npm run serve`.");
  }

  /* Sign-up needs email, so say so at boot rather than letting the first user
     discover it. */
  const mail = mailerStatus();
  console.log(
    mail.ready
      ? `Email verification ready (via ${mail.transport})`
      : `WARNING: ${mail.problem}`
  );
});
