import { useCallback, useEffect, useRef, useState } from "react";
import Sidebar from "../components/sidebar/Sidebar";
import ChatView from "../components/chat/ChatView";
import ThreadPanel from "../components/thread/ThreadPanel";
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
import { useToast } from "../context/ToastContext";
import { useIsMobile, useViewportHeight } from "../hooks";

export default function ChatApp() {
  const { user } = useAuth();
  const toast = useToast();
  const isMobile = useIsMobile();
  useViewportHeight();

  const {
    activeChat,
    activeChatId,
    draftPartner,
    closeChat,
    thread,
    setComposerText,
    setScheduleDraft,
    composerText,
  } = useChat();

  const [modal, setModal] = useState(null);
  const [pickerMode, setPickerMode] = useState("add");
  /** Messages queued for the forward picker. */
  const [forwarding, setForwarding] = useState([]);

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

  const closeModal = useCallback(() => setModal(null), []);

  const openForward = useCallback((messageIds) => {
    setForwarding(messageIds.map(String));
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
      />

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
