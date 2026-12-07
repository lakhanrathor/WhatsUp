import { useCallback, useState } from "react";
import { createPortal } from "react-dom";
import Avatar from "../ui/Avatar";
import Icon from "../ui/Icon";
import EmojiPicker from "./EmojiPicker";
import { sameId } from "../../lib/format";
import { useDismiss } from "../../hooks";

/** The quick reactions offered when you hold a message; "+" opens every emoji. */
const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

function reactorName(memberId, people, userId) {
  if (sameId(memberId, userId)) return "You";
  const person = (people || []).find((candidate) => sameId(candidate, memberId));
  return person?.username || "Someone";
}

/** [{ emoji, count, mine, names }] in first-reacted order, for the chips under a bubble. */
function groupReactions(reactions, people, userId) {
  const groups = new Map();
  (reactions || []).forEach((reaction) => {
    const group = groups.get(reaction.emoji) || { emoji: reaction.emoji, count: 0, mine: false, names: [] };
    group.count += 1;
    group.mine ||= sameId(reaction.userId, userId);
    group.names.push(reactorName(reaction.userId, people, userId));
    groups.set(reaction.emoji, group);
  });
  return [...groups.values()];
}

/* Taps inside these mustn't reach the message row, which would toggle the selection. */
const stop = (event) => event.stopPropagation();

/**
 * Everything reactions draw around one bubble: the quick bar (when `showBar`),
 * the full picker behind "+", the chips under the bubble, and the list of who
 * reacted that a chip opens. With `onDelete`, the bar also gets a delete button
 * (private threads have no select mode to delete from). Place it inside the positioned stack that holds
 * the bubble. `people` (chat members or thread participants) names reactors.
 */
export default function MessageReactions({ message, people, userId, canReact, showBar, onCloseBar, onReact, onDelete }) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const closePicker = useCallback(() => setPickerOpen(false), []);
  const [whoOpen, setWhoOpen] = useState(false);
  const closeWho = useCallback(() => setWhoOpen(false), []);
  const barVisible = (canReact || Boolean(onDelete)) && showBar && !pickerOpen;
  const barRef = useDismiss(barVisible, onCloseBar);
  const whoRef = useDismiss(whoOpen, closeWho);

  const reactions = message.reactions || [];
  const myReaction = reactions.find((reaction) => sameId(reaction.userId, userId))?.emoji;
  const groups = groupReactions(reactions, people, userId);

  const react = (emoji) => {
    onCloseBar?.();
    setPickerOpen(false);
    onReact(message, emoji);
  };

  return (
    <>
      {barVisible && (
        <div
          className="reaction-bar"
          ref={barRef}
          role="toolbar"
          aria-label="React to this message"
          onClick={stop}
          onPointerDown={stop}
        >
          {canReact && QUICK_REACTIONS.map((emoji) => (
            <button
              type="button"
              key={emoji}
              className={`reaction-bar__btn ${myReaction === emoji ? "reaction-bar__btn--mine" : ""}`}
              onClick={() => react(emoji)}
              aria-label={myReaction === emoji ? `Remove ${emoji} reaction` : `React with ${emoji}`}
              aria-pressed={myReaction === emoji}
            >
              {emoji}
            </button>
          ))}
          {canReact && (
            <button
              type="button"
              className="reaction-bar__btn reaction-bar__btn--more"
              onClick={() => setPickerOpen(true)}
              aria-label="More reactions"
              title="More reactions"
            >
              <Icon name="plus" size={20} />
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              className="reaction-bar__btn reaction-bar__btn--more"
              onClick={() => {
                onCloseBar?.();
                onDelete(message);
              }}
              aria-label="Delete this message"
              title="Delete"
            >
              <Icon name="trash" size={18} />
            </button>
          )}
        </div>
      )}

      {pickerOpen &&
        createPortal(
          /* A portal still bubbles React events up to the row. */
          <div className="reaction-picker" onClick={stop} onPointerDown={stop}>
            <EmojiPicker open onClose={closePicker} onPick={react} />
          </div>,
          document.body
        )}

      {groups.length > 0 && (
        <div className="reactions">
          {groups.map((group) => (
            <button
              type="button"
              key={group.emoji}
              className={`reactions__chip ${group.mine ? "reactions__chip--mine" : ""}`}
              onClick={(event) => {
                event.stopPropagation();
                setWhoOpen(true);
              }}
              onPointerDown={stop}
              title={group.names.join(", ")}
              aria-label={`${group.emoji} ${group.count}: ${group.names.join(", ")}`}
            >
              <span className="reactions__emoji">{group.emoji}</span>
              {group.count > 1 && <span className="reactions__count">{group.count}</span>}
            </button>
          ))}

          {/* Centred over everything: under the bubble it was cut off near the bottom of the chat. */}
          {whoOpen &&
            createPortal(
          <div className="reaction-picker reaction-picker--sheet" onClick={stop} onPointerDown={stop}>
            <div className="reactors" ref={whoRef} role="dialog" aria-label="Reactions">
              <span className="reactors__grip" aria-hidden="true" />
              <div className="reactors__head">
                <span>Reactions</span>
                <span className="reactors__count">{reactions.length}</span>
                <span className="reactors__summary" aria-hidden="true">
                  {groups.map((group) => group.emoji).join(" ")}
                </span>
              </div>
              {[...reactions]
                .sort((a, b) => sameId(b.userId, userId) - sameId(a.userId, userId)) // yours first
                .map((reaction) => {
                  const mine = sameId(reaction.userId, userId);
                  const person = (people || []).find((candidate) => sameId(candidate, reaction.userId));
                  const name = reactorName(reaction.userId, people, userId);
                  return (
                    <button
                      type="button"
                      key={String(reaction.userId)}
                      className="reactors__row"
                      disabled={!mine || !canReact}
                      onClick={() => {
                        setWhoOpen(false);
                        onReact(message, reaction.emoji); // the same emoji again takes it back
                      }}
                    >
                      <Avatar
                        name={person?.username || name}
                        src={person?.profilePic}
                        seed={String(reaction.userId)}
                        size={36}
                      />
                      <span className="reactors__name">
                        {name}
                        {mine && canReact && <small>Tap to remove</small>}
                      </span>
                      <span className="reactors__emoji">{reaction.emoji}</span>
                    </button>
                  );
                })}
            </div>
          </div>,
              document.body
            )}
        </div>
      )}
    </>
  );
}
