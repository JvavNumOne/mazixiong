import { execFile } from 'node:child_process';
import { HttpError } from './database.mjs';

const rate = 24000;
export const pcmLimit = 11.8 * rate * 2;
// The browser decodes uploads first. Accept only headerless stereo PCM16 at
// 44.1 kHz, never a user-selected path, URL or a container with side streams.
export const mixLimit = 300 * 44100 * 4;
export async function prepareMix(env, bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length % 4 || bytes.length < 8820 || bytes.length > mixLimit)
    throw new HttpError(400, '请使用 0.05 秒至 5 分钟的配乐或音效。');
  const data = await new Promise((resolve, reject) => {
    const child = execFile(
      env.LEAFDRAFT_DRAMA_FFMPEG || 'ffmpeg',
      [
        '-v',
        'error',
        '-nostdin',
        '-protocol_whitelist',
        'pipe',
        '-f',
        's16le',
        '-ar',
        '44100',
        '-ac',
        '2',
        '-i',
        'pipe:0',
        '-map_metadata',
        '-1',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '192k',
        '-f',
        'mp3',
        'pipe:1',
      ],
      { timeout: 22000, maxBuffer: 8 * 1024 * 1024, encoding: 'buffer' },
      (err, out) => {
        if (err) reject(new HttpError(400, '配乐或音效转码失败，请检查短剧服务的 FFmpeg 配置。'));
        else resolve(out);
      },
    );
    child.stdin.on('error', () => {});
    child.stdin.end(bytes);
  });
  return { data, seconds: bytes.length / (44100 * 4) };
}
function convert(env, bytes, format, args) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      env.LEAFDRAFT_DRAMA_FFMPEG || 'ffmpeg',
      [
        '-hide_banner',
        '-nostdin',
        '-v',
        'error',
        '-protocol_whitelist',
        'pipe',
        ...format,
        '-i',
        'pipe:0',
        '-vn',
        '-map',
        '0:a:0',
        '-ac',
        '1',
        '-ar',
        String(rate),
        ...args,
        'pipe:1',
      ],
      { timeout: 20000, maxBuffer: 1024 * 1024, encoding: 'buffer' },
      (err, out) => {
        if (err)
          reject(
            new HttpError(
              400,
              err.code === 'ENOENT'
                ? '未找到本机 FFmpeg，无法保存角色样音。'
                : '无法处理样音，请检查文件是否包含可播放的音频。',
            ),
          );
        else resolve(out);
      },
    );
    child.stdin.on('error', () => {});
    child.stdin.end(bytes);
  });
}
export async function prepareVoice(env, bytes, fromCloud = false) {
  const pcm = fromCloud
    ? await convert(
        env,
        bytes,
        ['-f', bytes.toString('ascii', 0, 4) === 'RIFF' ? 'wav' : 'mp3'],
        ['-t', '11.8', '-f', 's16le'],
      )
    : bytes;
  if (pcm.length % 2 || pcm.length < rate * 6 || pcm.length > pcmLimit)
    throw new HttpError(400, '样音须为 3 到 11.8 秒。请使用更完整的单人台词。');
  let energy = 0;
  for (let i = 0; i < pcm.length; i += 2) energy += pcm.readInt16LE(i) ** 2;
  if (Math.sqrt((energy * 2) / pcm.length) < 32) throw new HttpError(400, '样音接近静音，请选择有清晰人声的片段。');
  const data = await convert(
    env,
    pcm,
    ['-f', 's16le', '-ar', String(rate), '-ac', '1'],
    ['-c:a', 'libmp3lame', '-b:a', '96k', '-f', 'mp3'],
  );
  return { data, seconds: Math.round((pcm.length / (rate * 2)) * 100) / 100 };
}
