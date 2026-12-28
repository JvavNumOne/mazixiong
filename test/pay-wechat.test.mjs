import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';
import { wechatGateway } from '../apps/pay-wechat.mjs';

const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 });
const platform = generateKeyPairSync('rsa', { modulusLength: 2048 });
const env = {
  APP_ORIGIN: 'https://write.example.com',
  WECHAT_APP_ID: 'wx1234567890abcdef', WECHAT_MCH_ID: '1234567890', WECHAT_SERIAL_NO: 'AB12CD34',
  WECHAT_PUBLIC_KEY_ID: 'PUB_KEY_ID_0000000001', WECHAT_API_V3_KEY: randomBytes(16).toString('hex'),
  WECHAT_PRIVATE_KEY: merchant.privateKey.export({ format: 'pem', type: 'pkcs8' }).replaceAll('\n', '\\n'),
  WECHAT_PUBLIC_KEY: platform.publicKey.export({ format: 'pem', type: 'spki' }),
};
const order = { id: 'topup123456', amountFen: 1000, expiresAt: new Date(Date.now() + 15 * 60_000) };
const pending = { appid: env.WECHAT_APP_ID, mchid: env.WECHAT_MCH_ID, out_trade_no: order.id, trade_state: 'NOTPAY' };
const paid = {
  ...pending, transaction_id: '4200001234567890', trade_type: 'NATIVE', trade_state: 'SUCCESS',
  amount: { currency: 'CNY', total: order.amountFen, payer_total: 800, payer_currency: 'CNY' },
};
const expected = { state: 'paid', id: order.id, amountFen: 1000, transactionId: paid.transaction_id };

function headers(raw, offset = 0) {
  const timestamp = String(Math.floor(Date.now() / 1000) + offset);
  const nonce = randomBytes(16).toString('hex');
  const message = Buffer.from([timestamp, nonce, raw, ''].join('\n'));
  return {
    'wechatpay-serial': env.WECHAT_PUBLIC_KEY_ID, 'wechatpay-timestamp': timestamp, 'wechatpay-nonce': nonce,
    'wechatpay-signature': sign('RSA-SHA256', message, platform.privateKey).toString('base64'),
  };
}
function reply(value, status = 200) {
  const raw = status === 204 ? '' : JSON.stringify(value);
  return new Response(raw || null, { status, headers: headers(raw) });
}
function event(trade, associatedData = 'transaction') {
  const nonce = randomBytes(6).toString('hex');
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(env.WECHAT_API_V3_KEY), nonce);
  cipher.setAAD(Buffer.from(associatedData));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(trade)), cipher.final(), cipher.getAuthTag()]);
  return {
    id: 'notification1', event_type: 'TRANSACTION.SUCCESS', resource_type: 'encrypt-resource',
    resource: { original_type: 'transaction', nonce, algorithm: 'AEAD_AES_256_GCM',
      ciphertext: ciphertext.toString('base64'), associated_data: associatedData },
  };
}

test('WeChat Pay stays disabled until configured and requires a valid key pair, pinned key ID and HTTPS callback', () => {
  assert.equal(wechatGateway({}), null);
  assert.throws(() => wechatGateway({ WECHAT_APP_ID: env.WECHAT_APP_ID }));
  for (const patch of [
    { APP_ORIGIN: 'http://write.example.com' }, { WECHAT_API_V3_KEY: '123' }, { WECHAT_PUBLIC_KEY_ID: 'bogus' },
    { WECHAT_PUBLIC_KEY: merchant.publicKey.export({ format: 'pem', type: 'spki' }) },
  ]) assert.throws(() => wechatGateway({ ...env, ...patch }));
});

test('Native QR creation, query and close sign exact paths and bodies, including an empty query body', async () => {
  const qr = 'weixin://wxpay/bizpayurl/up?pr=example&groupid=00';
  const path = '/v3/pay/transactions/out-trade-no/' + order.id;
  const calls = [];
  const gateway = wechatGateway({ ...env, PAYMENT_ORIGIN: 'https://pay.example.com/' }, async (url, options) => {
    const { method, headers, body } = options;
    const target = new URL(url);
    const uri = target.pathname + target.search;
    assert.equal(target.origin, 'https://api.mch.weixin.qq.com');
    assert.equal(options.redirect, 'error');
    assert.equal(headers['Wechatpay-Serial'], env.WECHAT_PUBLIC_KEY_ID);
    assert.match(headers.Authorization, /^WECHATPAY2-SHA256-RSA2048 /);
    const auth = Object.fromEntries([...headers.Authorization.matchAll(/(\w+)="([^"]+)"/g)].map(m => [m[1], m[2]]));
    assert.equal(auth.serial_no, env.WECHAT_SERIAL_NO);
    assert.equal(auth.mchid, env.WECHAT_MCH_ID);
    const message = Buffer.from([method, uri, auth.timestamp, auth.nonce_str, body || '', ''].join('\n'));
    assert.ok(verify('RSA-SHA256', message, merchant.publicKey, Buffer.from(auth.signature, 'base64')));
    calls.push([method, uri, body && JSON.parse(body)]);
    return [reply({ code_url: qr }), reply(paid), reply(null, 204)][calls.length - 1];
  });
  assert.equal(await gateway.create(order), qr);
  assert.deepEqual(await gateway.query(order), expected);
  await gateway.close(order);
  assert.deepEqual(calls.map(([method, uri]) => [method, uri]), [
    ['POST', '/v3/pay/transactions/native'], ['GET', path + '?mchid=' + env.WECHAT_MCH_ID], ['POST', path + '/close'],
  ]);
  const data = calls[0][2];
  assert.equal(data.notify_url, 'https://pay.example.com/api/v1/payments/wechat/notify');
  assert.equal(data.out_trade_no, order.id);
  assert.equal(data.appid, env.WECHAT_APP_ID);
  assert.equal(data.mchid, env.WECHAT_MCH_ID);
  assert.equal(Date.parse(data.time_expire), Math.floor(order.expiresAt / 1000) * 1000);
  assert.deepEqual(data.amount, { total: 1000, currency: 'CNY' });
  assert.deepEqual(calls[2][2], { mchid: env.WECHAT_MCH_ID });
});

test('WeChat query and close fail closed on unsigned, mismatched or ambiguous results', async () => {
  const query = (value, status) => wechatGateway(env, async () => reply(value, status)).query(order);
  assert.deepEqual(await query(pending), { state: 'waiting' });
  assert.deepEqual(await query({ ...pending, trade_state: 'CLOSED' }), { state: 'closed' });
  assert.deepEqual(await query({ code: 'ORDER_NOT_EXIST' }, 404), { state: 'missing' });
  await assert.rejects(query({ ...paid, out_trade_no: 'another123' }));
  await assert.rejects(query({ ...paid, amount: { total: 999, currency: 'CNY' } }));
  await assert.rejects(query({ ...paid, trade_state: 'REFUND' }));
  await assert.rejects(wechatGateway(env, async () => new Response('{"code":"ORDER_NOT_EXIST"}', { status: 404 })).query(order));
  await assert.rejects(wechatGateway(env, async () => new Response(null, { status: 204 })).close(order));
  await assert.rejects(wechatGateway(env, async () => reply({ code: 'TRADE_ERROR' }, 403)).close(order));
  await assert.rejects(wechatGateway(env, async () => reply({ code_url: 'weixin://wxpay/example' }))
    .create({ ...order, expiresAt: new Date(Date.now() + 5000) }));
  await assert.rejects(wechatGateway(env, async () => reply({ code_url: 'https://example.org' })).create(order));
});

test('WeChat notifications require an authentic raw payload, fresh signature, AES-GCM tag and successful CNY Native trade', () => {
  const gateway = wechatGateway(env);
  const envelope = event(paid);
  const raw = JSON.stringify(envelope, null, 2);
  const signed = headers(raw);
  const notify = event => {
    const body = JSON.stringify(event);
    return gateway.notify(body, headers(body));
  };
  assert.deepEqual(gateway.notify(raw, signed), expected);
  assert.deepEqual(notify(event(paid, '')), expected);
  assert.throws(() => gateway.notify(raw + ' ', signed));
  for (const overrides of [
    headers(raw, -400), headers(raw, 400), { 'wechatpay-serial': 'PUB_KEY_ID_9' },
    { 'wechatpay-signature': 'WECHATPAY/SIGNTEST/' + signed['wechatpay-signature'] },
  ]) assert.throws(() => gateway.notify(raw, { ...signed, ...overrides }));
  assert.throws(() => notify({ ...envelope, event_type: 'REFUND.SUCCESS' }));
  assert.throws(() => notify({ ...envelope, resource: { ...envelope.resource, associated_data: 'wrong' } }));
  for (const patch of [
    { appid: 'wxabc' }, { mchid: '222' }, { trade_type: 'JSAPI' }, { trade_state: 'NOTPAY' },
    { transaction_id: '' }, { amount: { total: 1000, currency: 'USD' } }, { amount: { total: '1000', currency: 'CNY' } },
  ]) assert.throws(() => notify(event({ ...paid, ...patch })));
});
