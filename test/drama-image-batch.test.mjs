import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApi } from '../apps/api.mjs';
import { openDatabase, migrate } from '../apps/database.mjs';
import { referencePlan, tracker } from '../public/drama/adaptation.js';
import { assetsInUse, mediaDefaults, runReferenceBatch } from '../public/drama/production.js';

function project() {
  const scenes = Array.from({ length: 8 }, (_, i) => ({ name: '场景' + i, episodes: [1] }));
  return {
    schema: 2,
    imported: true,
    ids: [0],
    ep: 0,
    episodes: [{ plan: [], mod: {}, use: [], flags: [] }],
    bible: { characters: [], scenes },
    descriptions: scenes.map((v) => v.name),
    images: scenes.map((_, i) => (i === 7 ? [{ origin: 'upload' }] : [])),
    refs: scenes.map((_, i) => Number(i === 7)),
    textConcurrency: 3,
  };
}

test('image concurrency caps in-flight calls, serializes out-of-order writes and leaves unchecked assets alone', async () => {
  for (const concurrency of [1, 2, 3, 4]) {
    const s = project();
    const timer = tracker(referencePlan(5, concurrency), { image: [30] });
    assert.equal(timer.view().eta, Math.ceil(5 / concurrency) * 30);
    let active = 0,
      peak = 0,
      saving = false;
    const saved = [];
    await runReferenceBatch({
      s,
      list: assetsInUse(s, 1),
      indices: [0, 2, 4, 5, 6, 7],
      concurrency,
      timer,
      signal: AbortSignal.timeout(3000),
      async generate(i, prior, queued) {
        peak = Math.max(peak, ++active);
        assert.equal(prior, undefined);
        await queued('job-' + i);
        if (i === 0) await sleep(22);
        active--;
        return { filename: i + '.png' };
      },
      async persist(details, event) {
        assert(!saving);
        saving = true;
        await sleep(1);
        if (event === 'image') {
          assert.equal(timer.view().total, 5);
          const added = s.images.findIndex((files, i) => files[0]?.filename && !saved.includes(i));
          assert.equal(details.mediaIds[added], undefined);
          saved.push(added);
        }
        saving = false;
      },
    });
    assert.equal(peak, concurrency);
    assert.equal(saved.length, 5);
    if (concurrency > 1) assert.notEqual(saved[0], 0);
    assert.deepEqual(s.refs, [1, 0, 1, 0, 1, 1, 1, 1]);
    assert.equal(timer.view().remaining, 0);
  }
});

test(
  'account image queue keeps per-image receipts, drains on pause and retries only the original selection',
  { skip: !process.env.TEST_DATABASE_URL, timeout: 20000 },
  async (t) => {
    const pool = openDatabase(process.env.TEST_DATABASE_URL);
    await migrate(pool, { vector: false });
    const origin = 'http://localhost:5173';
    const profile = {
      ...mediaDefaults().image,
      workflow: JSON.stringify({ node: { class_type: 'Text', inputs: { text: '{{prompt}}' } } }),
    };
    const env = { APP_ORIGIN: origin, LEAFDRAFT_DRAMA_COMFY: profile.address };
    const { app, drama } = createApi({ pool, env, queue: {}, storage: null });
    t.after(async () => {
      await app.close();
      await pool.end();
    });
    const registration = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      headers: { origin },
      payload: { username: 'i_' + randomUUID().slice(0, 8), password: randomUUID() },
    });
    const headers = { origin, authorization: 'Bearer ' + registration.json().accessToken };
    const request = async (method, url, payload) => {
      const res = await app.inject({ method, url, headers, payload });
      assert.equal(res.statusCode, 200, res.body.slice(0, 200));
      return res.json();
    };
    const workspace = (env.LEAFDRAFT_CODEX_WORKSPACE = (await request('GET', '/api/v1/session')).user.workspace);
    const book = 'snapshot.' + 'e'.repeat(64);
    const path = '/api/drama/projects/' + book;
    const source = { title: '测试项目' };
    const snapshot = { originBook: source, order: ['a'], selected: [{ id: 'a', body: '章节' }] };
    const state = project();
    const { revision } = await request('PUT', path, { workspace, state, snapshot, revision: 0 });
    const status = async () => (await request('GET', '/api/drama/jobs?workspace=' + workspace)).jobs[0];
    const saved = async () => (await request('GET', path + '?workspace=' + workspace)).state;
    const command = (action, data) =>
      request('POST', '/api/drama/jobs/' + book, { workspace, command: action, ...data });
    const queued = await command('start', {
      action: 'episodeImages',
      episode: 0,
      imageIndices: [0, 2, 3, 4, 5, 6],
      concurrency: 4,
      source,
      profile,
      revision,
    });
    assert.equal(queued.progress.total, 6);
    const jobId = queued.id;
    const calls = [];
    let first = true;
    const retryStarted = Promise.withResolvers();
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      assert.equal(new URL(url).origin, profile.address);
      if (url.endsWith('/prompt')) {
        const i = Number(JSON.parse(options.body).prompt.node.inputs.text.match(/场景(\d)/u)[1]);
        calls.push(i);
        if (!first && i === 3) retryStarted.resolve();
        return Response.json({ prompt_id: 'work-' + i });
      }
      const id = url.split('/').at(-1);
      if (first && id === 'work-2') throw new Error('connection lost');
      if (first && id === 'work-3') return Response.json({ [id]: { status: { status_str: 'error' } } });
      return Response.json({ [id]: { outputs: { node: { images: [{ filename: id + '.png' }] } } } });
    });
    await drama.runNext();
    const failed = await status();
    assert.equal(failed.status, 'failed');
    assert.equal(failed.progress.completed, 2);
    assert.deepEqual(failed.progress.mediaIds, { 2: 'work-2' });
    assert.deepEqual((await saved()).refs, [1, 0, 0, 0, 1, 0, 0, 1]);
    first = false;
    const resized = await command('retry', { jobId, concurrency: 2 });
    assert.equal(resized.progress.completed, 2);
    assert.equal(resized.progress.total, 6);
    const retry = drama.runNext();
    await retryStarted.promise;
    assert.equal((await command('pause', { jobId })).status, 'pausing');
    await retry;
    const paused = await status();
    assert.equal(paused.status, 'paused');
    assert.equal(paused.progress.completed, 4);
    assert.equal(paused.progress.remaining, 2);
    assert.deepEqual(calls, [0, 2, 3, 4, 3]);
    await command('resume', { jobId, concurrency: 4 });
    await drama.runNext();
    assert.deepEqual(calls, [0, 2, 3, 4, 3, 5, 6]);
    const complete = await status();
    assert.equal(complete.status, 'completed');
    assert.equal(complete.progress.completed, 6);
    const result = await saved();
    assert.deepEqual(result.refs, [1, 0, 1, 1, 1, 1, 1, 1]);
    assert.equal(result.imageConcurrency, 4);
    assert.equal(result.textConcurrency, 3);

    // Mix a missing scene, a previous upload and two generated references.
    // A failed poll must resume the receipt without submitting a duplicate.
    const current = await request('GET', path + '?workspace=' + workspace);
    const remake = await command('start', {
      action: 'episodeImages', episode: 0, imageIndices: [0, 2, 7, 1],
      imageVersions: { 0: 1, 2: 1, 7: 1, 1: 0 }, concurrency: 2,
      source, profile, revision: current.revision,
    });
    assert.equal(remake.progress.total, 4);
    first = true;
    calls.length = 0;
    await drama.runNext();
    const interrupted = await status();
    assert.equal(interrupted.status, 'failed');
    assert.equal(interrupted.progress.completed, 1);
    assert.deepEqual(interrupted.progress.mediaIds, { 2: 'work-2' });
    first = false;
    const again = await command('retry', { jobId: remake.id, concurrency: 3 });
    assert.equal(again.progress.remaining, 3);
    await drama.runNext();
    assert.equal((await status()).status, 'completed');
    assert.deepEqual(calls, [0, 2, 7, 1]);
    const updated = await saved();
    assert.deepEqual(updated.refs, [2, 1, 2, 1, 1, 1, 1, 2]);
    assert.equal(updated.images[7][0].origin, 'upload');
    assert.equal(updated.images[7][1].referenceEpisode, 0);
    assert.equal(updated.images[1][0].referenceEpisode, undefined);
    assert.deepEqual(updated.images[3], result.images[3]);
  },
);
