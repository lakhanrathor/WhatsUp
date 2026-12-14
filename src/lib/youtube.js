/**
 * YouTube's official IFrame Player API, loaded once from YouTube itself. It's
 * what lets the app read where a song is and play, pause or jump it (needed for
 * listening together); a plain embedded player can't be controlled.
 */
let loading = null;

export function loadYouTube() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previous?.();
      resolve(window.YT);
    };
    const script = document.createElement("script");
    script.src = "https://www.youtube.com/iframe_api";
    script.async = true;
    script.onerror = () => {
      loading = null; // try again next time
      reject(new Error("Couldn't load YouTube's player."));
    };
    document.head.appendChild(script);
  });
  return loading;
}

/** YT.PlayerState values, by name. */
export const PLAYING = 1;
export const PAUSED = 2;
export const ENDED = 0;
export const BUFFERING = 3;
