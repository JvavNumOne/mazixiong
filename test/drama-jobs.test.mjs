import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createApi } from '../apps/api.mjs';
import { openDatabase, migrate, transaction, HttpError } from '../apps/database.mjs';
import { signatureFor } from '../public/drama/production.js';
import { mediaAddress } from '../apps/drama-media.mjs';
import { serverJobs } from '../public/drama/store.js';

test('lost resume replies require a status read and never replay the command', async () => {
  for (const failure of [
    () => {
      throw new TypeError('network');
    },
    () => new Response('gateway', { status: 502 }),
    () => new Response('<html>proxy</html>'),
  ]) {
    const calls = [];
    const fetcher = async (url, options) => {
      calls.push(options.method);
      if (options.method === 'POST') {
        assert.equal(JSON.parse(options.body).concurrency, 4);
        return failure();
      }
      return Response.json({ jobs: [{ id: 'existing', status: 'running' }] });
    };
    await assert.rejects(serverJobs('w', 'book', { command: 'resume', concurrency: 4 }, fetcher), {
      connection: 'offline',
    });
    const result = await serverJobs('w', null, null, fetcher);
    assert.equal(result.jobs[0].status, 'running');
    assert.deepEqual(calls, ['POST', 'GET']);
  }
});

test('polling distinguishes expired login, changed workspace and offline service from a rejected command', async () => {
  const reply = (status) => async () => Response.json({ message: '请核对模型配置' }, { status });
  for (const status of [401, 409]) await assert.rejects(serverJobs('w', null, null, reply(status)), { connection: 'login' });
  await assert.rejects(serverJobs('w', null, null, reply(500)), { connection: 'offline' });
  await assert.rejects(serverJobs('w', 'b', { command: 'resume' }, reply(401)), { connection: 'login' });
  await assert.rejects(
    serverJobs('w', 'b', { command: 'resume' }, reply(409)),
    (e) => !e.connection && e.message === '请核对模型配置',
  );
});

test('media dispatcher only permits a pinned local development workspace', () => {
  const workspace = randomUUID();
  const env = { LEAFDRAFT_CODEX_WORKSPACE: workspace, LEAFDRAFT_DRAMA_COMFY: 'http://127.0.0.1:8188' };
  assert.equal(mediaAddress(env, workspace), env.LEAFDRAFT_DRAMA_COMFY);
  assert.equal(mediaAddress(env, randomUUID()), null);
  assert.equal(mediaAddress({ ...env, NODE_ENV: 'production' }, workspace), null);
  assert.equal(mediaAddress({ ...env, API_HOST: '0.0.0.0' }, workspace), null);
});

test(
  'account jobs resume persisted reductions, fence writers, pause at checkpoints, survive restart and retry only failed calls',
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const pool = openDatabase(process.env.TEST_DATABASE_URL);
    t.after(() => pool.end());
    await migrate(pool, { vector: false });
    const origin = 'http://localhost:5173';
    const calls = [];
    const started = Promise.withResolvers(),
      finish = Promise.withResolvers();
    const bible = { summary: '归并', characters: [], scenes: [{ name: '院子', description: '青砖', episodes: [] }] };
    const invoke = async (action, { kind, input }, { onDramaEvent }) => {
      assert.equal(action, 'drama');
      calls.push(kind);
      if (calls.length === 1) {
        onDramaEvent('accepted');
        onDramaEvent('delta', 'private draft');
        started.resolve();
        await finish.promise;
      }
      if (calls.length === 2) throw new HttpError(502, '模型暂时不可用');
      if (kind === 'script')
        return { model: 'text', result: { segments: [{ seconds: 10, through: 1, cast: [], scene: 1, action: '进门' }] } };
      if (kind === 'prompts')
        return { model: 'text', result: { prompts: input.shots.map((q) => ({ number: q.number, prompt: '蓝天' })) } };
      assert.equal(kind, 'unify');
      return { model: 'text', result: bible };
    };
    const api = () =>
      createApi({
        pool,
        env: { APP_ORIGIN: origin },
        queue: {},
        storage: null,
        modelOptions: { model: 'text', demo: false, invoke },
      });
    const a = api(),
      b = api();
    t.after(() => Promise.all([a.app.close(), b.app.close()]));
    async function register() {
      const response = await a.app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        headers: { origin },
        payload: { username: 'j_' + randomUUID().slice(0, 8), password: randomUUID() },
      });
      const headers = { origin, authorization: 'Bearer ' + response.json().accessToken };
      const {
        user: { workspace },
      } = (await a.app.inject({ method: 'GET', url: '/api/v1/session', headers })).json();
      return {
        workspace,
        request: async (method, url, payload, code = 200) => {
          const r = await a.app.inject({ method, url, headers, payload });
          assert.equal(r.statusCode, code, r.body.slice(0, 200));
          return r.json();
        },
      };
    }
    const { request, workspace } = await register();
    const other = await register();
    const book = 'snapshot.' + 'b'.repeat(64);
    const source = { title: '续写', genre: '小说', world: '' };
    const ids = Array.from({ length: 32 }, (_, i) => i);
    const s = {
      schema: 2,
      ids,
      imported: true,
      ep: 0,
      index: 0,
      arm: [],
      episodes: ids.map(() => ({ plan: [], mod: {}, use: [], flags: [] })),
      images: [],
    };
    const snapshot = {
      originBook: source,
      order: ids,
      selected: ids.map((id) => ({ id, title: '章', body: '文'.repeat(5500) })),
    };
    const cache = {};
    for (const id of ids)
      cache['part' + id] = {
        model: 'text',
        result: { ...bible, scenes: [{ ...bible.scenes[0], episodes: [id + 1] }],
          chapters: [{ number: id + 1, synopsis: '摘要', seconds: 10 }] },
      };
    for (let i = 0; i < 8; i++) cache['merge0-' + 3 * i] = { model: 'text', result: bible };
    s.pending = { cache, signature: signatureFor(s, source) };
    const base = '/api/drama/projects/' + book;
    const save = (state, revision, code = 200) => request('PUT', base, { workspace, state, snapshot, revision }, code);
    const project = () => request('GET', base + '?workspace=' + workspace);
    const list = async () => (await request('GET', '/api/drama/jobs?workspace=' + workspace)).jobs;
    const job = async () => (await list())[0];
    const post = (command, params = {}, code = 200) =>
      request('POST', '/api/drama/jobs/' + book, { workspace, command, ...params }, code);
    const start = (revision, action = 'extract', code = 200) => post('start', { action, revision, source }, code);
    await save(s, 0);
    await post('start', { action: 'extract', revision: 1, source: { ...source, title: '他书' } }, 409);
    const queued = await start(1);
    assert.equal(queued.progress.completed, 40);
    assert.equal(queued.progress.total, 49);
    await start(1, 'extract', 409);
    const jobId = queued.id;
    assert.equal((await post('pause', { jobId })).status, 'paused');
    assert.equal(await b.drama.runNext(), false);
    await post('resume', { jobId });
    assert.deepEqual((await other.request('GET', '/api/drama/jobs?workspace=' + other.workspace)).jobs, []);
    await other.request('POST', '/api/drama/jobs/' + book, { workspace: other.workspace, jobId, command: 'pause' }, 409);
    const running = a.drama.runNext();
    await Promise.race([
      started.promise,
      running.then(() => {
        throw Error('worker stopped');
      }),
    ]);
    const active = await job();
    assert.equal(active.status, 'running');
    assert.ok(Date.parse(active.workerAt));
    assert.equal(active.activity[0].chars, 13);
    assert.equal(active.activity[0].stage, 'output');
    assert.equal(active.progress.completed, 40);
    assert.ok(!JSON.stringify(active).includes('private draft'));
    assert.ok(!('worker' in active || 'token' in active));
    assert.deepEqual((await other.request('GET', '/api/drama/jobs?workspace=' + other.workspace)).jobs, []);
    assert.equal(await b.drama.runNext(), false);
    await save(s, (await project()).revision, 409);
    assert.equal((await post('pause', { jobId })).status, 'pausing');
    finish.resolve();
    await running;
    assert.equal((await job()).status, 'paused');
    assert.equal((await job()).activity, undefined);
    assert.equal((await job()).progress.completed, 41);
    assert.equal(Object.keys((await project()).state.pending.cache).length, 41);
    await post('resume', { jobId });
    await b.drama.runNext();
    assert.equal((await job()).status, 'failed');
    assert.match((await job()).error, /不可用/u);
    await post('retry', { jobId });
    await transaction(pool, workspace, async (c) => {
      await c.query("UPDATE drama_jobs SET status='running' WHERE id=$1", [jobId]);
      await c.query("UPDATE drama_dispatch SET due=now()-interval '1 second',token=$1 WHERE id=$2", [randomUUID(), jobId]);
    });
    await a.drama.runNext();
    assert.equal((await job()).status, 'completed');
    assert.equal((await job()).progress.completed, 49);
    assert.deepEqual(calls, Array(10).fill('unify'));
    const result = await project();
    assert(!result.state.pending);
    assert.equal(Object.keys(result.state.bible.chapters).length, 32);
    const state = { ...result.state, locked: true, arm: [0, 1], withPrompts: true };
    const next = await save(state, result.revision);
    await start(next.revision, 'batchRun');
    await b.drama.runNext();
    assert.equal((await job()).status, 'completed');
    assert.deepEqual(calls.slice(10), ['script', 'prompts', 'script', 'prompts']);
    assert.equal((await project()).state.episodes[1].mod[0].aiPrompt, '蓝天');
    const extra = await start((await project()).revision, 'regen');
    await post('pause', { jobId: extra.id });
    await post('release', { jobId: extra.id });
    assert.equal((await job()).status, 'cancelled');
    assert.equal(await b.drama.runNext(), false);
    const saved = await project();
    await save(saved.state, saved.revision);
    // A second job exercises real transaction/lease boundaries with a
    // deliberately out-of-order batch and a pause during its first response.
    const signals = Array.from({ length: 3 }, () => Promise.withResolvers());
    const arrived = Promise.withResolvers();
    const entered = [];
    const parallelApi = createApi({
      pool,
      env: { APP_ORIGIN: origin },
      queue: {},
      storage: null,
      modelOptions: {
        model: 'text',
        demo: false,
        invoke: async (_, { kind, input }) => {
          if (kind === 'unify')
            return { model: 'text', result: { summary: '汇总', aliases: { characters: [], looks: [], scenes: [] } } };
          const n = input.chapters[0].number;
          entered.push(n);
          if (n >= 2 && n <= 4) {
            if (entered.length === 4) arrived.resolve();
            await signals[n - 2].promise;
          }
          return { model: 'text', result: { ...bible, chapters: [{ number: n, synopsis: '剧情', seconds: 30 }] } };
        },
      },
    });
    t.after(() => parallelApi.app.close());
    const fresh = { ...s, ids: ids.slice(0, 5), episodes: s.episodes.slice(0, 5) };
    delete fresh.pending;
    const orig = await project();
    const created = await save(fresh, orig.revision);
    await post('start', { revision: created.revision, action: 'extract', source, concurrency: 9 }, 400);
    const multi = await post('start', { revision: created.revision, action: 'extract', source, concurrency: 3 });
    assert.equal(multi.progress.concurrency, 3);
    const underway = parallelApi.drama.runNext();
    await Promise.race([
      arrived.promise,
      underway.then(() => {
        throw Error('concurrency not reached');
      }),
    ]);
    assert.equal((await job()).progress.inFlight, 3);
    await post('pause', { jobId: multi.id });
    signals[2].resolve();
    for (let i = 0; i < 100 && (await job()).progress.completed !== 2; i++)
      await new Promise((resolve) => setTimeout(resolve, 5));
    const partial = await job();
    assert.equal(partial.status, 'pausing');
    assert.equal(partial.progress.inFlight, 2);
    assert.deepEqual(Object.keys((await project()).state.pending.cache), ['part0', 'part3']);
    signals[0].resolve();
    signals[1].resolve();
    await underway;
    assert.equal((await job()).status, 'paused');
    assert.equal((await job()).progress.completed, 4);
    assert.deepEqual([...entered].sort(), [1, 2, 3, 4]);
    await post('resume', { jobId: multi.id, concurrency: 9 }, 400);
    assert.equal((await job()).status, 'paused');
    await post('resume', { jobId: multi.id, concurrency: 2 });
    assert.equal((await job()).progress.concurrency, 2);
    await parallelApi.drama.runNext();
    assert.equal((await job()).status, 'completed');
    assert.equal((await job()).progress.completed, 8);
    assert.deepEqual([...entered].sort(), [1, 2, 3, 4, 5]);
  },
);

test('status clock uses server time, holds while paused and never advances saved progress', async () => {
  const { jobClock, activeJob } = await import('../public/drama/store.js');
  const job = {
    status: 'running',
    serverTime: '2026-01-01T00:00:04Z',
    updatedAt: '2026-01-01T00:00:00Z',
    progress: { eta: 100, currentLeft: 10, elapsed: 5, completed: 2, active: 'unify' },
  };
  const before = structuredClone(job);
  assert.deepEqual(jobClock(job, 2), { elapsed: 11, eta: 94, over: false, live: true });
  assert.equal(jobClock(job, 10).over, true);
  assert.deepEqual(job, before);
  job.status = 'paused';
  assert.equal(jobClock(job, 200).elapsed, 5);
  assert.equal(jobClock(job, 200).eta, 100);
  assert(activeJob(job));
  assert(!activeJob({ ...job, status: 'completed' }));
});

test('background video restores ComfyUI prompt id and skips completed segments on retry', async (t) => {
  const { runJob } = await import('../apps/drama-runner.mjs');
  const { mediaDefaults } = await import('../public/drama/production.js');
  const { mediaSpec } = await import('../apps/drama-media.mjs');
  const workspace = randomUUID();
  const env = { LEAFDRAFT_CODEX_WORKSPACE: workspace, LEAFDRAFT_DRAMA_COMFY: 'http://127.0.0.1:8188' };
  const profile = {
    ...mediaDefaults().video,
    workflow: JSON.stringify({ node: { class_type: 'Text', inputs: { text: '{{prompt}}' } } }),
  };
  assert.throws(() => mediaSpec(env, workspace, { profile: { ...profile, address: 'http://127.0.0.1:8123' } }), /地址/u);
  const saved = { filename: 'done.mp4', address: profile.address };
  const ep = {
    plan: [
      [0, 5],
      [1, 7],
    ],
    flags: [],
    use: [1, 0],
    mod: {
      0: { look: -1, others: [], scene: -1, files: [saved], take: 0 },
      1: { look: -1, others: [], scene: -1, aiPrompt: '云海' },
    },
  };
  const row = {
    workspace_id: workspace,
    spec: { ...mediaSpec(env, workspace, { profile }), action: 'allClips', source: { title: '短剧' }, title: '视频' },
    progress: { completed: 0 },
    project: { ep: 0, episodes: [ep], ids: [0], events: [], images: [], index: 0 },
    snapshot: { order: ['a'], selected: [{ id: 'a', body: '正文' }] },
  };
  let submits = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url).origin, profile.address);
    if (url.endsWith('/prompt')) {
      submits++;
      assert.equal(JSON.parse(options.body).prompt.node.inputs.text, '云海');
      return Response.json({ prompt_id: 'video-work' });
    }
    assert(url.endsWith('/history/video-work'));
    return Response.json({ 'video-work': { outputs: { node: { videos: [{ filename: 'new.mp4' }] } } } });
  });
  const controller = new AbortController();
  const update = async (p, s) => {
    if (p.mediaId) {
      row.progress = structuredClone(p);
      controller.abort();
    }
    if (s) row.project = s;
  };
  await assert.rejects(runJob(row, { env, update, signal: controller.signal }), (e) => e.name === 'AbortError');
  assert.equal(row.progress.mediaId, 'video-work');
  await runJob(row, { env, update, signal: AbortSignal.timeout(5000) });
  assert.equal(submits, 1);
  assert.deepEqual(row.project.episodes[0].use, [1, 1]);
  assert.equal(row.project.episodes[0].mod[1].files[0].filename, 'new.mp4');
});
