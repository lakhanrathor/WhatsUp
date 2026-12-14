import Icon from "../ui/Icon";
import { playSong, thumbOf, useCurrentSong } from "../../lib/music";

/** The song list under the search bar in the Music tab. */
export default function MusicResults({ state, onShare }) {
  const current = useCurrentSong();
  const { status, songs, error, searched } = state;

  if (status === "loading") {
    return (
      <div className="empty-state">
        <span className="spinner" />
      </div>
    );
  }

  if (status === "error" || !songs.length) {
    return (
      <div className="empty-state">
        <span className="empty-state__icon">
          <Icon name="music" size={22} />
        </span>
        <span className="empty-state__title">
          {status === "error" ? "Couldn't search" : searched ? "No songs found" : "Search for music"}
        </span>
        <span className="empty-state__text">
          {status === "error"
            ? error
            : searched
              ? `Nothing found for "${searched}". Try another name.`
              : "Type a song or an artist and press Enter. It plays here while you chat."}
        </span>
      </div>
    );
  }

  return songs.map((song) => {
    const playing = current?.id === song.id;
    return (
      <div key={song.id} className={`song-row ${playing ? "song-row--playing" : ""}`}>
        <button type="button" className="song-row__main" onClick={() => playSong(song, songs)}>
          <img className="song-row__thumb" src={thumbOf(song.id)} alt="" loading="lazy" />
          <span className="song-row__body">
            <span className="song-row__title">{song.title}</span>
            <span className="song-row__meta">
              {playing && <Icon name="music" size={12} />}
              {song.channel}
            </span>
          </span>
        </button>
        <button
          type="button"
          className="icon-btn icon-btn--sm"
          onClick={() => onShare(song)}
          aria-label={`Send "${song.title}" to a chat`}
          title="Send to a chat"
        >
          <Icon name="send" size={15} />
        </button>
      </div>
    );
  });
}
