import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createApi } from '../apps/api.mjs';
import { openDatabase, migrate, transaction } from '../apps/database.mjs';
import { emptyStoryMap } from '../public/story-map-data.js';
import { presets, identifyPreset } from '../public/model-presets.js';
import { normalizeModelBaseUrl } from '../apps/model-transport.mjs';
import { personalStream } from '../apps/provider-adapters.mjs';

const settings = '/api/v1/model-settings';
const runs = '/api/v1/writing-runs';

test('Chinese presets select matching endpoints and keep their model IDs intact', async () => {
  for (const name of ['deepseek', 'qwen', 'doubao', 'glm', 'kimi', 'minimax', 'spark', 'qianfan', 'hunyuan',
    'siliconflow', 'huawei', 'step', 'yi', 'baichuan', 'sensenova']) {
    const preset = presets[name];
    assert.equal(preset.group, '国内服务');
    assert.equal(identifyPreset(normalizeModelBaseUrl(preset.baseUrl + '/')), name);
    const apiKey = randomUUID();
    let outgoing;
    const fetchImpl = async (url, options) => {
      outgoing = { url, headers: options.headers, body: JSON.parse(options.body) };
      return Response.json({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] });
    };
    const stream = personalStream({ ...preset, apiKey }, [{ role: 'user', content: '只回复 OK' }], { fetchImpl, probe: true });
    assert.deepEqual(await Array.fromAsync(stream), ['OK']);
    assert.equal(outgoing.url, preset.baseUrl + '/chat/completions');
    assert.equal(outgoing.body.model, preset.model);
    assert.equal(outgoing.headers.Authorization, 'Bearer ' + apiKey);
    assert(!JSON.stringify(outgoing.body).includes(apiKey));
  }
  assert.equal(identifyPreset('https://abc.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'), 'qwen');
  assert.equal(identifyPreset('https://other.upstream.ai/v1'), 'custom');
});

test('account model secrets stay scoped and out of books, charges, run inputs and worker events', {
  skip: !process.env.TEST_DATABASE_URL, timeout: 30_000,
}, async t => {
  const pool = openDatabase(process.env.TEST_DATABASE_URL);
  t.after(() => pool.end());
  await migrate(pool, { vector: false });
  const env = { APP_ORIGIN: 'http://localhost:5173', LEAFDRAFT_MODEL_KEY: randomBytes(32).toString('hex') };
  const jobs = [];
  const requests = [];
  let replies = [];
  let rejected = false;
  const queue = { send: async (name, data) => { if (name === 'writing') jobs.push(data); } };
  async function modelFetch(url, request) {
    const body = JSON.parse(request.body);
    requests.push({ url, body, key: request.headers.Authorization });
    if (rejected) return new Response(request.headers.Authorization, { status: 401 });
    const message = replies.shift() || JSON.stringify({ reply: '使用了' + body.model, direction: '' });
    const packet = { choices: [{ delta: { content: message }, finish_reason: 'stop' }], usage: { prompt_tokens: 11, completion_tokens: 3 } };
    return new Response('data: ' + JSON.stringify(packet) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  }
  const { app, writing } = createApi({ pool, env, queue, storage: null, modelOptions: { modelFetch, demo: false } });
  t.after(() => app.close());
  const aKey = randomUUID(), bKey = randomUUID();
  const clean = value => {
    const data = JSON.stringify(value);
    assert(!data.includes(aKey) && !data.includes(bKey));
  };
  async function call(token, method, url, payload, code = 200, headers = {}) {
    const res = await app.inject({
      method, url, headers: { origin: env.APP_ORIGIN, ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers },
      ...(payload ? { payload } : {}),
    });
    clean(res.body);
    assert.equal(res.statusCode, code, res.body);
    if (headers.accept || url.endsWith('/events')) return res.body;
    return res.json();
  }
  async function account() {
    const { accessToken: token } = await call(null, 'POST', '/api/v1/auth/register', {
      username: 'test_' + randomUUID().slice(0, 8), password: randomUUID(),
    }, 201);
    const { user } = await call(token, 'GET', '/api/v1/session');
    return { request: call.bind(null, token), workspace: user.workspace };
  }
  const { request: alice, workspace } = await account();
  const { request: bob, workspace: other } = await account();
  const query = (sql, values = [workspace]) => transaction(pool, workspace, c => c.query(sql, values));
  const config = { enabled: true, protocol: 'openai', baseUrl: 'https://model.upstream.ai/v1', model: 'river' };

  await call(null, 'GET', settings, null, 401);
  await alice('PUT', settings, { ...config, baseUrl: 'https://localhost', apiKey: aKey }, 400);
  await alice('PUT', settings, config, 400);
  assert.equal((await alice('POST', settings + '/test', { ...config, apiKey: aKey })).ok, true);
  assert.deepEqual(requests[0].body.messages, [{ role: 'user', content: '只回复 OK' }]);
  assert.equal((await alice('GET', settings)).configured, false);
  const saved = await alice('PUT', settings, { ...config, apiKey: aKey });
  assert.equal(saved.status.personal, true);
  assert.equal((await alice('GET', '/api/status')).model, 'river');
  assert.equal((await bob('GET', settings)).configured, false);
  assert.equal((await bob('GET', '/api/status')).personal, false);
  const encrypted = (await query('SELECT encrypted_key FROM model_settings WHERE workspace_id=$1')).rows[0].encrypted_key;
  assert(!encrypted.includes(aKey));
  assert.equal((await transaction(pool, other, c => c.query('SELECT * FROM model_settings WHERE workspace_id=$1', [workspace]))).rowCount, 0);
  await bob('PUT', settings, { ...config, model: 'cloud', apiKey: bKey });
  for (const changed of [{ baseUrl: 'https://other.upstream.ai/v1' }, { protocol: 'responses' }]) {
    await alice('PUT', settings, { ...config, ...changed }, 400);
    await alice('POST', settings + '/test', { ...config, ...changed }, 400);
  }
  assert.equal(requests.length, 1);
  await alice('PUT', settings, { ...config, model: 'bridge' });
  await query('UPDATE point_wallets SET balance=0 WHERE workspace_id=$1');
  const ask = { question: '还要补什么？', model: 'untrusted', personal: false };
  const [stream, answer] = await Promise.all([
    alice('POST', '/api/companion', ask, 200, { accept: 'application/x-ndjson' }),
    bob('POST', '/api/companion', ask),
  ]);
  assert.match(stream, /使用了bridge/);
  assert.equal(answer.reply, '使用了cloud');
  assert.equal(requests.length, 3);
  for (const { url, body, key } of requests.slice(1)) {
    assert.equal(url, config.baseUrl + '/chat/completions');
    assert.equal(key, 'Bearer ' + (body.model === 'bridge' ? aKey : bKey));
  }
  rejected = true;
  assert.match((await bob('POST', '/api/companion', ask, 502)).message, /鉴权/);
  assert.equal(requests.length, 4);
  rejected = false;
  assert.equal((await bob('GET', '/api/v1/points')).balance, '100');
  const bookId = 'river-book', chapterId = 'rain';
  await alice('POST', '/api/v1/imports', {
    format: 'leafdraft-workspace-v1',
    library: { sourceBook: bookId, books: [{
      id: bookId, title: '河桥', bible: emptyStoryMap(), hooks: [], useKnowledge: false,
      chapters: [{ id: chapterId, title: '春雨', body: '门开了。', map: emptyStoryMap(), plots: [], prompt: '' }],
    }] },
    sources: [],
  });
  const exposed = await alice('GET', '/api/v1/workspace-export');
  assert.equal(exposed.library.books[0].title, '河桥');
  assert(!JSON.stringify(exposed).includes(config.baseUrl));
  const start = async (kind, expectedRevision) => {
    const run = await alice('POST', runs, {
      operationId: randomUUID(), bookId, chapterId, expectedBookRevision: 1, expectedRevision, kind,
      input: { writingQuality: 'quick', modelRevision: 'forged', modelStatus: { personal: false } },
    });
    clean(jobs);
    return runs + '/' + run.id;
  };
  replies = [JSON.stringify({ goal: '过桥找灯笼', steps: ['走上河桥'], closesChapter: false }), '她提起灯笼。'];
  const run = await start('segment', 1);
  await alice('PUT', settings, { ...config, model: 'bridge' });
  await writing.process(jobs.shift());
  const state = await alice('GET', run);
  assert.equal(state.state, 'awaiting_commit', JSON.stringify(state));
  const events = await alice('GET', run + '/events');
  assert.match(events, /她提起灯笼。/);
  assert.match(events, /bridge/);
  assert.equal(requests.length, 6);
  assert(requests.slice(-2).every(r => r.key === 'Bearer ' + aKey && r.body.model === 'bridge'));
  clean((await query('SELECT input FROM writing_runs WHERE workspace_id=$1')).rows);
  const usage = (await query('SELECT model,units FROM usage_events WHERE workspace_id=$1 AND action=\'generate\'')).rows[0];
  assert.equal(usage.model, 'bridge');
  assert.equal(usage.units.personal, true);
  assert.equal(usage.units.inputTokens, 22);
  const wallet = await alice('GET', '/api/v1/points');
  assert.equal(wallet.balance, '0');
  assert.equal(wallet.entries.length, 1);
  await alice('POST', run + '/pause', { operationId: randomUUID(), visible: 3 });
  const automatic = await start('auto', 2);
  const disabled = await alice('PUT', settings, { enabled: false });
  assert.equal(disabled.configured, true);
  assert.equal(disabled.status.personal, false);
  await writing.process(jobs.shift());
  assert.equal((await alice('GET', automatic)).state, 'conflict');
  assert.equal(requests.length, 6);
  await alice('POST', '/api/companion', { ...ask, personal: true }, 402);
  await alice('PUT', settings, config);
  await transaction(pool, other, c => c.query('UPDATE model_settings SET encrypted_key=$1,model=$2 WHERE workspace_id=$3', [encrypted, config.model, other]));
  await bob('POST', settings + '/test', config, 409);
  assert.equal(requests.length, 6);

  replies = [
    JSON.stringify({ title: '河桥', world: '旧城', characters: [{ name: '阿青' }], locations: [{ name: '桥头' }],
      scenes: [{ name: '夜雨' }], beats: [{ name: '灯亮了' }] }),
    JSON.stringify({ action: 'pause', reason: '请确认桥头有几盏灯。' }),
  ];
  const idea = await alice('POST', '/api/blueprint', { premise: '雨夜的河桥' });
  assert.equal(idea.blueprint.characters[0].name, '阿青');
  const resumed = await start('auto', 2);
  await writing.process(jobs.shift());
  assert.equal((await alice('GET', resumed)).state, 'paused');
  assert.equal(requests.length, 8);
  assert(requests.slice(-2).every(r => r.key === 'Bearer ' + aKey && r.body.model === config.model));
  assert.equal((await alice('GET', '/api/v1/points')).entries.length, 1);

  await alice('PUT', settings, { ...config, apiKey: aKey, model: 'deepseek-flash', baseUrl: 'https://api.deepseek.com' });
  assert.equal((await alice('GET', '/api/status')).provider, 'DeepSeek');
  const probe = { ...config, model: 'deepseek-flash', baseUrl: 'https://api.deepseek.com' };
  assert.equal((await alice('POST', settings + '/test', probe)).ok, true);
  assert.equal(requests.at(-1).url, 'https://api.deepseek.com/chat/completions');
  assert.equal(requests.at(-1).body.thinking.type, 'disabled');
  assert.equal((await alice('POST', '/api/companion', ask)).reply, '使用了deepseek-flash');
  assert.equal((await alice('GET', '/api/v1/points')).balance, '0');
  assert.equal((await alice('DELETE', settings)).configured, false);
  assert.equal((await query('SELECT * FROM model_settings WHERE workspace_id=$1')).rowCount, 0);
  await alice('PUT', settings, config, 400);
});
