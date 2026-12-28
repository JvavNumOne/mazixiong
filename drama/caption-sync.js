// All times stored here are relative to one immutable video. Moving a shot
// on the timeline never changes its word alignment.
import { sectionTimes } from './adaptation.js';

const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const ms = (t) => Math.round(t * 1000) / 1000;
const letters = (s) => Array.from(s.normalize('NFKC').toLowerCase()).filter((c) => /[\p{L}\p{N}]/u.test(c));
export const takeName = (e, j) => e.mod[j]?.files?.[e.mod[j].take]?.filename;
export const trackOf = (e, j) => e.edits?.['cc' + j]?.[takeName(e, j)];
const manual = (x) => x.manual ?? ['length', 'shift', 'word', 'delay'].some((k) => x[k] != null);

function baseLines(e, j, offset) {
  const q = e.mod[j], length = e.plan[j][1], parts = sectionTimes(q);
  return q.dialogue.map((d, source) => {
    const key = 'd' + (offset + source);
    const x = e.edits?.[key] || {};
    const part = parts.find((p) => p.line <= source && source < p.line + p.part.lineCount);
    const lo = part?.start ?? 0, hi = part?.end ?? length;
    const width = (hi - lo) / (part?.part.lineCount ?? q.dialogue.length);
    const len = Math.min(width - 0.2, Math.max(0.7, d.line.length * 0.19));
    const at = clamp(lo + width * (source - (part?.line ?? 0) + 0.12) + (x.delay || 0), lo + 0.05, hi - len - 0.08);
    const start = clamp(at - 0.1 + (x.shift || 0), lo, hi - 0.25);
    const end = Math.min(hi, start + Math.max(0.25, x.length || Math.min(width - 0.18, Math.max(2.1, len + 0.5))));
    return { key, source, start, end, at, len, text: x.word || d.line, manual: manual(x), locked: !!x.locked };
  });
}
function offsetOf(e, j) {
  return e.plan.slice(0, j).reduce((n, _, i) => n + e.mod[i].dialogue.length, 0);
}
export function realCues(e) {
  const list = [];
  let t = 0, offset = 0;
  e.plan.forEach((p, j) => {
    const q = e.mod[j], track = trackOf(e, j);
    const lines = track?.lines || baseLines(e, j, offset);
    lines.forEach((row, index) => {
      const d = q.dialogue[row.source];
      if (!d) return;
      list.push({
        i: list.length, j, index, key: row.key, source: row.source, v: offset + row.source,
        at: t + (row.at ?? row.start), len: row.len ?? (row.end - row.start),
        subAt: t + row.start, subEnd: t + row.end, subtitle: row.text, word: d.line,
        person: d.speaker, raw: q.native !== 0, vol: 90, locked: row.locked, manual: row.manual,
        reason: row.reason, heard: row.heard, synced: !!row.synced,
      });
    });
    offset += q.dialogue.length;
    t += p[1];
  });
  return list;
}

// Align the entire shot monotonically. Identical replies in two exchanges
// should never both point at the first occurrence. A substitution can supply
// a timestamp but cannot change the words of a script.
function match(a, b) {
  if (a.length * b.length > 2000000) throw Error('本段对白过长，请分段核对。');
  const n = b.length + 1, cost = new Uint32Array((a.length + 1) * n);
  const out = new Array(a.length).fill(-1);
  for (let j = 0; j < n; j++) cost[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cost[i*n] = i;
    for (let j = 1; j < n; j++) {
      const k = i*n+j;
      cost[k] = Math.min(cost[k-n-1] + Number(a[i-1] !== b[j-1]), cost[k-1]+1, cost[k-n]+1);
    }
  }
  let i = a.length, j = b.length;
  while (i && j) {
    const k = i*n+j;
    if (cost[k] === cost[k-n-1] + Number(a[i-1] !== b[j-1])) out[--i] = --j;
    else if (cost[k] === cost[k-n]+1) i--;
    else j--;
  }
  return out;
}

function split(text, stamps) {
  const parts = [];
  let left = 0, count = 0, word = '';
  for (const ch of text) {
    const size = letters(ch).length;
    if (size && count > left) {
      const gap = stamps[count] - stamps[count-1];
      const stop = /[。！？…；!?]$/u.test(word);
      const breakable = /[，、。！？…；,!?]$/u.test(word);
      const long = count - left >= 16 && stamps.length - count >= 3;
      if (long || (stamps.length - count >= 2 &&
          ((gap >= 0.55 && (count-left >= 3 || gap > 0.85 || stop)) || (breakable && (stop || stamps.length - left > 16) && count-left >= 4)) &&
          stamps[count] - stamps[left] >= 0.74)) {
        parts.push({ text: word, left, right: count - 1 });
        word = '';
        left = count;
      }
    }
    word += ch;
    count += size;
  }
  if (word) parts.push({ text: word, left, right: count-1 });
  return parts;
}

export function alignShot(e, j, speech, includeManual = false) {
  const duration = e.plan[j][1], q = e.mod[j];
  const old = trackOf(e, j)?.lines || baseLines(e, j, offsetOf(e, j));
  const expected = [], heard = [], times = [];
  for (const [k, token] of speech.tokens.entries()) {
    if (speech.times[k] >= duration || /^<\|.*\|>$/u.test(token)) continue;
    for (const ch of letters(token)) {
      heard.push(ch);
      times.push(speech.times[k]);
    }
  }
  const groups = q.dialogue.map((_, source) => {
    const rows = old.filter((l) => l.source === source);
    const text = rows.map((l) => l.text).join('');
    const chars = letters(text), from = expected.length;
    expected.push(...chars);
    return { rows, text, chars, from, source };
  });
  const map = match(expected, heard);
  const lines = [];
  let kept = 0;
  const used = new Set();
  for (const { rows, text, chars, from, source } of groups) {
    const indices = map.slice(from, from + chars.length);
    const hits = indices.filter((idx) => idx >= 0);
    hits.forEach((idx) => used.add(idx));
    const same = indices.filter((idx, k) => idx >= 0 && heard[idx] === chars[k]).length;
    const actual = hits.length ? heard.slice(hits[0], hits.at(-1) + 1).join('') : '';
    const uncertain = !same || same < chars.length * 0.5 || hits.length < chars.length * 0.7;
    const keep = rows.some((v) => v.locked || (v.manual && !includeManual));
    if (uncertain || keep) {
      if (keep) kept += rows.length;
      const reason = uncertain ? '未能匹配原声，保留原时间' :
        Math.abs(times[hits[0]] - rows[0].start) > 0.4 ? '保留的时间与原声有偏差' : '';
      lines.push(...rows.map((v) => ({ ...v, fixed: true, reason, heard: reason ? actual : '' })));
      continue;
    }
    const stamps = indices.map((k, i) => times[k < 0 ? (indices.slice(i).find((v) => v >= 0) ?? hits.at(-1)) : k]);
    for (const part of split(text, stamps)) {
      const { left, right } = part;
      const start = ms(clamp(stamps[left] - 0.08, 0, duration - 0.25));
      const end = ms(clamp(stamps[right] + 0.39, start + 0.25, duration));
      const first = indices[left], last = indices[right];
      const spoken = first >= 0 && last >= 0 ? heard.slice(first, last + 1).join('') : actual;
      const reason = spoken !== letters(part.text).join('') ? '识别与原文不同' : '';
      lines.push({ source, text: part.text, start, end, synced: true, reason, heard: reason ? spoken : '' });
    }
  }
  // Keep protected timings untouched. Constrain the adjacent aligned cue, or
  // flag a genuine conflict rather than silently removing a line.
  for (let i = 1; i < lines.length; i++) {
    const a = lines[i-1], b = lines[i];
    if (a.end <= b.start) continue;
    if (!a.fixed && b.start - a.start >= 0.27) a.end = ms(b.start - 0.02);
    else if (!b.fixed && b.end - a.end >= 0.27) b.start = ms(a.end + 0.02);
    else {
      a.reason = b.reason = '字幕时间冲突，请手动复核';
    }
  }
  for (const l of lines) {
    delete l.fixed;
    delete l.key;
    if (!l.reason && letters(l.text).length > (l.end - l.start) * 10) l.reason = '语速较快，请复核';
  }
  const extra = heard.filter((_, i) => !used.has(i)).join('');
  return { lines, kept, peaks: speech.peaks, seconds: speech.seconds, extra };
}

export function setTrack(e, j, track) {
  const key = takeName(e, j);
  if (!key) throw Error('原片版本不存在。');
  const prior = trackOf(e, j);
  const { previous, ...before } = prior || {};
  const slot = (e.edits['cc' + j] ??= {});
  const created = Date.now();
  slot[key] = { created, batch: created + '-' + j, ...track, previous: prior ? before : null };
}
export function restoreTrack(e, j) {
  const slot = e.edits['cc' + j], key = takeName(e, j);
  const current = slot?.[key];
  if (!current || !Object.hasOwn(current, 'previous')) return;
  if (current.previous) slot[key] = current.previous;
  else delete slot[key];
}
export function editCaption(e, c, fields) {
  const track = trackOf(e, c.j);
  const row = track?.lines[c.index];
  const changeTime = fields.shift != null || fields.length != null;
  const change = changeTime || fields.word != null;
  if (row) {
    if (changeTime) {
      row.at ??= row.start;
      const length = fields.length ?? (row.end-row.start);
      if (fields.shift != null)
        row.start = ms(clamp((row.at ?? row.start) - 0.1 + fields.shift, 0, e.plan[c.j][1] - 0.25));
      row.end = ms(Math.min(e.plan[c.j][1], row.start + length));
    }
    if (fields.word?.trim()) row.text = fields.word;
    if (change) row.manual = true;
    if ('locked' in fields) for (const l of track.lines) if (l.source === c.source) l.locked = fields.locked;
  } else {
    const edit = (e.edits[c.key] ??= {});
    Object.assign(edit, fields);
  }
}
