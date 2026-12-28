import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createApi } from '../apps/api.mjs';
import { HttpError, migrate, openDatabase, transaction } from '../apps/database.mjs';
import { verifyDrama } from '../apps/drama.mjs';
import { emptyStoryMap } from '../public/story-map-data.js';
import { changedSource, cinemaChapters } from '../public/drama/cinema-data.js';
import { cinemaStatus } from '../public/drama/cinema-engine.js';

test('cinema worker persists only completed batches, resumes after pause/failure and isolates workspaces',
  { skip: !process.env.TEST_DATABASE_URL, timeout: 30000 }, async (t) => {
    const pool = openDatabase(process.env.TEST_DATABASE_URL);
    t.after(() => pool.end());
    await migrate(pool, { vector: false });
    const origin = 'http://localhost:5173';
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const calls = [];
    const invoke = async (action, { kind, input }) => {
      assert.equal(action, 'drama');
      calls.push(kind === 'cinemaRead' ? input.chapters.map((c) => c.number) : kind);
      if (calls.length === 1) {
        entered.resolve();
        await release.promise;
      }
      if (calls.length === 2) throw new HttpError(502, '本批暂时不可用');
      const packet = (result) => ({ model: 'mock', result: verifyDrama(kind, input, result) });
      if (kind === 'cinemaRead') return packet({
        chapters: input.chapters.map(({ number, text }) => ({
          number, synopsis: '她在巷口等人。', facts: [{ type: '人物', name: '小晴', detail: '在等人', quote: text.slice(0, 2) }],
        })),
      });
      if (kind === 'cinemaSummary') return packet({ summary: '等候与失约', highlights: [{ number: 8, detail: '迟来的约定' }] });
      if (kind === 'cinemaPlans') return packet({ plans: ['小晴', '巷口'].map((title) => ({
        title, logline: '她在等谁', theme: '守信', keep: '等待', merge: '行程', cut: '私语', ending: '赴约',
        acts: [1, 4, 8].map((n) => ({ title: '巷口', summary: '等待', chapters: [n], seconds: 40 })),
      })) });
      assert.equal(kind, 'cinemaScenes');
      return packet({ scenes: input.numbers.map((number) => ({
        number, title: '巷口', characters: ['小晴'], location: '巷口', seconds: 40, summary: '等人。',
        chapters: [input.sources[0].number], opening: '站着', ending: '回头', transition: '脚步声',
        dependsOn: number > 1 ? [number - 1] : [], risk: '缺少交代',
      })) });
    };
    const api = () => createApi({ pool, env: { APP_ORIGIN: origin }, queue: {}, storage: null,
      modelOptions: { model: 'mock', demo: false, invoke } });
    const a = api(), b = api();
    t.after(() => Promise.all([a.app.close(), b.app.close()]));
    async function register() {
      const auth = await a.app.inject({ method: 'POST', url: '/api/v1/auth/register', headers: { origin },
        payload: { username: 'f_' + randomUUID().slice(0, 8), password: randomUUID() } });
      const headers = { origin, authorization: 'Bearer ' + auth.json().accessToken };
      const request = async (method, url, payload, status = 200) => {
        const reply = await a.app.inject({ method, url, headers, payload });
        assert.equal(reply.statusCode, status, reply.body.slice(0, 200));
        return reply.json();
      };
      const { user: { workspace } } = await request('GET', '/api/v1/session');
      return { workspace, request };
    }
    const { workspace, request } = await register();
    const other = await register();
    const book = {
      id: 'cinema-book', title: '迟到', bible: emptyStoryMap(), hooks: [], useKnowledge: false,
      chapters: Array.from({ length: 8 }, (_, i) => ({
        id: 'ch' + i, title: '章' + i, body: i === 6 ? '' : '小晴在巷口等人。', map: emptyStoryMap(), plots: [], prompt: '',
      })),
    };
    await request('POST', '/api/v1/imports', {
      format: 'leafdraft-workspace-v1', library: { sourceBook: book.id, books: [book] }, sources: [],
    });
    const list = '/api/drama/cinema';
    const path = list + '/' + book.id;
    const get = (query = '') => request('GET', path + '?workspace=' + workspace + query);
    const post = (command, params, status) => request('POST', path, { command, workspace, ...params }, status);
    const edits = { minutes: 2, direction: '聚焦约定', planIndex: 0 };
    const initial = await get();
    const source = changedSource(initial.book);
    const start = async (action, params, code) => post('start', {
      source, action, edits, revision: (await get('&poll=1')).revision, ...params,
    }, code);
    assert.equal((await request('GET', list + '?workspace=' + workspace)).books[0].count, 7);
    await other.request('GET', path + '?workspace=' + workspace, undefined, 409);
    await other.request('GET', path + '?workspace=' + other.workspace, undefined, 404);
    await start('plans', {}, 409);
    await start('read', { edits: { minutes: 0 } }, 400);
    await start('read', { source: [] }, 409);
    await start('unknown', {}, 400);
    const queued = await start('read');
    assert.equal(queued.job.status, 'queued');
    const id = queued.job.id;
    await start('read', {}, 409);
    const worker = a.cinema.runNext();
    await Promise.race([entered.promise, worker.then(() => { throw Error('未进入模拟模型'); })]);
    assert.equal((await get('&poll=1')).job.status, 'running');
    assert.equal(await b.cinema.runNext(), false);
    assert.equal((await post('pause', { id })).job.status, 'pausing');
    release.resolve();
    await worker;
    const paused = await get('&stateOnly=1');
    assert.equal(paused.job.status, 'paused');
    assert.equal(paused.job.done, 6);
    assert.equal(paused.book, undefined);
    assert.equal(Object.keys(paused.state.chapters).length, 6);
    assert.deepEqual(calls, [[1, 2, 3, 4, 5, 6]]);
    assert.equal(await b.cinema.runNext(), false);
    await start('read');
    await b.cinema.runNext();
    const failed = (await get()).job;
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /暂时不可用/);
    await start('read');
    await a.cinema.runNext();
    const completed = await get();
    assert.equal(completed.job.status, 'completed', completed.job.error);
    assert.deepEqual(calls, [[1, 2, 3, 4, 5, 6], [8], [8], 'cinemaSummary']);
    assert.equal(completed.state.chapters[8].facts[0].quote, '小晴');
    assert.equal(completed.state.chapters[7], undefined);
    assert.equal(completed.state.summary, '等候与失约');
    await post('edit', { revision: 0, edits }, 409);
    await start('scenes', {}, 409);
    await start('plans');
    await b.cinema.runNext();
    assert.equal((await get()).job.status, 'completed');
    await start('scenes', { edits: { ...edits, minutes: 90 } }, 409);
    await start('scenes');
    await a.cinema.runNext();
    const movie = await get();
    assert.equal(movie.job.status, 'completed', movie.job.error);
    assert.equal(movie.state.scenes.length, 3);
    assert.equal(cinemaStatus({ state: movie.state, chapters: cinemaChapters(movie.book), ...edits }).scenesReady, true);
    await start('read', { forceNumbers: [4] });
    await b.cinema.runNext();
    assert.deepEqual(calls.slice(-2), [[4], 'cinemaSummary']);
    const refreshed = await get();
    assert.deepEqual(refreshed.state.scenes, movie.state.scenes);
    assert.equal(cinemaStatus({ state: refreshed.state, chapters: cinemaChapters(refreshed.book), ...edits }).plansReady, false);
    assert.deepEqual(refreshed.book, initial.book);
    const snapshot = await transaction(pool, workspace, async (client) =>
      (await client.query('SELECT snapshot FROM cinema_projects WHERE workspace_id=$1 AND book_id=$2', [workspace, book.id])).rows[0]);
    assert.equal(snapshot.snapshot, null);
  });
