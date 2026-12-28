import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile, stat, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { promisify } from 'node:util';
import { localCodexWorkspace } from './model-settings.mjs';
import { HttpError } from './database.mjs';
import { canRecognize, recognizeClip } from './drama-asr.mjs';
import { alignShot, setTrack } from '../public/drama/caption-sync.js';
import { saveMediaFile, readMediaFile, imageLimit, filePath } from './drama-files.mjs';
import { voicePlan } from '../public/drama/voices.js';
import { usesVideo } from '../public/drama/vod.js';
import { runProvider } from './drama-cloud.mjs';
import { localAddress, generateLocal, mediaBlob } from '../public/drama/comfy.js';
import { referenceBatch } from '../public/drama/adaptation.js';
import { needsPrevious, previousShot, shotReferences, videoPrompt } from '../public/drama/output.js';
import {
  validateProfile,
  mediaKind,
  referenceInput,
  runReferenceBatch,
  assetsInUse,
  bindImage, imageTarget,
  selectedFile,
} from '../public/drama/production.js';

// Disabled on shared servers. The operator pins one endpoint on this computer;
// neither a project file nor an API caller may choose destinations for fetch.
export function mediaAddress(env, workspace) {
  if (!env.LEAFDRAFT_DRAMA_COMFY || localCodexWorkspace(env) !== workspace) return null;
  return localAddress(env.LEAFDRAFT_DRAMA_COMFY);
}
export function mediaSpec(env, workspace, body) {
  const address = mediaAddress(env, workspace);
  if (!address) throw new HttpError(403, '本机未启用媒体后台。');
  let profile;
  try {
    profile = validateProfile(body.profile);
  } catch {
    throw new HttpError(400, '请检查本地模型工作流和参数。');
  }
  if (!profile.workflow.trim() || profile.address !== address)
    throw new HttpError(400, '请使用本机后台已配置的 ComfyUI 地址。');
  const { workflow, long, short, fps, max, outputNode } = profile;
  return { model: address, media: { workflow, address, long, short, fps, max, outputNode } };
}

// Use a private seekable input (also handles MP4 with the index at the end).
// Only decode the final second. No document-supplied filesystem path or URL.
export async function tailFrame(blob, signal, env, filename) {
  const dir = await mkdtemp(join(tmpdir(), 'drama-tail-'));
  try {
    const file = join(dir, 'clip');
    await writeFile(file, blob.stream(), { signal });
    const format = /\.(webm|mkv)$/iu.test(filename) ? 'matroska' : 'mov';
    const { stdout } = await promisify(execFile)(
      env.LEAFDRAFT_DRAMA_FFMPEG || 'ffmpeg',
      [
        '-nostdin',
        '-loglevel',
        'error',
        '-protocol_whitelist',
        'file',
        '-sseof',
        '-1',
        '-f',
        format,
        '-i',
        file,
        '-an',
        '-vf',
        'reverse',
        '-frames:v',
        '1',
        '-f',
        'image2pipe',
        '-vcodec',
        'png',
        'pipe:1',
      ],
      { signal, timeout: 45000, maxBuffer: 32 * 1024 * 1024, encoding: 'buffer' },
    );
    if (!stdout.length) throw new Error();
    return new Blob([stdout], { type: 'image/png' });
  } catch (error) {
    throw new Error(error.code === 'ENOENT' ? '生成连续镜头需在本机配置 FFmpeg。' : '无法提取上一段尾帧。');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
// Give image-conditioned video models an exact canvas, including older
// uploads and inherited first frames. Never change the original file.
export async function fitReference(blob, format, signal, env) {
  if (!format) return blob;
  const codec = { 'image/jpeg': 'mjpeg', 'image/png': 'png', 'image/webp': 'webp' }[blob.type];
  if (!codec || blob.size > imageLimit) throw new HttpError(400, '请检查参考图的格式和大小。');
  const { width, height } = format;
  if (![width, height].every((v) => Number.isInteger(v) && v > 0 && v <= 4096))
    throw new HttpError(400, '请检查全剧画面尺寸。');
  const dir = await mkdtemp(join(tmpdir(), 'drama-canvas-'));
  try {
    const src = join(dir, 'source');
    await writeFile(src, blob.stream(), { signal });
    const { stdout } = await promisify(execFile)(
      env.LEAFDRAFT_DRAMA_FFMPEG || 'ffmpeg',
      [
        '-nostdin',
        '-loglevel',
        'error',
        '-protocol_whitelist',
        'file',
        '-filter_threads',
        '1',
        '-f',
        'image2pipe',
        '-c:v',
        codec,
        '-i',
        src,
        '-vf',
        `scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1`,
        '-frames:v',
        '1',
        '-threads',
        '1',
        '-q:v',
        '2',
        '-f',
        'image2pipe',
        '-vcodec',
        'mjpeg',
        'pipe:1',
      ],
      { signal, timeout: 45000, maxBuffer: imageLimit, encoding: 'buffer' },
    );
    if (!stdout.length) throw new Error();
    return new Blob([stdout], { type: 'image/jpeg' });
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(
      error.code === 'ENOENT' ? '适配画面尺寸需要配置 FFmpeg。' : '参考图无法适配全剧画幅，请检查图片文件。',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
// Work only on a private copy. Drop the prior dialogue, subtitles and metadata.
// Preserve the original video stream whenever it fits the remaining VOD budget.
export async function referenceVideo(blob, budget, signal, env) {
  if (blob.type !== 'video/mp4' || budget < 128 * 1024)
    throw new HttpError(400, '上一段需为 MP4，且参考图和样音需为视频留出直传空间。');
  const dir = await mkdtemp(join(tmpdir(), 'drama-continuation-'));
  try {
    const src = join(dir, 'input.mp4'),
      dst = join(dir, 'video.mp4');
    await writeFile(src, blob.stream(), { signal });
    const ff = env.LEAFDRAFT_DRAMA_FFMPEG || 'ffmpeg';
    const probe = env.LEAFDRAFT_DRAMA_FFPROBE || join(dirname(ff), 'ffprobe');
    const run = (bin, args) =>
      promisify(execFile)(bin, ['-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov', ...args], {
        signal,
        timeout: 90000,
        maxBuffer: 256 * 1024,
      });
    const info = async (file) => {
      const { stdout } = await run(probe, [
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=duration,width,height,codec_name',
        '-of',
        'json',
        file,
      ]);
      return JSON.parse(stdout).streams[0];
    };
    const stream = await info(src);
    const seconds = Number(stream.duration);
    if (!(seconds >= 2 && seconds <= 180))
      throw new HttpError(400, '上一段视频时长异常，海螺 H3 需要至少 2 秒的参考视频。');
    const write = async (args) => {
      await run(ff, [
        '-y',
        '-nostdin',
        '-i',
        src,
        '-map',
        '0:v:0',
        '-an',
        '-sn',
        '-dn',
        '-map_metadata',
        '-1',
        '-map_chapters',
        '-1',
        ...args,
        '-movflags',
        '+faststart',
        dst,
      ]);
      if ((await stat(dst)).size > budget) return null;
      const out = await info(dst);
      if (
        !(
          Number(out.duration) >= 2 &&
          Number(out.duration) <= 15 &&
          Number(out.duration) >= Math.min(15, seconds) - 0.12
        )
      )
        return null;
      return readFile(dst);
    };
    const short = Math.min(stream.width, stream.height),
      long = Math.max(stream.width, stream.height);
    if (long > 2.5 * short) throw new HttpError(400, '上一段视频宽高比超出海螺 H3 支持范围。');
    if (seconds <= 15 && short >= 256 && long <= 5760 && stream.codec_name === 'h264') {
      const original = await write(['-c:v', 'copy']);
      if (original) return original;
    }
    // Over 15 s, discard the start, never the handoff at the end.
    const rate = Math.floor(((budget - 32768) * 8) / Math.min(15, seconds));
    const codec =
      process.platform === 'darwin' ? ['h264_videotoolbox', '-allow_sw', '1'] : ['libx264', '-preset', 'fast'];
    for (const [encoder, side, factor] of [
      [codec, 640, 0.82],
      [['mpeg4'], 448, 0.56],
    ]) {
      const scale = stream.width > stream.height ? '-2:' + side : side + ':-2';
      try {
        const bytes = await write([
          '-vf',
          'trim=start=' + Math.max(0, seconds - 15) + ',setpts=PTS-STARTPTS,scale=' + scale + ',setsar=1',
          '-pix_fmt',
          'yuv420p',
          '-threads',
          '2',
          '-c:v',
          ...encoder,
          '-b:v',
          String(Math.floor(rate * factor)),
        ]);
        if (bytes) return bytes;
      } catch {
        signal.throwIfAborted();
      }
    }
    throw new HttpError(400, '上段视频无法适配腾讯云 7 MB 直传限制，未提交生成。请检查视频或减少参考图。');
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof HttpError) throw error;
    throw new HttpError(
      400,
      error.code === 'ENOENT'
        ? '视频续拍需要本机 FFmpeg 和 FFprobe。'
        : '无法读取上段视频，未提交生成。请检查上一段使用的版本。',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const flag = (e, j) => {
  if (!e.flags.includes('r' + j)) e.flags.push('r' + j);
};
export async function runMedia({
  s,
  spec,
  timer,
  pendingImages,
  env,
  workspace,
  book,
  signal,
  measure,
  report,
  checkpoint,
  update,
  view,
  progress,
}) {
  const address = mediaAddress(env, workspace),
    profile = spec.media;
  const remote = !!profile.provider;
  if (!remote && (!address || profile.address !== address)) throw new HttpError(403, '本机媒体端点已改变。');
  const e = s.episodes[s.ep],
    batch = spec.action === 'episodeImages',
    kind = mediaKind(spec.action),
    image = kind === 'image';
  const indices = batch
    ? pendingImages
    : image
      ? [s.asset]
      : spec.action === 'clip'
        ? [s.index]
        : e.plan.map((_, i) => i).filter((i) => !selectedFile(e.mod[i]));
  if (
    spec.clipIndices &&
    (s.ep !== spec.episode || JSON.stringify(indices) !== JSON.stringify(spec.clipIndices.slice(progress.completed)))
  )
    throw new HttpError(409, '视频清单与已保存进度不一致，请结束任务并重新核对。');
  const continuous = (i) => needsPrevious(e, i, profile, s);
  const list = s.bible
    ? assetsInUse(s, !batch && image && !['episode', 'used'].includes(s.catalogScope) ? undefined : s.ep + 1)
    : [];
  const loadFile = async (file, signal) => {
    if (file.type === 'drama') return readMediaFile(env, workspace, book, file);
    if (!address || file.address !== address || file.type === 'browser')
      throw new HttpError(409, '素材未保存在此工作台，请上传所需参考图。');
    return mediaBlob(file, signal);
  };
  async function generate(i, resumeId, onQueued) {
    const q = image ? null : e.mod[i];
    const refs = image ? [] : shotReferences(q, list, s.images, s.ep, s);
    const prior = !image && continuous(i) ? previousShot(s, i) : null;
    const previous = prior && selectedFile(prior.shot);
    const duration = image ? undefined : e.plan[i][1];
    if (duration > profile.max) throw new Error('分段超出当前模型时长，请调整剧本。');
    if (
      !image &&
      continuous(i) &&
      (remote ? profile.mode === 'first' : profile.workflow.includes('{{first_frame}}')) &&
      !previous
    )
      throw new Error('请先生成上一段获取尾帧。');
    const portrait = image && spec.portraitLinks?.[i];
    const portraitFile = portrait && s.images[portrait.id]?.[portrait.version - 1];
    if (portrait && (portraitFile?.type !== 'drama' || list[i].type !== 'look' ||
      list[portrait.id]?.person !== list[i].person || portrait.id === i))
      throw new HttpError(409, '同角色参考图尚未就绪或已变更，请核对后重试。');
    const { prompt, negative } = image
      ? referenceInput(s, list[i], !!portrait)
      : { prompt: videoPrompt(q, spec.format, list), negative: s.avoid };
    if (!prompt) throw new Error('请先生成本段视频提示词。');
    const voice = image ? null : voicePlan(s, q, profile);
    if (!resumeId && voice?.error) throw new HttpError(400, voice.error);
    const stop = AbortSignal.any([signal, AbortSignal.timeout(2 * 3600000)]);
    const input = {
      kind,
      signal: stop,
      report: batch ? () => {} : report,
      negative,
      landscape: !!s.ratio,
      format: spec.format,
      prompt,
      portraitFile,
      previous,
      continuous: !image && continuous(i),
      duration,
      resumeId,
      onQueued,
    };
    const extract = (blob, signal) =>
      previous.lastFrame
        ? readMediaFile(env, workspace, book, previous.lastFrame)
        : tailFrame(blob, signal, env, previous.filename);
    if (!remote) return generateLocal(profile, { ...input, refs: refs.map((v) => v.file), extract, loadFile });
    const load = async (file, tail) => {
      if (tail && file.lastFrame)
        return fitReference(await readMediaFile(env, workspace, book, file.lastFrame), spec.format, stop, env);
      const blob = await loadFile(file, stop);
      if (tail) return fitReference(await extract(blob, stop), spec.format, stop, env);
      if (blob.size > imageLimit || !/^image\/(png|jpeg|webp)$/u.test(blob.type))
        throw new HttpError(400, '请检查本段参考图格式和文件大小。');
      if (image) {
        if (blob.size <= 7 * 1024 * 1024) return blob;
        return fitReference(blob, s.ratio ? { width: 1920, height: 1080 } : { width: 1080, height: 1920 }, stop, env);
      }
      if (
        usesVideo(profile) &&
        previous &&
        (blob.size > 450000 || spec.format.width > 1600 || spec.format.height > 1600)
      )
        return fitReference(blob, s.ratio ? { width: 1280, height: 720 } : { width: 720, height: 1280 }, stop, env);
      if (file.fitted && file.format?.width === spec.format?.width && file.format?.height === spec.format?.height)
        return blob;
      return fitReference(blob, spec.format, stop, env);
    };
    let lastFrame;
    const saveFrame = async (data) => {
      lastFrame = await saveMediaFile(env, workspace, book, data, 'image');
    };
    const bytes = await runProvider(env, workspace, profile, {
      ...input,
      refs,
      load,
      saveFrame,
      voices: voice?.refs,
      dialogue: q?.dialogue,
      loadVoice: (file) => readMediaFile(env, workspace, book, file),
      loadVideo: async (file, budget) => {
        report(!i ? '承接同场上一单元的末段视频' : '准备第 ' + i + ' 段视频 · 续拍第 ' + (i + 1) + ' 段');
        return referenceVideo(await readMediaFile(env, workspace, book, file), budget, stop, env);
      },
    });
    let stored = await saveMediaFile(env, workspace, book, bytes, kind);
    if (image && spec.format && env.LEAFDRAFT_DRAMA_FFMPEG) {
      const original = stored;
      const blob = await readMediaFile(env, workspace, book, original);
      const fitted = await fitReference(blob, spec.format, stop, env);
      stored = await saveMediaFile(env, workspace, book, Buffer.from(await fitted.arrayBuffer()), kind);
      stored.original = original;
      stored.fitted = true;
    }
    if (spec.format) stored.format = spec.format;
    if (image && profile.provider === 'tencent' && spec.imageRecipe === 1) {
      stored.generation = {
        prompt, negative, style: s.style, model: profile.model, version: profile.version,
        ...(portrait ? { reference: list[portrait.id].label + ' · V' + portrait.version } : {}),
      };
    }
    if (lastFrame) stored.lastFrame = lastFrame;
    if (usesVideo(profile) && previous)
      stored.continuation = {
        ...(i === 0 ? { episode: prior.episode } : {}),
        segment: prior.index + 1,
        version: prior.shot.take + 1,
        filename: previous.filename,
        model: 'Hailuo H3',
      };
    if (voice?.refs.length)
      stored.voiceRefs = voice.refs.map(({ name, version, file }) => ({ name, version, filename: file.filename }));
    return stored;
  }
  if (batch) {
    const { versions } = referenceBatch(s, list);
    if (
      spec.episode !== s.ep ||
      indices.length + progress.completed !== spec.imageIndices.length ||
      spec.imageIndices.some((i) => {
        const prior = spec.imageVersions?.[i] ?? 0;
        return versions[i] !== prior && versions[i] !== prior + 1;
      })
    )
      throw new HttpError(409, '本集参考图清单已变化，请结束任务并重新核对。');
    const mediaIds = { ...progress.mediaIds };
    // A paused job from the serial worker can still be waiting for a receipt.
    if (progress.mediaId && indices.includes(progress.mediaIndex)) mediaIds[progress.mediaIndex] = progress.mediaId;
    return runReferenceBatch({
      s,
      indices,
      list,
      concurrency: spec.concurrency ?? 1,
      imageVersions: spec.imageVersions,
      imageScope: spec.imageScope,
      links: spec.portraitLinks,
      timer,
      signal,
      mediaIds,
      generate,
      persist(details, event) {
        if (event !== 'image') return update({ ...view(), ...details }, null, false, event === 'receipt');
        if (s.page !== 'video') {
          s.page = 'assets';
          s.catalogScope = e.plan.length ? 'used' : 'episode';
        }
        return checkpoint(details);
      },
    });
  }
  for (const i of indices) {
    const unit = s.movie?.units?.[s.ep];
    const label = unit ? '第 ' + unit.scene + ' 场 · ' + unit.part + '/' + unit.parts : '第 ' + (s.ep + 1) + ' 集';
    report(image ? '生成参考图' : label + ' · 第 ' + (i + 1) + ' 段视频');
    const file = await measure(kind, () =>
      generate(i, progress.mediaIndex === i ? progress.mediaId : null, async (mediaId) => {
        report(remote ? (image ? '生图服务已接收任务' : '视频服务已接收任务') : '本机 ComfyUI 生成中');
        await update({ ...view(), mediaId, mediaIndex: i }, null, false, true);
      }),
    );
    if (image) {
      bindImage(s, i, file, imageTarget(s, i, spec.imageScope ?? 'series'));
      s.page = 'assets';
    } else {
      const q = e.mod[i];
      s.index = i;
      (q.files ??= []).push(file);
      q.take = q.files.length - 1;
      e.use[i] = q.take + 1;
      e.flags = e.flags.filter((f) => f !== 'r' + i);
      if (e.use[i + 1] && continuous(i + 1)) flag(e, i + 1);
      const next = s.episodes[s.ep + 1];
      if (unit && i === e.plan.length - 1 && next?.use[0] && needsPrevious(next, 0, profile, { ...s, ep: s.ep + 1 }))
        flag(next, 0);
      e.k = 3;
      e.error = '';
      s.page = 'video';
    }
    await checkpoint();
    // The paid video is already durable. ASR cannot fail or re-submit it.
    if (!image && e.autoCaptions !== false && canRecognize(env) && file.type === 'drama') {
      report('第 ' + (i + 1) + ' 段已保存 · 本地对齐原声字幕');
      await update(view());
      try {
        const speech = await recognizeClip(env, filePath(env, workspace, book, file.filename));
        setTrack(e, i, alignShot(e, i, speech));
        delete e.mod[i].captionError;
      } catch {
        e.mod[i].captionError = file.filename;
      }
      await checkpoint();
    }
  }
}
