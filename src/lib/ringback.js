/**
 * The "trring-trring" a caller hears while the other phone rings, made with Web
 * Audio so no sound file is needed: 400 + 450 Hz, on 0.4 s, off 0.2 s, on 0.4 s,
 * off 2 s (the usual ringback in India and the UK).
 *
 * @returns {() => void} stop
 */
export function startRingback() {
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!Context) return () => {};
  const audio = new Context();
  const gain = audio.createGain();
  gain.gain.value = 0;
  gain.connect(audio.destination);
  const tones = [400, 450].map((frequency) => {
    const tone = audio.createOscillator();
    tone.frequency.value = frequency;
    tone.connect(gain);
    tone.start();
    return tone;
  });

  const ring = () => {
    const t = audio.currentTime + 0.05;
    for (const [on, off] of [[0, 0.4], [0.6, 1.0]]) {
      gain.gain.setValueAtTime(0.12, t + on);
      gain.gain.setValueAtTime(0, t + off);
    }
  };
  audio.resume?.().catch(() => {});
  ring();
  const timer = window.setInterval(ring, 3000);

  return () => {
    window.clearInterval(timer);
    tones.forEach((tone) => tone.stop());
    audio.close().catch(() => {});
  };
}
