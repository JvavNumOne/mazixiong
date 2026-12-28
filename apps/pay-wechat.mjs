import { createDecipheriv, createPrivateKey, createPublicKey, randomBytes, sign, verify } from 'node:crypto';

const algorithm = 'WECHATPAY2-SHA256-RSA2048';
const now = () => Math.floor(Date.now() / 1000);
const orderId = id => typeof id === 'string' && /^[a-zA-Z0-9]{6,32}$/.test(id);
const pem = value => value.replaceAll('\\n', '\n').trim();

function configuration(env) {
  const { WECHAT_APP_ID: appid, WECHAT_MCH_ID: mchid, WECHAT_SERIAL_NO: serial, WECHAT_PRIVATE_KEY: privatePem,
    WECHAT_PUBLIC_KEY: publicPem, WECHAT_PUBLIC_KEY_ID: keyId, WECHAT_API_V3_KEY: secret } = env;
  const fields = [appid, mchid, serial, privatePem, publicPem, keyId, secret];
  if (!fields.some(Boolean)) return null;
  const origin = URL.parse(env.PAYMENT_ORIGIN || env.APP_ORIGIN);
  if (!fields.every(value => typeof value === 'string' && value) ||
      !/^[a-zA-Z0-9]{1,32}$/.test(appid) || !/^\d{1,32}$/.test(mchid) || !/^[a-fA-F0-9]{1,64}$/.test(serial) ||
      !/^PUB_KEY_ID_\d+$/.test(keyId) || Buffer.byteLength(secret) !== 32 || origin?.protocol !== 'https:' ||
      origin.username || origin.password || origin.pathname !== '/' || origin.hash || origin.search) {
    throw new Error('请检查微信支付的商户配置和 HTTPS 回调域名。');
  }
  const privateKey = createPrivateKey(pem(privatePem));
  const publicKey = createPublicKey(pem(publicPem));
  if (!pem(publicPem).startsWith('-----BEGIN PUBLIC KEY-----') || publicKey.equals(createPublicKey(privateKey)) ||
      [privateKey, publicKey].some(key => key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength !== 2048)) {
    throw new Error('微信支付需要商户 API 证书私钥和微信支付公钥。');
  }
  return { appid, mchid, serial, privateKey, publicKey, keyId, secret: Buffer.from(secret),
    notifyUrl: origin.origin + '/api/v1/payments/wechat/notify' };
}

// API v3 Native, direct merchants using WeChat Pay public-key mode.
export function wechatGateway(env, fetchImpl = fetch) {
  const config = configuration(env);
  if (!config) return null;
  const { appid, mchid, serial, privateKey, publicKey, keyId, secret, notifyUrl } = config;

  function verifyMessage(raw, headers) {
    const { 'wechatpay-serial': key, 'wechatpay-signature-type': type, 'wechatpay-signature': signature,
      'wechatpay-timestamp': timestamp, 'wechatpay-nonce': nonce } = headers;
    if (key !== keyId || (type !== undefined && type !== algorithm) || !/^\d{10}$/.test(timestamp) ||
        Math.abs(now() - Number(timestamp)) > 300 || typeof nonce !== 'string' || !nonce || /[\r\n]/.test(nonce) ||
        typeof raw !== 'string' || typeof signature !== 'string' || signature.length !== 344 ||
        Buffer.from(signature, 'base64').toString('base64') !== signature ||
        !verify('RSA-SHA256', Buffer.from(`${timestamp}\n${nonce}\n${raw}\n`), publicKey, Buffer.from(signature, 'base64'))) {
      throw new Error('微信支付签名验证失败。');
    }
  }

  async function request(method, path, data) {
    const timestamp = now();
    const nonce = randomBytes(16).toString('hex');
    const body = JSON.stringify(data);
    const message = `${method}\n${path}\n${timestamp}\n${nonce}\n${body ?? ''}\n`;
    const signature = sign('RSA-SHA256', Buffer.from(message), privateKey).toString('base64');
    const response = await fetchImpl('https://api.mch.weixin.qq.com' + path, {
      method, body, signal: AbortSignal.timeout(6000), redirect: 'error',
      headers: {
        Accept: 'application/json', 'Content-Type': 'application/json', 'Wechatpay-Serial': keyId, 'User-Agent': 'Leafdraft/1.0',
        Authorization: `${algorithm} mchid="${mchid}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${serial}",signature="${signature}"`,
      },
    });
    const raw = await response.text();
    verifyMessage(raw, Object.fromEntries(response.headers));
    const result = raw ? JSON.parse(raw) : null;
    if (method === 'GET' && response.status === 404 && result?.code === 'ORDER_NOT_EXIST') return null;
    const success = path.endsWith('/close') ? response.status === 204 && !raw : response.status === 200 && result;
    if (!success) throw new Error('微信支付请求未成功。');
    return result;
  }

  function readTrade(trade, order) {
    if (trade?.appid !== appid || trade.mchid !== mchid || !orderId(trade.out_trade_no) ||
        (order && order.id !== trade.out_trade_no) || (trade.trade_type !== undefined && trade.trade_type !== 'NATIVE')) {
      throw new Error('微信支付订单信息不匹配。');
    }
    // WeChat may omit trade_type and amount on unpaid queries. Successful payments must include both.
    if (order && trade.trade_state === 'NOTPAY') return { state: 'waiting' };
    if (order && trade.trade_state === 'CLOSED') return { state: 'closed' };
    const amount = trade.amount;
    if (trade.trade_state !== 'SUCCESS' || trade.trade_type !== 'NATIVE' || amount?.currency !== 'CNY' ||
        (amount.payer_currency !== undefined && amount.payer_currency !== 'CNY') ||
        !Number.isSafeInteger(amount.total) || amount.total <= 0 || (order && order.amountFen !== amount.total) ||
        typeof trade.transaction_id !== 'string' || !/^[a-zA-Z0-9]{1,32}$/.test(trade.transaction_id)) {
      throw new Error('微信支付结果无法确认。');
    }
    return { state: 'paid', id: trade.out_trade_no, amountFen: amount.total, transactionId: trade.transaction_id };
  }

  return {
    merchant: appid + '/' + mchid,
    async create(order) {
      // A shorter expiry would be silently extended by WeChat, allowing the QR to outlive the order.
      if (!orderId(order.id) || !Number.isSafeInteger(order.amountFen) || order.amountFen <= 0 ||
          order.expiresAt.getTime() - Date.now() < 60_000) throw new Error('充值订单参数或付款期限无效。');
      const expires = new Date(order.expiresAt.getTime() + 8 * 3600_000).toISOString().slice(0, 19) + '+08:00';
      const result = await request('POST', '/v3/pay/transactions/native', {
        appid, mchid, out_trade_no: order.id, time_expire: expires, notify_url: notifyUrl,
        description: '码字熊积分充值', amount: { total: order.amountFen, currency: 'CNY' },
      });
      if (typeof result.code_url !== 'string' || !/^weixin:\/\/wxpay\/\S{1,512}$/.test(result.code_url)) {
        throw new Error('微信支付二维码无效。');
      }
      return result.code_url;
    },
    async query(order) {
      if (!orderId(order.id)) throw new Error('充值订单号无效。');
      const trade = await request('GET', `/v3/pay/transactions/out-trade-no/${order.id}?mchid=${mchid}`);
      return trade === null ? { state: 'missing' } : readTrade(trade, order);
    },
    async close(order) {
      if (!orderId(order.id)) throw new Error('充值订单号无效。');
      await request('POST', `/v3/pay/transactions/out-trade-no/${order.id}/close`, { mchid });
    },
    notify(rawBody, headers) {
      verifyMessage(rawBody, headers);
      const event = JSON.parse(rawBody);
      const resource = event.resource;
      if (event.event_type !== 'TRANSACTION.SUCCESS' || event.resource_type !== 'encrypt-resource' ||
          resource?.original_type !== 'transaction' || resource.algorithm !== 'AEAD_AES_256_GCM' ||
          typeof resource.nonce !== 'string' || !resource.nonce || typeof resource.ciphertext !== 'string') {
        throw new Error('微信支付通知无效。');
      }
      const encrypted = Buffer.from(resource.ciphertext, 'base64');
      const decipher = createDecipheriv('aes-256-gcm', secret, resource.nonce, { authTagLength: 16 });
      decipher.setAAD(Buffer.from(resource.associated_data ?? ''));
      decipher.setAuthTag(encrypted.subarray(-16));
      const plaintext = Buffer.concat([decipher.update(encrypted.subarray(0, -16)), decipher.final()]);
      return readTrade(JSON.parse(plaintext.toString('utf8')));
    },
  };
}
