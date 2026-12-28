import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createApi } from '../apps/api.mjs';
import { openDatabase, migrate, transaction } from '../apps/database.mjs';
import { createModelSettings, localCodexWorkspace } from '../apps/model-settings.mjs';
import { emptyStoryMap } from '../public/story-map-data.js';

const path = '/api/v1/model-settings';
const runs = '/api/v1/writing-runs';
const origin = 'http://127.0.0.1:4187';

test('Codex requires a local deployment and an explicit workspace grant', () => {
  const id = randomUUID();
  const local = { APP_ORIGIN: origin, API_HOST: '127.0.0.1', LEAFDRAFT_CODEX_WORKSPACE: id };
  assert.equal(localCodexWorkspace(local), id);
  for (const override of [
    { NODE_ENV: 'production' }, { API_HOST: '0.0.0.0' }, { API_HOST: '::' },
    { APP_ORIGIN: 'https://my.example.org' }, { APP_ORIGIN: 'http://localhost.example.org' },
    { DATABASE_URL: 'postgresql://remote.example.org/app' },
    { LEAFDRAFT_CODEX_WORKSPACE: '*' }, { LEAFDRAFT_CODEX_WORKSPACE: '' },
  ]) {
    const env = { ...local, ...override };
    assert.equal(localCodexWorkspace(env), null);
    assert.throws(() => createModelSettings(null, { ...env, AI_PROVIDER: ' codex ' }, {}), /指定本机工作区/);
  }
});

test('Codex is account-scoped, preserves saved keys, works without points and never falls back on a worker', {
  skip: !process.env.TEST_DATABASE_URL, timeout: 30_000,
}, async t => {
  const pool = openDatabase(process.env.TEST_DATABASE_URL);
  t.after(() => pool.end());
  await migrate(pool, { vector: false });
  const env = { APP_ORIGIN: origin, LEAFDRAFT_JWT_SECRET: randomUUID(), LEAFDRAFT_MODEL_KEY: randomBytes(32).toString('hex'),
    LEAFDRAFT_DAILY_MODEL_STEPS: '1' };
  const jobs = [];
  const calls = [];
  const queue = { send: async (name, data) => { if (name === 'writing') jobs.push(data); } };
  const invoke = async (action, input, options) => {
    calls.push([action, Boolean(options.personal?.localCodex), Boolean(options.meter)]);
    if (action === 'auto-chapter') return { plan: { action: 'pause', reason: '请确认下一幕。' } };
    return { reply: '舟过渡口' };
  };
  const service = config => {
    const api = createApi({ pool, queue, storage: null, env: config, modelOptions: { demo: false, invoke } });
    t.after(() => api.app.close());
    return api;
  };
  const unbound = service(env);
  let api = unbound;
  async function request(token, method, url, payload, code = 200) {
    const result = await api.app.inject({ method, url, headers: { origin, ...(token && { authorization: 'Bearer ' + token }) },
      ...(payload ? { payload } : {}) });
    assert.equal(result.statusCode, code, result.body);
    return result.json();
  }
  async function register() {
    const { accessToken } = await request(null, 'POST', '/api/v1/auth/register',
      { username: 'local_' + randomUUID().slice(0, 8), password: randomUUID() }, 201);
    const call = request.bind(null, accessToken);
    return { call, workspace: (await call('GET', '/api/v1/session')).user.workspace };
  }
  const { call: owner, workspace } = await register();
  const { call: other } = await register();
  const codex = { source: 'codex' };
  await owner('PUT', path, codex, 403);
  api = service({ ...env, LEAFDRAFT_CODEX_WORKSPACE: workspace });
  assert.equal((await owner('GET', path)).codexAvailable, true);
  assert.equal((await other('GET', path)).codexAvailable, false);
  await other('PUT', path, { ...codex, workspace }, 403);
  await other('POST', '/api/companion', { ...codex, localCodex: true, personal: { localCodex: true } });
  assert.deepEqual(calls.pop(), ['companion', false, true]);
  await other('POST', '/api/companion', { ...codex, localCodex: true }, 429);
  const key = { enabled: true, model: 'sample', baseUrl: 'https://model.example.org/v1', protocol: 'openai' };
  await owner('PUT', path, { ...key, apiKey: randomUUID() });
  const selection = await owner('PUT', path, codex);
  assert.equal(selection.source, 'codex');
  assert.equal(selection.configured, true);
  assert.equal(selection.enabled, false);
  assert.equal((await owner('GET', '/api/status')).codex, true);
  await transaction(pool, workspace, c => c.query('UPDATE point_wallets SET balance=0 WHERE workspace_id=$1', [workspace]));
  await owner('POST', '/api/companion', { question: '下文？' });
  assert.deepEqual(calls.pop(), ['companion', true, false]);
  const bookId = 'harbor', chapterId = 'rain';
  await owner('POST', '/api/v1/imports', { format: 'leafdraft-workspace-v1',
    library: { sourceBook: bookId, books: [{ id: bookId, title: '渡口', bible: emptyStoryMap(), hooks: [], useKnowledge: false,
      chapters: [{ id: chapterId, title: '初雨', body: '船来了。', map: emptyStoryMap(), prompt: '', plots: [] }] }] }, sources: [] });
  const start = () => owner('POST', runs, { kind: 'auto', bookId, chapterId, operationId: randomUUID(), expectedRevision: 1, expectedBookRevision: 1 });
  const first = await start();
  await owner('PUT', path, codex);
  await api.writing.process(jobs.shift());
  assert.equal((await owner('GET', runs + '/' + first.id)).state, 'paused');
  assert.deepEqual(calls.pop(), ['auto-chapter', true, false]);
  // The worker's second call exceeds the one-step limit but both calls are recorded.
  const usage = await transaction(pool, workspace, c => c.query(
    `SELECT action,run_id,units->>'codex' AS codex FROM usage_events WHERE workspace_id=$1 ORDER BY sequence`, [workspace]));
  assert.deepEqual(usage.rows, [
    { action: 'companion', run_id: null, codex: 'true' },
    { action: 'auto-chapter', run_id: first.id, codex: 'true' },
  ]);
  const second = await start();
  await unbound.writing.process(jobs.shift());
  assert.equal((await owner('GET', runs + '/' + second.id)).state, 'conflict');
  const third = await start();
  assert.equal((await owner('PUT', path, key)).source, 'personal');
  await api.writing.process(jobs.shift());
  assert.equal((await owner('GET', runs + '/' + third.id)).state, 'conflict');
  assert.equal(calls.length, 0);
  // Switching to a personal key gets its normal allowance, independent of Codex activity.
  await owner('POST', '/api/companion', { question: '渡口在哪？' });
  assert.deepEqual(calls.pop(), ['companion', false, false]);
  await owner('POST', '/api/companion', { ...codex, localCodex: true }, 429);
  await owner('PUT', path, codex);
  await owner('POST', '/api/companion', { question: '继续。' });
  assert.deepEqual(calls.pop(), ['companion', true, false]);
  assert.equal((await owner('DELETE', path)).source, 'codex');
  assert.equal((await owner('PUT', path, { enabled: false })).source, 'platform');
  await owner('POST', '/api/companion', { ...codex, localCodex: true }, 402);
  assert.equal((await owner('GET', '/api/v1/points')).entries.length, 1);
  assert.equal(calls.length, 0);
});
