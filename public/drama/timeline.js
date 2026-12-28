// Allocate whole seconds and divide long beats evenly within the chosen model limit.
export function suggested(d, seconds, cap) {
  const total = Math.max(30, Math.min(120, Math.round(seconds)));
  let t = 0,
    sum = 0;
  const list = [];
  let start = 0;
  for (let i = 0; i < d.count; i++) {
    t += d.sec[i];
    const dur = Math.round((t * total) / d.total) - sum;
    sum += dur;
    const parts = Math.ceil(dur / cap);
    for (let p = 0; p < parts; p++) {
      const clip = [i, Math.floor(dur / parts) + (p < dur % parts ? 1 : 0), p];
      if (d.parts) {
        const text = d.parts[i];
        clip[4] = [start + boundary(text, p / parts), start + boundary(text, (p + 1) / parts)];
      }
      list.push(clip);
    }
    if (d.parts) start += d.parts[i].length;
  }
  return list;
}

function boundary(text, fraction) {
  const index = Math.floor(text.length * fraction);
  return /[\uDC00-\uDFFF]/u.test(text[index]) ? index + 1 : index;
}

// Clip[4] contains half-open offsets in the imported chapter. Store offsets
// instead of manuscript copies in every undo, playback and queue update.
export function sourceRange(text, plan, index) {
  const [from, to] = plan[index][4];
  return text.slice(from, to);
}

export function splitClip(clip, text) {
  const [beat, seconds, part, extra = [], bounds] = clip;
  const split = Math.floor(seconds / 2);
  const first = [beat, split, part, extra],
    second = [beat, seconds - split, 1];
  if (bounds) {
    const [lo, hi] = bounds;
    const mid = lo + boundary(text.slice(lo, hi), split / seconds);
    first[4] = [lo, mid];
    second[4] = [mid, hi];
  }
  return [first, second];
}

export function mergeClips(a, b) {
  const merged = [a[0], a[1] + b[1], a[2], [...new Set([...(a[3] || []), b[0], ...(b[3] || [])])]];
  if (a[4] && b[4]) merged[4] = [a[4][0], b[4][1]];
  return merged;
}

export function subtitles(cues) {
  const stamp = (seconds) => {
    const total = Math.max(0, Math.round(seconds * 1000));
    const part = (unit, mod, len = 2) => String(Math.floor(total / unit) % mod).padStart(len, '0');
    return [part(3600000, 100), part(60000, 60), part(1000, 60)].join(':') + ',' + part(1, 1000, 3);
  };
  return cues
    .map(({ subAt, subEnd, subtitle }, i) => [String(i + 1), stamp(subAt) + ' --> ' + stamp(subEnd), subtitle].join('\r\n'))
    .join('\r\n\r\n');
}
