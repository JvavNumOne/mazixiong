import { spawn } from 'node:child_process';
import { appendFile, copyFile, link, mkdir, readFile, stat, writeFile, rename, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { setImmediate as yieldLoop } from 'node:timers/promises';
import { musicBed, captionRuns, transitionFrames, renderFps as fps } from '../public/drama/render-plan.js';
import { sr } from '../public/drama/sound.js';
import { gainAt } from '../public/drama/mix-library.js';

const rate = 44100;
const samples = (t) => Math.round(t * rate);
const encoder = (env) => env.LEAFDRAFT_DRAMA_FFMPEG || 'ffmpeg';
const probe = (env) => env.LEAFDRAFT_DRAMA_FFPROBE || join(dirname(encoder(env)), 'ffprobe');
const binary = (data) => Buffer.from(data.buffer, data.byteOffset, data.byteLength);
export class RenderError extends Error {}

function run(exe, args, { cwd, signal, limit = 1024 * 1024, progress, timeout = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { cwd, signal, timeout, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let bytes = 0,
      err = '',
      pending = '',
      failure;
    const parts = [];
    child.once('error', (error) => {
      failure = error;
    });
    child.stderr.on('data', (d) => {
      err = (err + d).slice(-1800);
    });
    child.stdout.on('data', (d) => {
      if (progress) {
        const rows = (pending + d).split('\n');
        pending = rows.pop();
        for (const row of rows) if (row.startsWith('out_time_us=')) progress(Number(row.slice(12)) / 1e6);
      } else if ((bytes += d.length) <= limit) parts.push(d);
      else child.kill();
    });
    child.once('close', (code) => {
      if (failure || code !== 0 || bytes > limit) {
        const reason =
          failure?.code === 'ENOENT'
            ? '未找到本机 FFmpeg 或 ffprobe。'
            : /No space left/i.test(err)
              ? '本机磁盘空间不足。'
              : /Unknown encoder|cannot create compression session/i.test(err)
                ? '本机 H.264 编码器不可用。'
                : '本机媒体处理失败，请检查素材或重新导出。';
        const error = new RenderError(reason);
        if (process.env.NODE_ENV === 'test') error.diagnostic = err;
        reject(error);
      } else resolve(Buffer.concat(parts));
    });
  });
}
export async function inspectMovie(env, path, signal) {
  const data = await run(
    probe(env),
    [
      '-v',
      'error',
      '-protocol_whitelist',
      'file',
      '-f',
      'mov',
      '-show_entries',
      'stream=codec_type,codec_name,width,height,duration,nb_frames,sample_rate,channels:format=duration',
      '-of',
      'json',
      path,
    ],
    { signal, timeout: 12000 },
  );
  const { streams, format } = JSON.parse(data);
  const video = streams.find((x) => x.codec_type === 'video'),
    audio = streams.find((x) => x.codec_type === 'audio');
  if (!video?.width || !video.height || video.width * video.height > 4096 * 2304)
    throw new RenderError('视频画面无效或尺寸过大。');
  return {
    width: video.width,
    height: video.height,
    codec: video.codec_name,
    audio: audio?.codec_name || null,
    audioSeconds: Number(audio?.duration),
    rate: Number(audio?.sample_rate),
    channels: audio?.channels,
    seconds: Number(video.duration || format.duration),
    frames: Number(video.nb_frames),
  };
}

async function mixTracks(env, spec, resolve, dir, signal) {
  const { bed, tracks, total, duck, lines } = spec;
  if (bed == null && !tracks.length) return null;
  const mix = new Float32Array(samples(total) * 2);
  if (bed != null) {
    const notes = musicBed({ total, music: bed, level: spec.level, duck, lines });
    for (let i = 0; i < mix.length / 2; i++) {
      const pos = (i * sr) / rate,
        a = Math.floor(pos),
        frac = pos - a;
      const v = notes[a] * (1 - frac) + (notes[a + 1] || 0) * frac;
      mix[i * 2] = mix[i * 2 + 1] = v;
    }
  }
  for (const file of new Set(tracks.map((c) => c.file))) {
    signal.throwIfAborted();
    const raw = await run(
      encoder(env),
      [
        '-v',
        'error',
        '-nostdin',
        '-protocol_whitelist',
        'file',
        '-f',
        'mp3',
        '-i',
        resolve(file),
        '-map',
        '0:a:0',
        '-t',
        '301',
        '-ac',
        '2',
        '-ar',
        String(rate),
        '-f',
        'f32le',
        'pipe:1',
      ],
      { signal, limit: rate * 302 * 8 },
    );
    const sound = new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 4));
    for (const c of tracks.filter((c) => c.file === file)) {
      const offset = samples(c.offset),
        length = Math.min(samples(c.seconds), sound.length / 2) - offset;
      if (length <= 0) throw new RenderError('音频素材过短，请重新设置入点。');
      const count = samples(c.length),
        begin = samples(c.start);
      const points = Math.max(32, Math.ceil(c.length * 100));
      const curve = Float32Array.from({ length: points }, (_, i) =>
        gainAt(c, c.start + (c.length * i) / (points - 1), duck, lines),
      );
      for (let i = 0; i < count && (c.loop || i < length); i++) {
        if (i % 131072 === 0) {
          signal.throwIfAborted();
          await yieldLoop();
        }
        const x = (i * (points - 1)) / count,
          a = Math.floor(x),
          gain = curve[a] + (curve[a + 1] - curve[a]) * (x - a);
        const p = (offset + (i % length)) * 2,
          k = (begin + i) * 2;
        mix[k] += gain * sound[p];
        mix[k + 1] += gain * sound[p + 1];
      }
    }
  }
  const path = join(dir, 'mix.f32');
  await writeFile(path, binary(mix), { mode: 0o600 });
  return path;
}

async function captionTrack(spec, dir) {
  if (!spec.layers?.length) return null;
  const runs = captionRuns(spec.cues, spec.total);
  for (const i of new Set(runs.map((r) => r.index + 1)))
    await writeFile(join(dir, 'layer' + i + '.png'), Buffer.from(spec.layers[i], 'base64'), { mode: 0o600 });
  const file = (i) => 'file layer' + i + '.png\noption framerate ' + fps + '\n';
  // Durations are differences of rounded absolute timestamps, so the last
  // frame stays aligned even across hundreds of subtitle changes.
  let f = 0;
  let text = 'ffconcat version 1.0\n';
  for (const r of runs) {
    const t = Math.round((f * 1e6) / fps);
    f += r.frames;
    text += file(r.index + 1) + 'duration ' + ((Math.round((f * 1e6) / fps) - t) / 1e6).toFixed(6) + '\n';
  }
  const path = join(dir, 'layers.ffconcat');
  await writeFile(path, text + file(0), { mode: 0o600 });
  return path;
}

export function renderGraph(spec, info, mixed, subtitles) {
  const {
    shots,
    format: { width, height },
    total,
  } = spec;
  const ops = [];
  let count = 0,
    video = '';
  const n = shots.length;
  for (const [i, shot] of shots.entries()) {
    const frames = Math.round(shot.seconds * fps);
    const prev = shots[i - 1]?.join || [0, 0],
      next = shot.join;
    const a = transitionFrames(prev),
      b = transitionFrames(next);
    const lead = prev[0] === 1 ? a : 0,
      tail = next[0] === 1 ? b : 0;
    const effects = [];
    if (a && prev[0] === 2) effects.push('fade=in:s=0:n=' + a);
    if (b && next[0] === 2) effects.push('fade=out:s=' + (frames - b) + ':n=' + b);
    const normalization = [
      'setpts=PTS-STARTPTS',
      'fps=' + fps,
      'scale=' + width + ':' + height + ':force_original_aspect_ratio=decrease:force_divisible_by=2',
      'pad=' + width + ':' + height + ':(ow-iw)/2:(oh-ih)/2:black',
      'setsar=1',
      'format=yuv444p',
      'tpad=stop_mode=clone:stop=' + frames,
      'trim=end_frame=' + frames,
      ...effects,
      'tpad=start_mode=clone:stop_mode=clone:start=' + lead + ':stop=' + tail,
      'settb=1/' + fps,
      'setpts=N',
      'fps=' + fps,
    ];
    ops.push('[' + i + ':v:0]' + normalization.join(',') + '[v' + i + ']');
    if (!i) video = '[v0]';
    else {
      const join = lead
        ? 'xfade=transition=fade:duration=' +
          ((2 * lead) / fps).toFixed(8) +
          ':offset=' +
          ((count - lead) / fps).toFixed(8)
        : 'concat=n=2:v=1:a=0';
      ops.push(video + '[v' + i + ']' + join + ',settb=1/' + fps + ',setpts=N,fps=' + fps + '[j' + i + ']');
      video = '[j' + i + ']';
    }
    count += frames;
    const source =
      shot.native && info[i].audio
        ? '[' +
          i +
          ':a:0]asetpts=PTS-STARTPTS,aresample=' +
          rate +
          ',aformat=sample_fmts=fltp:channel_layouts=stereo,apad'
        : 'anullsrc=r=' + rate + ':cl=stereo';
    ops.push(source + ',atrim=end_sample=' + samples(shot.seconds) + ',asetpts=N/SR/TB[a' + i + ']');
  }
  ops.push(
    video + 'tpad=stop_mode=clone:stop=2,trim=end_frame=' + count + ',setpts=N/(' + fps + '*TB),format=yuv420p[film]',
  );
  if (subtitles) ops.push('[film][' + (n + Number(mixed)) + ':v]overlay=eof_action=pass:format=yuv420[out]');
  ops.push(shots.map((_, i) => '[a' + i + ']').join('') + 'concat=n=' + n + ':v=0:a=1[native]');
  if (mixed)
    ops.push(
      '[native][' + n + ':a:0]amix=inputs=2:duration=first:normalize=0,atrim=end_sample=' + samples(total) + '[music]',
    );
  return ops.join(';\n');
}

export async function makeFilm(env, spec, resolve, folder, signal, update) {
  const dir = join(folder, 'work');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    const info = [];
    const args = ['-y', '-v', 'error', '-nostdin', '-nostats', '-progress', 'pipe:1', '-filter_complex_threads', '2'];
    for (const [i, shot] of spec.shots.entries()) {
      signal.throwIfAborted();
      const path = resolve(shot.file);
      update('检查第 ' + (i + 1) + ' / ' + spec.shots.length + ' 段', 2 + Math.floor((6 * i) / spec.shots.length));
      try {
        info.push(await inspectMovie(env, path, signal));
      } catch (e) {
        throw new RenderError('第 ' + (i + 1) + ' 段无法读取。' + e.message);
      }
      args.push(
        '-threads',
        '2',
        '-protocol_whitelist',
        'file',
        '-f',
        'mov',
        '-t',
        String(shot.seconds + 0.1),
        '-i',
        path,
      );
    }
    update('混合原声、配乐与音效', 9);
    const audio = await mixTracks(env, spec, resolve, dir, signal);
    if (audio) args.push('-f', 'f32le', '-ar', String(rate), '-ac', '2', '-i', audio);
    update('准备字幕与转场', 14);
    const captions = await captionTrack(spec, dir);
    if (captions) args.push('-protocol_whitelist', 'file', '-f', 'concat', '-safe', '0', '-i', captions);
    await writeFile(join(dir, 'graph.txt'), renderGraph(spec, info, !!audio, !!captions), { mode: 0o600 });
    const codec =
      process.platform === 'darwin'
        ? [
            '-c:v',
            'h264_videotoolbox',
            '-allow_sw',
            '1',
            '-b:v',
            String(Math.round(spec.format.width * spec.format.height * 8)),
          ]
        : ['-c:v', 'libx264', '-preset', 'fast', '-crf', '17', '-threads', '3'];
    const path = join(dir, 'result.mp4');
    args.push(
      '-filter_complex_script',
      'graph.txt',
      '-map',
      captions ? '[out]' : '[film]',
      '-map',
      audio ? '[music]' : '[native]',
      ...codec,
      '-pix_fmt',
      'yuv420p',
      '-r',
      String(fps),
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-ar',
      String(rate),
      '-movflags',
      '+faststart',
      '-t',
      String(spec.total),
      path,
    );
    update('编码画面与声音', 16);
    await run(encoder(env), args, {
      cwd: dir,
      signal,
      timeout: 3600000,
      progress: (t) => {
        if (Number.isFinite(t) && t >= 0)
          update('编码画面与声音', Math.min(97, 16 + Math.floor((t / spec.total) * 81)), t);
      },
    });
    update('校验成片时长和音画轨道', 98);
    const movie = await inspectMovie(env, path, signal);
    if (
      movie.codec !== 'h264' ||
      movie.audio !== 'aac' ||
      movie.width !== spec.format.width ||
      movie.height !== spec.format.height ||
      movie.frames !== Math.round(spec.total * fps) ||
      Math.abs(movie.seconds - spec.total) > 1 / fps
    )
      throw new RenderError('成片规格或帧数与时间轴不一致，未发布，请核对源片后重试。');
    const bytes = (await stat(path)).size;
    signal.throwIfAborted();
    await rename(path, join(folder, 'episode.mp4'));
    return { bytes, silent: info.flatMap((x, i) => (x.audio ? [] : [i + 1])) };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function matchesCinema(info, spec) {
  return info.codec === 'h264' && info.audio === 'aac' &&
    info.width === spec.format.width && info.height === spec.format.height &&
    info.frames === spec.total * fps && Math.abs(info.seconds - spec.total) <= 1 / fps &&
    info.rate === rate && info.channels === 2 && Math.abs(info.audioSeconds - spec.total) <= 1 / fps;
}

// Include the neighboring dialogue envelopes at each cut. The score clock
// runs over the complete movie while only one unit of PCM is held in memory.
export function cinemaMusic(spec, i, from) {
  const unit = spec.units[i], prior = spec.units[i - 1], next = spec.units[i + 1];
  const to = from + unit.total;
  const shift = (lines, offset) => lines.map(({ at, len }) => ({ at: at + offset, len }));
  const lines = [
    ...(prior ? shift(prior.lines, from - prior.total) : []),
    ...shift(unit.lines, from),
    ...(next ? shift(next.lines, to) : []),
  ];
  return musicBed({ music: Number(spec.score), level: unit.level, duck: unit.duck, total: spec.total, lines }, from, to);
}

// Check all missing sources before encoding the first scene. A valid cached
// unit is self-contained, including when its original clips have gone offline.
async function cinemaSources(env, spec, resolve, signal, update, cache, copies) {
  const sources = [];
  for (const [i, unit] of spec.units.entries()) {
    signal.throwIfAborted();
    update('检查本机素材 · ' + (i + 1) + ' / ' + spec.units.length, 1, 0);
    const target = join(cache, String(i));
    const paths = [copies.get(unit.signature)];
    if (await readFile(join(target, 'signature'), 'utf8').catch(() => '') === unit.signature)
      paths.push(join(target, 'episode.mp4'));
    for (const path of paths) {
      if (!path) continue;
      const info = await inspectMovie(env, path, signal).catch(() => null);
      signal.throwIfAborted();
      if (info && matchesCinema(info, unit)) {
        sources[i] = path;
        break;
      }
    }
    if (sources[i]) continue;
    const files = [...unit.shots, ...unit.tracks];
    for (const [j, item] of files.entries()) {
      signal.throwIfAborted();
      const file = await stat(resolve(item.file)).catch(() => null);
      if (!file?.isFile() || !file.size) {
        const what = j < unit.shots.length ? '第 ' + (j + 1) + ' 段视频' : item.kind === 'music' ? '配乐' : '音效';
        throw new RenderError(unit.label + ' · ' + what + '文件缺失，请重新上传或制作。');
      }
    }
  }
  return sources;
}

// Never pass the entire film's shots through one filter graph. Each stored
// unit has a clean H.264 picture and a separate sample-exact sound timeline.
export async function makeCinema(env, spec, resolve, folder, signal, update, cache, copies = new Map()) {
  const dir = join(folder, 'assembly');
  const continuous = ['0', '1'].includes(spec.score);
  const manifest = (extension) => 'ffconcat version 1.0\n' +
    spec.units.map(({ total }, i) => 'file u' + i + extension + '\nduration ' + total + '\n').join('');
  let done = 0, reused = 0;
  const common = ['-y', '-v', 'error', '-nostdin', '-nostats'];
  // A service restart may have left hard links here. Only the per-job scratch
  // directory is ephemeral. Completed units are retained in the project cache.
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    const sources = await cinemaSources(env, spec, resolve, signal, update, cache, copies);
    for (const [i, unit] of spec.units.entries()) {
      signal.throwIfAborted();
      const title = unit.label + '（' + (i + 1) + '/' + spec.units.length + '）';
      const step = (message, percent) => {
        const seconds = done + (percent * unit.total) / 100;
        update(title + ' · ' + message, 1 + Math.floor((85 * seconds) / spec.total), seconds);
      };
      try {
        step('核对画面和混音', 0);
        const target = join(cache, String(i));
        const stamp = join(target, 'signature');
        const cached = join(target, 'episode.mp4');
        let source = sources[i];
        if (source) reused++;
        else {
          await mkdir(target, { recursive: true, mode: 0o700 });
          // Invalidate before replacing the MP4. An interrupted write can only
          // cause another render, never a stale cache hit.
          await writeFile(stamp, '', { mode: 0o600 });
          await makeFilm(env, unit, resolve, target, signal, step);
          await writeFile(stamp, unit.signature, { mode: 0o600 });
          source = cached;
        }
        step('对齐声轨', 98);
        const video = join(dir, 'u' + i + '.mp4');
        await link(source, video).catch(async (e) => {
          if (!['EXDEV', 'EPERM', 'ENOTSUP'].includes(e.code)) throw e;
          await copyFile(source, video);
        });
        // Decode each AAC stream separately so its own priming and trailing
        // padding never accumulate at edit points. Encode the whole mix once.
        const n = samples(unit.total);
        await run(encoder(env), [
          ...common, '-protocol_whitelist', 'file', '-f', 'mov', '-i', video, '-map', '0:a:0',
          '-af', 'apad=whole_len=' + n + ',atrim=end_sample=' + n + ',asetpts=N/SR/TB',
          '-ac', '2', '-ar', String(rate), '-c:a', 'pcm_s16le', join(dir, 'u' + i + '.wav'),
        ], { signal, timeout: 180000 });
        if (continuous)
          await appendFile(join(dir, 'score.f32'), binary(cinemaMusic(spec, i, done)), { mode: 0o600 });
      } catch (e) {
        if (e instanceof RenderError) {
          e.message = title + ' · ' + e.message;
        }
        throw e;
      }
      done += unit.total;
    }
    signal.throwIfAborted();
    update('合并全片画面和声轨', 86, done);
    const input = (file) => ['-protocol_whitelist', 'file', '-f', 'concat', '-safe', '1', '-i', file];
    await writeFile(join(dir, 'video.ffconcat'), manifest('.mp4'), { mode: 0o600 });
    await writeFile(join(dir, 'audio.ffconcat'), manifest('.wav'), { mode: 0o600 });
    const output = join(dir, 'movie.mp4');
    const soundtrack = continuous ? [
      '-protocol_whitelist', 'file', '-f', 'f32le', '-ar', String(sr), '-ac', '1', '-i', 'score.f32',
      '-filter_complex', '[2:a]aresample=' + rate +
        ',pan=stereo|c0=c0|c1=c0[bed];[1:a][bed]amix=inputs=2:duration=first:normalize=0[mix]',
      '-map', '0:v:0', '-map', '[mix]',
    ] : ['-map', '0:v:0', '-map', '1:a:0'];
    await run(encoder(env), [
      ...common, '-progress', 'pipe:1', ...input('video.ffconcat'), ...input('audio.ffconcat'),
      ...soundtrack, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
      '-ar', String(rate), '-movflags', '+faststart', '-t', String(spec.total), output,
    ], {
      cwd: dir, signal, timeout: Math.max(3600000, spec.total * 1000),
      progress: (t) => {
        if (Number.isFinite(t)) update('合并全片画面和声轨', Math.min(98, 86 + Math.floor((t * 12) / done)), done);
      },
    });
    update('校验全片帧数与声轨时长', 99, done);
    if (!matchesCinema(await inspectMovie(env, output, signal), spec))
      throw new RenderError('整片帧数或声轨与时间轴不符，未发布，请检查制作单元。');
    const bytes = (await stat(output)).size;
    signal.throwIfAborted();
    await rename(output, join(folder, 'episode.mp4'));
    return { bytes, reused };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
