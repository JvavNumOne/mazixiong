import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';

const gateway = 'https://openapi.alipay.com/gateway.do';
const canonical = fields => Object.keys(fields).sort().map(key => `${key}=${fields[key]}`).join('&');
const beijingTime = date => new Date(date.getTime() + 8 * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9]{1,32}$/.test(id);
const validTrade = id => typeof id === 'string' && /^\d{1,64}$/.test(id);
const pem = value => value.replaceAll('\\n', '\n').trim();

function amountInFen(value) {
  const parts = typeof value === 'string' && /^(0|[1-9]\d{0,8})(?:\.(\d{1,2}))?$/.exec(value);
  if (!parts) throw new Error('支付宝订单金额格式无效。');
  const fen = Number(parts[1]) * 100 + Number((parts[2] || '').padEnd(2, '0'));
  if (fen < 1 || fen > 10_000_000_000) throw new Error('支付宝订单金额超出范围。');
  return fen;
}

function checkSignature(input, signature, publicKey) {
  if (!signature || Buffer.from(signature, 'base64').toString('base64') !== signature ||
      !verify('RSA-SHA256', Buffer.from(input), publicKey, Buffer.from(signature, 'base64'))) {
    throw new Error('支付宝验签失败。');
  }
}

function readResponse(raw, method, publicKey) {
  // The v2 signature covers the exact JSON object bytes, including whitespace and number formatting.
  const key = method.replaceAll('.', '_') + '_response';
  const envelope = /^\s*\{\s*"(\w+)"\s*:\s*(\{[\s\S]*\})\s*,\s*"sign"\s*:\s*"([a-zA-Z0-9+/=]+)"\s*\}\s*$/.exec(raw);
  if (!envelope || envelope[1] !== key) throw new Error('支付宝响应格式无效。');
  checkSignature(envelope[2], envelope[3], publicKey);
  // Some responses use a JSON number for total_amount. Parse its decimal spelling directly.
  return JSON.parse(envelope[2], (key, value, context) =>
    key === 'total_amount' && typeof value === 'number' ? context.source : value);
}

function trade(data, order) {
  const id = data.out_trade_no;
  const amountFen = amountInFen(data.total_amount);
  if (!validId(id) || !validTrade(data.trade_no) || (order && (order.id !== id || order.amountFen !== amountFen)) ||
      [data.trans_currency, data.currency].some(currency => currency !== undefined && currency !== 'CNY')) {
    throw new Error('支付宝交易信息不符。');
  }
  switch (data.trade_status) {
    case 'TRADE_FINISHED':
    case 'TRADE_SUCCESS':
      return { state: 'paid', id, amountFen, transactionId: data.trade_no };
    case 'TRADE_CLOSED': return { state: 'closed', id };
    case 'WAIT_BUYER_PAY': return { state: 'waiting', id };
    default: throw new Error('支付宝交易状态未知。');
  }
}

export function alipayGateway(env, fetchImpl = fetch) {
  const { ALIPAY_APP_ID: appId, ALIPAY_SELLER_ID: sellerId, ALIPAY_PRIVATE_KEY: secret, ALIPAY_PUBLIC_KEY: platform } = env;
  const config = [appId, sellerId, secret, platform];
  if (!config.some(Boolean)) return null;
  const mode = env.ALIPAY_MODE || 'page';
  if (!['page','precreate'].includes(mode)) throw new Error('支付宝支付模式无效。');
  if (!config.every(field => typeof field === 'string' && field) || !/^\d{1,32}$/.test(appId) || !/^\d{16}$/.test(sellerId)) {
    throw new Error('支付宝商户配置不完整或有误。');
  }
  const base = URL.parse(env.PAYMENT_ORIGIN || env.APP_ORIGIN);
  if (base?.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
    throw new Error('支付宝回调地址需要 HTTPS 域名。');
  }
  const notifyUrl = base.origin + '/api/v1/payments/alipay/notify';
  const privateKey = createPrivateKey(pem(secret));
  const publicKey = createPublicKey(pem(platform));
  if (!pem(platform).startsWith('-----BEGIN PUBLIC KEY-----') ||
      [privateKey, publicKey].some(key => key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength < 2048) ||
      createPublicKey(privateKey).equals(publicKey)) throw new Error('请配置 RSA2 应用私钥和支付宝公钥。');

  function buildRequest(action, order, fields = {}) {
    if (!validId(order.id)) throw new Error('支付宝订单号无效。');
    const method = 'alipay.trade.' + action;
    const params = {
      app_id: appId, method, format: 'JSON', charset: 'utf-8', sign_type: 'RSA2', version: '1.0',
      timestamp: beijingTime(new Date()), ...(['precreate','page.pay'].includes(action) ? { notify_url: notifyUrl } : {}),
    };
    const biz = { biz_content: JSON.stringify({ out_trade_no: order.id, ...fields }) };
    params.sign = sign('RSA-SHA256', Buffer.from(canonical({ ...params, ...biz })), privateKey).toString('base64');
    return { params, biz };
  }
  async function request(action, order, fields) {
    const { params, biz } = buildRequest(action, order, fields);
    const response = await fetchImpl(gateway + '?' + new URLSearchParams(params), {
      method: 'POST', body: new URLSearchParams(biz), redirect: 'error', signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error('支付宝请求失败。');
    const result = readResponse(await response.text(), params.method, publicKey);
    // Query responses do not normally echo app_id or seller_id. Check either if present.
    if ((result.app_id !== undefined && result.app_id !== appId) ||
        (result.seller_id !== undefined && result.seller_id !== sellerId) ||
        (result.out_trade_no !== undefined && result.out_trade_no !== order.id)) throw new Error('支付宝订单信息不符。');
    if (action === 'query' && result.code === '40004' && result.sub_code === 'ACQ.TRADE_NOT_EXIST') return null;
    if (result.code !== '10000' || result.out_trade_no !== order.id) throw new Error('支付宝未确认操作成功。');
    return result;
  }

  return {
    merchant: appId + '/' + sellerId,
    async create(order) {
      const { amountFen, expiresAt } = order;
      const minutes = Math.ceil((expiresAt.getTime() - Date.now()) / 60_000);
      if (!Number.isSafeInteger(amountFen) || amountFen < 1 || amountFen > 10_000_000_000 || !(minutes > 0 && minutes <= 120)) {
        throw new Error('支付宝充值金额或付款期限无效。');
      }
      const payment = {
        seller_id: sellerId, subject: '码字熊积分充值', time_expire: beijingTime(expiresAt),
        total_amount: `${Math.floor(amountFen / 100)}.${String(amountFen % 100).padStart(2, '0')}`,
      };
      // PC web checkout is a merchant-signed browser POST. The return page
      // cannot settle an order. Only the notify and query methods below can.
      if (mode === 'page') {
        const { params, biz } = buildRequest('page.pay', order, { ...payment, product_code: 'FAST_INSTANT_TRADE_PAY' });
        return { cashier: { ...params, ...biz } };
      }
      const result = await request('precreate', order, {
        ...payment, product_code: 'FACE_TO_FACE_PAYMENT', qr_code_timeout_express: minutes + 'm',
      });
      if (typeof result.qr_code !== 'string' || !/^https:\/\/qr\.alipay\.com\/\S+$/.test(result.qr_code) || result.qr_code.length > 1024) {
        throw new Error('支付宝未返回有效的付款码。');
      }
      return result.qr_code;
    },
    async query(order) {
      const data = await request('query', order);
      if (!data) return { state: 'missing' }; // A QR code may still be scannable before a trade exists.
      const result = trade(data, order);
      return result.state === 'paid' ? result : { state: result.state };
    },
    async close(order) {
      const result = await request('close', order);
      if (!validTrade(result.trade_no)) throw new Error('支付宝未确认关单。');
    },
    notify(raw, headers) {
      if (!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(headers?.['content-type']) || typeof raw !== 'string') {
        throw new Error('支付宝通知格式无效。');
      }
      const fields = Object.create(null);
      for (const [key, value] of new URLSearchParams(raw)) {
        if (!/^\w+$/.test(key) || Object.hasOwn(fields, key) || /&\w+=/.test(value)) throw new Error('支付宝通知字段有歧义。');
        fields[key] = value;
      }
      const { sign: signature, sign_type: algorithm, ...data } = fields;
      if (algorithm !== 'RSA2') throw new Error('支付宝通知签名算法无效。');
      checkSignature(canonical(data), signature, publicKey);
      if (data.notify_type !== 'trade_status_sync' || data.app_id !== appId || data.seller_id !== sellerId) {
        throw new Error('支付宝通知类型或商户信息不符。');
      }
      return trade(data);
    },
  };
}
