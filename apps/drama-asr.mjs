import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { HttpError, transaction } from './database.mjs';

const worker = fileURLToPath(new URL('./drama-recognize.mjs', import.meta.url));
const runtime = (env) => resolve(env.LEAFDRAFT_DRAMA_ASR || join(dirname(worker), '../../drama-asr'));
export const canRecognize = (env) => ['model.int8.onnx', 'tokens.txt', 'node_modules/sherpa-onnx-node/package.json']
  .every((name) => existsSync(join(runtime(env), name)));

function run(bin, args, input, limit) {
  return new Promise((accept, reject) => {
    const child = execFile(bin, args, {
      timeout: 45000, killSignal: 'SIGKILL', maxBuffer: limit, encoding: 'buffer',
      // Do not give the native decoder access to service keys.
      env: { PATH: process.env.PATH, LANG: 'en_US.UTF-8' },
    }, (err, out) => err ? reject(err) : accept(out));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

export async function decodeSpeech(env, path) {
  if (!canRecognize(env)) throw new HttpError(503, '本机语音识别模型未安装，请检查短剧服务。');
  let bytes;
  try {
    bytes = await run(env.LEAFDRAFT_DRAMA_FFMPEG || 'ffmpeg',
      ['-v','error','-nostdin','-protocol_whitelist','file','-f','mov','-i',path,'-map','0:a:0?',
        '-t','60','-vn','-ac','1','-ar','16000','-f','f32le','pipe:1'], null, 4 * 16000 * 61);
  } catch {
    throw new HttpError(422, '无法读取原声，请检查视频是否带有音轨及 FFmpeg 配置。');
  }
  if (bytes.length < 6400) throw new HttpError(422, '原声音轨过短，保留当前字幕。');
  const samples = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
  const peaks = [];
  for (let i = 0; i < samples.length; i += 640) {
    let sum = 0;
    for (let j = i; j < Math.min(samples.length, i + 640); j++) sum += samples[j] ** 2;
    peaks.push(Math.min(100, Math.round(155 * Math.pow(sum / 640, 0.24))));
  }
  const seconds = samples.length / 16000;
  if (Math.max(...peaks) < 3) return { tokens: [], times: [], peaks, seconds };
  try {
    const result = JSON.parse(await run(process.execPath, [worker, runtime(env)], bytes, 192 * 1024));
    const { tokens, times } = result;
    if (!Array.isArray(tokens) || !Array.isArray(times) || tokens.length !== times.length || tokens.length > 2048 ||
        tokens.some((v) => typeof v !== 'string') ||
        times.some((t, i) => !Number.isFinite(t) || t < 0 || t > seconds + 0.15 || (i && t < times[i - 1])))
      throw Error('Invalid timecodes');
    return { tokens, times, peaks, seconds };
  } catch {
    throw new HttpError(503, '本地识别未返回有效时间，请重试本段。');
  }
}

// One decoder at a time, shared across automatic generation and manual review.
// Only the private immutable file path can key a result. No extracted audio files.
const cache = new Map();
let tail = Promise.resolve();
export function recognizeClip(env, path) {
  if (cache.has(path)) return cache.get(path);
  const pending = tail.then(() => decodeSpeech(env, path));
  cache.set(path, pending);
  tail = pending.then(() => {
    if (cache.size > 128) cache.delete(cache.keys().next().value);
  }, () => cache.delete(path));
  return pending;
}

export function registerCaptions(app, { env, pool, scope, filePath, recognize = recognizeClip }) {
  const path = '/api/drama/projects/:book/captions';
  const tasks = new Map();
  function key(req, workspace, book) {
    const episode = Number(req.query.episode);
    if (!Number.isInteger(episode) || episode < 0 || episode > 100000) throw new HttpError(400, '请先选择剧集。');
    return JSON.stringify([workspace, book, episode]);
  }
  const view = ({ id, results, total, current, finished }) => ({
    id, total, current, finished, completed: results.length, ...(finished ? { results } : {}),
  });
  app.get(path, async (req, reply) => {
    const [workspace, book] = await scope(req);
    reply.header('cache-control', 'no-store');
    const task = tasks.get(key(req, workspace, book));
    return task && task.id !== req.query.known ? view(task) : { id: null };
  });
  app.post(path, { bodyLimit: 24576 }, async (req, reply) => {
    const [workspace, book] = await scope(req);
    const id = key(req, workspace, book);
    if (recognize === recognizeClip && !canRecognize(env)) throw new HttpError(503, '未安装本地语音识别模型。');
    const clips = req.body?.clips;
    if (!Array.isArray(clips) || !clips.length || clips.length > 120 ||
        new Set(clips.map((c) => c?.index)).size !== clips.length)
      throw new HttpError(400, '请选择需要对齐的视频。');
    const episode = await transaction(pool, workspace, async (db) => (await db.query(
      "SELECT project->'episodes'->$3::int AS episode FROM drama_projects WHERE workspace_id=$1 AND book_id=$2",
      [workspace, book, Number(req.query.episode)])).rows[0]?.episode);
    const files = clips.map((c) => {
      const index = c?.index;
      const shot = episode?.mod?.[index];
      const file = shot?.files?.[shot.take];
      if (!Number.isInteger(index) || index < 0 || !episode?.plan?.[index] || file?.type !== 'drama' ||
          file.workspace !== workspace || file.book !== book || file.filename !== c.filename ||
          !/^[a-f0-9]{64}\.mp4$/.test(c.filename))
        throw new HttpError(409, '视频版本已变化，请刷新后重新对齐。');
      return { index, filename: c.filename, path: filePath(env, workspace, book, c.filename) };
    });
    if ([...tasks.values()].some((x) => !x.finished && x.workspace === workspace))
      throw new HttpError(409, '本机正在对齐，请等本次任务完成。');
    const task = { id: randomUUID(), workspace, results: [], total: files.length, current: files[0].index, finished: false };
    tasks.set(id, task);
    (async () => {
      for (const { index, filename, path } of files) {
        task.current = index;
        try {
          const speech = await recognize(env, path);
          task.results.push({ index, filename, speech });
        } catch (error) {
          task.results.push({ index, filename, error: error instanceof HttpError ? error.message : '本段识别失败。' });
        }
      }
      task.finished = true;
      setTimeout(() => { if (tasks.get(id) === task) tasks.delete(id); }, 1800000).unref();
    })();
    return reply.code(202).send(view(task));
  });
}
