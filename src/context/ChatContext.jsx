import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { chatApi, scheduleApi, threadApi } from "../lib/api";
import { id, sameId } from "../lib/format";
import {
  attachmentKind,
  attachmentLabel,
  checkFile,
  hasAttachment,
} from "../lib/attachments";
import {
  attachmentBytesOf,
  clearAttachmentCache,
  seedAttachment,
} from "../lib/attachmentStore";
import {
  chatDisplayName,
  chatPartner,
  isRestricted,
  sortChats,
  threadAudienceIds,
} from "../lib/chat";
import { showDesktopNotification } from "../lib/prefs";
import { showNativeMessage } from "../lib/callActions";
import {
  encryptionStatusFor,
  canEncryptThread,
  clearPlaintextCache,
  forgetMessage,
  openChatPreviews,
  openMessage,
  openMessages,
  openReaction,
  openSocketMessage,
  sealForChat,
  sealReaction,
  sealThreadReaction,
  sealForThread,
  threadRecipients,
} from "../lib/messageCrypto";
import { useAuth } from "./AuthContext";
import { useSocket } from "./SocketContext";
import { useToast } from "./ToastContext";

const ChatContext = createContext(null);
const MAX_STAGED = 10; // files staged in the composer at once

/** What a private reply says in toasts and notifications — never its text. */
function privateReplyLabel(kind) {
  if (kind === "image") return "Sent a photo privately";
  if (kind === "video") return "Sent a video privately";
  if (kind) return "Sent a document privately";
  return "Replied privately";
}

export function ChatProvider({ children }) {
  const { user, getKeys, encryption } = useAuth();
  const { socket } = useSocket();
  const toast = useToast();
  const userId = user?.id;

  /** Read at call time so key unlocking mid-session is picked up immediately. */
  const privateKey = () => getKeys()?.privateKey || null;

  /* ----------------------------- state ---------------------------------- */
  const [chats, setChats] = useState([]);
  const [chatsLoading, setChatsLoading] = useState(true);
  const [activeChatId, setActiveChatId] = useState(null);
  /** A user picked from search whose 1:1 chat doesn't exist server-side yet. */
  const [draftPartner, setDraftPartner] = useState(null);

  const [messages, setMessages] = useState([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [sending, setSending] = useState(false);
  /** Composer draft lives here so "edit scheduled message" can prefill it. */
  const [composerText, setComposerText] = useState("");
  /** The message the composer is currently replying to, if any. */
  const [replyTarget, setReplyTarget] = useState(null);
  /**
   * File staged in the composer, waiting to be sent:
   * `{ file, kind, previewUrl }`. Nothing is uploaded until send.
   */
  /* Files staged in the composer (several at once, sent as one message each). */
  const [pendingAttachments, setPendingAttachments] = useState([]);
  const pendingAttachment = pendingAttachments[0] || null; // the one the caption goes with

  const [typingNames, setTypingNames] = useState([]);
  const [selectedMessageIds, setSelectedMessageIds] = useState([]);
  const [selectedChatIds, setSelectedChatIds] = useState([]);

  /** Pending selective-visibility audience for the *next* message. */
  const [visibility, setVisibility] = useState(null);
  /** Pending schedule for the next message: { date, time, editingId }. */
  const [scheduleDraft, setScheduleDraft] = useState(null);
  const [scheduledMessages, setScheduledMessages] = useState([]);

  /* thread ("continue privately") rail */
  const [thread, setThread] = useState(null); // { id, parentMessage, messages }
  const [threadLoading, setThreadLoading] = useState(false);
  /** Open chat only: parentMessageId -> private replies you haven't read (the dot on "Continue"). */
  const [unreadThreads, setUnreadThreads] = useState({});

  /* --------------------------- stable refs ------------------------------ */
  const activeChatIdRef = useRef(null);
  const messageRequestRef = useRef(0);
  /** Timestamp of the oldest message on screen — the pagination cursor. */
  const oldestCursorRef = useRef(null);
  const loadingOlderRef = useRef(false);
  /** Mirror of `chats` so callbacks can read it without re-binding. */
  const chatsRef = useRef([]);
  const pendingSeqRef = useRef(0);
  const createdChatRef = useRef(null); // a 1:1 chat created by this send, before `chats` has it
  /** Tail of the outgoing-message queue, so sends reach the server in order. */
  const sendChainRef = useRef(Promise.resolve());
  const typingTimersRef = useRef(new Map());
  const typingEmitRef = useRef(0);
  const threadIdRef = useRef(null);
  /** Mirror of `messages`, so a reaction event can quote the message it's on. */
  const messagesRef = useRef([]);
  messagesRef.current = messages;

  useEffect(() => {
    activeChatIdRef.current = activeChatId;
  }, [activeChatId]);

  useEffect(() => {
    threadIdRef.current = thread?.id || null;
  }, [thread]);

  useEffect(() => {
    chatsRef.current = chats;
  }, [chats]);

  /** Keep the transcript in chronological order after any local insertion. */
  const insertMessage = useCallback((message, { replyToId } = {}) => {
    setMessages((current) => {
      if (current.some((item) => sameId(item, message))) return current;
      // The live copy of my own message beat the send reply: it replaces my draft.
      if (message.clientId) {
        current = current.filter((item) => !(item.pending && item.clientId === message.clientId));
      }

      /* A realtime payload carries only the quoted message's id — resolve it
         against what's already on screen, which is where it almost always is. */
      const quoted = replyToId
        ? current.find((item) => sameId(item, replyToId)) || null
        : message.replyTo || null;

      const next = [...current, { ...message, replyTo: quoted }];
      next.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
      return next;
    });
  }, []);

  /**
   * Update one row of the chat list in place. Far cheaper than re-fetching the
   * whole list — which used to happen on every single message. Returns false if
   * the chat isn't known locally, so the caller can fall back to a full reload.
   */
  /* Back to the app (or tab) with a chat open: what arrived meanwhile is now seen.
     The server ignores this when nothing is unread. */
  useEffect(() => {
    if (!socket) return undefined;
    const onVisible = () => {
      if (!document.hidden && activeChatIdRef.current) {
        socket.emit("message-read", { chatId: activeChatIdRef.current });
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [socket]);

  const patchChatRow = useCallback(
    (chatId, { preview, bumpUnread = false, clearUnread = false }) => {
      if (!chatsRef.current.some((chat) => sameId(chat, chatId))) return false;

      setChats((current) => {
        const next = current.map((chat) => {
          if (!sameId(chat, chatId)) return chat;

          const counts = { ...(chat.unreadCounts || {}) };
          if (clearUnread) counts[userId] = 0;
          else if (bumpUnread) counts[userId] = Number(counts[userId] || 0) + 1;

          return {
            ...chat,
            lastMessage: preview !== undefined ? preview : chat.lastMessage,
            updatedAt: preview?.createdAt || new Date().toISOString(),
            unreadCounts: counts,
          };
        });
        return sortChats(next);
      });

      return true;
    },
    [userId]
  );

  const activeChat = useMemo(
    () => chats.find((chat) => sameId(chat, activeChatId)) || null,
    [chats, activeChatId]
  );

  /* ============================ chats =================================== */

  const loadChats = useCallback(async () => {
    if (!userId) return [];
    try {
      const data = await chatApi.listForUser(userId);
      // Sidebar previews arrive encrypted; decrypt before they hit the UI.
      const readable = await openChatPreviews(
        Array.isArray(data) ? data : [],
        privateKey()
      );
      const sorted = sortChats(readable);
      setChats(sorted);
      return sorted;
    } catch (error) {
      toast.error("Couldn't load chats", error.message);
      return [];
    } finally {
      setChatsLoading(false);
    }
  }, [userId, toast]);

  useEffect(() => {
    if (!userId) return;
    setChatsLoading(true);
    loadChats();
  }, [userId, loadChats]);

  /* =========================== messages ================================= */

  const loadMessages = useCallback(
    async (chatId, { quiet = false } = {}) => {
      if (!chatId || !userId) return;

      const requestId = messageRequestRef.current + 1;
      messageRequestRef.current = requestId;
      if (!quiet) setMessagesLoading(true);

      try {
        const data = await chatApi.messages(chatId, userId);
        const readable = await openMessages(data?.messages || [], privateKey());

        // Ignore responses that arrived after the user moved to another chat.
        if (messageRequestRef.current !== requestId) return;
        if (!sameId(chatId, activeChatIdRef.current)) return;

        setMessages(readable);
        setHasMoreMessages(Boolean(data?.hasMore));
        oldestCursorRef.current = data?.cursor || null;

        const hasIncoming = readable.some(
          (message) => !sameId(message.senderId, userId)
        );
        if (hasIncoming) socket?.emit("message-read", { chatId, userId });
      } catch (error) {
        if (messageRequestRef.current === requestId) {
          toast.error("Couldn't load messages", error.message);
        }
      } finally {
        if (messageRequestRef.current === requestId) setMessagesLoading(false);
      }
    },
    [userId, socket, toast]
  );

  /**
   * Fetch the page of history before the oldest message on screen. Only the
   * newest page loads up front, so opening a long conversation stays cheap no
   * matter how much history it has.
   */
  const loadOlderMessages = useCallback(async () => {
    const chatId = activeChatIdRef.current;
    if (!chatId || !userId) return;
    if (loadingOlderRef.current || !oldestCursorRef.current) return;

    loadingOlderRef.current = true;
    setLoadingOlder(true);

    try {
      const data = await chatApi.messages(chatId, userId, {
        before: oldestCursorRef.current,
      });
      const older = await openMessages(data?.messages || [], privateKey());

      if (!sameId(chatId, activeChatIdRef.current)) return;

      if (older.length) {
        setMessages((current) => {
          const seen = new Set(current.map((message) => id(message)));
          const fresh = older.filter((message) => !seen.has(id(message)));
          return [...fresh, ...current];
        });
      }

      setHasMoreMessages(Boolean(data?.hasMore) && older.length > 0);
      oldestCursorRef.current = data?.cursor || null;
    } catch (error) {
      toast.error("Couldn't load older messages", error.message);
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlder(false);
    }
  }, [userId, toast]);

  const refreshScheduled = useCallback(
    async (chatId) => {
      const target = chatId || activeChatIdRef.current;
      if (!target || !userId) {
        setScheduledMessages([]);
        return [];
      }
      try {
        const data = await scheduleApi.forChat(target, userId);
        const list = Array.isArray(data) ? data : [];
        // The queue is sealed on the server too, so decrypt for the sender's list.
        const readable = await Promise.all(
          list.map((item) => openMessage(item, privateKey()))
        );
        readable.sort((a, b) => new Date(a.scheduledFor) - new Date(b.scheduledFor));
        setScheduledMessages(readable);
        return readable;
      } catch {
        setScheduledMessages([]);
        return [];
      }
    },
    [userId]
  );

  /* ======================== opening / closing ============================ */

  /** Which messages in this chat have private replies you haven't read. */
  const loadUnreadThreads = useCallback(async (chatId) => {
    try {
      const rows = await threadApi.unread(chatId);
      if (!sameId(chatId, activeChatIdRef.current)) return;
      setUnreadThreads(
        Object.fromEntries(
          (rows || []).filter((row) => row.parentMessageId).map((row) => [row.parentMessageId, row.unread])
        )
      );
    } catch {
      /* just no dots this time */
    }
  }, []);

  const openChat = useCallback(
    async (chat) => {
      const chatId = id(chat);
      if (!chatId) return;

      setDraftPartner(null);
      setActiveChatId(chatId);
      activeChatIdRef.current = chatId;
      setMessages([]);
      setHasMoreMessages(false);
      oldestCursorRef.current = null;
      setSelectedMessageIds([]);
      setVisibility(null);
      setScheduleDraft(null);
      setComposerText("");
      setReplyTarget(null);
      setTypingNames([]);
      setThread(null);
      setUnreadThreads({});

      socket?.emit("join-chat", chatId);

      // Optimistically clear the unread badge, then persist.
      setChats((current) =>
        current.map((item) =>
          sameId(item, chatId)
            ? { ...item, unreadCounts: { ...(item.unreadCounts || {}), [userId]: 0 } }
            : item
        )
      );

      await Promise.all([
        loadMessages(chatId),
        chatApi.markRead(chatId, userId).catch(() => {}),
        refreshScheduled(chatId),
        loadUnreadThreads(chatId),
      ]);
    },
    [socket, userId, loadMessages, refreshScheduled, loadUnreadThreads]
  );

  const closeChat = useCallback(() => {
    setActiveChatId(null);
    activeChatIdRef.current = null;
    setDraftPartner(null);
    setMessages([]);
    setHasMoreMessages(false);
    oldestCursorRef.current = null;
    setSelectedMessageIds([]);
    setVisibility(null);
    setScheduleDraft(null);
    setComposerText("");
    setReplyTarget(null);
    setThread(null);
    setScheduledMessages([]);
  }, []);

  /** Compose to a user with no existing chat — created lazily on first send. */
  const startDraftChat = useCallback(
    (partner) => {
      // Match on the *other* person: matching any member would make "message
      // yourself" open whichever 1:1 chat came first, since you're in all of them.
      const existing = chats.find(
        (chat) => chat.type === "private" && sameId(chatPartner(chat, userId), partner)
      );

      if (existing) {
        openChat(existing);
        return;
      }

      setActiveChatId(null);
      activeChatIdRef.current = null;
      setMessages([]);
      setHasMoreMessages(false);
      oldestCursorRef.current = null;
      setSelectedMessageIds([]);
      setVisibility(null);
      setScheduleDraft(null);
      setComposerText("");
      setReplyTarget(null);
      setScheduledMessages([]);
      setThread(null);
      setDraftPartner(partner);
    },
    [chats, openChat, userId]
  );

  /* ============================ sending ================================= */

  /* ========================= attachments =============================== */

  /**
   * Stage a file in the composer. Nothing is uploaded until the message is
   * actually sent, so cancelling costs nothing and never leaves an orphan in
   * blob storage.
   */
  const attachFile = useCallback(
    (fileOrFiles) => {
      const files = Array.isArray(fileOrFiles) ? fileOrFiles : [fileOrFiles];
      const accepted = [];
      for (const file of files) {
        const verdict = checkFile(file);
        if (!verdict.ok) {
          toast.error(files.length > 1 ? `Can't attach ${file.name}` : "Can't attach that", verdict.reason);
          continue;
        }
        const kind = attachmentKind(file.type);
        // Only images and videos have anything worth previewing.
        accepted.push({ file, kind, previewUrl: kind === "file" ? null : URL.createObjectURL(file) });
      }
      if (!accepted.length) return false;

      setPendingAttachments((current) => {
        const room = MAX_STAGED - current.length;
        if (accepted.length > room) {
          accepted.slice(Math.max(room, 0)).forEach((a) => a.previewUrl && URL.revokeObjectURL(a.previewUrl));
          toast.info(`Up to ${MAX_STAGED} files at a time`, "Send these, then add the rest.");
        }
        return [...current, ...accepted.slice(0, Math.max(room, 0))];
      });
      return true;
    },
    [toast]
  );

  /** Remove one staged file (by position), or all of them. */
  const clearAttachment = useCallback((index) => {
    setPendingAttachments((current) => {
      const drop = typeof index === "number" ? [current[index]] : current;
      drop.forEach((a) => a?.previewUrl && URL.revokeObjectURL(a.previewUrl));
      return typeof index === "number" ? current.filter((_, i) => i !== index) : [];
    });
  }, []);

  /**
   * Build the body of an outgoing message: sealed or plaintext, with the
   * attachment uploaded if there is one.
   *
   * The attachment is sealed with the *same* content key as the text, so the
   * envelopes already in the payload unlock both. When the chat can't be
   * encrypted the bytes go up as-is, matching how the text behaves.
   *
   * @param {{bytes: ArrayBuffer, fileName, mimeType, size, kind}} [attachment]
   */
  const buildBody = useCallback(
    async ({ text, chat, visibility: audience, attachment }) => {
      let bytes = attachment?.bytes || null;
      let attachmentIv = null;
      let body = { text };

      // Encryption is required: never fall back to plaintext.
      const status = encryptionStatusFor(chat, userId, getKeys());
      if (!status.encrypted) {
        throw new Error(status.reason || "This conversation can't be encrypted, so nothing was sent.");
      }
      const sealed = await sealForChat(text, chat, userId, audience, bytes);
      body = sealed.payload;
      if (bytes) {
        bytes = sealed.attachmentBytes;
        attachmentIv = sealed.attachmentIv;
      }

      if (attachment) {
        const upload = await chatApi.uploadAttachment({
          blob: new Blob([bytes], {
            // Sealed bytes are opaque; declaring the real type would be a lie.
            type: attachmentIv ? "application/octet-stream" : attachment.mimeType,
          }),
          fileName: attachment.fileName,
          mimeType: attachment.mimeType,
          encrypted: Boolean(attachmentIv),
        });

        body = {
          ...body,
          attachmentUrl: upload.url,
          attachmentIv,
          attachmentMimeType: attachment.mimeType,
          attachmentFileName: attachment.fileName,
          attachmentSize: attachment.size,
          attachmentKind: attachment.kind,
        };
      }

      return body;
    },
    [userId, getKeys]
  );

  /** Read a staged file once, in the shape buildBody expects. */
  const readStaged = async (staged) => {
    if (!staged) return null;
    const { file, kind } = staged;
    return {
      bytes: await file.arrayBuffer(),
      fileName: file.name,
      mimeType: file.type || "application/octet-stream",
      size: file.size,
      kind,
    };
  };
  const readPendingAttachment = useCallback(() => readStaged(pendingAttachment), [pendingAttachment]);

  /**
   * @param {string} rawText
   * @param {{standalone?: boolean, attachment?: object}} [options]
   *   `standalone` sends this text as a message in its own right without
   *   consuming the composer: the typed draft and any staged file are left
   *   exactly as they were, and it is never swallowed by a pending schedule. That
   *   is what a sticker tap needs — it shouldn't wipe a half-written message or
   *   fire off an attachment early.
   *   `attachment` sends this specific file instead of whatever is staged, which
   *   is how a saved sticker is sent.
   */
  const sendMessage = useCallback(
    async (rawText, options = {}) => {
      const standalone = Boolean(options.standalone);
      const explicitAttachment = options.attachment || null;
      /* One more of several staged files (the composer sends them one after another):
         sent on its own, to the same audience, not as a reply. */
      const extraStaged = options.staged || null;
      const text = (rawText || "").trim();
      // An attachment can be sent on its own, with no caption.
      if (!userId) return false;
      if (!text && !explicitAttachment && !extraStaged && (standalone || !pendingAttachment)) return false;

      const visibilityPayload = {
        visibilityType: visibility?.type || "all",
        visibleTo: visibility?.visibleTo || [],
      };

      setSending(true);
      try {
        /* ---------- scheduled ---------- */
        if (scheduleDraft?.when && !standalone) {
          if (!activeChatIdRef.current) {
            toast.error("Open a chat first", "Scheduling needs an existing conversation.");
            return false;
          }

          /* Sealed now, for the audience as it stands now. The server holds
             only ciphertext while the message waits in the queue, and an
             attachment is uploaded at this point too. */
          const body = await buildBody({
            text,
            chat: activeChat,
            visibility,
            attachment: await readPendingAttachment(),
          });

          if (scheduleDraft.editingId) {
            await scheduleApi.update(scheduleDraft.editingId, {
              ...body,
              scheduledFor: scheduleDraft.when,
              ...visibilityPayload,
            });
            toast.success("Scheduled message updated");
          } else {
            await scheduleApi.create({
              chatId: activeChatIdRef.current,
              senderId: userId,
              ...body,
              scheduledFor: scheduleDraft.when,
              ...visibilityPayload,
            });
            toast.success("Message scheduled", "We'll send it at the chosen time.");
          }

          setScheduleDraft(null);
          setVisibility(null);
          setComposerText("");
          clearAttachment();
          await refreshScheduled();
          return true;
        }

        /* ---------- create the 1:1 chat on first message ---------- */
        let chatId = activeChatIdRef.current;
        /**
         * The chat used to decide on (and address) encryption. For a brand-new
         * conversation it must come from the create response: state hasn't been
         * refreshed yet, and without it the very first message would fall back
         * to plaintext.
         */
        let targetChat =
          chats.find((item) => sameId(item, chatId)) ||
          (sameId(chatId, activeChatIdRef.current) ? activeChat : null) ||
          // Created moments ago by the first of several files (state hasn't caught up).
          (sameId(createdChatRef.current, chatId) ? createdChatRef.current : null);

        if (!chatId) {
          if (!draftPartner) {
            toast.error("Select a chat", "Pick a conversation to send this message.");
            return false;
          }
          const created = await chatApi.createPrivate(userId, id(draftPartner));
          chatId = id(created);
          targetChat = created;
          createdChatRef.current = created;
          setActiveChatId(chatId);
          activeChatIdRef.current = chatId;
          setDraftPartner(null);
          socket?.emit("join-chat", chatId);
        }

        /**
         * Show the message straight away, then reconcile with the server.
         * Waiting for the round trip before drawing anything made sending feel
         * slow on any real network, however fast the server actually is.
         */
        pendingSeqRef.current += 1;
        const tempId = `pending:${pendingSeqRef.current}`;
        const clientId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
        const stagedVisibility = visibility;
        const stagedReply = extraStaged ? null : replyTarget;
        const stagedAttachment = standalone ? null : pendingAttachment;

        /* Read the file before the composer is cleared below, since clearing
           revokes the preview URL the staged object holds. An explicit
           attachment (a saved sticker) wins over anything staged. */
        const outgoingAttachment =
          explicitAttachment ||
          (extraStaged ? await readStaged(extraStaged) : standalone ? null : await readPendingAttachment());

        insertMessage({
          _id: tempId,
          clientId,
          chatId,
          senderId: {
            _id: userId,
            username: user.username,
            profilePic: user.profilePic,
          },
          text,
          status: "sending",
          pending: true,
          decrypted: true,
          replyTo: stagedReply || null,
          createdAt: new Date().toISOString(),
          ...visibilityPayload,
          /* Show the picture straight away from the local file rather than
             waiting for the upload to finish and the CDN to serve it back. */
          ...(outgoingAttachment
            ? {
                attachmentUrl: stagedAttachment?.previewUrl || extraStaged?.previewUrl || "",
                attachmentMimeType: outgoingAttachment.mimeType,
                attachmentFileName: outgoingAttachment.fileName,
                attachmentSize: outgoingAttachment.size,
                attachmentKind: outgoingAttachment.kind,
                attachmentLocal: true,
              }
            : {}),
        });

        // Free the composer immediately — the draft is already on screen.
        setVisibility(null);
        setReplyTarget(null);
        if (!standalone) {
          setComposerText("");
          // Not revoked: the bubbles show these previews until the uploads finish.
          setPendingAttachments([]);
        }

        /* The bubble is on screen, so the next message can be written and sent
           right away, like any messenger. Sends still reach the server one at a
           time, in the order they were made. */
        setSending(false);
        const previousSend = sendChainRef.current;
        let releaseSend;
        sendChainRef.current = new Promise((resolve) => {
          releaseSend = resolve;
        });
        await previousSend;
        try {

        /**
         * Encrypt whenever every participant has a key — direct chats and
         * groups alike. Selective visibility is applied by sealing only for the
         * chosen audience, so the restriction becomes cryptographic. Anything
         * that can't be encrypted still sends as plaintext.
         */
        const extras = {
          ...visibilityPayload,
          replyTo: stagedReply ? id(stagedReply) : null,
        };

        let saved;
        try {
          const body = await buildBody({
            text,
            chat: targetChat,
            visibility: stagedVisibility,
            attachment: outgoingAttachment,
          });
          saved = await chatApi.sendMessage({
            chatId,
            senderId: userId,
            clientId,
            ...extras,
            ...body,
          });
        } catch (error) {
          /* Leave the bubble in place, marked failed, so nothing is lost and the
             user can retry. An attachment can't be retried from here — the file
             handle is gone — so say so rather than offering a button that
             silently drops it. */
          setMessages((current) =>
            current.map((message) =>
              id(message) === tempId
                ? {
                    ...message,
                    pending: false,
                    failed: true,
                    status: "failed",
                    retry: outgoingAttachment
                      ? null
                      : { text, visibility: stagedVisibility },
                  }
                : message
            )
          );
          toast.error(
            outgoingAttachment ? "Attachment not sent" : "Message not sent",
            error.message
          );
          return false;
        }

        /* The server never sees the text, so put it back for local rendering. The
           server's quote is still encrypted; keep the one we already decrypted. */
        const confirmed = { ...saved, text, decrypted: true, replyTo: stagedReply || saved.replyTo };

        /* The sender already holds the file in the clear — hand it to the cache
           so their own bubble doesn't re-download and re-decrypt what it just
           uploaded. */
        if (outgoingAttachment) {
          seedAttachment(id(confirmed), outgoingAttachment.bytes);
        }

        setMessages((current) => {
          const withoutTemp = current.filter((message) => id(message) !== tempId);
          // The realtime echo may have landed first; don't duplicate it.
          if (withoutTemp.some((message) => sameId(message, confirmed))) {
            return withoutTemp;
          }
          const next = [...withoutTemp, confirmed];
          next.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
          return next;
        });

        /* Patch this chat's row instead of refetching the whole list. */
        if (!patchChatRow(chatId, { preview: confirmed, clearUnread: true })) {
          loadChats();
        }

        return true;
        } finally {
          releaseSend();
        }
      } catch (error) {
        toast.error("Message not sent", error.message);
        return false;
      } finally {
        setSending(false);
      }
    },
    [
      userId,
      user?.username,
      user?.profilePic,
      visibility,
      scheduleDraft,
      draftPartner,
      replyTarget,
      pendingAttachment,
      socket,
      toast,
      loadChats,
      refreshScheduled,
      chats,
      activeChat,
      getKeys,
      insertMessage,
      patchChatRow,
      buildBody,
      readPendingAttachment,
      clearAttachment,
    ]
  );

  /**
   * Send a sticker from the user's collection.
   *
   * The stored copy is sealed to its owner, so it is unsealed here and re-sealed
   * for this conversation — the collection's own key is never shared with the
   * chat. Marked `sticker` so it renders large and frameless rather than as an
   * image in a bubble.
   */
  const sendSavedSticker = useCallback(
    async (sticker) => {
      if (!sticker?.attachmentUrl) return false;

      try {
        const bytes = await attachmentBytesOf(sticker, privateKey());
        return sendMessage("", {
          standalone: true,
          attachment: {
            bytes,
            fileName: sticker.attachmentFileName || "sticker.png",
            mimeType: sticker.attachmentMimeType || "image/png",
            size: bytes.byteLength ?? sticker.attachmentSize ?? 0,
            kind: "sticker",
          },
        });
      } catch (error) {
        toast.error("Couldn't send that sticker", error.message);
        return false;
      }
    },
    [sendMessage, toast]
  );

  /**
   * Send copies of messages into other conversations.
   *
   * Forwarding can't move ciphertext: each destination has a different audience,
   * so every copy is re-sealed for that chat's members using the plaintext this
   * client already holds.
   */
  const forwardMessages = useCallback(
    async (messageIds, targetChatIds, items = null) => {
      if (!(items || messageIds)?.length || !targetChatIds?.length) return false;

      // `items` sends new text (a shared song) through the same path instead.
      const picked = items || messages
        .filter((message) => messageIds.includes(id(message)))
        /* Anything unreadable here is unreadable to re-seal, and an attachment
           is forwardable on its own. */
        .filter(
          (message) =>
            !message.decryptError && (Boolean(message.text) || hasAttachment(message))
        );

      if (!picked.length) {
        toast.error("Nothing to forward", "These messages can't be read on this device.");
        return false;
      }

      let sent = 0;
      let failed = 0;

      for (const targetId of targetChatIds) {
        const target = chatsRef.current.find((chat) => sameId(chat, targetId));
        if (!target) {
          failed += 1;
          continue;
        }

        for (const message of picked) {
          try {
            /**
             * Ciphertext can't be moved between chats — each destination has a
             * different audience, so the copy has to be sealed again from the
             * plaintext. For an attachment that means the bytes too: fetched and
             * decrypted once here (the store caches them), then re-encrypted for
             * the new chat and uploaded as a distinct object. Sharing the stored
             * file across chats would mean sharing its content key, which would
             * hand the new chat's members a key to the original.
             */
            let attachment = null;
            if (hasAttachment(message)) {
              // eslint-disable-next-line no-await-in-loop
              const bytes = await attachmentBytesOf(message, privateKey());
              attachment = {
                bytes,
                fileName: message.attachmentFileName,
                mimeType: message.attachmentMimeType || "application/octet-stream",
                size: message.attachmentSize,
                kind: message.attachmentKind || "file",
              };
            }

            // eslint-disable-next-line no-await-in-loop
            const body = await buildBody({
              text: message.text || "",
              chat: target,
              visibility: null,
              attachment,
            });

            // eslint-disable-next-line no-await-in-loop
            const saved = await chatApi.sendMessage({
              chatId: id(target),
              senderId: userId,
              forwarded: !items,
              ...body,
            });

            sent += 1;
            if (attachment) seedAttachment(id(saved), attachment.bytes);
            if (sameId(target, activeChatIdRef.current)) {
              insertMessage({ ...saved, text: message.text || "", decrypted: true });
            }
          } catch (error) {
            failed += 1;
            console.warn("Forward failed:", error.message);
          }
        }
      }

      if (!items) setSelectedMessageIds([]);
      await loadChats();

      if (sent) {
        const chats$ = targetChatIds.length;
        toast.success(
          `${items ? "Sent" : "Forwarded"} to ${chats$} ${chats$ === 1 ? "chat" : "chats"}`,
          failed ? `${failed} copy${failed === 1 ? "" : "ies"} couldn't be sent.` : undefined
        );
      } else {
        toast.error("Couldn't forward", "None of the copies could be sent.");
      }

      return sent > 0;
    },
    [messages, userId, getKeys, toast, loadChats, insertMessage, buildBody]
  );

  /** Re-send a message whose delivery failed, reusing its original audience. */
  const retryMessage = useCallback(
    async (messageId) => {
      const failed = messages.find((message) => id(message) === String(messageId));
      if (!failed?.retry) return false;

      setMessages((current) =>
        current.filter((message) => id(message) !== String(messageId))
      );
      setVisibility(failed.retry.visibility || null);
      return sendMessage(failed.retry.text);
    },
    [messages, sendMessage]
  );

  /** Drop a failed message without re-sending it. */
  const discardMessage = useCallback((messageId) => {
    setMessages((current) =>
      current.filter((message) => id(message) !== String(messageId))
    );
  }, []);

  /* =========================== reactions ================================ */

  /** Replace (or with null, remove) one person's reaction on a loaded message. */
  const applyReaction = useCallback((messageId, reactorId, emoji) => {
    setMessages((current) =>
      current.map((message) => {
        if (!sameId(message, messageId)) return message;
        const others = (message.reactions || []).filter((reaction) => !sameId(reaction.userId, reactorId));
        return { ...message, reactions: emoji ? [...others, { userId: String(reactorId), emoji }] : others };
      })
    );
  }, []);

  /**
   * React to a message; the same emoji again takes the reaction back. The emoji
   * is sealed for exactly the people who can see the message.
   */
  const reactToMessage = useCallback(
    async (message, emoji) => {
      const messageId = id(message);
      if (!messageId || message.pending || message.failed || !activeChat) return;
      const previous = (message.reactions || []).find((reaction) => sameId(reaction.userId, userId))?.emoji || null;
      const next = previous === emoji ? null : emoji;
      applyReaction(messageId, userId, next); // show it straight away
      try {
        const sealed = next ? await sealReaction(next, activeChat, userId, message) : null;
        await chatApi.react(sealed ? { messageId, ...sealed } : { messageId, remove: true });
      } catch (error) {
        applyReaction(messageId, userId, previous);
        toast.error("Couldn't react", error?.message || "Try again in a moment.");
      }
    },
    [activeChat, userId, applyReaction, toast]
  );

  /** Same as applyReaction, for a message in the open private thread. */
  const applyThreadReaction = useCallback((threadId, messageId, reactorId, emoji) => {
    setThread((current) =>
      current && String(current.id) === String(threadId)
        ? {
            ...current,
            messages: (current.messages || []).map((message) => {
              if (!sameId(message, messageId)) return message;
              const others = (message.reactions || []).filter((reaction) => !sameId(reaction.userId, reactorId));
              return { ...message, reactions: emoji ? [...others, { userId: String(reactorId), emoji }] : others };
            }),
          }
        : current
    );
  }, []);

  /** React to a private reply; sealed for the thread's participants only. */
  const reactToThreadMessage = useCallback(
    async (message, emoji) => {
      const messageId = id(message);
      if (!messageId || !thread?.id) return;
      const threadId = thread.id;
      const previous = (message.reactions || []).find((reaction) => sameId(reaction.userId, userId))?.emoji || null;
      const next = previous === emoji ? null : emoji;
      applyThreadReaction(threadId, messageId, userId, next);
      try {
        const sealed = next ? await sealThreadReaction(next, thread.participants || []) : null;
        await threadApi.react(sealed ? { messageId, ...sealed } : { messageId, remove: true });
      } catch (error) {
        applyThreadReaction(threadId, messageId, userId, previous);
        toast.error("Couldn't react", error?.message || "Try again in a moment.");
      }
    },
    [thread?.id, thread?.participants, userId, applyThreadReaction, toast]
  );

  /** Drop replies from the open thread (deleted here, or by their sender for everyone). */
  const dropThreadMessages = useCallback((threadId, messageIds) => {
    const ids = messageIds.map(String);
    ids.forEach(forgetMessage);
    setThread((current) =>
      current && String(current.id) === String(threadId)
        ? { ...current, messages: (current.messages || []).filter((message) => !ids.includes(id(message))) }
        : current
    );
  }, []);

  /** Delete replies in the open thread; same rules as chat messages. */
  const deleteThreadMessages = useCallback(
    async (messageIds, scope = "me") => {
      if (!messageIds?.length || !thread?.id) return;
      try {
        await threadApi.deleteMessages(messageIds, scope);
        dropThreadMessages(thread.id, messageIds);
        toast.success(scope === "everyone" ? "Deleted for everyone" : "Removed for you");
      } catch (error) {
        toast.error("Couldn't delete", error.message);
      }
    },
    [thread?.id, dropThreadMessages, toast]
  );

  /* =========================== typing =================================== */

  const notifyTyping = useCallback(() => {
    const chatId = activeChatIdRef.current;
    if (!chatId || !socket) return;

    const now = Date.now();
    // Throttle: one "typing" ping per 1.5s of continuous typing.
    if (now - typingEmitRef.current > 1500) {
      typingEmitRef.current = now;
      socket.emit("typing", { chatId, username: user.username });
    }
  }, [socket, user?.username]);

  const notifyStopTyping = useCallback(() => {
    const chatId = activeChatIdRef.current;
    if (!chatId || !socket) return;
    typingEmitRef.current = 0;
    socket.emit("stop-typing", { chatId, username: user?.username });
  }, [socket, user?.username]);

  /* ======================= message selection ============================ */

  const toggleMessageSelection = useCallback((messageId) => {
    setSelectedMessageIds((current) =>
      current.includes(messageId)
        ? current.filter((item) => item !== messageId)
        : [...current, messageId]
    );
  }, []);

  const clearMessageSelection = useCallback(() => setSelectedMessageIds([]), []);

  /**
   * @param {"me"|"everyone"} scope "me" hides them from this user only;
   * "everyone" removes them from the conversation for all members and is only
   * permitted on your own messages (the server enforces that too).
   */
  const deleteSelectedMessages = useCallback(
    async (scope = "me") => {
      if (!selectedMessageIds.length) return;
      const count = selectedMessageIds.length;
      const ids = [...selectedMessageIds];

      try {
        await chatApi.deleteMessages(ids, userId, scope);
        ids.forEach(forgetMessage);
        setMessages((current) =>
          current.filter((message) => !ids.includes(id(message)))
        );
        setSelectedMessageIds([]);

        const noun = `${count} message${count === 1 ? "" : "s"}`;
        toast.success(
          scope === "everyone"
            ? `Deleted ${noun} for everyone`
            : `Removed ${noun} for you`
        );

        // The chat's preview may have been the deleted message.
        loadChats();
      } catch (error) {
        toast.error("Couldn't delete messages", error.message);
      }
    },
    [selectedMessageIds, userId, toast, loadChats]
  );

  /* ========================= chat selection ============================= */

  const toggleChatSelection = useCallback((chatId) => {
    setSelectedChatIds((current) =>
      current.includes(chatId)
        ? current.filter((item) => item !== chatId)
        : [...current, chatId]
    );
  }, []);

  const clearChatSelection = useCallback(() => setSelectedChatIds([]), []);

  const hideChats = useCallback(
    async (chatIds) => {
      const ids = (chatIds || []).map(String).filter(Boolean);
      if (!ids.length) return;

      try {
        await chatApi.hideChats(ids, userId);
        if (ids.some((chatId) => sameId(chatId, activeChatIdRef.current))) closeChat();
        setSelectedChatIds((current) => current.filter((chatId) => !ids.includes(chatId)));
        toast.success(`Removed ${ids.length} chat${ids.length === 1 ? "" : "s"}`);
        await loadChats();
      } catch (error) {
        toast.error("Couldn't remove chats", error.message);
      }
    },
    [userId, toast, loadChats, closeChat]
  );

  const hideSelectedChats = useCallback(
    () => hideChats(selectedChatIds),
    [hideChats, selectedChatIds]
  );

  /* ============================ threads ================================= */

  const loadThreadMessages = useCallback(
    async (threadId, { quiet = false } = {}) => {
      if (!threadId) return;
      if (!quiet) setThreadLoading(true);
      try {
        const data = await threadApi.messages(threadId, userId);
        const key = privateKey();
        const [messages, parentMessage] = await Promise.all([
          openMessages(data.messages || [], key),
          data.parentMessage ? openMessage(data.parentMessage, key) : null,
        ]);

        if (threadIdRef.current !== threadId) return;
        setThread((current) =>
          current && current.id === threadId
            ? {
                ...current,
                messages,
                parentMessage: parentMessage || current.parentMessage,
                participants: data.participants || current.participants,
              }
            : current
        );
        // The thread is on screen, so others' messages in it are now read (the server no-ops if nothing's new).
        if (messages.some((message) => !sameId(message.senderId, userId))) {
          socket?.emit("thread-read", { threadId });
        }
        const parentId = data.parentMessage ? id(data.parentMessage) : null;
        if (parentId) {
          setUnreadThreads((current) => {
            if (!current[parentId]) return current;
            const next = { ...current };
            delete next[parentId];
            return next;
          });
        }
        return true;
      } catch (error) {
        toast.error("Couldn't load the private thread", error.message);
        return false;
      } finally {
        setThreadLoading(false);
      }
    },
    [toast, socket, userId]
  );

  const openThread = useCallback(
    async (message) => {
      if (!activeChat) return;
      setThreadLoading(true);
      try {
        let existing = await threadApi.byMessage(id(message));

        if (!existing || !existing._id) {
          existing = await threadApi.create({
            parentMessage: id(message),
            parentChat: id(activeChat),
            participants: threadAudienceIds(message, activeChat),
            creator: id(message.senderId),
          });
        }

        const threadId = id(existing);
        threadIdRef.current = threadId;
        setThread({
          id: threadId,
          parentMessage: message,
          messages: [],
          // Populated participants carry the public keys replies are sealed to.
          participants: existing.participants || [],
        });
        socket?.emit("join-thread", threadId);
        await loadThreadMessages(threadId, { quiet: true });
      } catch (error) {
        toast.error("Couldn't open the private thread", error.message);
      } finally {
        setThreadLoading(false);
      }
    },
    [activeChat, socket, loadThreadMessages, toast]
  );

  const closeThread = useCallback(() => {
    threadIdRef.current = null;
    setThread(null);
  }, []);

  /**
   * Open a private thread straight from a notification or toast: its group
   * first (if it isn't already open), then the thread itself. The server checks
   * you're a participant; if not, nothing opens.
   */
  const openThreadById = useCallback(
    async (rawThreadId, chatId) => {
      const threadId = rawThreadId ? String(rawThreadId) : "";
      if (!threadId) return;
      if (chatId && !sameId(chatId, activeChatIdRef.current)) await openChat({ _id: chatId });
      threadIdRef.current = threadId;
      setThread({ id: threadId, parentMessage: null, messages: [], participants: [] });
      socket?.emit("join-thread", threadId);
      const ok = await loadThreadMessages(threadId);
      if (!ok && threadIdRef.current === threadId) {
        threadIdRef.current = null;
        setThread(null);
      }
    },
    [openChat, socket, loadThreadMessages]
  );

  /**
   * Send a private reply: text, a photo/document, or both. The file is sealed with
   * the same content key as the text, for the thread's participants only.
   */
  const sendThreadMessage = useCallback(
    async (rawText, file = null) => {
      const text = (rawText || "").trim();
      if ((!text && !file) || !thread?.id) return false;
      const threadId = thread.id;
      try {
        let attachment = null;
        if (file) {
          const verdict = checkFile(file);
          if (!verdict.ok) {
            toast.error("Can't attach that", verdict.reason);
            return false;
          }
          attachment = {
            bytes: await file.arrayBuffer(),
            fileName: file.name || "file",
            mimeType: file.type || "application/octet-stream",
            size: file.size,
            kind: attachmentKind(file.type),
          };
        }

        /* Threads inherit their audience from the parent message, so replies are
           sealed to exactly that participant list. */
        let body = { text };
        let bytes = attachment?.bytes || null;
        let attachmentIv = null;
        const participants = thread.participants || [];

        // Encryption is required: never fall back to plaintext.
        if (!canEncryptThread(participants, getKeys())) {
          throw new Error(
            "Someone in this private thread hasn't set up encryption yet, so nothing was sent. It works once they sign in again."
          );
        }
        const sealed = await sealForThread(text, threadRecipients(participants), bytes);
        body = sealed.payload;
        if (bytes) {
          bytes = sealed.attachmentBytes;
          attachmentIv = sealed.attachmentIv;
        }

        if (attachment) {
          const upload = await chatApi.uploadAttachment({
            blob: new Blob([bytes], {
              // Sealed bytes are opaque; declaring the real type would be a lie.
              type: attachmentIv ? "application/octet-stream" : attachment.mimeType,
            }),
            fileName: attachment.fileName,
            mimeType: attachment.mimeType,
            encrypted: Boolean(attachmentIv),
          });
          body = {
            ...body,
            attachmentUrl: upload.url,
            attachmentIv,
            attachmentMimeType: attachment.mimeType,
            attachmentFileName: attachment.fileName,
            attachmentSize: attachment.size,
            attachmentKind: attachment.kind,
          };
        }

        const saved = await threadApi.send(threadId, userId, body);
        // We already have the file: show it without downloading our own upload.
        if (attachment) seedAttachment(id(saved), attachment.bytes);

        setThread((current) =>
          current && current.id === threadId
            ? {
                ...current,
                messages: [
                  ...current.messages,
                  {
                    ...saved,
                    // The server never saw the text; keep it for local render.
                    text,
                    decrypted: true,
                    senderId: { _id: userId, username: user.username },
                  },
                ],
              }
            : current
        );
        return true;
      } catch (error) {
        toast.error("Message not sent", error.message);
        return false;
      }
    },
    [thread?.id, thread?.participants, userId, user?.username, toast, getKeys]
  );

  /* ====================== realtime subscriptions ========================= */

  useEffect(() => {
    if (!socket || !userId) return undefined;

    /**
     * The payload carries the whole message, so it can be dropped straight into
     * state. This used to re-download the entire conversation *and* the whole
     * chat list on every single message, which multiplied with history length
     * and chat count.
     */
    const onReceive = async (data) => {
      const incomingChatId = String(data.chatId);
      const isMine = sameId(data.senderId, userId) || data.sender === user?.username;
      const isActive = incomingChatId === String(activeChatIdRef.current);

      if (!isMine) {
        socket.emit("message-delivered", {
          messageId: data.messageId,
          chatId: incomingChatId,
        });
      }

      // Decrypt once, then reuse for the bubble, the preview and the toast.
      const plaintext = await openSocketMessage(data, privateKey());
      /* null means "couldn't be opened". An empty string is a real, successful
         result — that's what a file sent without a caption decrypts to. */
      const undecryptable = data.encrypted && plaintext === null;
      const readable = undecryptable ? "" : plaintext ?? data.text ?? "";

      const message = {
        _id: data.messageId,
        chatId: incomingChatId,
        senderId: {
          _id: data.senderId,
          username: data.sender,
          profilePic: data.senderProfilePic || null,
        },
        text: readable,
        status: data.status || "sent",
        encrypted: Boolean(data.encrypted),
        decrypted: !undecryptable,
        decryptError: undecryptable ? "failed" : undefined,
        visibilityType: data.visibilityType || "all",
        visibleTo: data.visibleTo || [],
        forwarded: Boolean(data.forwarded),
        createdAt: data.createdAt || new Date().toISOString(),
        /* Kept alongside the envelope below, which is what unseals the bytes. */
        attachmentUrl: data.attachmentUrl || null,
        attachmentIv: data.attachmentIv || null,
        attachmentMimeType: data.attachmentMimeType || null,
        attachmentFileName: data.attachmentFileName || null,
        attachmentSize: data.attachmentSize ?? null,
        attachmentKind: data.attachmentKind || null,
        /* A call record ("Missed voice call"), written by the server when a call ends. */
        callInfo: data.callInfo || null,
        clientId: isMine ? data.clientId : undefined,
        /* An attachment is decrypted lazily, so the pieces needed to do it later
           have to survive on the message itself. */
        ciphertext: data.ciphertext,
        iv: data.iv,
        ephemeralPublicKey: data.ephemeralPublicKey,
        envelope: data.envelope,
      };

      if (isActive) insertMessage(message, { replyToId: data.replyToId });
      // It's on screen right now, so it's been seen: blue ticks for the sender immediately.
      if (isActive && !isMine && !document.hidden) {
        socket.emit("message-read", { chatId: incomingChatId });
      }

      // A call record needs no pop-up: the call itself was the notification.
      if (!isMine && !data.callInfo && (!isActive || document.hidden)) {
        const senderName = data.sender || "New message";
        const text =
          readable ||
          (data.attachmentUrl ? attachmentLabel(data) : "") ||
          (undecryptable ? "Encrypted message" : "");
        // The Android app puts it in the notification bar; elsewhere (or if that fails) a pop-up.
        showNativeMessage({
          type: "message",
          chatId: String(incomingChatId),
          title: senderName,
          body: text || "New message",
          tag: `chat:${incomingChatId}`,
        }).then((shown) => {
          if (!shown)
            toast.push({
              title: senderName,
              text,
              tone: data.restricted ? "lock" : "message",
              onClick: () => openChat({ _id: incomingChatId }),
            });
        });

        showDesktopNotification({
          title: `${senderName} · WhatsNew`,
          body: readable || (data.attachmentUrl ? attachmentLabel(data) : "") || "New message",
          icon: user?.profilePic || undefined,
        });
      }

      /* Patch the affected row; only fall back to a full reload for a chat this
         client hasn't seen yet. */
      const patched = patchChatRow(incomingChatId, {
        preview: message,
        // Like the server: a missed call is unread, a call you took isn't.
        bumpUnread: !isMine && !isActive && data.callInfo?.outcome !== "completed",
        clearUnread: isActive,
      });
      if (!patched) loadChats();
    };

    const onChatRefresh = () => loadChats();

    const onTyping = ({ chatId, username }) => {
      if (String(chatId) !== String(activeChatIdRef.current)) return;
      if (username === user?.username) return;

      setTypingNames((current) =>
        current.includes(username) ? current : [...current, username]
      );

      const timers = typingTimersRef.current;
      if (timers.has(username)) window.clearTimeout(timers.get(username));
      timers.set(
        username,
        window.setTimeout(() => {
          setTypingNames((current) => current.filter((name) => name !== username));
          timers.delete(username);
        }, 3200)
      );
    };

    const onStopTyping = ({ username } = {}) => {
      if (!username) {
        setTypingNames([]);
        return;
      }
      setTypingNames((current) => current.filter((name) => name !== username));
      const timers = typingTimersRef.current;
      if (timers.has(username)) {
        window.clearTimeout(timers.get(username));
        timers.delete(username);
      }
    };

    /** Keep the chat list's ticks on your own last message in step with receipts. */
    /** `messageIds`: only these messages (a group message turns blue once everyone has read it). */
    const patchLastStatus = (chatId, status, messageIds) => {
      setChats((current) =>
        current.map((chat) => {
          const last = chat.lastMessage;
          if (!sameId(chat, chatId) || !last || !sameId(last.senderId, userId)) return chat;
          if (messageIds && !messageIds.some((messageId) => sameId(last, messageId))) return chat;
          if (last.status === "read" || (status === "delivered" && last.status !== "sent")) return chat;
          return { ...chat, lastMessage: { ...last, status } };
        })
      );
    };

    const onDelivered = ({ chatId, messageId }) => {
      patchLastStatus(chatId, "delivered", [messageId]);
      if (String(chatId) !== String(activeChatIdRef.current)) return;
      setMessages((current) =>
        current.map((message) =>
          sameId(message, messageId) && message.status === "sent"
            ? { ...message, status: "delivered" }
            : message
        )
      );
    };

    const onRead = ({ chatId, userId: readerId, messageIds }) => {
      if (sameId(readerId, userId)) return;
      patchLastStatus(chatId, "read", messageIds);
      if (String(chatId) !== String(activeChatIdRef.current)) return;
      // `messageIds` lists what became fully read; without it (older server) it's all of them.
      const isRead = (message) => !messageIds || messageIds.some((messageId) => sameId(message, messageId));
      setMessages((current) =>
        current.map((message) =>
          sameId(message.senderId, userId) && isRead(message) ? { ...message, status: "read" } : message
        )
      );
    };

    /** Tell the author of a message that someone reacted to it, unless they're looking at it. */
    const announceReaction = ({ onScreen, title, body, type, chatId, threadId, onClick }) => {
      if (onScreen && !document.hidden) return;
      showNativeMessage({ type, chatId: String(chatId || ""), threadId, title, body, tag: threadId ? `thread:${threadId}` : `chat:${chatId}` }).then(
        (shown) => {
          if (!shown) toast.push({ title, text: body, tone: threadId ? "lock" : "message", onClick });
        }
      );
      showDesktopNotification({ title: `${title} · WhatsNew`, body });
    };

    /** Someone reacted (or took a reaction back): the open chat, the chat list, and a heads-up for the author. */
    const onReaction = async ({ chatId, messageId, messageSenderId, userId: reactorId, reactorName, reaction }) => {
      const opened = reaction ? await openReaction({ ...reaction, userId: reactorId }, privateKey()) : null;
      const emoji = opened?.emoji || null;
      const isActive = String(chatId) === String(activeChatIdRef.current);
      if (isActive) applyReaction(messageId, reactorId, emoji);

      const text = isActive ? messagesRef.current.find((message) => sameId(message, messageId))?.text || "" : "";
      setChats((current) =>
        sortChats(
          current.map((chat) => {
            if (!sameId(chat, chatId)) return chat;
            if (emoji) {
              return {
                ...chat,
                lastReaction: { userId: String(reactorId), at: new Date().toISOString(), emoji, messageId: String(messageId), text },
              };
            }
            const last = chat.lastReaction;
            return last && sameId(last.userId, reactorId) && String(last.messageId) === String(messageId)
              ? { ...chat, lastReaction: null }
              : chat;
          })
        )
      );

      if (!emoji || !sameId(messageSenderId, userId) || sameId(reactorId, userId)) return;
      const chat = chatsRef.current.find((candidate) => sameId(candidate, chatId));
      const name = reactorName || "Someone";
      announceReaction({
        onScreen: isActive,
        title: chat?.type === "group" ? `${name} · ${chat.name || "Group"}` : name,
        body: text ? `Reacted ${emoji} to "${text}"` : `Reacted ${emoji} to your message`,
        type: "message",
        chatId,
        onClick: () => openChat({ _id: chatId }),
      });
    };

    /** The same, for a reply in a private thread. */
    const onThreadReaction = async ({ threadId, chatId, chatName, messageId, messageSenderId, userId: reactorId, reactorName, reaction }) => {
      const opened = reaction ? await openReaction({ ...reaction, userId: reactorId }, privateKey()) : null;
      const emoji = opened?.emoji || null;
      const isOpen = String(threadId) === String(threadIdRef.current);
      if (isOpen) applyThreadReaction(threadId, messageId, reactorId, emoji);

      if (!emoji || !sameId(messageSenderId, userId) || sameId(reactorId, userId)) return;
      announceReaction({
        onScreen: isOpen,
        title: `${reactorName || "Someone"} · ${chatName || "Private discussion"}`,
        body: `Reacted ${emoji} to your private reply`,
        type: "thread",
        chatId,
        threadId: String(threadId),
        onClick: () => openThreadById(threadId, chatId),
      });
    };

    const onThreadMessage = (event) => {
      const { threadId, messageId } = event;
      // Our device has it: the sender's single tick becomes two (the server ignores our own).
      if (messageId) socket.emit("thread-delivered", { threadId, messageId });
      if (threadIdRef.current && String(threadId) === String(threadIdRef.current)) {
        loadThreadMessages(threadIdRef.current, { quiet: true });
        return; // on screen already
      }
      // Our own reply (from this or another device) needs no announcement.
      if (!event.senderId || sameId(event.senderId, userId)) return;

      // Mark the message it continues, if that chat is the one open.
      if (event.parentMessageId && event.chatId && sameId(event.chatId, activeChatIdRef.current)) {
        setUnreadThreads((current) => ({
          ...current,
          [event.parentMessageId]: (current[event.parentMessageId] || 0) + 1,
        }));
      }

      const title = `${event.senderName || "Someone"} · ${event.chatName || "Private discussion"}`;
      const text = privateReplyLabel(event.attachmentKind);
      showNativeMessage({
        type: "thread",
        chatId: String(event.chatId || ""),
        threadId: String(threadId),
        title,
        body: text,
        tag: `thread:${threadId}`,
      }).then((shown) => {
        if (!shown) toast.push({ title, text, tone: "lock", onClick: () => openThreadById(threadId, event.chatId) });
      });
      showDesktopNotification({ title: `${title} · WhatsNew`, body: text });
    };

    /** Thread receipts: update the open thread's ticks. */
    const setThreadStatus = (threadId, status, messageIds) => {
      if (String(threadId) !== String(threadIdRef.current)) return;
      setThread((current) =>
        current
          ? {
              ...current,
              messages: (current.messages || []).map((message) =>
                messageIds.some((messageId) => sameId(message, messageId)) && message.status !== "read"
                  ? { ...message, status }
                  : message
              ),
            }
          : current
      );
    };
    const onThreadDelivered = ({ threadId, messageId }) => setThreadStatus(threadId, "delivered", [messageId]);
    const onThreadRead = ({ threadId, messageIds }) => setThreadStatus(threadId, "read", messageIds || []);

    socket.on("receive-message", onReceive);
    socket.on("chat:refresh", onChatRefresh);
    socket.on("user-typing", onTyping);
    socket.on("user-stop-typing", onStopTyping);
    socket.on("message-delivered", onDelivered);
    socket.on("message-read", onRead);
    socket.on("message-reaction", onReaction);
    socket.on("thread:reaction", onThreadReaction);
    const onThreadDeleted = ({ threadId, messageIds }) => dropThreadMessages(threadId, messageIds || []);
    socket.on("thread:deleted", onThreadDeleted);
    socket.on("thread:message", onThreadMessage);
    socket.on("thread:delivered", onThreadDelivered);
    socket.on("thread:read", onThreadRead);

    return () => {
      socket.off("receive-message", onReceive);
      socket.off("chat:refresh", onChatRefresh);
      socket.off("user-typing", onTyping);
      socket.off("user-stop-typing", onStopTyping);
      socket.off("message-delivered", onDelivered);
      socket.off("message-read", onRead);
      socket.off("message-reaction", onReaction);
      socket.off("thread:reaction", onThreadReaction);
      socket.off("thread:deleted", onThreadDeleted);
      socket.off("thread:message", onThreadMessage);
      socket.off("thread:delivered", onThreadDelivered);
      socket.off("thread:read", onThreadRead);
    };
  }, [
    socket,
    userId,
    user?.username,
    user?.profilePic,
    toast,
    loadChats,
    loadMessages,
    loadThreadMessages,
    openChat,
    openThreadById,
    insertMessage,
    patchChatRow,
  ]);

  /* Re-join the room after a reconnect so live updates resume. */
  useEffect(() => {
    if (!socket) return undefined;
    const onConnect = () => {
      if (activeChatIdRef.current) socket.emit("join-chat", activeChatIdRef.current);
      if (threadIdRef.current) socket.emit("join-thread", threadIdRef.current);
      loadChats();
    };
    socket.on("connect", onConnect);
    return () => socket.off("connect", onConnect);
  }, [socket, loadChats]);

  useEffect(
    () => () => {
      typingTimersRef.current.forEach((timer) => window.clearTimeout(timer));
      typingTimersRef.current.clear();
    },
    []
  );

  /* Never let decrypted content linger in memory across accounts. */
  useEffect(
    () => () => {
      clearPlaintextCache();
      clearAttachmentCache();
    },
    [userId]
  );

  /* A staged file that was never sent shouldn't keep its preview blob alive. */
  useEffect(() => () => clearAttachment(), [clearAttachment]);

  /* Re-render messages once keys become available (e.g. unlocked mid-session). */
  useEffect(() => {
    if (encryption.status !== "ready") return;
    if (activeChatIdRef.current) {
      loadMessages(activeChatIdRef.current, { quiet: true });
    }
  }, [encryption.status, loadMessages]);

  /* ======================= group mutations ============================== */

  const withRefresh = useCallback(
    async (task, successMessage) => {
      try {
        const result = await task();
        await loadChats();
        if (activeChatIdRef.current) {
          await loadMessages(activeChatIdRef.current, { quiet: true });
        }
        if (successMessage) toast.success(successMessage);
        return result;
      } catch (error) {
        toast.error("Something went wrong", error.message);
        return null;
      }
    },
    [loadChats, loadMessages, toast]
  );

  const value = useMemo(
    () => ({
      /* data */
      chats,
      chatsLoading,
      activeChat,
      activeChatId,
      draftPartner,
      messages,
      messagesLoading,
      hasMoreMessages,
      loadingOlder,
      sending,
      composerText,
      setComposerText,
      replyTarget,
      setReplyTarget,
      pendingAttachment,
      pendingAttachments,
      typingNames,
      selectedMessageIds,
      selectedChatIds,
      visibility,
      scheduleDraft,
      scheduledMessages,
      thread,
      threadLoading,
      unreadThreads,

      /* chat lifecycle */
      loadChats,
      loadMessages,
      loadOlderMessages,
      retryMessage,
      discardMessage,
      reactToMessage,
      reactToThreadMessage,
      deleteThreadMessages,
      openChat,
      closeChat,
      startDraftChat,
      sendMessage,
      sendSavedSticker,
      forwardMessages,

      /* composer modifiers */
      setVisibility,
      setScheduleDraft,
      refreshScheduled,
      attachFile,
      clearAttachment,

      /* typing */
      notifyTyping,
      notifyStopTyping,

      /* selection */
      toggleMessageSelection,
      clearMessageSelection,
      deleteSelectedMessages,
      toggleChatSelection,
      clearChatSelection,
      hideSelectedChats,
      hideChats,

      /* threads */
      openThread,
      openThreadById,
      closeThread,
      sendThreadMessage,

      /* group admin */
      withRefresh,
    }),
    [
      chats,
      chatsLoading,
      activeChat,
      activeChatId,
      draftPartner,
      messages,
      messagesLoading,
      hasMoreMessages,
      loadingOlder,
      sending,
      composerText,
      replyTarget,
      pendingAttachment,
      pendingAttachments,
      typingNames,
      selectedMessageIds,
      selectedChatIds,
      visibility,
      scheduleDraft,
      scheduledMessages,
      thread,
      threadLoading,
      unreadThreads,
      loadChats,
      loadMessages,
      loadOlderMessages,
      retryMessage,
      discardMessage,
      reactToMessage,
      reactToThreadMessage,
      deleteThreadMessages,
      openChat,
      closeChat,
      startDraftChat,
      sendMessage,
      sendSavedSticker,
      forwardMessages,
      refreshScheduled,
      notifyTyping,
      notifyStopTyping,
      toggleMessageSelection,
      clearMessageSelection,
      deleteSelectedMessages,
      toggleChatSelection,
      clearChatSelection,
      hideSelectedChats,
      hideChats,
      openThread,
      openThreadById,
      closeThread,
      sendThreadMessage,
      withRefresh,
      attachFile,
      clearAttachment,
    ]
  );

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

export function useChat() {
  const ctx = useContext(ChatContext);
  if (!ctx) throw new Error("useChat must be used inside <ChatProvider>");
  return ctx;
}

/** Convenience: does this message have a restricted audience? */
export { isRestricted, chatDisplayName };
