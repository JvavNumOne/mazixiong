import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { createApi } from '../apps/api.mjs';
import { migrate, openDatabase, transaction } from '../apps/database.mjs';
import { meterModel } from '../apps/points.mjs';

const database = process.env.TEST_DATABASE_URL;
const base = '/api/v1/recharges';
const integration = { skip: !database, timeout: 30_000 };
const keypair = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const merchant = keypair(), platform = keypair();
const privateKey = merchant.privateKey.export({ type: 'pkcs8', format: 'pem' });
const platformKey = platform.publicKey.export({ type: 'spki', format: 'pem' });
const signed = raw => sign('sha256', Buffer.from(raw), platform.privateKey).toString('base64');
const env = {
  APP_ORIGIN: 'https://leafdraft.example', LEAFDRAFT_JWT_SECRET: randomUUID(),
  WECHAT_APP_ID: 'wx12345678901', WECHAT_MCH_ID: '1111222233', WECHAT_SERIAL_NO: '1234AB',
  WECHAT_PUBLIC_KEY_ID: 'PUB_KEY_ID_12345', WECHAT_API_V3_KEY: randomBytes(16).toString('hex'),
  WECHAT_PRIVATE_KEY: privateKey, WECHAT_PUBLIC_KEY: platformKey,
  ALIPAY_APP_ID: '2026000000000001', ALIPAY_SELLER_ID: '2088000000000002',
  ALIPAY_PRIVATE_KEY: privateKey, ALIPAY_PUBLIC_KEY: platformKey, ALIPAY_MODE: 'precreate',
};

function wechatHeaders(raw) {
  const time = String(Math.floor(Date.now() / 1000)), nonce = randomUUID();
  return {
    'content-type': 'application/json', 'wechatpay-timestamp': time, 'wechatpay-nonce': nonce,
    'wechatpay-serial': env.WECHAT_PUBLIC_KEY_ID, 'wechatpay-signature': signed([time, nonce, raw, ''].join('\n')),
  };
}
function wechatEvent(id, transactionId, total = 1000) {
  const nonce = randomBytes(6).toString('hex');
  const trade = { appid: env.WECHAT_APP_ID, mchid: env.WECHAT_MCH_ID, trade_state: 'SUCCESS',
    trade_type: 'NATIVE', out_trade_no: id, transaction_id: transactionId, amount: { total, currency: 'CNY' } };
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(env.WECHAT_API_V3_KEY), nonce);
  cipher.setAAD(Buffer.from('transaction'));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(trade)), cipher.final(), cipher.getAuthTag()]).toString('base64');
  const payload = JSON.stringify({ event_type: 'TRANSACTION.SUCCESS', resource_type: 'encrypt-resource',
    resource: { original_type: 'transaction', algorithm: 'AEAD_AES_256_GCM', associated_data: 'transaction', nonce, ciphertext } }, null, 2);
  return { method: 'POST', url: '/api/v1/payments/wechat/notify', headers: wechatHeaders(payload), payload };
}
function alipayEvent(id, transactionId, total = '10.00') {
  const fields = { app_id: env.ALIPAY_APP_ID, seller_id: env.ALIPAY_SELLER_ID, out_trade_no: id,
    total_amount: total, trade_no: transactionId, trade_status: 'TRADE_SUCCESS', notify_type: 'trade_status_sync' };
  const signature = signed(Object.keys(fields).sort().map(k => k + '=' + fields[k]).join('&'));
  return { method: 'POST', url: '/api/v1/payments/alipay/notify', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams({ ...fields, sign_type: 'RSA2', sign: signature }).toString() };
}

// Only the HTTPS transport is simulated. Both real provider adapters still
// validate signatures and the API uses the normal JWT and database transactions.
async function fixture(t, enabled = true, mode = 'precreate') {
  const pool = openDatabase(database);
  await migrate(pool, { vector: false });
  const trades = new Map();
  const merchantCalls = [];
  async function paymentFetch(url, { body }) {
    const endpoint = new URL(url);
    if (endpoint.host === 'api.mch.weixin.qq.com') {
      const { out_trade_no } = JSON.parse(body);
      merchantCalls.push(out_trade_no);
      const raw = JSON.stringify({ code_url: 'weixin://wxpay/test/' + out_trade_no });
      return new Response(raw, { headers: wechatHeaders(raw) });
    }
    const method = endpoint.searchParams.get('method').split('.').pop();
    const { out_trade_no: id, total_amount } = JSON.parse(body.get('biz_content'));
    let data = { code: '10000', out_trade_no: id };
    if (method === 'precreate') {
      merchantCalls.push(id);
      trades.set(id, { total_amount, trade_no: '20261216' + randomBytes(10).readBigUInt64BE(), trade_status: 'WAIT_BUYER_PAY' });
      data.qr_code = 'https://qr.alipay.com/' + id;
    } else {
      const trade = trades.get(id);
      if (method === 'close' && trade.race) {
        trade.trade_status = 'TRADE_SUCCESS';
        throw new Error('close lost to payment');
      }
      if (method === 'close') trade.trade_status = 'TRADE_CLOSED';
      data = trade.missing ? { code: '40004', sub_code: 'ACQ.TRADE_NOT_EXIST' } : { ...data, ...trade };
    }
    const raw = JSON.stringify(data);
    return new Response('{"alipay_trade_' + method + '_response":' + raw + ',"sign":"' + signed(raw) + '"}');
  }
  const { app, recharges } = createApi({ pool, queue: null, storage: null, paymentFetch,
    env: enabled ? { ...env, ALIPAY_MODE: mode } : { APP_ORIGIN: env.APP_ORIGIN } });
  const users = [];
  t.after(async () => {
    await app.close();
    await pool.query('DELETE FROM users WHERE username = ANY($1::text[])', [users]);
    await pool.end();
  });
  async function login() {
    const username = 'charge_' + randomBytes(8).toString('hex');
    users.push(username);
    const signup = await app.inject({ method: 'POST', url: '/api/v1/auth/register',
      headers: { origin: env.APP_ORIGIN }, payload: { username, password: randomUUID() } });
    assert.equal(signup.statusCode, 201);
    const headers = { authorization: 'Bearer ' + signup.json().accessToken };
    const call = (url, payload) => app.inject({ method: payload ? 'POST' : 'GET', url, payload, headers });
    const workspace = (await call('/api/v1/session')).json().user.workspace;
    const wallet = async () => (await call('/api/v1/points')).json();
    return { call, workspace, wallet };
  }
  const due = id => pool.query('UPDATE recharge_routes SET next_check_at=now() WHERE id=$1', [id]);
  return { pool, app, login, merchantCalls, trades, due, recharges, ...await login() };
}
const intent = (channel = 'alipay', amountFen = 1000) => ({ operationId: randomUUID(), channel, amountFen });

test('recharge endpoints require authentication, disabled channels cannot issue orders or accept notifications', integration, async t => {
  const { app, call, merchantCalls } = await fixture(t, false);
  assert.equal((await app.inject({ url: base })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: base, headers: { origin: env.APP_ORIGIN }, payload: intent() })).statusCode, 401);
  assert.deepEqual((await call(base)).json(), { channels: [], order: null });
  assert.equal((await call(base, intent())).statusCode, 400);
  assert.equal((await app.inject(wechatEvent('1'.repeat(32), '1234'))).statusCode, 503);
  assert.equal(merchantCalls.length, 0);
});

test('concurrent creates and signed WeChat callbacks are idempotent, even across tabs, retries and token charges', integration, async t => {
  const { pool, app, call, login, workspace, wallet, merchantCalls } = await fixture(t);
  for (const amount of [0, -1, 101, 1.5, 100100, '100']) assert.equal((await call(base, intent('wechat', amount))).statusCode, 400);
  const request = intent('wechat');
  const secondTab = intent('wechat');
  const responses = await Promise.all(Array.from({ length: 10 }, (_, i) => call(base, i % 2 ? request : secondTab)));
  const order = (await call(base)).json().order;
  assert.equal(order.state, 'pending');
  assert.match(order.qrCode, /^data:image\/png;base64,/);
  assert.deepEqual(merchantCalls, [order.id]);
  for (const resp of responses) {
    assert.equal(resp.statusCode, 200, resp.body);
    assert.equal(resp.json().order.id, order.id);
  }
  assert.equal((await call(base, { ...request, amountFen: 100 })).statusCode, 409);
  assert.equal((await call(base, intent())).statusCode, 409);
  const other = await login();
  assert.equal((await other.call(base + '/' + order.id)).statusCode, 404);
  assert.equal((await other.call(base + '/' + order.id + '/cancel', {})).statusCode, 404);
  const tx = randomBytes(16).toString('hex');
  const notify = wechatEvent(order.id, tx);
  assert.equal((await app.inject({ ...notify, payload: notify.payload + ' ' })).statusCode, 400);
  assert.equal((await app.inject(wechatEvent(order.id, tx, 1))).statusCode, 409);
  assert.equal((await app.inject(alipayEvent(order.id, '2026001'))).statusCode, 409);
  assert.equal((await wallet()).balance, '100');
  const model = meterModel(pool, workspace, 'generate');
  const hold = await model.begin({ provider: 'DeepSeek', model: 'deepseek-flash', inputBytes: 500, maxOutput: 20,
    startedAt: new Date('2026-12-16T02:00:00Z') });
  const results = await Promise.all([...Array.from({ length: 10 }, () => app.inject(notify)),
    model.finish(hold, { usage: { prompt_tokens: 100, prompt_cache_hit_tokens: 0, completion_tokens: 10 }, requested: true })]);
  for (const result of results.slice(0, 10)) assert.equal(result.statusCode, 204, result.body);
  const current = await wallet();
  assert.equal(current.balance, '199.9972');
  assert.equal(current.held, '0');
  const entries = current.entries.filter(row => row.kind === 'recharge');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].points, '100');
  assert.equal(entries[0].orderId, order.id);
  assert.equal(entries[0].channel, 'wechat');
  assert.equal(entries[0].amountFen, 1000);
  assert.equal((await other.wallet()).balance, '100');
  assert.equal((await app.inject(wechatEvent(order.id, '987654'))).statusCode, 409);
  for (const op of [request, secondTab]) {
    const replay = (await call(base, op)).json().order;
    assert.equal(replay.state, 'paid');
    assert.equal(replay.qrCode, null);
  }
  assert.equal(merchantCalls.length, 1);
  const newOrder = (await other.call(base, intent('wechat'))).json().order;
  assert.equal((await app.inject(wechatEvent(newOrder.id, tx))).statusCode, 409);
  assert.equal((await other.wallet()).balance, '100');
});

test('Alipay notifications, payment during cancellation, lost callbacks and concurrent reconciliation credit exactly once', integration, async t => {
  const { app, call, wallet, trades, recharges, due } = await fixture(t);
  const create = async () => (await call(base, intent('alipay', 100))).json().order.id;
  const first = await create();
  const signedEvent = alipayEvent(first, trades.get(first).trade_no, '1.00');
  assert.equal((await app.inject({ ...signedEvent, payload: signedEvent.payload.replace('1.00', '5.00') })).statusCode, 400);
  assert.equal((await app.inject(signedEvent)).body, 'success');
  assert.equal((await app.inject(signedEvent)).body, 'success');
  const second = await create();
  trades.get(second).race = true;
  assert.equal((await call(base + '/' + second + '/cancel', {})).json().order.state, 'paid');
  const third = await create();
  trades.get(third).trade_status = 'TRADE_SUCCESS';
  await due(third);
  await Promise.all([recharges.reconcileDue(), recharges.reconcileDue(), call(base + '/' + third)]);
  assert.equal((await call(base + '/' + third)).json().order.state, 'paid');
  assert.equal((await app.inject(alipayEvent(third, trades.get(third).trade_no, '1.00'))).body, 'success');
  const settled = await wallet();
  assert.equal(settled.balance, '130');
  assert.equal(settled.entries.filter(row => row.kind === 'recharge').length, 3);
});

test('an unscanned Alipay QR blocks a second payment until confirmed closed or past its deadline', integration, async t => {
  const { app, call, wallet, trades, pool, workspace, due } = await fixture(t);
  const op = intent();
  const { id } = (await call(base, op)).json().order;
  trades.get(id).missing = true;
  const closing = (await call(base + '/' + id + '/cancel', {})).json().order;
  assert.equal(closing.state, 'closing');
  assert.equal(closing.qrCode, null);
  assert.equal((await call(base, intent('wechat'))).statusCode, 409);
  await transaction(pool, workspace, client => client.query("UPDATE recharge_orders SET expires_at=now()-interval '90 seconds' WHERE id=$1", [id]));
  await due(id);
  assert.equal((await call(base + '/' + id)).json().order.state, 'closed');
  assert.equal((await call(base, op)).json().order.state, 'closed');
  const next = (await call(base, intent())).json().order;
  assert.notEqual(next.id, id);
  assert.equal((await call(base + '/' + next.id + '/cancel', {})).json().order.state, 'closed');
  const delayed = alipayEvent(next.id, trades.get(next.id).trade_no);
  assert.equal((await app.inject(delayed)).statusCode, 409);
  assert.equal((await wallet()).balance, '100');
  trades.get(next.id).trade_status = 'TRADE_SUCCESS';
  assert.equal((await app.inject(delayed)).body, 'success');
  assert.equal((await app.inject(delayed)).body, 'success');
  assert.equal((await wallet()).balance, '200');
});

test('Alipay PC cashier retries reuse one signed payment form, then remove it after payment', integration, async t => {
  const { call, wallet, app } = await fixture(t, true, 'page');
  const op = intent('alipay', 3000);
  const order = (await call(base, { ...op, points: 999999, state: 'paid' })).json().order;
  assert.equal(order.points, '300');
  assert.equal(order.state, 'pending');
  assert.equal(order.qrCode, null);
  assert.equal(order.cashier.method, 'alipay.trade.page.pay');
  assert.equal(JSON.parse(order.cashier.biz_content).out_trade_no, order.id);
  assert.deepEqual((await call(base, op)).json().order.cashier, order.cashier);
  assert.equal((await wallet()).balance, '100');
  assert.equal((await app.inject(alipayEvent(order.id, '2026121600000001', '30.00'))).body, 'success');
  const replay = (await call(base, op)).json().order;
  assert.equal(replay.state, 'paid');
  assert.equal(replay.cashier, null);
  assert.equal((await wallet()).balance, '400');
});
