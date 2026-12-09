import Avatar from "../ui/Avatar";
import Icon from "../ui/Icon";
import Modal from "../ui/Modal";
import { useChat } from "../../context/ChatContext";
import { useLive } from "../../context/LiveContext";

/** "X wants to turn on video chat": share my video too, just watch, or not now. */
export default function LiveRequest() {
  const { live, acceptLive, declineLive } = useLive();
  const { openChat } = useChat();
  const open = live?.status === "incoming";
  const name = live?.peerUser?.username || "Someone";

  const accept = (share) => {
    openChat({ _id: live.chatId }); // the video plays behind that chat
    acceptLive(share);
  };

  return (
    <Modal
      open={open}
      onClose={declineLive}
      closeOnBackdrop={false}
      icon="live"
      title="Video chat"
      desc={`${name} wants to turn on video in your chat. No sound: just video behind your messages.`}
      width="420px"
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={declineLive}>
            Not now
          </button>
          <button type="button" className="btn btn--secondary" onClick={() => accept(false)}>
            <Icon name="eye" size={16} />
            Just watch
          </button>
          <button type="button" className="btn btn--primary" onClick={() => accept(true)} data-autofocus>
            <Icon name="video" size={16} />
            Share my video too
          </button>
        </>
      }
    >
      {open && (
        <div className="live-request">
          <Avatar name={name} src={live.peerUser?.profilePic} seed={String(live.peerUser?._id)} size={64} />
          <p>Nothing is shared until you choose. You can turn your camera on or off, or stop, at any time.</p>
        </div>
      )}
    </Modal>
  );
}
