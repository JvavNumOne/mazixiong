import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { deepseekRates, pointText, usageCost, meterModel } from '../apps/points.mjs';
import { openDatabase, migrate, transaction } from '../apps/database.mjs';
import { createApi } from '../apps/api.mjs';

const supported = 'deepseek-flash';
const peakTime = new Date('2026-12-16T02:00:00Z');
const offPeak = new Date('2026-12-16T10:00:00Z');
const quote = { provider: 'DeepSeek', model: supported, inputBytes: 2000, maxOutput: 500, startedAt: peakTime };
const usage = { prompt_tokens: 100_000, prompt_cache_hit_tokens: 80_000, prompt_cache_miss_tokens: 20_000, completion_tokens: 5_000 };

test('DeepSeek separates cached input, uncached input, output and time-of-day prices', () => {
  assert.equal(pointText(usageCost(usage, deepseekRates(supported, peakTime)).cost), '0.832');
  assert.equal(pointText(usageCost(usage, deepseekRates(supported, offPeak)).cost), '0.416');
  assert.equal(deepseekRates(supported, new Date('2026-10-01T02:00:00Z')).period, 'off-peak');
  assert.equal(deepseekRates('deepseek-v4-pro', peakTime).output, 2700);
  assert.equal(pointText(2n), '0.0000002');
  assert.equal(usageCost({ prompt_tokens: 100, completion_tokens: 20 }, deepseekRates(supported, peakTime)), null);
});

test('password signup grants once, JWT can be revoked and actual per-call charges are isolated', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const pool = openDatabase(process.env.TEST_DATABASE_URL);
  await migrate(pool, { vector: false });
  const env = { APP_ORIGIN: 'http://localhost:5173' };
  const { app } = createApi({ pool, env, queue: null, storage: null });
  t.after(async () => { await app.close(); await pool.end(); });
  const creds = { username: 'u_' + randomUUID().slice(0, 20).replaceAll('-', ''), password: '测试账户_password2026' };
  const call = (method, url, payload, token) => app.inject({
    method, url, headers: { origin: env.APP_ORIGIN, ...(token ? { authorization: 'Bearer ' + token } : {}) },
    ...(payload ? { payload } : {}),
  });
  const registered = await call('POST', '/api/v1/auth/register', creds);
  assert.equal(registered.statusCode, 201, registered.body);
  const token = registered.json().accessToken;
  assert.equal(token.split('.').length, 3);
  assert.match(registered.headers['set-cookie'], /HttpOnly/);
  assert.equal((await call('POST', '/api/v1/auth/register', { ...creds, username: creds.username.toUpperCase() })).statusCode, 409);
  const good = await call('POST', '/api/v1/auth/login', creds);
  assert.equal(good.statusCode, 200);
  assert.equal((await call('POST', '/api/v1/auth/login', { ...creds, password: 'wrong12345' })).statusCode, 401);
  const session = (await call('GET', '/api/v1/session', null, token)).json();
  const workspace = session.user.workspace;
  const other = await call('POST', '/api/v1/auth/register', { ...creds, username: creds.username + 'b' });
  const otherToken = other.json().accessToken;
  const wallet = async (provide = token) => (await call('GET', '/api/v1/points', null, provide)).json();
  assert.equal((await wallet()).balance, '100');
  assert.equal((await wallet()).entries.length, 1);
  const account = meterModel(pool, workspace, 'generate');
  const reservation = await account.begin(quote);
  assert(Number((await wallet()).available) < 100);
  // Use a reservation with enough headroom for the provider's fixture and settle it twice.
  await account.finish(reservation, { requested: false });
  const real = await account.begin({ ...quote, inputBytes: 300_000, maxOutput: 5000 });
  await Promise.all([
    account.finish(real, { usage, created: peakTime.getTime() / 1000, requested: true }),
    account.finish(real, { usage, created: peakTime.getTime() / 1000, requested: true }),
  ]);
  assert.equal((await wallet()).balance, '99.168');
  assert.equal((await wallet()).held, '0');
  assert.deepEqual((await wallet()).entries[0].tokens, { input: 100000, cached: 80000, uncached: 20000, output: 5000 });
  assert.equal((await wallet(otherToken)).balance, '100');
  const missing = await account.begin(quote);
  await account.finish(missing, { requested: true });
  assert.equal((await wallet()).balance, '99.168');
  assert.equal((await wallet()).entries[0].state, 'unreported');
  await transaction(pool, workspace, client => client.query('UPDATE point_wallets SET balance=0 WHERE workspace_id=$1', [workspace]));
  await assert.rejects(account.begin(quote), error => error.statusCode === 402);
  const tampered = token.slice(0, token.lastIndexOf('.') + 1) + 'a'.repeat(43);
  assert.equal((await call('GET', '/api/v1/library', null, tampered)).statusCode, 401);
  assert.equal((await call('GET', '/api/status')).statusCode, 401);
  assert.equal((await call('POST', '/api/v1/auth/logout', {}, token)).statusCode, 200);
  assert.equal((await call('GET', '/api/v1/points', null, token)).statusCode, 401);
  assert.equal((await call('GET', '/api/v1/points', null, good.json().accessToken)).statusCode, 200);
});
