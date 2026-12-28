import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import Fastify from 'fastify';
import { mediaFiles, mediaRoot, saveMediaFile } from '../apps/drama-files.mjs';
import { createCinemaPlan, unitSignature } from '../apps/drama-export.mjs';
import { cinemaMusic, inspectMovie } from '../apps/drama-render.mjs';
import { musicBed } from '../public/drama/render-plan.js';
import { sr } from '../public/drama/sound.js';
import { cinemaTimeline } from '../public/drama/cinema-export.js';
import { buildMovieProject } from '../public/drama/cinema-bridge.js';
import { subtitles } from '../public/drama/timeline.js';

const workspace = randomUUID(), book = 'snapshot.' + '1'.repeat(64);
const body = { revision: 7, movie: true, episode: -1, delivery: 1 };
function fixture(durations = [3, 4, 2]) {
  const episodes = durations.map((seconds, i) => ({
    plan: [[0, seconds]],
    mod: { 0: {
      take: 0, files: [{ type: 'drama', workspace, book, filename: String(i % 10).repeat(64) + '.mp4' }],
      dialogue: [{ speaker: '乙', line: '第' + i + '句' }], scene: i,
    } },
    level: 20, duck: 12, music: 0, mutes: [2], sub: 0, edits: { d0: { length: 0.5 } },
  }));
  const units = durations.map((seconds, i) => ({
    title: '场次' + i, scene: i + 1, offset: 100 * i, part: 1, parts: 1, seconds,
  }));
  const project = { ids: units.map((_, i) => i), movie: { units }, ratio: 1, outputResolution: '540P', episodes };
  return { revision: body.revision, project };
}

test('a film follows the locked cut order, uses actual lengths, and offsets edited subtitles across muted scenes', () => {
  const row = fixture();
  const { episodes } = row.project;
  episodes[1].mutes.push(1);
  episodes[2].edits.d0.word = '到了。';
  const original = structuredClone(row);
  const timeline = cinemaTimeline(row.project, book, workspace);
  assert.deepEqual(timeline.rows.map((r) => r.start), [0, 3, 7]);
  const spec = createCinemaPlan(row, body, workspace, book);
  assert.deepEqual(row, original);
  assert.equal(spec.total, 9);
  assert.equal(spec.delivery, 1);
  assert.equal(spec.format.ratio, '16:9');
  assert.deepEqual(spec.cues.map((cue) => cue.subtitle), ['第0句', '到了。']);
  assert.match(subtitles(spec.cues), /2\r\n00:00:07,140 --> 00:00:07,640\r\n到了。/);
  assert.equal(createCinemaPlan(row, { ...body, delivery: 2 }, workspace, book).cues.length, 0);
  const long = createCinemaPlan(fixture(Array(90).fill(60)), body, workspace, book);
  assert.equal(long.total, 5400);
  assert.match(subtitles(long.cues), /01:29:07,100/);
});

test('the movie bridge preserves editorial order even when one scene spans multiple production units', () => {
  const scene = { title: '雨夜', location: '渡口', characters: ['船夫'], chapters: [1], summary: '船夫等人。雨停。' };
  const { state } = buildMovieProject({
    book: { id: 'novel', title: '渡口' }, plan: { title: '方案' }, chapters: [{ number: 1, text: scene.summary }],
    scenes: [{ ...scene, number: 5, seconds: 180 }, { ...scene, number: 2, seconds: 50 }],
  });
  const pending = cinemaTimeline(state, book, workspace);
  assert.equal(pending.issues.length, 3);
  assert.deepEqual(pending.rows.map((r) => r.start), [0, 90, 180]);
  for (const [i, episode] of state.episodes.entries()) {
    const count = episode.goal / 10;
    for (let j = 0; j < count; j++) {
      episode.plan.push([j, 10]);
      episode.mod[j] = { ...fixture().project.episodes[i].mod[0], stale: i === 1 };
    }
  }
  assert.match(cinemaTimeline(state, book, workspace).rows[1].warning, /待复核/);
  const spec = createCinemaPlan({ project: state, revision: 7 }, body, workspace, book);
  assert.deepEqual(spec.units.map((u) => u.label), ['第 05 场 · 1/2', '第 05 场 · 2/2', '第 02 场']);
  assert.equal(spec.total, 230);
});

test('movie export catches missing scenes, stale versions and foreign video or audio handles', () => {
  for (const edit of [
    (s) => { delete s.movie; },
    (s) => s.ids.reverse(),
    (s) => s.movie.units.pop(),
    (s) => { s.episodes[0].plan = []; },
    (s) => { s.episodes[1].mod[0].take = 1; },
    (s) => { s.episodes[1].mod[0].files[0].workspace = 'foreign'; },
    (s) => { s.episodes[1].mod[0].files[0].book = 'elsewhere'; },
    (s) => { s.episodes[1].mod[0].files[0].filename = '../movie.mp4'; },
    (s) => {
      const e = s.episodes[2];
      e.mutes = [];
      e.music = 'track';
      e.soundLibrary = [{ kind: 'music', id: 'track', seconds: 4,
        file: { type: 'drama', workspace: 'foreign', book, filename: 'a'.repeat(64) + '.mp3' } }];
    },
  ]) {
    const row = fixture();
    edit(row.project);
    assert.throws(() => createCinemaPlan(row, body, workspace, book), { statusCode: 400 });
  }
  assert.throws(() => createCinemaPlan(fixture(), { ...body, revision: 6 }, workspace, book), { statusCode: 409 });
});

test('only identical pictures and sound can be reused, excluding burned subtitles', () => {
  const row = fixture();
  const unit = () => createCinemaPlan(row, body, workspace, book).units[0];
  const key = unit().signature;
  assert.equal(unitSignature({ ...unit(), layers: ['caption'] }), null);
  row.project.episodes[0].edits.d0.word = '字幕改字';
  assert.equal(unit().signature, key);
  row.project.episodes[0].mod[0].native = 0;
  assert.notEqual(unit().signature, key);
  row.project.episodes[0].mod[0].native = 1;
  row.project.episodes[0].mod[0].files[0].filename = 'f'.repeat(64) + '.mp4';
  assert.notEqual(unit().signature, key);
});

test('a continuous score uses film time and ducks across cuts without allocating a feature-length buffer', () => {
  const row = fixture();
  for (const e of row.project.episodes) e.mutes = [];
  const original = createCinemaPlan(row, body, workspace, book);
  const spec = createCinemaPlan(row, { ...body, score: '1' }, workspace, book);
  assert.ok(original.units.every((u) => u.bed === 0));
  assert.ok(spec.units.every((u) => u.bed == null));
  assert.throws(() => createCinemaPlan(row, { ...body, score: '../input' }, workspace, book), { statusCode: 400 });
  const from = [0, 3, 7];
  const lines = spec.units.flatMap((u, i) => u.lines.map(({ at, len }) => ({ at: from[i] + at, len })));
  const track = musicBed({ music: 1, level: 20, duck: 12, total: 9, lines });
  for (const [i, unit] of spec.units.entries())
    assert.deepEqual(cinemaMusic(spec, i, from[i]), track.slice(from[i] * sr, (from[i] + unit.total) * sr));
});

async function localService(t, row, ffmpeg) {
  const storage = await mkdtemp(join(tmpdir(), 'cinema-test-'));
  const env = { LEAFDRAFT_CODEX_WORKSPACE: workspace, LEAFDRAFT_DRAMA_STORAGE: storage, LEAFDRAFT_DRAMA_FFMPEG: ffmpeg };
  const app = Fastify();
  app.addHook('onRequest', async (req) => { req.user = { workspace }; });
  const pool = { async connect() {
    return { release() {}, async query(sql, args) {
      if (!sql.includes('drama_projects')) return {};
      assert.equal(args[0], workspace);
      return { rowCount: Number(args[1] === book), rows: [row] };
    } };
  } };
  mediaFiles(app, pool, env);
  t.after(async () => {
    await app.close();
    await rm(storage, { recursive: true, force: true });
  });
  return { env, app, storage };
}

const path = '/api/drama/projects/' + book + '/exports';
const query = '?workspace=' + workspace;
test('movie endpoint enforces workspace, project, revision and whole-film request type', async (t) => {
  const { app } = await localService(t, fixture());
  const submit = (url, patch) => app.inject({ method: 'POST', url, payload: { ...body, ...patch, requestId: randomUUID() } });
  assert.equal((await submit(path + '?workspace=' + randomUUID())).statusCode, 403);
  assert.equal((await submit(path.replace(book, 'other') + query)).statusCode, 404);
  assert.equal((await submit(path + query, { movie: false })).statusCode, 400);
  assert.equal((await submit(path + query, { revision: 6 })).statusCode, 409);
  assert.deepEqual((await app.inject('/api/drama/exports' + query)).json().jobs, []);
});

test('an offline later scene is identified before any expensive encoding starts', async (t) => {
  const row = fixture();
  const { app, env } = await localService(t, row, '/no-codec-required');
  const header = Buffer.alloc(16);
  header.write('ftyp', 4);
  row.project.episodes[0].mod[0].files[0] = await saveMediaFile(env, workspace, book, header, 'video');
  const result = await app.inject({ method: 'POST', url: path + query, payload: { ...body, requestId: randomUUID() } });
  assert.equal(result.statusCode, 202);
  for (let i = 0; i < 100; i++) {
    const [job] = (await app.inject('/api/drama/exports' + query)).json().jobs;
    if (job.status === 'failed') {
      assert.match(job.message, /第 02 场.*第 1 段视频文件缺失/);
      return;
    }
    await delay(20);
  }
  assert.fail('missing movie source was not reported');
});

// Opt in with a local ffmpeg executable, allowing CI without video codecs.
// Both sources are synthesized in a disposable, isolated workspace.
const ffmpeg = process.env.LEAFDRAFT_TEST_FFMPEG;
test('end to end MP4, independent SRT, byte ranges, reuse and one changed scene', { skip: !ffmpeg }, async (t) => {
  const row = fixture([2, 3]);
  const { app, env, storage } = await localService(t, row, ffmpeg);
  for (const [i, color] of ['blue', 'red'].entries()) {
    const source = join(storage, color + '.mp4');
    execFileSync(ffmpeg, [
      '-v', 'error', '-f', 'lavfi', '-i', 'color=c=' + color + ':s=320x180:r=24',
      '-f', 'lavfi', '-i', 'sine=frequency=' + (220 * (i + 1)), '-t', String(i + 2),
      '-c:v', 'mpeg4', '-c:a', 'aac', source,
    ]);
    row.project.episodes[i].mod[0].files[0] = await saveMediaFile(env, workspace, book, await readFile(source), 'video');
  }
  async function render(score = 'keep') {
    const payload = { ...body, score, revision: row.revision, requestId: randomUUID() };
    const start = () => app.inject({ method: 'POST', url: path + query, payload });
    const response = await start();
    assert.equal(response.statusCode, 202, response.body);
    const id = response.json().id;
    assert.equal((await start()).json().id, id);
    for (let i = 0; i < 600; i++) {
      const job = (await app.inject('/api/drama/exports' + query)).json().jobs.find((job) => job.id === id);
      if (!['queued', 'running'].includes(job.status)) {
        assert.equal(job.status, 'completed', job.message);
        return job;
      }
      await delay(100);
    }
    assert.fail('movie did not complete');
  }
  const first = await render();
  assert.equal(first.reused, 0);
  const base = path + '/' + first.id;
  const movie = join(mediaRoot(env, workspace), 'renders-v1', first.id, 'episode.mp4');
  const info = await inspectMovie(env, movie);
  assert.equal(info.frames, 5 * 24);
  assert.ok(Math.abs(info.audioSeconds - 5) < 1 / 24);
  for (const [second, channel] of [[1, 2], [3, 0]]) {
    const rgb = execFileSync(ffmpeg, [
      '-v', 'error', '-ss', String(second), '-i', movie, '-frames:v', '1', '-vf', 'scale=1:1',
      '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-',
    ]);
    assert.ok(rgb[channel] > 220);
  }
  const captions = await app.inject(base + '/srt' + query);
  assert.match(captions.body, /00:00:02,260/);
  const partial = await app.inject({ url: base + '/mp4' + query + '&download=1', headers: { range: 'bytes=0-15' } });
  assert.equal(partial.statusCode, 206);
  assert.match(partial.headers['content-disposition'], /Movie-/);
  assert.equal(partial.rawPayload.length, 16);
  row.project.episodes[1].mod[0].native = 0;
  row.revision++;
  assert.equal((await render('0')).reused, 1);
});
