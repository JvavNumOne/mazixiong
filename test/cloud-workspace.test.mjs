import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApi } from '../apps/api.mjs';
import { openDatabase, migrate, transaction } from '../apps/database.mjs';
import { createKnowledge, seedCatalog, sliceDocument } from '../apps/knowledge.mjs';
import { openQueue, queues } from '../apps/queue.mjs';
import { writingService, appendVisible } from '../apps/writing.mjs';
import { emptyStoryMap } from '../public/story-map-data.js';

test('preserve the displayed prefix and split Chinese reference text without losing Unicode', () => {
  assert.equal(appendVisible('门开了。', '  她抬起头'), '门开了。\n\n她抬起头');
  assert.equal(appendVisible('一抬头就看见', '灯。'), '一抬头就看见灯。');
  const text = '河桥上的灯亮了。'.repeat(60) + '𠮷' + '井边有一封信。'.repeat(100);
  const chunks = sliceDocument(text);
  assert(chunks.length > 2);
  for (const chunk of chunks) assert.equal(text.slice(chunk.start, chunk.end).trim(), chunk.text);
  assert.equal(chunks.map(chunk => chunk.text).join('').includes('𠮷'), true);
});

test('cloud workspace migration, conflict detection, scoped RAG, durable pause and cross-chapter autosave', {
  skip: !process.env.TEST_DATABASE_URL, timeout: 90_000,
}, async t => {
  const pool = openDatabase(process.env.TEST_DATABASE_URL);
  try { await migrate(pool, { vector: false }); }
  catch (error) { await pool.end(); throw error; }
  const queue = await openQueue(process.env.TEST_DATABASE_URL);
  const env = { APP_ORIGIN: 'http://localhost:5173', LEAFDRAFT_DEV_LOGIN: '1', LEAFDRAFT_DEV_PASSWORD: randomUUID() };
  const outline = {
    title: '下一章', goal: '找到河桥失落的灯笼。', beats: ['走到河桥查失落的灯笼。'],
    ending: '把失落的灯笼交给守桥人。', turn: '', cast: [], scenes: [],
  };
  const invoke = async (action, input, { onPacket }) => {
    if (action === 'generate') {
      await onPacket({ mode: 'live' });
      await onPacket({ phase: 'writing', plan: { goal: outline.goal } });
      await onPacket({ text: '她找到河桥下的灯笼。把灯笼交给守桥人。' });
      await onPacket({ done: true });
      return;
    }
    if (action === 'auto-chapter') return { plan: { ...outline, action: input.completed ? 'next' : 'current' } };
    if (action === 'review') return { review: { summary: '守桥人已经接到灯笼。', issues: [], chapterComplete: true } };
    return { mode: 'demo' };
  };
  const api = createApi({ pool, queue, env, storage: null, modelOptions: { invoke, demo: false } });
  const knowledge = createKnowledge(pool, queue, null, null);
  const worker = writingService(pool, queue, knowledge, { invoke, demo: false });
  t.after(async () => {
    await api.app.close();
    await queue.stop({ graceful: true, timeout: 2500 });
    await pool.end();
  });
  await queue.work(queues.writing, { pollingIntervalSeconds: 0.5 }, async ([job]) => worker.process(job.data, job.signal));
  await queue.work(queues.knowledge, { pollingIntervalSeconds: 0.5 }, async ([job]) => knowledge.process(job.data, job.signal));
  await seedCatalog(pool, false);

  const call = (method, url, cookie, payload) => api.app.inject({
    method, url, headers: { origin: env.APP_ORIGIN, ...(cookie ? { cookie } : {}) }, ...(payload !== undefined ? { payload } : {}),
  });
  async function login() {
    const email = `writer-${randomUUID()}@localhost.test`;
    const response = await call('POST', '/api/v1/auth/development', null, { email, password: env.LEAFDRAFT_DEV_PASSWORD });
    assert.equal(response.statusCode, 200, response.body);
    const cookie = response.headers['set-cookie'].split(';')[0];
    const session = (await call('GET', '/api/v1/session', cookie)).json();
    return { cookie, workspace: session.user.workspace };
  }
  const { cookie, workspace } = await login();
  const intruder = await login();
  const bookId = 'workbook';
  const chapterId = 'test-chapter';
  const root = `/api/v1/books/${bookId}`;
  const chapterPath = `${root}/chapters/${chapterId}`;
  const imported = {
    format: 'leafdraft-workspace-v1',
    library: { sourceBook: bookId, books: [{
      id: bookId, title: '河桥', bible: emptyStoryMap(), hooks: [], writingQuality: 'master',
      chapters: [{ id: chapterId, title: '春雨', body: '门开了。', map: emptyStoryMap(), plots: [], prompt: '' }],
    }] },
    sources: [{ id: 'lantern', bookId, title: '灯笼笔记.txt', text: '河桥旁的紫铜灯笼在灯市失踪了。这个物件是为了埋下伏笔。', enabled: true }],
  };
  const result = await call('POST', '/api/v1/imports', cookie, imported);
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().books[0].chapters, 1);
  assert.deepEqual((await call('POST', '/api/v1/imports', cookie, imported)).json(), result.json());
  assert.equal((await call('GET', chapterPath, intruder.cookie)).statusCode, 404);
  const byWrongTenant = await transaction(pool, intruder.workspace, client => client.query('SELECT id FROM books WHERE workspace_id=$1', [workspace]));
  assert.equal(byWrongTenant.rowCount, 0);
  assert.equal((await api.app.inject({ method: 'POST', url: '/api/v1/imports', headers: { cookie, origin: 'https://elsewhere.test' }, payload: imported })).statusCode, 403);

  async function until(fn, wanted) {
    for (let attempt = 0; attempt < 120; attempt++) {
      const data = await fn();
      if (wanted(data)) return data;
      await sleep(250);
    }
    assert.fail('timed out waiting for queue work');
  }
  const sourceRoute = `${root}/sources`;
  const listing = await until(async () => (await call('GET', sourceRoute, cookie)).json(), data => data.sources?.[0]?.state === 'ready');
  const id = listing.sources[0].id;
  const query = { enabled: true, query: '河桥 紫铜灯笼', plots: [], preferred: [] };
  assert((await knowledge.retrieve(workspace, bookId, query)).some(reference => reference.id === id));
  assert(!(await knowledge.retrieve(intruder.workspace, bookId, query)).some(reference => reference.id === id));
  assert.equal((await call('PATCH', `${sourceRoute}/${id}`, cookie, { enabled: false })).statusCode, 200);
  assert(!(await knowledge.retrieve(workspace, bookId, query)).some(reference => reference.id === id));

  const edit = { operationId: randomUUID(), position: 0, expectedRevision: 1, data: { title: '春雨', map: emptyStoryMap(), plots: [] }, body: '她推开门。' };
  const synced = await call('PATCH', chapterPath, cookie, edit);
  assert.equal(synced.statusCode, 200, synced.body);
  assert.equal((await call('PATCH', chapterPath, cookie, { ...edit, operationId: randomUUID(), body: '另一个设备的正文' })).statusCode, 409);
  const runParams = { operationId: randomUUID(), bookId, chapterId, expectedBookRevision: 1, expectedRevision: 2, kind: 'segment', input: { writingQuality: 'master' } };
  const started = await call('POST', '/api/v1/writing-runs', cookie, runParams);
  assert.equal(started.statusCode, 200, started.body);
  const runPath = `/api/v1/writing-runs/${started.json().id}`;
  assert.equal((await call('GET', runPath, intruder.cookie)).statusCode, 404);
  await until(async () => (await call('GET', runPath, cookie)).json(), data => data.state === 'awaiting_commit');
  const eventStream = await call('GET', `${runPath}/events`, cookie);
  assert.match(eventStream.body, /她找到河桥下的灯笼。把灯笼交给守桥人。/);
  const pause = { operationId: randomUUID(), visible: '她找到河桥'.length };
  const paused = await call('POST', `${runPath}/pause`, cookie, pause);
  assert.equal(paused.statusCode, 200, paused.body);
  assert.equal(paused.json().saved.body, '她推开门。\n\n她找到河桥');
  assert.deepEqual((await call('POST', `${runPath}/pause`, cookie, pause)).json(), paused.json());

  const auto = await call('POST', '/api/v1/writing-runs', cookie, {
    ...runParams, operationId: randomUUID(), expectedRevision: 3, kind: 'auto', maxChapters: 2, maxChars: 500,
  });
  assert.equal(auto.statusCode, 200, auto.body);
  const autoPath = `/api/v1/writing-runs/${auto.json().id}`;
  const check = await until(async () => (await call('GET', autoPath, cookie)).json(), data => !['queued','running'].includes(data.state));
  assert.equal(check.state, 'complete', JSON.stringify(check));
  assert.equal(check.checkpoint.chapters, 2);
  const exported = (await call('GET', '/api/v1/workspace-export', cookie)).json();
  assert.equal(exported.library.books[0].chapters.length, 2);
  assert.equal(exported.library.books[0].chapters[1].body, '她找到河桥下的灯笼。把灯笼交给守桥人。');
  const versions = (await call('GET', `${chapterPath}/revisions`, cookie)).json();
  assert(versions.revisions.some(item => item.source === 'ai'));
  const current = (await call('GET', chapterPath, cookie)).json();
  const restored = await call('POST', `${chapterPath}/revisions/1/restore`, cookie, {
    operationId: randomUUID(), expectedRevision: current._revision,
  });
  assert.equal(restored.statusCode, 200, restored.body);
  assert.equal(restored.json().chapter.body, '门开了。');
  assert((await call('GET', `${chapterPath}/revisions`, cookie)).json().revisions.some(item => item.source === 'restore'));
  assert.equal((await call('DELETE', `${sourceRoute}/${id}`, cookie)).statusCode, 200);
  assert.equal((await call('GET', `${sourceRoute}/${id}`, cookie)).statusCode, 404);
});
