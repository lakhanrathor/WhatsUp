import { useCallback, useEffect, useRef, useState } from "react";
import { enableWebPush, onNotificationOpen } from "../lib/webPush";
import { notificationsEnabled } from "../lib/prefs";
import { App as NativeApp } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import Sidebar from "../components/sidebar/Sidebar";
import ChatView from "../components/chat/ChatView";
import ThreadPanel from "../components/thread/ThreadPanel";
import LiveRequest from "../components/chat/LiveRequest";
import MiniPlayer from "../components/music/MiniPlayer";
import AudienceModal from "../components/modals/AudienceModal";
import EncryptionInfoModal from "../components/modals/EncryptionInfoModal";
import ForwardModal from "../components/modals/ForwardModal";
import GroupInfoModal from "../components/modals/GroupInfoModal";
import MemberPickerModal from "../components/modals/MemberPickerModal";
import NewChatModal from "../components/modals/NewChatModal";
import NewGroupModal from "../components/modals/NewGroupModal";
import PermissionModal from "../components/modals/PermissionModal";
import ScheduleModal from "../components/modals/ScheduleModal";
import ScheduledListModal from "../components/modals/ScheduledListModal";
import SettingsModal from "../components/modals/SettingsModal";
import { useAuth } from "../context/AuthContext";
import { useChat } from "../context/ChatContext";
import { usePhotoViewer } from "../context/PhotoViewerContext";
import { useToast } from "../context/ToastContext";
import { useIsMobile, useViewportHeight } from "../hooks";
import { startPush } from "../lib/push";
import { onCallAction, setCallAuth } from "../lib/callActions";
import { checkForAppUpdate } from "../lib/appUpdate";
import { useDialog } from "../context/DialogContext";
import { songText } from "../lib/music";
import NearbyRequests from "../components/nearby/NearbyRequests";

export default function ChatApp() {
  const { user } = useAuth();
  const toast = useToast();
  const { closePhoto } = usePhotoViewer();
  const isMobile = useIsMobile();
  useViewportHeight();

  const {
    activeChat,
    activeChatId,
    draftPartner,
    closeChat,
    thread,
    closeThread,
    openChat,
    openThreadById,
    setComposerText,
    setScheduleDraft,
    composerText,
  } = useChat();

  /* ---- Android app: offer a newer APK (rare: only native-shell changes need one) ---- */
  const dialog = useDialog();
  const updatePromptOpen = useRef(false);
  /** Ask once at a time: on a fresh open, and when an "Update available" notification arrives or is tapped. */
  const promptUpdate = useCallback(async () => {
    if (updatePromptOpen.current) return;
    updatePromptOpen.current = true;
    try {
      const update = await checkForAppUpdate();
      if (!update) return;
      const ok = await dialog.confirm({
        title: `Update available: WhatsNew ${update.version}`,
        message: `${update.notes ? `What's new: ${update.notes}. ` : ""}It installs over this one; you stay signed in.`,
        confirmLabel: "Update",
        cancelLabel: "Later",
      });
      // An external link: the app hands it to the browser, which downloads the APK.
      if (ok) window.location.href = update.url; // "Later" asks again on the next fresh open
    } catch {
      /* no prompt this time */
    } finally {
      updatePromptOpen.current = false;
    }
  }, [dialog]);

  /* ---- Android app: push notifications; a tap opens that chat or private thread ---- */
  const openChatRef = useRef(openChat);
  openChatRef.current = openChat;
  const openThreadRef = useRef(openThreadById);
  openThreadRef.current = openThreadById;
  const promptUpdateRef = useRef(promptUpdate);
  promptUpdateRef.current = promptUpdate;

  useEffect(() => {
    let stop = () => {};
    let cancelled = false;
    setCallAuth(user?.token); // lets Decline and delivery reports work with the app closed
    // Tapping a message notification the phone showed itself (v1.0.6+) opens that chat.
    let stopTaps = () => {};
    onCallAction((action) => {
      if (action.action !== "chat") return;
      if (action.threadId) openThreadRef.current(action.threadId, action.chatId); // v1.0.7+
      else if (action.chatId) openChatRef.current({ _id: action.chatId });
    }).then((cleanup) => {
      if (cancelled) cleanup();
      else stopTaps = cleanup;
    });
    // Website / desktop app: keep this browser's push subscription fresh, and open what a notification points at.
    if (notificationsEnabled()) enableWebPush();
    const stopWebTaps = onNotificationOpen(({ chatId, threadId }) => {
      if (threadId) openThreadRef.current(threadId, chatId);
      else if (chatId) openChatRef.current({ _id: chatId });
    });
    startPush(
      (data) => {
        // Calls need nothing here: the server re-sends a ringing call as soon as we connect.
        if (data.type === "thread" && data.threadId) openThreadRef.current(data.threadId, data.chatId);
        else if (data.type === "message" && data.chatId) openChatRef.current({ _id: data.chatId });
        else if (data.type === "update") promptUpdateRef.current();
      },
      (data) => {
        // Arrived while the app is open: Android shows nothing, so ask right here.
        if (data.type === "update") promptUpdateRef.current();
      }
    )
      .then((cleanup) => {
        if (cancelled) cleanup();
        else stop = cleanup;
      })
      .catch((error) => console.warn("Push setup failed", error));
    return () => {
      cancelled = true;
      stop();
      stopTaps();
      stopWebTaps();
    };
  }, [user?.id]);

  useEffect(() => {
    promptUpdate();
  }, [promptUpdate]);

  const [modal, setModal] = useState(null);
  const [pickerMode, setPickerMode] = useState("add");
  /** Messages queued for the forward picker. */
  const [forwarding, setForwarding] = useState([]);
  /** A song's message text, when the forward picker is sharing a song instead. */
  const [sharing, setSharing] = useState(null);

  const chatOpen = Boolean(activeChatId || draftPartner);
  const pushedHistoryRef = useRef(false);

  /* ---- Android/iOS back button closes the open chat instead of the app ---- */
  useEffect(() => {
    if (!isMobile || !chatOpen) return undefined;

    window.history.pushState({ whatsupChat: true }, "");
    pushedHistoryRef.current = true;

    const onPopState = () => {
      pushedHistoryRef.current = false;
      closeChat();
    };

    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [isMobile, chatOpen, closeChat]);

  /** Back from the chat pane — routes through history so the stack stays sane. */
  const requestCloseChat = useCallback(() => {
    if (isMobile && pushedHistoryRef.current) {
      window.history.back();
      return;
    }
    closeChat();
  }, [isMobile, closeChat]);

  /* ---- Android app: hardware back closes the top-most layer, then minimizes ---- */
  const backRef = useRef(null);
  backRef.current = () => {
    // The photo viewer sits above everything (it flags itself on <html> while open).
    if (document.documentElement.dataset.lightbox === "open") closePhoto();
    else if (modal) setModal(null);
    else if (thread) closeThread();
    else if (chatOpen) requestCloseChat();
    else NativeApp.minimizeApp(); // like WhatsApp: leave the app running, don't exit
  };

  /* ---- Keyboard: Escape closes the thread, then the chat ---- */
  // On window, so dialogs, menus, pickers and the photo viewer (document listeners that stop it) go first.
  const escapeRef = useRef(null);
  escapeRef.current = () => {
    if (thread) closeThread();
    else if (chatOpen) requestCloseChat();
  };

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === "Escape" && !event.isComposing) escapeRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return undefined;
    const listener = NativeApp.addListener("backButton", () => backRef.current());
    return () => {
      listener.then((handle) => handle.remove());
    };
  }, []);

  const closeModal = useCallback(() => setModal(null), []);

  const openForward = useCallback((messageIds) => {
    setForwarding(messageIds.map(String));
    setSharing(null);
    setModal("forward");
  }, []);

  const shareSong = useCallback((song) => {
    setSharing(songText(song));
    setModal("forward");
  }, []);

  const openMemberPicker = useCallback((mode) => {
    setPickerMode(mode);
    setModal("memberPicker");
  }, []);

  const editScheduled = useCallback(
    (message) => {
      setComposerText(message.text);
      setScheduleDraft({ when: message.scheduledFor, editingId: message._id });
      setModal("schedule");
    },
    [setComposerText, setScheduleDraft]
  );

  const scheduleAnother = useCallback(() => {
    if (!composerText.trim()) {
      setModal(null);
      toast.info("Type your message first", "Then pick when it should be delivered.");
      return;
    }
    setScheduleDraft(null);
    setModal("schedule");
  }, [composerText, setScheduleDraft, toast]);

  const appClasses = [
    "app",
    chatOpen ? "app--chat-open" : "",
    thread ? "app--thread-open" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={appClasses}>
      <Sidebar
        onNewChat={() => setModal("newChat")}
        onNewGroup={() => setModal("newGroup")}
        onOpenSettings={() => setModal("settings")}
        onShareSong={shareSong}
      />

      <ChatView
        userId={user.id}
        showBack={isMobile}
        onBack={requestCloseChat}
        onNewChat={() => setModal("newChat")}
        onNewGroup={() => setModal("newGroup")}
        onOpenAudience={() => setModal("audience")}
        onOpenGroupInfo={() => setModal("groupInfo")}
        onOpenSchedule={() => setModal("schedule")}
        onOpenScheduledList={() => setModal("scheduledList")}
        onOpenEncryptionInfo={() => setModal("encryption")}
        onForwardMessages={openForward}
      />

      {thread && <ThreadPanel />}

      {/* ---------------------------- dialogs ---------------------------- */}

      <NewChatModal open={modal === "newChat"} onClose={closeModal} />
      <NewGroupModal open={modal === "newGroup"} onClose={closeModal} />
      <SettingsModal open={modal === "settings"} onClose={closeModal} />
      <NearbyRequests />

      {activeChat?.type === "group" && (
        <>
          <AudienceModal open={modal === "audience"} onClose={closeModal} />

          <GroupInfoModal
            open={modal === "groupInfo"}
            onClose={closeModal}
            onOpenPermissions={() => setModal("permissions")}
            onOpenMemberPicker={openMemberPicker}
            onOpenEncryptionInfo={() => setModal("encryption")}
          />

          <PermissionModal
            open={modal === "permissions"}
            onClose={() => setModal("groupInfo")}
            onNeedMembers={(mode) => openMemberPicker(`permission-${mode}`)}
          />

          <MemberPickerModal
            mode={pickerMode}
            open={modal === "memberPicker"}
            onClose={() => setModal("groupInfo")}
            onDone={() => setModal("groupInfo")}
          />
        </>
      )}

      {/* Any chat type — not just groups. */}
      <EncryptionInfoModal
        open={modal === "encryption"}
        onClose={closeModal}
        chat={activeChat}
        userId={user.id}
      />

      <ForwardModal
        open={modal === "forward"}
        onClose={closeModal}
        messageIds={forwarding}
        shareText={sharing}
      />

      <MiniPlayer onShare={shareSong} />

      {/* "X wants to turn on video chat", wherever you are in the app. */}
      <LiveRequest />

      <ScheduleModal open={modal === "schedule"} onClose={closeModal} />

      <ScheduledListModal
        open={modal === "scheduledList"}
        onClose={closeModal}
        onEdit={editScheduled}
        onScheduleAnother={scheduleAnother}
      />
    </div>
  );
}
