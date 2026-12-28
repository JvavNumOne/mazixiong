import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, verify } from 'node:crypto';
import { alipayGateway } from '../apps/pay-alipay.mjs';

const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 });
const platform = generateKeyPairSync('rsa', { modulusLength: 2048 });
const env = {
  ALIPAY_MODE: 'precreate',
  APP_ORIGIN: 'https://leafdraft.example',
  ALIPAY_APP_ID: '2026000000000001', ALIPAY_SELLER_ID: '2088000000000002',
  ALIPAY_PRIVATE_KEY: merchant.privateKey.export({ type: 'pkcs8', format: 'pem' }).replaceAll('\n', '\\n'),
  ALIPAY_PUBLIC_KEY: platform.publicKey.export({ type: 'spki', format: 'pem' }),
};
const order = { id: 'L01ab56cdef', amountFen: 2901, expiresAt: new Date(Date.now() + 15 * 60_000) };
const signed = input => sign('sha256', Buffer.from(input), platform.privateKey).toString('base64');
const canonical = fields => Object.entries(fields).sort(([a], [b]) => a < b ? -1 : 1).map(pair => pair.join('=')).join('&');
const trade = { out_trade_no: order.id, trade_status: 'TRADE_SUCCESS', total_amount: '29.01', trade_no: '202612161000000000000000001' };
const paid = { state: 'paid', id: order.id, amountFen: order.amountFen, transactionId: trade.trade_no };
const headers = { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' };

function notification(extra = {}) {
  const data = {
    ...trade, app_id: env.ALIPAY_APP_ID, seller_id: env.ALIPAY_SELLER_ID, subject: '码字熊积分充值',
    notify_type: 'trade_status_sync', notify_time: '2026-12-16 12:30:21', ...extra,
  };
  return new URLSearchParams({ ...data, sign_type: 'RSA2', sign: signed(canonical(data)) }).toString();
}

function reply(action, data) {
  const raw = JSON.stringify({ code: '10000', out_trade_no: order.id, ...data }, null, 2);
  return `{"alipay_trade_${action}_response": ${raw}, "sign":"${signed(raw)}"}`;
}

const mock = response => alipayGateway(env, async () => new Response(response));

test('Alipay stays disabled without keys and rejects partial or unsafe merchant configuration', () => {
  assert.equal(alipayGateway({}), null);
  assert.throws(() => alipayGateway({ ALIPAY_APP_ID: env.ALIPAY_APP_ID }));
  assert.throws(() => alipayGateway({ ...env, PAYMENT_ORIGIN: 'http://merchant.example' }));
  assert.throws(() => alipayGateway({ ...env, ALIPAY_PUBLIC_KEY: merchant.publicKey.export({ type: 'spki', format: 'pem' }) }));
});

test('Alipay website checkout uses a signed POST form for the same order and absolute deadline', async () => {
  const gateway = alipayGateway({ ...env, ALIPAY_MODE: undefined }, () => assert.fail('Unexpected server request'));
  const { cashier: { sign, ...fields } } = await gateway.create(order);
  assert(verify('sha256', Buffer.from(canonical(fields)), merchant.publicKey, Buffer.from(sign, 'base64')));
  assert.equal(fields.method, 'alipay.trade.page.pay');
  assert.equal(fields.notify_url, env.APP_ORIGIN + '/api/v1/payments/alipay/notify');
  const payment = JSON.parse(fields.biz_content);
  assert.equal(payment.product_code, 'FAST_INSTANT_TRADE_PAY');
  assert.equal(payment.seller_id, env.ALIPAY_SELLER_ID);
  assert.equal(payment.out_trade_no, order.id);
  assert.equal(payment.total_amount, '29.01');
  assert.equal(Date.parse(payment.time_expire.replace(' ', 'T') + '+08:00'), Math.floor(order.expiresAt / 1000) * 1000);
});

test('Alipay precreate signs the order with RSA2, seller, exact amount, both deadlines and HTTPS callback', async () => {
  const qr_code = 'https://qr.alipay.com/abcd';
  const gateway = alipayGateway({ ...env, PAYMENT_ORIGIN: 'https://pay.example/' }, async (url, options) => {
    const target = new URL(url);
    assert.equal(target.origin + target.pathname, 'https://openapi.alipay.com/gateway.do');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    const { sign, ...params } = Object.fromEntries([...target.searchParams, ...options.body]);
    assert(verify('sha256', Buffer.from(canonical(params)), merchant.publicKey, Buffer.from(sign, 'base64')));
    assert.equal(params.method, 'alipay.trade.precreate');
    assert.equal(params.sign_type, 'RSA2');
    assert.equal(params.app_id, env.ALIPAY_APP_ID);
    assert.equal(params.notify_url, 'https://pay.example/api/v1/payments/alipay/notify');
    const data = JSON.parse(params.biz_content);
    assert.equal(data.seller_id, env.ALIPAY_SELLER_ID);
    assert.equal(data.total_amount, '29.01');
    assert.equal(data.out_trade_no, order.id);
    assert.equal(data.qr_code_timeout_express, '15m');
    assert.equal(Date.parse(data.time_expire.replace(' ', 'T') + '+08:00'), Math.floor(order.expiresAt.getTime() / 1000) * 1000);
    return new Response(reply('precreate', { qr_code }));
  });
  assert.equal(await gateway.create(order), qr_code);
  await assert.rejects(gateway.create({ ...order, amountFen: 1.1 }));
  await assert.rejects(gateway.create({ ...order, expiresAt: new Date(0) }));
  await assert.rejects(mock(reply('precreate', { qr_code: 'https://evil.example/' })).create(order));
});

test('Alipay differentiates signed paid, waiting, missing and closed queries, and checks closing results', async () => {
  assert.deepEqual(await mock(reply('query', trade)).query(order), paid);
  assert.deepEqual(await mock(reply('query', { ...trade, total_amount: 29.01, trade_status: 'TRADE_FINISHED' })).query(order), paid);
  assert.deepEqual(await mock(reply('query', { ...trade, trade_status: 'WAIT_BUYER_PAY' })).query(order), { state: 'waiting' });
  assert.deepEqual(await mock(reply('query', { ...trade, trade_status: 'TRADE_CLOSED' })).query(order), { state: 'closed' });
  const missing = { code: '40004', sub_code: 'ACQ.TRADE_NOT_EXIST', out_trade_no: undefined };
  assert.deepEqual(await mock(reply('query', missing)).query(order), { state: 'missing' });
  await mock(reply('close', { trade_no: trade.trade_no })).close(order);
  await assert.rejects(mock(reply('close', missing)).close(order));
  await assert.rejects(mock(reply('close', { code: '40004', sub_code: 'ACQ.TRADE_HAS_SUCCESS' })).close(order));
  await assert.rejects(mock(reply('close', { trade_no: trade.trade_no, out_trade_no: 'another' })).close(order));
});

test('Alipay rejects unsigned, modified, cross-order and mismatched success responses', async () => {
  const real = reply('query', trade);
  for (const raw of [
    real.replace('29.01', '10.01'), real.replace(' "code"', '"code"'), JSON.stringify({ alipay_trade_query_response: trade }),
    reply('close', trade), reply('query', { ...trade, out_trade_no: 'another' }), reply('query', { ...trade, trade_no: undefined }),
    reply('query', { ...trade, total_amount: '29.010' }), reply('query', { ...trade, total_amount: '29.02' }),
    reply('query', { ...trade, seller_id: 'another' }), reply('query', { ...trade, trans_currency: 'USD' }),
    reply('query', { ...trade, trade_status: 'UNKNOWN' }), reply('query', { code: '20000' }),
  ]) await assert.rejects(mock(raw).query(order));
});

test('Alipay verifies signed URL-encoded callbacks, required merchant fields and payment state', () => {
  const gateway = alipayGateway(env);
  const raw = notification();
  assert.deepEqual(gateway.notify(raw, headers), paid);
  assert.deepEqual(gateway.notify(notification({ trade_status: 'TRADE_FINISHED' }), headers), paid);
  assert.deepEqual(gateway.notify(notification({ trade_status: 'TRADE_CLOSED' }), headers), { state: 'closed', id: order.id });
  assert.deepEqual(gateway.notify(notification({ trade_status: 'WAIT_BUYER_PAY' }), headers), { state: 'waiting', id: order.id });
  assert.throws(() => gateway.notify(raw, { 'content-type': 'application/json' }));
  for (const invalid of [
    raw.replace('29.01', '91.01'), raw.replace('RSA2', 'RSA'), raw + '&out_trade_no=another', raw.split('&sign=')[0],
    notification({ app_id: '999' }), notification({ seller_id: '999' }), notification({ notify_type: 'refund' }),
    notification({ total_amount: '-10' }), notification({ total_amount: '1e2' }), notification({ total_amount: '' }),
    notification({ trade_no: '' }), notification({ out_trade_no: '' }), notification({ trade_status: 'unknown' }),
  ]) assert.throws(() => gateway.notify(invalid, headers));
});
