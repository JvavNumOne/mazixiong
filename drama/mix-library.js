import { mediaPath, mediaUrl } from './comfy.js';

const rate = 44100;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
export const musicNames = ['花果山晨曲', '水帘微光'];
export const musicOf = (e) => e.soundLibrary?.find((item) => item.kind === 'music' && item.id === e.music);
export const musicName = (e) => musicOf(e)?.name || musicNames[e.music] || '配乐';
export const effectsOf = (e) => e.soundLibrary?.filter((item) => item.kind === 'fx') || [];

// A library item is immutable media. Each use has its own position, crop and gain.
export function audioClips(e, total) {
  const clips = [];
  function add(item, edit, kind) {
    if (!item) return;
    const loop = kind === 'music' && edit.loop !== false;
    const offset = clamp(edit.offset || 0, 0, item.seconds - 0.05);
    const start = clamp(edit.start || 0, 0, total);
    const length = Math.min(total - start, loop ? total : item.seconds - offset, edit.length ?? total);
    if (length <= 0) return;
    clips.push({
      id: edit.id,
      kind,
      item,
      start,
      offset,
      length,
      loop,
      volume: kind === 'music' ? e.level : edit.volume,
      edit,
    });
  }
  const music = musicOf(e);
  if (music) add(music, music, 'music');
  for (const edit of e.fxClips || [])
    add(
      e.soundLibrary?.find((item) => item.kind === 'fx' && item.id === edit.sound),
      edit,
      'fx',
    );
  return clips;
}

export function placeEffect(e, item, start, total) {
  const length = Math.min(item.seconds, total);
  const edit = {
    id: 'fx-' + crypto.randomUUID(),
    sound: item.id,
    start: clamp(start, 0, Math.max(0, total - 0.05)),
    offset: 0,
    length,
    volume: 85,
  };
  (e.fxClips ??= []).push(edit);
  return edit;
}

// For the standalone demo only. Account projects always use the authenticated server.
async function localFile(key, value) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('mazixiong-experience-v1-mix', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('tracks');
    open.onerror = () => reject(new Error('请允许浏览器保存音频。'));
    open.onsuccess = () => {
      const db = open.result,
        tx = db.transaction('tracks', value ? 'readwrite' : 'readonly');
      const store = tx.objectStore('tracks');
      const request = value ? store.put(value, key) : store.get(key);
      tx.oncomplete = () => {
        db.close();
        resolve(request.result);
      };
      tx.onabort = () => {
        db.close();
        reject(new Error('音频存储空间不足。'));
      };
    };
  });
}

function peaks(buffer) {
  const left = buffer.getChannelData(0),
    right = buffer.getChannelData(buffer.numberOfChannels - 1);
  const step = Math.max(1, Math.floor(buffer.length / 640));
  const result = [];
  for (let i = 0; i < buffer.length; i += step) {
    let p = 0;
    for (let j = i; j < Math.min(buffer.length, i + step); j += 4)
      p = Math.max(p, Math.abs(left[j]), Math.abs(right[j]));
    result.push(Math.min(100, Math.round(100 * Math.sqrt(p))));
  }
  return result;
}

async function decode(blob) {
  if (!blob?.size || blob.size > 64 * 1024 * 1024) throw Error('请使用 64 MB 以内的音频文件。');
  try {
    const audio = new OfflineAudioContext(2, 1, rate);
    return await audio.decodeAudioData(await blob.arrayBuffer());
  } catch {
    throw Error('无法解码音频，请尝试 MP3 或 WAV 文件。');
  }
}
function stereo(buffer) {
  const data = new DataView(new ArrayBuffer(buffer.length * 4));
  for (let n = 0; n < 2; n++) {
    const samples = buffer.getChannelData(Math.min(n, buffer.numberOfChannels - 1));
    for (let i = 0; i < samples.length; i++)
      data.setInt16(i * 4 + n * 2, Math.round(clamp(samples[i], -1, 1) * 32767), true);
  }
  return data.buffer;
}
export function mixLibrary(book, workspace, account) {
  const cache = new Map();
  async function upload(blob, kind, signal) {
    const buffer = await decode(blob);
    signal.throwIfAborted();
    if (buffer.duration < 0.05 || buffer.duration > 300) throw Error('请选择 0.05 秒至 5 分钟的音频。');
    const id = 'sound-' + crypto.randomUUID();
    const item = { id, name: blob.name.slice(0, 120), kind, seconds: buffer.duration, peaks: peaks(buffer) };
    if (!item.peaks.some(Boolean)) throw Error('该文件没有可用声音。');
    if (account) {
      const path = mediaPath(book, workspace).replace('/media?', '/media/audio?');
      const response = await fetch(path, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'audio/x-inkbear-mix' },
        body: stereo(buffer),
        signal,
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.filename?.endsWith('.mp3'))
        throw Error(result?.message || '音频保存失败，请检查短剧服务连接。');
      item.file = result;
    } else {
      await localFile(id, blob);
      item.local = id;
    }
    return item;
  }
  async function file(item) {
    if (
      item.file?.type === 'drama' &&
      item.file.book === book &&
      item.file.workspace === workspace &&
      item.file.filename.endsWith('.mp3')
    ) {
      const res = await fetch(mediaUrl(item.file), { credentials: 'same-origin' });
      if (res.ok) return res.blob();
    } else if (!account && item.local) return localFile(item.local);
    throw Error('找不到本项目中的音频，请重新上传。');
  }
  async function download(item) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await file(item));
    a.download = item.file ? item.name.replace(/\.[^.]+$/, '') + '.mp3' : item.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
  async function prepare(e, total, from, to, solo) {
    const active = audioClips(e, total).filter(
      (c) =>
        c.start < to &&
        c.start + c.length > from &&
        (!solo || solo === c.kind || solo === c.id) &&
        !e.mutes.includes(c.kind === 'music' ? 2 : 4),
    );
    const buffers = new Map();
    for (const { item } of active) {
      if (buffers.has(item.id)) continue;
      const buffer = cache.get(item.id) || (await decode(await file(item)));
      buffers.set(item.id, buffer);
      cache.delete(item.id);
      cache.set(item.id, buffer);
      let bytes = 0;
      for (const [id, b] of [...cache].reverse()) {
        bytes += b.length * b.numberOfChannels * 4;
        if (bytes > 128 * 1024 * 1024) cache.delete(id);
      }
    }
    return active.map((c) => ({ ...c, buffer: buffers.get(c.item.id) }));
  }
  return { upload, prepare, download };
}

export function gainAt(clip, t, duck, lines) {
  const a = t - clip.start,
    b = clip.length - a,
    music = clip.kind === 'music';
  const fade = music
    ? Math.min(1, a / Math.min(1.4, clip.length / 3), b / Math.min(2, clip.length / 3))
    : Math.min(1, a / 0.005, b / 0.015);
  let speech = 0;
  if (music && duck)
    for (const c of lines)
      speech = Math.max(speech, Math.min(1, (t - c.at + 0.22) / 0.22, (c.at + c.len + 0.45 - t) / 0.45));
  return ((Math.max(0, fade) * clip.volume) / 100) * Math.pow(10, (-duck * speech) / 20);
}
export function scheduleClips(ctx, clips, time, from, to, duck, lines) {
  const nodes = [];
  for (const c of clips) {
    const begin = Math.max(c.start, from),
      span = Math.min(to, c.start + c.length) - begin;
    if (span <= 0) continue;
    const source = ctx.createBufferSource(),
      gain = ctx.createGain();
    source.buffer = c.buffer;
    source.loop = c.loop;
    source.loopStart = c.offset;
    source.loopEnd = Math.min(c.buffer.duration, c.item.seconds);
    const usable = source.loopEnd - c.offset;
    if (usable <= 0) continue;
    const offset = c.offset + (c.loop ? (begin - c.start) % usable : begin - c.start);
    if (offset >= c.buffer.duration) continue;
    const when = time + (begin - from);
    const curve = Float32Array.from({ length: Math.max(32, Math.ceil(span * 100)) }, (_, i) =>
      gainAt(c, begin + (span * i) / (Math.max(32, Math.ceil(span * 100)) - 1), duck, lines),
    );
    gain.gain.setValueCurveAtTime(curve, when, span);
    source.connect(gain).connect(ctx.destination);
    source.start(when, offset, span);
    nodes.push(source);
  }
  return nodes;
}
