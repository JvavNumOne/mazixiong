import { mediaPath, mediaUrl } from './comfy.js';
import { roleName } from './voices.js';

const rate = 24000;
export function existingRecordings(s, name) {
  const list = [];
  for (const ep of s.ids) {
    const episode = s.episodes[ep];
    for (let index = 0; index < episode.plan.length; index++) {
      const shot = episode.mod[index];
      const lines = (shot?.dialogue || []).filter((l) => roleName(s, l.speaker) === name);
      shot?.files?.forEach((file, take) => {
        if (file.type !== 'drama' || !file.filename?.endsWith('.mp4')) return;
        list.push({ file, ep, index, take, current: take === shot.take, lines, dialogue: shot.dialogue || [] });
      });
    }
  }
  return list.sort(
    (a, b) =>
      Number(!!b.lines.length) - Number(!!a.lines.length) ||
      Number(b.ep === s.ep) - Number(a.ep === s.ep) ||
      a.ep - b.ep ||
      a.index - b.index ||
      Number(b.current) - Number(a.current),
  );
}

export async function decodeSample(source, signal) {
  let blob = source;
  if (source.type === 'drama') {
    const response = await fetch(mediaUrl(source), { signal, credentials: 'same-origin' });
    if (!response.ok) throw new Error('无法读取原视频，请检查登录状态和本机素材。');
    blob = await response.blob();
  }
  if (!blob.size || blob.size > 160 * 1024 * 1024) throw new Error('请选择 160 MB 以内的文件。');
  const audio = new OfflineAudioContext(1, 1, rate);
  let decoded;
  try {
    decoded = await audio.decodeAudioData(await blob.arrayBuffer());
  } catch {
    throw new Error('没有读到可用音轨。此段可能无声，或当前浏览器无法解码。请换一个片段。');
  }
  signal.throwIfAborted();
  if (decoded.duration < 3) throw new Error('音频不足 3 秒，请选择更长的片段。');
  const mono = new Float32Array(decoded.length);
  for (let n = 0; n < decoded.numberOfChannels; n++) {
    const data = decoded.getChannelData(n);
    for (let i = 0; i < data.length; i++) mono[i] += data[i] / decoded.numberOfChannels;
  }
  return mono;
}

// Preview the exact selection locally. The account API only receives the
// selected 24 kHz mono PCM, never the user's entire recording or video.
export function sampleWindow(mono, start, end) {
  const from = Math.round(start * rate),
    to = Math.round(end * rate);
  const count = to - from;
  if (!Number.isFinite(count) || from < 0 || to > mono.length || count < rate * 3 || count > rate * 11.8)
    throw new Error('请截取 3 到 11.8 秒，建议 5–8 秒。');
  const bytes = new ArrayBuffer(44 + count * 2),
    v = new DataView(bytes);
  function label(pos, text) {
    [...text].forEach((c, i) => v.setUint8(pos + i, c.charCodeAt(0)));
  }
  label(0, 'RIFF');
  v.setUint32(4, 36 + count * 2, true);
  label(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  label(36, 'data');
  v.setUint32(40, count * 2, true);
  let squares = 0;
  for (let i = 0; i < count; i++) {
    const x = Math.min(1, Math.max(-1, mono[from + i]));
    squares += x * x;
    v.setInt16(44 + i * 2, Math.round(x * 32767), true);
  }
  if (Math.sqrt(squares / count) < 0.001) throw new Error('这段接近静音，请换一处清晰对白。');
  return {
    pcm: new Uint8Array(bytes, 44),
    wav: new Blob([bytes], { type: 'audio/wav' }),
    samples: mono.subarray(from, to),
  };
}
export async function uploadSample(book, workspace, pcm, signal) {
  const r = await fetch(mediaPath(book, workspace), {
    credentials: 'same-origin',
    method: 'POST',
    headers: { 'content-type': 'audio/pcm' },
    body: pcm,
    signal,
  });
  const result = await r.json().catch(() => null);
  if (!r.ok || !result?.filename?.endsWith('.mp3'))
    throw new Error(result?.message || '样音保存失败，请检查工作台连接。');
  return result;
}
