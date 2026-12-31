import { useEffect, useMemo, useState } from "react";
import ChatListItem from "./ChatListItem";
import ProfileRow from "./ProfileRow";
import Icon from "../ui/Icon";
import MusicResults from "../music/MusicResults";
import { searchSongs } from "../../lib/music";
import { useAuth } from "../../context/AuthContext";
import { useChat } from "../../context/ChatContext";
import { useDialog } from "../../context/DialogContext";
import { useSocket } from "../../context/SocketContext";
import { chatDisplayName, sortChats } from "../../lib/chat";
import { id, sameId } from "../../lib/format";

function ChatSkeleton() {
  return (
    <div className="chat-skeleton" aria-hidden="true">
      <div className="skeleton" style={{ width: 46, height: 46, borderRadius: 999 }} />
      <div className="chat-skeleton__lines">
        <div className="skeleton" style={{ width: "48%", height: 11 }} />
        <div className="skeleton" style={{ width: "76%", height: 10 }} />
      </div>
    </div>
  );
}

export default function Sidebar({ onNewChat, onNewGroup, onOpenSettings, onShareSong }) {
  const { user } = useAuth();
  const { isOnline } = useSocket();
  const dialog = useDialog();
  const {
    chats,
    chatsLoading,
    activeChatId,
    openChat,
    selectedChatIds,
    toggleChatSelection,
    clearChatSelection,
    hideSelectedChats,
  } = useChat();

  const [query, setQuery] = useState(""); // chats
  const [songQuery, setSongQuery] = useState(""); // Music tab: its own text, so the tabs don't share it
  const [filter, setFilter] = useState("all"); // all | unread | groups | music
  const [music, setMusic] = useState({ status: "idle", songs: [], error: "", searched: "" });
  const musicMode = filter === "music";
  const shown = musicMode ? songQuery : query;

  /* Only on Enter, never per keystroke: the free quota is about 100 searches a day. */
  const findSongs = async (text) => {
    const q = text.trim();
    if (!q) return;
    setMusic((m) => ({ ...m, status: "loading" }));
    try {
      setMusic({ status: "done", songs: await searchSongs(q), error: "", searched: q });
    } catch (error) {
      setMusic({ status: "error", songs: [], error: error.message, searched: q });
    }
  };

  const openMusic = () => {
    setFilter("music");
    setSongQuery(query);
    setQuery("");
    findSongs(query);
  };

  const selectionMode = selectedChatIds.length > 0;

  const visibleChats = useMemo(() => {
    const needle = query.trim().toLowerCase();

    let list = chats;

    if (filter === "unread") {
      list = list.filter((chat) => Number(chat.unreadCounts?.[user.id] || 0) > 0);
    } else if (filter === "groups") {
      list = list.filter((chat) => chat.type === "group");
    }

    if (needle) {
      list = list.filter((chat) => {
        const name = chatDisplayName(chat, user.id).toLowerCase();
        const lastText = (chat.lastMessage?.text || "").toLowerCase();
        const memberHit = (chat.members || []).some((member) =>
          (member.username || "").toLowerCase().includes(needle)
        );
        return name.includes(needle) || lastText.includes(needle) || memberHit;
      });
    }

    return sortChats(list);
  }, [chats, query, filter, user.id]);

  const unreadTotal = useMemo(
    () =>
      chats.reduce((sum, chat) => sum + Number(chat.unreadCounts?.[user.id] || 0), 0),
    [chats, user.id]
  );

  // The unread count on the installed desktop app's icon (not in the Android app: it has its own).
  useEffect(() => {
    if (!navigator.setAppBadge) return;
    (unreadTotal > 0 ? navigator.setAppBadge(unreadTotal) : navigator.clearAppBadge()).catch(() => {});
  }, [unreadTotal]);

  const confirmDelete = async () => {
    const count = selectedChatIds.length;
    const ok = await dialog.confirm({
      title: `Remove ${count} ${count === 1 ? "chat" : "chats"}?`,
      message:
        "The conversation disappears from your list. It comes back if someone sends a new message.",
      confirmLabel: "Remove",
      tone: "danger",
      icon: "trash",
    });
    if (ok) hideSelectedChats();
  };

  return (
    <aside className="app__sidebar">
      <ProfileRow onOpenSettings={onOpenSettings} />

      <div className="side-tools">
        <form
          className="input-wrap"
          onSubmit={(event) => {
            event.preventDefault();
            if (musicMode) findSongs(songQuery);
          }}
        >
          <span className="input-wrap__icon">
            <Icon name={musicMode ? "music" : "search"} size={16} />
          </span>
          <input
            className="input input--with-icon"
            style={{ height: 40, paddingRight: shown ? 40 : undefined }}
            type="search"
            value={shown}
            enterKeyHint={musicMode ? "search" : undefined}
            placeholder={musicMode ? "Search songs or artists" : "Search chats and people"}
            aria-label={musicMode ? "Search songs" : "Search chats"}
            onChange={(event) => (musicMode ? setSongQuery : setQuery)(event.target.value)}
          />
          {shown && (
            <button
              type="button"
              className="icon-btn icon-btn--sm input-wrap__action"
              onClick={() => (musicMode ? setSongQuery : setQuery)("")}
              aria-label="Clear search"
            >
              <Icon name="close" size={15} />
            </button>
          )}
        </form>

        <div className="side-actions">
          <button type="button" className="side-action side-action--primary" onClick={onNewChat}>
            <Icon name="compose" size={16} />
            <span className="side-action__label">New chat</span>
          </button>
          <button type="button" className="side-action" onClick={onNewGroup}>
            <Icon name="users" size={16} />
            <span className="side-action__label">New group</span>
          </button>
          <button
            type="button"
            className="side-action"
            onClick={onOpenSettings}
            style={{ flex: "0 0 40px" }}
            aria-label="Settings"
            title="Settings"
          >
            <Icon name="settings" size={16} />
          </button>
        </div>

        <div className="seg" style={{ alignSelf: "flex-start" }}>
          {[
            { key: "all", label: "All" },
            { key: "unread", label: unreadTotal ? `Unread · ${unreadTotal}` : "Unread" },
            { key: "groups", label: "Groups" },
            { key: "music", label: "Music" },
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              className={`seg__btn ${filter === tab.key ? "seg__btn--active" : ""}`}
              onClick={() => setFilter(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {selectionMode && (
        <div className="selection-bar">
          <span className="selection-bar__count">
            {selectedChatIds.length} selected
          </span>
          <button type="button" className="btn btn--sm btn--danger-soft" onClick={confirmDelete}>
            <Icon name="trash" size={14} />
            Remove
          </button>
          <button type="button" className="btn btn--sm btn--ghost" onClick={clearChatSelection}>
            Cancel
          </button>
        </div>
      )}

      <div className="chat-list scroll-y">
        {musicMode ? (
          <MusicResults state={music} onShare={onShareSong} />
        ) : chatsLoading ? (
          Array.from({ length: 7 }).map((_, index) => <ChatSkeleton key={index} />)
        ) : visibleChats.length === 0 ? (
          <div className="empty-state">
            <span className="empty-state__icon">
              <Icon name={query ? "search" : "bubbles"} size={22} />
            </span>
            <span className="empty-state__title">
              {query
                ? "No matches"
                : filter === "unread"
                  ? "Nothing unread"
                  : filter === "groups"
                    ? "No groups yet"
                    : "No conversations yet"}
            </span>
            <span className="empty-state__text">
              {query
                ? `Nothing matches "${query.trim()}". Try a different name.`
                : filter === "all"
                  ? "Start a chat or create a group to get going."
                  : "Switch back to All to see every conversation."}
            </span>
            {query && (
              <button type="button" className="btn btn--secondary btn--sm" onClick={openMusic}>
                <Icon name="music" size={14} />
                Search songs instead
              </button>
            )}
            {!query && filter === "all" && (
              <button type="button" className="btn btn--secondary btn--sm" onClick={onNewChat}>
                <Icon name="compose" size={14} />
                Start a chat
              </button>
            )}
          </div>
        ) : (
          <>
          {query.trim() && (
            <button type="button" className="song-search-hint" onClick={openMusic}>
              <Icon name="music" size={16} />
              <span>Search songs for &ldquo;{query.trim()}&rdquo;</span>
            </button>
          )}
          {visibleChats.map((chat) => (
            <ChatListItem
              key={id(chat)}
              chat={chat}
              userId={user.id}
              active={sameId(chat, activeChatId)}
              selected={selectedChatIds.includes(id(chat))}
              selectionMode={selectionMode}
              isOnline={isOnline}
              onOpen={() => openChat(chat)}
              onToggleSelect={() => toggleChatSelection(id(chat))}
            />
          ))}
          </>
        )}
      </div>
    </aside>
  );
}
