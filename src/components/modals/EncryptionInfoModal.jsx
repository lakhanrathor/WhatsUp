import { useEffect, useState } from "react";
import Modal from "../ui/Modal";
import Avatar from "../ui/Avatar";
import Icon from "../ui/Icon";
import { useAuth } from "../../context/AuthContext";
import { keyFingerprint, safetyNumber } from "../../lib/crypto";
import { encryptionStatusFor } from "../../lib/messageCrypto";
import { activeMembersOf, chatDisplayName, chatPartner } from "../../lib/chat";
import { id, sameId } from "../../lib/format";

/**
 * "Verify security code" — the screen that lets people confirm nobody swapped
 * their keys, plus a plain explanation of what encryption does here.
 *
 * Direct chats get one shared number both sides can read aloud. Groups list each
 * member's own key fingerprint, since a single number would change every time
 * the membership does.
 */
export default function EncryptionInfoModal({ open, onClose, chat, userId }) {
  const { getKeys } = useAuth();
  const [code, setCode] = useState("");
  const [fingerprints, setFingerprints] = useState({});

  const status = encryptionStatusFor(chat, userId, getKeys());
  const isGroup = chat?.type === "group";
  const members = activeMembersOf(chat);
  const partner = chat ? chatPartner(chat, userId) : null;

  useEffect(() => {
    if (!open || !chat) return;

    let cancelled = false;

    (async () => {
      const keys = members.map((member) => member.publicKey).filter(Boolean);

      if (!isGroup) {
        const shared = await safetyNumber(keys);
        if (!cancelled) setCode(shared);
        return;
      }

      const entries = await Promise.all(
        members.map(async (member) => [
          id(member),
          member.publicKey ? await keyFingerprint(member.publicKey) : "",
        ])
      );
      if (!cancelled) setFingerprints(Object.fromEntries(entries));
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, id(chat), isGroup, members.length]);

  if (!chat) return null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="End-to-end encryption"
      desc={chatDisplayName(chat, userId)}
      icon="shieldLock"
      iconTone={status.encrypted ? "brand" : "lock"}
      width="480px"
      footer={
        <button type="button" className="btn btn--secondary btn--block" onClick={onClose}>
          Close
        </button>
      }
    >
      {/* ---- current state, stated honestly ---- */}
      <div
        className={`composer__banner ${
          status.encrypted ? "composer__banner--schedule" : "composer__banner--lock"
        }`}
        style={{ margin: 0 }}
      >
        <Icon name={status.encrypted ? "lock" : "info"} size={14} />
        <span className="composer__banner-text" style={{ whiteSpace: "normal" }}>
          {status.encrypted
            ? `Messages ${isGroup ? "in this group" : "in this chat"} are end-to-end encrypted.`
            : status.reason || "This conversation isn't encrypted."}
        </span>
      </div>

      <div className="modal__stack">
        <span className="modal__section-label">What this means</span>
        <ul className="info-list">
          <li>
            <Icon name="lock" size={14} />
            <span>
              Messages are locked on your device before they are sent, and only
              unlocked on the devices of the people in this conversation.
            </span>
          </li>
          <li>
            <Icon name="shieldLock" size={14} />
            <span>
              The server stores scrambled text and holds no key, so nobody running
              it can read your messages.
            </span>
          </li>
          {isGroup && (
            <li>
              <Icon name="eyeOff" size={14} />
              <span>
                When you limit a message to some members, only those people get a
                key for it — the others cannot read it even in principle.
              </span>
            </li>
          )}
          <li>
            <Icon name="key" size={14} />
            <span>
              Your key is protected by your password. Nobody, including the server,
              can unlock it without that password.
            </span>
          </li>
        </ul>
      </div>

      {/* ---- verification ---- */}
      {status.encrypted && (
        <div className="modal__stack">
          <span className="modal__section-label">
            {isGroup ? "Member key fingerprints" : "Security code"}
          </span>

          {!isGroup ? (
            <>
              <div className="safety-code">{code || "…"}</div>
              <p className="modal__desc" style={{ marginTop: 0 }}>
                You and {partner?.username || "your contact"} see the same code. Compare
                it in person or over a call — if it matches, no one has tampered with
                your keys.
              </p>
            </>
          ) : (
            <>
              <div className="user-list user-list--scroll">
                {members.map((member) => (
                  <div className="user-row" key={id(member)}>
                    <Avatar
                      name={member.username}
                      src={member.profilePic}
                      seed={id(member)}
                      size={36}
                    />
                    <span className="user-row__body">
                      <span className="user-row__name">
                        {member.username}
                        {sameId(member, userId) && (
                          <span className="badge badge--muted">You</span>
                        )}
                      </span>
                      <span className="key-fingerprint" style={{ marginTop: 4 }}>
                        {fingerprints[id(member)] || "…"}
                      </span>
                    </span>
                  </div>
                ))}
              </div>
              <p className="modal__desc" style={{ marginTop: 0 }}>
                Ask a member to read their own fingerprint from their Settings screen.
                If it matches what you see here, their key is genuine.
              </p>
            </>
          )}
        </div>
      )}

      <p className="modal__desc" style={{ paddingBottom: "var(--sp-4)" }}>
        This app runs in your browser, so these protections apply to the version you
        have loaded right now.
      </p>
    </Modal>
  );
}
