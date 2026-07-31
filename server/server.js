const dotenv = require("dotenv");
dotenv.config();

const fs = require("fs");
const http = require("http");
const path = require("path");

const compression = require("compression");
const cors = require("cors");
const express = require("express");
const mongoose = require("mongoose");
const { Server } = require("socket.io");

const Message = require("./models/Message");
const processScheduledMessages = require("./workers/scheduledMessageWorker");

const authRoutes = require("./routes/authRoutes");
const chatRoutes = require("./routes/chatRoutes");
const threadRoutes = require("./routes/threadRoutes");
const scheduledMessageRoutes = require("./routes/scheduledMessageRoutes");

const { userRoom } = require("./lib/realtime");

const app = express();
const server = http.createServer(app);

const io = new Server(server, { cors: { origin: "*" } });
// Routes emit realtime events through this instance.
app.set("io", io);

app.use(cors());
// Chat lists and message pages are JSON-heavy and compress 5-8x.
app.use(compression());
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

/* ----------------------------- API routes ------------------------------- */

app.use("/api/auth", authRoutes);
app.use("/api/chat", chatRoutes);
app.use("/api/thread", threadRoutes);
app.use("/api/scheduled", scheduledMessageRoutes);

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    db: mongoose.connection.readyState === 1 ? "connected" : "disconnected",
  });
});

/* --------------------- Built React app (production) --------------------- */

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
        "WhatsUp API is running.\n\n" +
          "The React client isn't built yet. Run `npm run dev` for development " +
          "(client on http://localhost:5173) or `npm run serve` to build and serve it here."
      );
  });
}

/* ------------------------------- Database ------------------------------- */

mongoose
  .connect(process.env.MONGO_URI)
  .then(() => console.log("MongoDB connected"))
  .catch((error) => console.error("MongoDB connection failed:", error.message));

/* ------------------------------- Realtime ------------------------------- */

/** userId -> number of open sockets (a user can have several tabs/devices). */
const onlineUsers = new Map();

function markOnline(userId) {
  const count = onlineUsers.get(userId) || 0;
  onlineUsers.set(userId, count + 1);
  return count === 0; // true => transitioned offline -> online
}

function markOffline(userId) {
  const count = onlineUsers.get(userId) || 0;
  if (count <= 1) {
    onlineUsers.delete(userId);
    return true; // fully offline now
  }
  onlineUsers.set(userId, count - 1);
  return false;
}

io.on("connection", (socket) => {
  let currentUserId = null;

  socket.on("register", (userId) => {
    if (!userId) return;

    currentUserId = String(userId);
    socket.join(userRoom(currentUserId));

    if (markOnline(currentUserId)) {
      socket.broadcast.emit("presence:online", currentUserId);
    }

    socket.emit("presence:list", Array.from(onlineUsers.keys()));
  });

  socket.on("join-chat", (chatId) => {
    if (chatId) socket.join(String(chatId));
  });

  socket.on("join-thread", (threadId) => {
    if (threadId) socket.join(`thread:${String(threadId)}`);
  });

  /**
   * Legacy client event kept for compatibility. Delivery to the right audience
   * is handled server-side in the send-message route, so this is a no-op beyond
   * keeping older clients working.
   */
  socket.on("send-message", () => {});

  socket.on("typing", (data = {}) => {
    if (!data.chatId) return;
    socket.to(String(data.chatId)).emit("user-typing", {
      chatId: String(data.chatId),
      username: data.username,
    });
  });

  socket.on("stop-typing", (data = {}) => {
    // Older clients sent a bare chatId string.
    const chatId = typeof data === "string" ? data : data.chatId;
    if (!chatId) return;
    socket.to(String(chatId)).emit("user-stop-typing", {
      chatId: String(chatId),
      username: typeof data === "object" ? data.username : undefined,
    });
  });

  socket.on("message-delivered", async (data = {}) => {
    if (!data.messageId) return;
    try {
      await Message.updateOne(
        { _id: data.messageId, status: "sent" },
        { $set: { status: "delivered" } }
      );
      if (data.chatId) {
        io.to(String(data.chatId)).emit("message-delivered", {
          chatId: String(data.chatId),
          messageId: String(data.messageId),
        });
      }
    } catch (error) {
      console.error("message-delivered failed:", error.message);
    }
  });

  socket.on("message-read", async (data = {}) => {
    if (!data.chatId || !data.userId) return;
    try {
      await Message.updateMany(
        {
          chatId: data.chatId,
          senderId: { $ne: data.userId },
          status: { $ne: "read" },
        },
        { $set: { status: "read" } }
      );
      io.to(String(data.chatId)).emit("message-read", {
        chatId: String(data.chatId),
        userId: String(data.userId),
      });
    } catch (error) {
      console.error("message-read failed:", error.message);
    }
  });

  socket.on("disconnect", () => {
    if (currentUserId && markOffline(currentUserId)) {
      socket.broadcast.emit("presence:offline", currentUserId);
    }
  });
});

/* --------------------- Scheduled message dispatcher --------------------- */

const SCHEDULE_TICK_MS = 5000;
setInterval(() => processScheduledMessages(io), SCHEDULE_TICK_MS);

/* -------------------------------- Listen -------------------------------- */

const PORT = process.env.PORT || 5000;

server.listen(PORT, () => {
  console.log(`WhatsUp server running on port ${PORT}`);
  if (!hasBuild) {
    console.log("No client build found — run `npm run dev` or `npm run serve`.");
  }
});
