import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, unlink, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { digest, HttpError, transaction } from './database.mjs';
import { localCodexWorkspace } from './model-settings.mjs';
import { projectFormat } from '../public/drama/output.js';
import { audioClips, musicOf } from '../public/drama/mix-library.js';
import { subtitles } from '../public/drama/timeline.js';
import { endingScene } from '../public/drama/adaptation.js';
import { realCues } from '../public/drama/caption-sync.js';
import { cinemaTimeline } from '../public/drama/cinema-export.js';
import { inspectMovie, makeFilm, makeCinema, RenderError } from './drama-render.mjs';

const bad = (message = '时间轴数据不完整，请刷新后重新检查。') => {
  throw new HttpError(400, message);
};
const valid = (n, min, max) => Number.isFinite(n) && n >= min && n <= max;
const active = (j) => ['running', 'queued', 'cancelling'].includes(j.status);
const busyFor = (list, book, episode) => list.find((j) => j.book === book && j.episode === episode && active(j));
function reference(file, workspace, book, ext) {
  if (
    file?.type !== 'drama' ||
    file.workspace !== workspace ||
    file.book !== book ||
    typeof file.filename !== 'string' ||
    !/^[a-f0-9]{64}\.(mp3|mp4)$/.test(file.filename) ||
    !file.filename.endsWith(ext)
  )
    bad('素材缺失或来自其他项目，请先核对时间轴。');
  return file.filename;
}
function pngLayer(data, { width, height }) {
  if (typeof data !== 'string' || data.length > 5 * 1024 * 1024) bad('字幕图层大小错误。');
  const b = Buffer.from(data, 'base64');
  if (
    b.length < 45 ||
    b.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
    b.readUInt32BE(16) !== width ||
    b.readUInt32BE(20) !== height ||
    b[24] !== 8 ||
    b[25] !== 6
  )
    bad('字幕图层与画幅不符。');
  let end = 8,
    done = false;
  while (end < b.length) {
    const chunk = b.toString('ascii', end + 4, end + 8);
    if (!['IHDR', 'IDAT', 'IEND', 'sRGB', 'pHYs', 'cHRM', 'gAMA'].includes(chunk) || (chunk === 'IHDR') !== (end === 8))
      bad('无法识别字幕图层。');
    end += b.readUInt32BE(end) + 12;
    if (chunk === 'IEND') {
      done = true;
      break;
    }
  }
  if (!done || end !== b.length) bad('字幕图层不完整。');
  return data;
}

// Only the saved project's immutable handles may be used, never client paths,
// URLs, filter strings or arbitrary executable options.
export function createFilmPlan(row, body, workspace, book) {
  if (!row || row.revision !== body.revision) throw new HttpError(409, '项目已有更新，请等同步完成后刷新再导出。');
  const e = row.episode;
  if (
    !Array.isArray(e?.plan) ||
    !e.plan.length ||
    e.plan.length > 120 ||
    !Array.isArray(e.mutes) ||
    !Array.isArray(body.items) ||
    e.plan.length !== body.items.length
  )
    bad();
  const format = projectFormat(row);
  const shots = e.plan.map((part, i) => {
    const shot = e.mod[i],
      item = body.items[i];
    const file = reference(shot?.files?.[shot.take], workspace, book, '.mp4');
    if (!Number.isInteger(part[1]) || !valid(part[1], 1, 60) || item?.file !== file || part[1] !== item.seconds)
      bad('原片版本或时长已变化，请刷新后再导出。');
    const join = i === e.plan.length - 1 ? [0, 0.4] : e.joins?.[i] || item.join;
    if (!Array.isArray(join) || ![0, 1, 2].includes(join[0]) || ![0.2, 0.4, 0.6].includes(join[1])) bad();
    return { file, seconds: part[1], native: !e.mutes.includes(0) && shot.native !== 0, join: [join[0], join[1]] };
  });
  const total = shots.reduce((sum, c) => sum + c.seconds, 0);
  if (
    total > 180 ||
    !Array.isArray(body.lines) ||
    body.lines.length > 500 ||
    !valid(e.level, 0, 100) ||
    !valid(e.duck, 0, 22)
  )
    bad();
  const cues = [],
    lines = [];
  for (const line of body.lines) {
    if (
      !line ||
      !Number.isInteger(line.j) ||
      !shots[line.j] ||
      typeof line.subtitle !== 'string' ||
      line.subtitle.length > 2000 ||
      !valid(line.at, 0, total) ||
      !valid(line.len, 0, 60) ||
      !valid(line.subAt, 0, total) ||
      !valid(line.subEnd, line.subAt, total)
    )
      bad();
    const { at, len, subAt, subEnd, subtitle } = line;
    if (shots[line.j].native) lines.push({ at, len });
    cues.push({ subAt, subEnd, subtitle });
  }
  const delivery = e.mutes.includes(1) ? 2 : e.sub;
  if (![0, 1, 2].includes(delivery)) bad();
  let layers = [];
  if (delivery === 0 && cues.length) {
    if (!Array.isArray(body.layers) || body.layers.length !== cues.length + 1) bad('请重新准备内嵌字幕。');
    layers = body.layers.map((p) => pngLayer(p, format));
  }
  if ((e.fxClips?.length || 0) > 200) bad('本集音效较多，请精简到 200 处以内。');
  const tracks = audioClips(e, total)
    .filter((c) => !e.mutes.includes(c.kind === 'music' ? 2 : 4))
    .map((c) => {
      const { kind, offset, start, length, volume, loop } = c,
        seconds = c.item.seconds;
      if (
        !valid(seconds, 0.05, 300) ||
        !valid(offset, 0, seconds) ||
        !valid(start, 0, total) ||
        !valid(length, 0, total) ||
        !valid(volume, 0, 150)
      )
        bad();
      return {
        file: reference(c.item.file, workspace, book, '.mp3'),
        kind,
        offset,
        start,
        length,
        volume,
        loop,
        seconds,
      };
    });
  const bed = e.mutes.includes(2) || musicOf(e) ? null : e.music;
  if (bed != null && ![0, 1].includes(bed)) bad('缺少选中的配乐。');
  return { format, shots, cues, lines, tracks, bed, total, level: e.level, duck: e.duck, layers, delivery };
}

// Only a clean picture is reusable. Subtitles are regenerated from the latest
// saved edit, while dialogue timing still affects music ducking in the mix.
export function unitSignature({ layers, format, shots, lines, tracks, bed, level, duck }) {
  return layers?.length ? null : digest(JSON.stringify([format, shots, lines, tracks, bed, level, duck]));
}

export function createCinemaPlan(row, body, workspace, book) {
  if (!row || row.revision !== body.revision) throw new HttpError(409, '电影已有更新，请同步后重新导出。');
  if (![1, 2].includes(body.delivery)) bad('请选择独立 SRT 或无字幕。');
  const score = body.score ?? 'keep';
  if (!['keep', 'none', '0', '1'].includes(score)) bad('请重新选择整片配乐。');
  const s = row.project;
  let timeline;
  try {
    timeline = cinemaTimeline(s, book, workspace);
  } catch {
    bad('请核对电影场次表和制作单元。');
  }
  const first = timeline.issues[0];
  if (first) bad(first.label + ' · ' + first.issue);
  const cues = [];
  const units = timeline.rows.map(({ index, start, label }) => {
    const e = s.episodes[index];
    try {
      const items = e.plan.map((part, j) => {
        const shot = e.mod[j];
        return {
          file: shot.files[shot.take].filename,
          seconds: part[1],
          join: [endingScene(shot) === e.mod[j + 1]?.scene ? 0 : 2, 0.4],
        };
      });
      const episode = { ...e, sub: 1, mutes: score === 'keep' ? e.mutes : [...e.mutes, 2] };
      const unit = createFilmPlan(
        { revision: row.revision, ratio: s.ratio, outputResolution: s.outputResolution, episode },
        { revision: row.revision, items, lines: realCues(e) }, workspace, book,
      );
      if (body.delivery === 1 && e.sub !== 2 && unit.delivery === 1) {
        for (const { subAt, subEnd, subtitle } of unit.cues) {
          if (subtitle.trim() && subEnd > subAt) cues.push({ subAt: start + subAt, subEnd: start + subEnd, subtitle });
        }
      }
      unit.cues = [];
      return { ...unit, label, signature: unitSignature(unit) };
    } catch (e) {
      bad(label + ' · ' + (e instanceof HttpError ? e.message : '请核对此单元的时间轴与对白。'));
    }
  });
  cues.sort((a, b) => a.subAt - b.subAt);
  return { units, score, cues, total: timeline.total, format: units[0].format, delivery: cues.length ? 1 : 2 };
}

export function registerExports(app, { pool, env, scope, mediaRoot, filePath, writePrivate, stream }) {
  const path = '/api/drama/projects/:book/exports';
  const history = [];
  let loading,
    inflight,
    current,
    stop = false;
  const root = () => join(mediaRoot(env, localCodexWorkspace(env)), 'renders-v1');
  const folder = (j) => join(root(), j.id);
  const save = (j) => writePrivate(join(folder(j), 'status.json'), JSON.stringify(j));
  const read = (j, file) => readFile(join(folder(j), file), 'utf8').then(JSON.parse);
  const workspaceOf = (req) => {
    const workspace = req.user.workspace;
    if (req.query.workspace !== workspace || localCodexWorkspace(env) !== workspace)
      throw new HttpError(403, '请在本机原账号查看成片。');
    return workspace;
  };
  async function processOne(job) {
    const controller = new AbortController();
    current = { job, controller };
    const { signal } = controller;
    try {
      job.status = 'running';
      job.started = Date.now();
      job.percent = 1;
      await save(job);
      const spec = await read(job, 'timeline.json');
      const resolve = (file) => filePath(env, localCodexWorkspace(env), job.book, file);
      const update = (message, percent, seconds) => {
        if (signal.aborted) return;
        job.message = message;
        job.percent = percent;
        if (seconds != null) job.position = Math.min(seconds, job.total);
      };
      let result;
      if (job.movie) {
        const copies = new Map();
        for (const j of history) {
          if (j.book === job.book && !j.movie && j.status === 'completed' && j.signature)
            copies.set(j.signature, join(folder(j), 'episode.mp4'));
        }
        const cache = join(root(), 'cinema', digest(job.book));
        result = await makeCinema(env, spec, resolve, folder(job), signal, update, cache, copies);
      } else result = await makeFilm(env, spec, resolve, folder(job), signal, update);
      Object.assign(job, result, { status: 'completed', message: '成片已就绪', percent: 100, position: job.total });
    } catch (e) {
      if (!signal.aborted && process.env.NODE_ENV === 'test') console.warn(e.message, e.diagnostic || '');
      if (signal.aborted && stop && job.status !== 'cancelling') {
        Object.assign(job, { status: 'queued', message: '服务恢复后重新渲染', percent: 0, position: 0 });
      } else if (signal.aborted) Object.assign(job, { status: 'cancelled', message: '已取消' });
      else
        Object.assign(job, {
          status: 'failed',
          message:
            e instanceof RenderError
              ? e.message
              : e.code === 'ENOSPC'
                ? '本机磁盘空间不足。'
                : '导出失败，请核对本机素材后重新导出。',
        });
    } finally {
      current = null;
      if (!active(job)) job.finished = Date.now();
      await save(job);
      if (!active(job)) await unlink(join(folder(job), 'timeline.json')).catch(() => {});
    }
  }
  function pump() {
    if (stop || inflight) return;
    const next = history.find((j) => j.status === 'queued');
    if (!next) return;
    inflight = processOne(next)
      .catch(() => {
        if (next.status !== 'completed')
          Object.assign(next, { status: 'failed', message: '无法写入渲染记录，请检查本机存储空间。' });
      })
      .finally(() => {
        inflight = null;
        pump();
      });
  }
  async function restore() {
    const ids = await readdir(root()).catch((err) => {
      if (err.code === 'ENOENT') return [];
      throw err;
    });
    for (const id of ids.filter((x) => /^[a-f0-9-]{36}$/.test(x))) {
      const job = await read({ id }, 'status.json').catch(() => null);
      if (!job || job.id !== id) continue;
      if (job.status === 'cancelling') Object.assign(job, { status: 'cancelled', message: '已取消' });
      if (job.status === 'running')
        Object.assign(job, { status: 'queued', message: '恢复排队', percent: 0, position: 0 });
      history.push(job);
    }
    history.sort((a, b) => a.created - b.created);
    pump();
  }
  // Eager recovery belongs only to the standalone drama worker. The account
  // server also imports these routes but must never start the same job on boot.
  const ready = () =>
    (loading ??= restore().catch((e) => {
      loading = null;
      throw e;
    }));
  app.server.once('listening', () => {
    if (localCodexWorkspace(env) && app.server.address()?.port === (Number(env.LEAFDRAFT_DRAMA_API_PORT) || 4189))
      ready().catch(() => console.warn('短剧导出队列将在下次访问时恢复。'));
  });
  app.addHook('onClose', async () => {
    stop = true;
    current?.controller.abort();
    await inflight;
  });
  app.get('/api/drama/exports', async (req, reply) => {
    workspaceOf(req);
    await ready();
    reply.header('Cache-Control', 'private, no-store');
    return { jobs: history.slice().reverse() };
  });
  async function getEpisode(workspace, book, ep) {
    if (!Number.isSafeInteger(ep) || ep < 0 || ep > 100000) bad();
    return transaction(
      pool,
      workspace,
      async (c) =>
        (
          await c.query(
            "SELECT revision,project->'episodes'->($3::int) AS episode,project->'ratio' AS ratio,project->>'outputResolution' AS \"outputResolution\" FROM drama_projects WHERE workspace_id=$1 AND book_id=$2 AND project IS NOT NULL",
            [workspace, book, ep],
          )
        ).rows[0],
    );
  }
  async function getCinema(workspace, book) {
    return transaction(pool, workspace, async (client) => (
      await client.query(
        'SELECT revision,project FROM drama_projects WHERE workspace_id=$1 AND book_id=$2 AND project IS NOT NULL',
        [workspace, book],
      )
    ).rows[0]);
  }
  app.get(path + '/check', async (req, reply) => {
    const [workspace, book] = await scope(req);
    const row = await getEpisode(workspace, book, Number(req.query.episode));
    if (!row?.episode?.plan?.length || row.episode.plan.length > 120) bad();
    const silent = [],
      mismatch = [],
      missing = [];
    for (const [i, part] of row.episode.plan.entries()) {
      const m = row.episode.mod[i];
      try {
        const file = reference(m?.files?.[m.take], workspace, book, '.mp4');
        const info = await inspectMovie(env, filePath(env, workspace, book, file));
        if (!info.audio) silent.push(i + 1);
        if (Math.abs(info.seconds - part[1]) > 0.05) mismatch.push(i + 1);
      } catch {
        missing.push(i + 1);
      }
    }
    reply.header('Cache-Control', 'no-store');
    return { silent, missing, mismatch, revision: row.revision };
  });

  const reservations = new Set();
  app.post(path, { bodyLimit: 60 * 1024 * 1024 }, async (req, reply) => {
    const [workspace, book] = await scope(req);
    await ready();
    const { episode, requestId, movie } = req.body || {};
    if (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(requestId)) bad();
    const existing = history.find((j) => j.requestId === requestId && j.book === book);
    if (existing) return existing;
    if (movie === true ? episode !== -1 : (!Number.isSafeInteger(episode) || episode < 0 || episode > 100000)) bad();
    const key = book + ':' + episode;
    if (reservations.has(key) || busyFor(history, book, episode))
      throw new HttpError(409, episode === -1 ? '整片已经在渲染队列里。' : '本集已经在渲染队列里。');
    reservations.add(key);
    try {
      const row = episode === -1 ? await getCinema(workspace, book) : await getEpisode(workspace, book, episode);
      const spec = episode === -1
        ? createCinemaPlan(row, req.body, workspace, book)
        : createFilmPlan(row, req.body, workspace, book);
      const job = {
        id: randomUUID(),
        book,
        episode,
        ...(episode === -1 ? { movie: true, units: spec.units.length, score: spec.score } : { signature: unitSignature(spec) }),
        requestId,
        created: Date.now(),
        status: 'queued',
        message: '等待本机渲染',
        percent: 0,
        position: 0,
        total: spec.total,
        format: spec.format,
        delivery: spec.delivery,
        revision: row.revision,
      };
      await mkdir(folder(job), { recursive: true, mode: 0o700 });
      if (job.delivery === 1) await writePrivate(join(folder(job), 'episode.srt'), subtitles(spec.cues));
      await writePrivate(join(folder(job), 'timeline.json'), JSON.stringify(spec));
      await save(job);
      history.push(job);
      pump();
      reply.code(202);
      return job;
    } finally {
      reservations.delete(key);
    }
  });
  async function lookup(req) {
    const [, book] = await scope(req);
    await ready();
    const job = history.find((j) => j.book === book && j.id === req.params.id);
    if (!job) throw new HttpError(404, '找不到此导出任务。');
    return job;
  }
  app.post(path + '/:id/cancel', async (req) => {
    const job = await lookup(req);
    if (job.status === 'queued') {
      Object.assign(job, { status: 'cancelled', message: '已取消', finished: Date.now() });
      await save(job);
      await unlink(join(folder(job), 'timeline.json')).catch(() => {});
    } else if (job.status === 'running' && current?.job === job) {
      Object.assign(job, { status: 'cancelling', message: '正在取消' });
      current.controller.abort();
    }
    return job;
  });
  app.get(path + '/:id/:kind', async (req, reply) => {
    const job = await lookup(req);
    const { kind } = req.params;
    if (job.status !== 'completed' || !(kind === 'mp4' || (job.delivery === 1 && kind === 'srt')))
      throw new HttpError(404, '成片尚未就绪。');
    const file = join(folder(job), 'episode.' + kind);
    if (!(await stat(file).catch(() => null))) throw new HttpError(404, '成片文件缺失，请重新导出。');
    reply.header('Cache-Control', 'private, no-store');
    if (req.query.download === '1')
      reply.header(
        'Content-Disposition',
        'attachment; filename="' + (job.movie ? 'Movie' : 'E' + (job.episode + 1)) + '-' + job.id.slice(0, 8) + '.' + kind + '"',
      );
    return stream(req, reply, file, kind === 'mp4' ? 'video/mp4' : 'application/x-subrip; charset=utf-8');
  });
}
