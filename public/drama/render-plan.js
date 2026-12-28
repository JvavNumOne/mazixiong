import { score, audioSecond, newTrack, sr } from './sound.js';

// Keep the cut on its original frame. The two handles are stills, not
// overlapping dialogue or a shortening of the episode.
export const renderFps = 24;
export function transitionFrames([type, seconds]) {
  return type ? Math.round((seconds * renderFps) / 2) : 0;
}
export function seamAt(join, delta) {
  const half = transitionFrames(join);
  if (!half || Math.abs(delta) * renderFps >= half) return null;
  const mix = 0.5 + (delta * renderFps) / (2 * half);
  return { dissolve: join[0] === 1, mix, visibility: Math.abs(2 * mix - 1) };
}

// The account preview and the local renderer share the same synthesized bed,
// including fades and the overlapping dialogue envelopes.
export function musicBed({ music, level, duck, total, lines }, from = 0, to = total) {
  const pcm = newTrack(to - from);
  if (music == null || !level) return pcm;
  const notes = score(music),
    offset = audioSecond(from);
  for (const line of lines) {
    const a = line.at - from,
      b = a + line.len;
    for (let i = Math.max(0, audioSecond(a - 0.22)); i < Math.min(pcm.length, audioSecond(b + 0.45)); i++)
      pcm[i] = Math.max(pcm[i], Math.min(1, (i / sr - a + 0.22) / 0.22, (b + 0.45 - i / sr) / 0.45));
  }
  for (let i = 0; i < pcm.length; i++) {
    const t = i / sr + from;
    const fade = Math.max(0, Math.min(1, t / 1.4, (total - t) / 2));
    const sample = ((notes[(offset + i) % notes.length] * level) / 100) * fade * Math.pow(10, (-duck * pcm[i]) / 20);
    pcm[i] = 0.9 * Math.tanh(sample) * Math.min(1, (offset + i) / 180, (audioSecond(total) - offset - i) / 260);
  }
  return pcm;
}

// Exactly one subtitle layer is visible at a time. Preserve the preview's
// first-match rule even for temporarily overlapping lines.
export function captionRuns(lines, total) {
  const limit = Math.round(total * renderFps);
  const runs = [];
  for (let frame = 0; frame < limit; frame++) {
    const t = frame / renderFps;
    const index = lines.findIndex((c) => t >= c.subAt && t < c.subEnd && c.subtitle);
    if (runs.at(-1)?.index !== index) runs.push({ index, frames: 0 });
    runs.at(-1).frames++;
  }
  return runs;
}
