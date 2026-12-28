import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createApi } from '../apps/api.mjs';
import { setAdminRole } from '../apps/admin-role.mjs';
import { migrate, openDatabase, transaction } from '../apps/database.mjs';
import { meterModel } from '../apps/points.mjs';

const integration = { skip: !process.env.TEST_DATABASE_URL, timeout: 30_000 };
const origin = 'http://localhost:5173';
const base = '/api/v1/admin';
const change = data => ({ operationId: randomUUID(), reason: '测试调账', ...data });

// Isolate aggregate totals and privileged test users from parallel test suites.
async function fixture(t) {
  const schema = 'admin_test_' + randomUUID().replaceAll('-', '');
  const connection = new URL(process.env.TEST_DATABASE_URL);
  connection.searchParams.set('options', '-csearch_path=' + schema);
  const pool = openDatabase(connection.href);
  let app, created = false;
  t.after(async () => {
    try {
      await app?.close();
      if (created) await pool.query('DROP SCHEMA ' + schema + ' CASCADE');
    } finally { await pool.end(); }
  });
  await pool.query('CREATE SCHEMA ' + schema);
  created = true;
  await migrate(pool, { vector: false });
  ({ app } = createApi({ pool, queue: null, storage: null, env: { APP_ORIGIN: origin } }));
  const send = (method, url, token, payload, source = origin) => app.inject({
    method, url, payload, headers: { origin: source, ...(token && { authorization: 'Bearer ' + token }) },
  });
  async function call(method, url, token, payload, expected = 200) {
    const result = await send(method, url, token, payload);
    assert.equal(result.statusCode, expected, method + ' ' + url + ' ' + result.body.slice(0, 200));
    return result.json();
  }
  const get = (url, token, code) => call('GET', url, token, undefined, code);
  const login = (credentials, code) => call('POST', '/api/v1/auth/login', null, credentials, code);
  async function register(username) {
    const credentials = { username, password: randomUUID() };
    const { accessToken } = await call('POST', '/api/v1/auth/register', null, { ...credentials, isAdmin: true, isSuperAdmin: true }, 201);
    const { user } = await get('/api/v1/session', accessToken);
    assert.equal(user.isAdmin, false);
    assert.equal(user.isSuperAdmin, false);
    return { ...user, token: accessToken, credentials };
  }
  const owner = await register('operator');
  await setAdminRole(pool, 'grant', owner.username);
  await get(base + '/users', owner.token, 401);
  const admin = (await login(owner.credentials)).accessToken;
  assert.equal((await get('/api/v1/session', admin)).user.isAdmin, true);
  const read = (path, code) => get(base + path, admin, code);
  const write = (user, action, input, code) =>
    call('POST', base + '/users/' + user.id + '/' + action, admin, input, code);
  const writer = await register('writer');
  return { pool, call, get, send, login, register, owner, admin, writer, read, write };
}

test('super admin is an explicit, protected grant and can revoke an ordinary administrator session', integration, async t => {
  const { pool, login, register, read, call, get, write, writer, admin, owner } = await fixture(t);
  const target = await register('admin');
  await get(base + '/overview', target.token, 403);
  await setAdminRole(pool, 'grant-super', 'admin');
  await get(base + '/overview', target.token, 401);
  const token = (await login(target.credentials)).accessToken;
  await setAdminRole(pool, 'grant', target.id);
  const { user } = await get('/api/v1/session', token);
  assert.equal(user.isAdmin && user.isSuperAdmin, true);
  assert.equal((await get(base + '/overview',token)).users, 3);
  assert.equal((await read('/users?kind=super')).items[0].id, target.id);
  assert.equal((await read('/users?kind=admin')).items[0].id, owner.id);
  assert.equal((await read('/users/' + writer.id)).isSuperAdmin, false);
  for (const action of ['status','sessions','points','note']) {
    await write(target, action, change({ disabled: true, delta: '1', note: '备注' }), 403);
  }
  const revoke = id => base + '/users/' + id + '/sessions';
  await call('POST', revoke(target.id), token, change({}), 403);
  await call('POST', revoke(owner.id), token, change({}));
  await get(base + '/overview', admin, 401);
  const logs = await get(base + '/activity?kind=admin&userId=' + target.id,token);
  assert.equal(logs.items.filter(r=>r.action==='授予超级管理员权限').length,1);
  await setAdminRole(pool, 'revoke', target.id);
  await get(base + '/overview', token, 401);
  await get(base + '/overview', (await login(target.credentials)).accessToken, 403);
});

test('admin access is rechecked, account controls revoke sessions and private notes stay private', integration, async t => {
  const { pool, get, send, login, owner, admin, writer, read, write } = await fixture(t);
  const path = '/users/' + writer.id;
  for (const route of ['/overview', '/users', path, '/novels', '/dramas', '/activity', '/jobs', '/orders', '/ledger']) {
    await get(base + route, null, 401);
    await get(base + route, writer.token, 403);
  }
  for (const action of ['points', 'status', 'sessions', 'note']) {
    assert.equal((await send('POST', base + path + '/' + action, writer.token, change({ delta: '1' }))).statusCode, 403);
  }
  assert.equal((await send('POST', base + path + '/points', admin, change({ delta: '1' }), 'https://other.test')).statusCode, 403);
  await write(owner, 'points', change({ delta: '10' }), 403);
  await write(owner, 'status', change({ disabled: true }), 403);
  await write(owner, 'sessions', change({}), 403);
  await write(writer, 'note', change({ note: '内部备注' }));
  assert.equal((await read(path)).note, '内部备注');
  assert.doesNotMatch(JSON.stringify(await get('/api/v1/session', writer.token)), /内部备注/);
  const second = (await login(writer.credentials)).accessToken;
  assert.equal((await read(path)).sessions, 2);
  const revoke = change({ reason: '强制下线' });
  await write(writer, 'sessions', revoke);
  await get('/api/v1/library', writer.token, 401);
  await get('/api/v1/library', second, 401);
  const fresh = (await login(writer.credentials)).accessToken;
  await write(writer, 'sessions', revoke);
  await get('/api/v1/library', fresh);
  await write(writer, 'status', change({ disabled: true }));
  await get('/api/v1/library', fresh, 401);
  await login(writer.credentials, 403);
  assert.equal((await read('/users?status=disabled&kind=user&q=writer')).items[0].id, writer.id);
  await write(writer, 'status', change({ disabled: false }));
  await get('/api/v1/library', fresh, 401);
  await login(writer.credentials);
  assert.equal((await read('/users?kind=admin')).total, 1);
  await setAdminRole(pool, 'revoke', owner.id);
  await read(path, 401);
  await get(base + path, (await login(owner.credentials)).accessToken, 403);
});

test('concurrent admin adjustments respect model holds, reconcile exactly and produce a single audit record', integration, async t => {
  const { pool, get, send, owner, writer, admin, read, write } = await fixture(t);
  const path = '/users/' + writer.id;
  const wallet = () => get('/api/v1/points', writer.token);
  for (const delta of [1, '', '0', '-0', '1e5', '0.00000001', '1000000.0000001']) {
    await write(writer, 'points', change({ delta }), 400);
  }
  await write(writer, 'points', change({ delta: '1', reason: '  ' }), 400);
  const grant = change({ delta: '0.0000001', reason: '活动奖励' });
  const copies = await Promise.all(Array.from({ length: 6 }, () => write(writer, 'points', grant)));
  assert.equal(new Set(copies.map(item => item.ledgerId)).size, 1);
  assert.equal((await wallet()).balance, '100.0000001');
  await write(writer, 'points', { ...grant, delta: '1' }, 409);
  const audit = await read('/activity?kind=admin&status=success&userId=' + owner.id);
  const rewards = audit.items.filter(row => row.detail.includes(grant.reason));
  assert.equal(rewards.length, 1);
  assert.equal(rewards[0].targetId, writer.id);

  const model = meterModel(pool, writer.workspace, 'generate');
  const hold = await model.begin({ provider: 'DeepSeek', model: 'deepseek-flash',
    inputBytes: 500, maxOutput: 20, startedAt: new Date('2026-12-16T02:00:00Z') });
  assert.equal((await read(path)).available, (await wallet()).available);
  await write(writer, 'points', change({ delta: '-100' }), 409);
  await model.finish(hold, { usage: { prompt_tokens: 100, prompt_cache_hit_tokens: 0, completion_tokens: 10 }, requested: true });
  const debits = await Promise.all([1, 2].map(() =>
    send('POST', base + path + '/points', admin, change({ delta: '-60' }))));
  assert.deepEqual(debits.map(r => r.statusCode).sort(), [200, 409]);
  const account = await wallet();
  assert.equal(account.balance, '39.9972001');
  assert.equal(account.entries.filter(row => row.kind === 'adjustment').length, 2);
  assert.equal((await get('/api/v1/points', admin)).balance, '100');
  assert.equal((await read(path)).consumed, '0.0028');
  const ledger = await read('/ledger?userId=' + writer.id + '&status=settled');
  assert.deepEqual(ledger.summary, { consumed: '0.0028', recharged: '0', increased: '0.0000001', decreased: '60' });
  const entry = ledger.items.find(row => row.id === copies[0].ledgerId);
  assert.equal(entry.adminId, owner.id);
  assert.equal(entry.reason, grant.reason);
  assert.equal((await read('/ledger?kind=model&userId=' + writer.id)).total, 1);
  assert.equal((await read('/overview?days=7')).consumed, '0.0028');
  const drama = meterModel(pool, writer.workspace, 'drama');
  const call = await drama.begin({ provider: 'DeepSeek', model: 'deepseek-flash',
    inputBytes: 500, maxOutput: 20, startedAt: new Date('2026-12-16T02:00:00Z') });
  await drama.finish(call, { usage: { prompt_tokens: 200, prompt_cache_hit_tokens: 0, completion_tokens: 20 }, requested: true });
  const user = await read(path);
  assert.equal(user.novelConsumed, '0.0028');
  assert.equal(user.dramaConsumed, '0.0056');
  assert.equal(user.consumed, '0.0084');
  for (const kind of ['novel','drama']) {
    const filtered = await read('/ledger?kind=' + kind + '&userId=' + writer.id + '&status=settled');
    assert.equal(filtered.summary.consumed, user[kind+'Consumed']);
    assert.equal(filtered.total, 1);
  }
});

test('novels and adaptations use both tenant and work IDs; logs and job summaries omit raw content', integration, async t => {
  const { pool, call, get, register, writer, read, admin } = await fixture(t);
  const other = await register('other');
  const bookId = 'same-book';
  for (const [author, title, body] of [[writer, '天青', '保密正文。'], [other, '月白', '']]) {
    const initial = { position: 0, expectedRevision: 0 };
    await call('POST', '/api/v1/library/sync', author.token, {
      operationId: randomUUID(), books: [{ ...initial, id: bookId, data: { title, genre: '悬疑' } }],
      chapters: [{ ...initial, bookId, id: 'one', data: { title: '序章', prompt: '保密指令' }, body }],
    });
  }
  const { workspace, token, id } = writer;
  const save = (book, body) => call('PUT', '/api/drama/projects/' + book, token, { workspace, ...body });
  const imported = 'snapshot.' + 'c'.repeat(64);
  const file = { filename: '保密文件.mp4' };
  const episode = { plan: [[0, 4], [1, 5]], mod: { 0: { files: [file], aiPrompt: '保密提示' } } };
  const state = { schema: 2, imported: true, ids: [1], episodes: [episode, episode], images: [[file, file], []] };
  const snapshot = { order: ['one', 'two'], selected: [{ id: 'two', title: '第二集', body: '保密快照' }] };
  await save(bookId, { state, snapshot, revision: 0 });
  await save(imported, { state, snapshot: { ...snapshot, originBook: { title: '本地原著' } }, revision: 0 });
  await transaction(pool, workspace, async client => {
    await client.query("INSERT INTO drama_projects(workspace_id,book_id) VALUES ($1,'cleared')", [workspace]);
    await client.query(`INSERT INTO writing_runs(workspace_id,id,book_id,chapter_id,state,kind,input,base_revision,book_revision)
      VALUES ($1,$2,$3,'one','complete','segment',$4,1,1)`, [workspace, randomUUID(), bookId, { text: '保密想法' }]);
    await client.query(`INSERT INTO drama_jobs(workspace_id,id,book_id,status,spec,progress,error)
      VALUES ($1,$2,$3,'failed',$4,'{}','保密地址')`, [workspace, randomUUID(), bookId, { action: 'clip', key: '保密凭据' }]);
  });
  const novel = await read('/novels/' + id + '/' + bookId);
  assert.equal(novel.title, '天青');
  assert.equal(novel.characters, 4);
  assert.deepEqual(novel.contents.map(c => c.title), ['序章']);
  assert.equal((await read('/novels/' + other.id + '/' + bookId)).title, '月白');
  assert.equal((await read('/novels?status=draft')).items[0].userId, other.id);
  assert.equal((await read('/novels?status=writing&q=' + encodeURIComponent('天青'))).total, 1);
  assert.equal((await read('/novels?userId=' + other.id)).total, 1);
  const drama = await read('/dramas/' + id + '/' + bookId);
  assert.deepEqual(await read('/dramas/' + id + '?bookId=' + bookId), drama);
  assert.equal(drama.title, '天青');
  assert.equal(drama.episodes, 1);
  assert.equal(drama.planned, 1);
  assert.equal(drama.shots, 2);
  assert.equal(drama.videos, 1);
  assert.equal(drama.images, 2);
  assert.equal(drama.contents[0].title, '第二集');
  assert.equal((await read('/dramas?kind=local')).items[0].title, '本地原著');
  assert.equal((await read('/dramas?kind=cloud&status=scripted')).total, 1);
  await read('/dramas/' + id + '/cleared', 404);
  await read('/dramas/' + other.id + '/' + bookId, 404);
  await get(base + '/novels/' + id + '/' + bookId, other.token, 403);
  await get(base + '/dramas/' + id + '/' + bookId, other.token, 403);

  const overview = await read('/overview?days=14');
  assert.equal(overview.novels, 2);
  assert.equal(overview.dramas, 2);
  assert.equal(overview.failedJobs, 1);
  assert.equal(overview.trend.length, 14);
  assert.equal(overview.trend.reduce((n, d) => n + d.newUsers, 0), 3);
  const user = await read('/users/' + id);
  assert.equal(user.novels, 1);
  assert.equal(user.dramas, 2);
  const jobs = await read('/jobs?kind=drama&status=failed');
  assert.equal(jobs.items[0].userId, id);
  assert.equal((await read('/jobs?kind=novel&status=completed')).total, 1);
  assert.equal((await read('/jobs?kind=novel&bookId=other')).total, 0);
  assert.equal((await read('/jobs?kind=drama&bookId=same-book&status=abnormal')).total, 1);
  assert.equal((await read('/jobs?status=ongoing')).total, 0);
  assert.deepEqual((await read('/novels/' + id + '?bookId=' + bookId + '&page=2')).contents, []);
  assert.deepEqual((await read('/dramas/' + id + '?bookId=' + bookId + '&page=2')).contents, []);
  assert.equal((await read('/activity?userId=' + id + '&kind=drama&status=success')).total, 2);
  await get('/api/v1/workspace-export?token=private-query', token);
  const events = await read('/activity?limit=100');
  assert(events.items.some(row => row.action === '新建小说' && row.userId === id));
  assert(events.items.some(row => row.action.includes('导出') && row.userId === id));
  const exposed = JSON.stringify({ overview, user, events, novel, drama, jobs });
  assert.doesNotMatch(exposed, /保密|private-query|password_hash|accessToken/);
  assert(!exposed.includes(writer.credentials.password) && !exposed.includes(writer.token));

  // Cross-workspace reads must not carry over into regular pooled requests.
  assert.deepEqual((await get('/api/v1/library', admin)).books, []);
  assert.equal((await get('/api/v1/library', other.token)).books[0].title, '月白');
  await transaction(pool, other.workspace, async client => {
    assert.equal((await client.query('SELECT id FROM activity_log')).rowCount, 0);
    assert.equal((await client.query('SELECT book_id FROM drama_projects')).rowCount, 0);
    assert.equal((await client.query('SELECT workspace_id FROM point_wallets')).rowCount, 1);
  });
});

test('admin pages validate filters, use Shanghai dates, and keep payment checkout data private', integration, async t => {
  const { pool, writer, read } = await fixture(t);
  await transaction(pool, writer.workspace, client => client.query(`
    INSERT INTO recharge_orders(id,workspace_id,channel,merchant,amount_fen,state,created_at,checkout)
    VALUES (repeat('1',32),$1,'wechat','private-merchant',1000,'closed','2026-06-30 15:59:59Z','{"url":"private-checkout"}'),
           (repeat('2',32),$1,'alipay','private-merchant',2000,'closed','2026-06-30 16:00:00Z','{"url":"private-checkout"}')`,
  [writer.workspace]));
  const page = await read('/orders?from=2026-07-01&to=2026-07-01&status=closed');
  assert.equal(page.total, 1);
  assert.equal(page.items[0].channel, 'alipay');
  assert.equal(page.items[0].amountFen, 2000);
  assert.doesNotMatch(JSON.stringify(page), /private-merchant|private-checkout/);
  assert.equal((await read('/orders?kind=wechat')).total, 1);
  const empty = await read('/orders?page=3&limit=1');
  assert.deepEqual(empty, { page: 3, limit: 1, total: 2, items: [] });
  await transaction(pool, writer.workspace, async client => {
    await client.query(`INSERT INTO recharge_orders(id,workspace_id,channel,merchant,amount_fen,state,transaction_id,paid_at)
      VALUES (repeat('3',32),$1,'wechat','private-merchant',1000,'paid','settled-trade',now())`, [writer.workspace]);
    await client.query('UPDATE point_wallets SET balance=balance+1000000000 WHERE workspace_id=$1', [writer.workspace]);
    await client.query(`INSERT INTO point_ledger(workspace_id,kind,state,delta,recharge_id,balance_after,settled_at)
      VALUES ($1,'recharge','settled',1000000000,repeat('3',32),2000000000,now())`, [writer.workspace]);
  });
  const overview = await read('/overview?days=30');
  assert.equal(overview.revenueFen, 1000);
  assert.equal(overview.recharged, '100');
  assert.equal((await read('/users/' + writer.id)).recharged, '100');
  assert.equal((await read('/ledger?kind=recharge')).summary.recharged, '100');
  assert.equal((await read('/orders?q=settled-trade')).items[0].points, '100');
  assert.equal((await read('/users?q=%25')).total, 0);
  for (const path of ['/overview?days=8', '/users?page=0', '/novels?limit=101', '/activity?from=2025-02-29',
    '/orders?from=2026-02-02&to=2026-01-01', '/ledger?kind=0', '/jobs?userId=invalid', '/users?status=unknown']) {
    await read(path, 400);
  }
});

test('activity distinguishes interactive wallet views, failed logins and privileged changes', integration, async t => {
  const { pool, writer, get, login, read, owner, write, call } = await fixture(t);
  const account = '/activity?userId=' + writer.id;
  await login({ ...writer.credentials, password: 'private-incorrect-password' }, 401);
  const rejected = await read(account + '&kind=account&status=failed');
  assert.equal(rejected.total, 1);
  assert.equal(rejected.items[0].userId, null);
  assert.equal(rejected.items[0].targetId, writer.id);
  assert.doesNotMatch(JSON.stringify(rejected), /private-incorrect-password/);

  await get('/api/v1/points', writer.token);
  await get('/api/v1/points', writer.token);
  await get('/api/v1/points?view=detail', writer.token);
  assert.equal((await read(account + '&kind=points')).total, 1);
  await setAdminRole(pool, 'grant', writer.id);
  const peer = (await login(writer.credentials)).accessToken;
  await write(writer, 'status', change({ disabled: true }), 403);
  await write(writer, 'sessions', change({}), 403);
  await Promise.all([
    write(writer, 'note', change({ note: '同事甲' })),
    call('POST', base + '/users/' + owner.id + '/note', peer, change({ note: '同事乙' })),
  ]);
  assert.equal((await read('/users/' + writer.id)).note, '同事甲');
  assert.equal((await read('/users/' + owner.id)).note, '同事乙');
  assert.doesNotMatch(JSON.stringify(await read(account + '&kind=admin')), /同事甲|同事乙/);
});
