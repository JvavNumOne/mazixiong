const sr = 16000;
const TAU = Math.PI * 2;
const soundBank = new Map();
const audioSecond = (n) => Math.round(n * sr);
const newTrack = (dur) => new Float32Array(audioSecond(dur));
function score(index) {
  const k = 'score' + index;
  if (soundBank.has(k)) return soundBank.get(k);
  const data = newTrack(124),
    pace = index === 0 ? 1.6 : 1.12;
  const notes =
    index === 0
      ? [50, 57, 65, 64, 53, 60, 67, 65, 48, 55, 62, 60, 45, 52, 60, 55]
      : [57, 64, 72, 71, 53, 60, 69, 67, 50, 57, 65, 64, 52, 59, 67, 64];
  for (let n = 0; n * pace < 124; n++) {
    let f = 440 * Math.pow(2, (notes[n % notes.length] - 69) / 12),
      a = audioSecond(n * pace);
    const w = (TAU * f) / sr;
    for (let i = 0; i < sr * 4 && i + a < data.length; i++) {
      const t = i / sr,
        env = Math.min(1, t / 0.025) * Math.exp(-t * 1.1) * Math.min(1, (4 - t) / 0.2);
      data[a + i] += (Math.sin(i * w) + 0.26 * Math.sin(i * w * 2.001) + 0.08 * Math.sin(i * w * 3.003)) * env * 0.2;
    }
    if (n % 4 === 0)
      for (let i = 0; i < sr * pace * 4 && i + a < data.length; i++) {
        data[a + i] +=
          (Math.sin(i * w * 0.5) + 0.3 * Math.sin(i * w * 0.75)) * 0.115 * Math.sin((Math.PI * i) / (sr * pace * 4));
      }
  }
  soundBank.set(k, data);
  return data;
}
function wind() {
  if (soundBank.has('sea')) return soundBank.get('sea');
  const arr = newTrack(124);
  let a = 0,
    b = 0;
  for (let i = 0; i < arr.length; i++) {
    const x = Math.random() - 0.5,
      t = i / sr;
    a += 0.14 * (x - a);
    b += 0.016 * (x - b);
    arr[i] = (0.6 + 0.28 * Math.sin(t * 1.15) + 0.11 * Math.sin(t * 0.46)) * (a * 0.46 + b * 1.4);
  }
  soundBank.set('sea', arr);
  return arr;
}
function sfx(type, duration) {
  const k = 'fx' + type + duration;
  if (soundBank.has(k)) return soundBank.get(k);
  const arr = newTrack(duration);
  let a = 0,
    b = 0;
  for (let i = 0; i < arr.length; i++) {
    const t = i / sr,
      x = Math.random() - 0.5,
      f = t / duration,
      v = TAU * t;
    a += 0.35 * (x - a);
    b += 0.07 * (x - b);
    const env = Math.min(1, t / 0.01, (duration - t) / 0.07);
    const tick = t % 0.38;
    if (type === 0)
      arr[i] = 0.076 * (Math.sin(v * 115) + 0.58 * Math.sin(v * 172.3) + 0.4 * Math.sin(v * 229.9)) * Math.sin(f * Math.PI);
    if (type === 1) arr[i] = (Math.sin(2 * TAU * 45 * tick) * 0.13 + b * 2) * Math.exp(-tick * 20) * env;
    if (type === 2) arr[i] = (a * 0.38 + x * 0.07) * Math.exp(-48 * (t % 0.295)) * env;
    if (type === 3)
      arr[i] = (0.16 * Math.sin(v * 1107) + 0.05 * Math.sin(v * 1673) + 0.026 * Math.sin(v * 2451)) * Math.exp(-t * 6) * env;
    if (type === 4)
      arr[i] = (a * 0.58 + x * 0.115) * Math.sin(f * Math.PI) * (0.62 + 0.26 * Math.sin(v * 4) + 0.11 * Math.cos(v * 11));
  }
  soundBank.set(k, arr);
  return arr;
}
function panIn(track, offset, sound, gain, feel = 0) {
  let p = audioSecond(offset),
    low = 0;
  for (let a = 0; a < sound.length; a++) {
    const i = p + a;
    if (i < 0 || i >= track.length) continue;
    low += 0.57 * (sound[a] - low);
    const v = feel === 1 ? 0.83 * low : feel === 2 ? sound[a] * 1.03 + 0.48 * (sound[a] - low) : sound[a];
    track[i] += v * gain;
  }
}
export { sr, audioSecond, newTrack, score, wind, sfx, panIn };
