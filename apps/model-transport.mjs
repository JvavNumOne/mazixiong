import dns from 'node:dns';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { Readable } from 'node:stream';
import { HttpError } from './database.mjs';

// IANA special-purpose registries, multicast, reserved space and Azure's virtual host IP.
const special = new BlockList();
for (const cidr of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '168.63.129.16/32',
  '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.31.196.0/24',
  '192.52.193.0/24', '192.88.99.0/24', '192.168.0.0/16', '192.175.48.0/24',
  '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
  '2001::/23', '2001:db8::/32', '2002::/16', '2620:4f:8000::/48', '3fff::/20',
]) {
  const [address, bits] = cidr.split('/');
  special.addSubnet(address, Number(bits), isIP(address) === 4 ? 'ipv4' : 'ipv6');
}
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

function publicAddress(address, family) {
  if (!family || family !== isIP(address) || address.includes('%')) return false;
  if (family === 4) return !special.check(address, 'ipv4');
  // Excludes scoped, mapped, NAT64 and local addresses before checking exceptions.
  return globalV6.check(address, 'ipv6') && !special.check(address, 'ipv6');
}

const invalidAddress = () => new HttpError(400, '请填写公网 HTTPS 模型地址，不含账号、密码、查询参数或片段。');
const connectionError = () => new HttpError(502, '无法连接模型服务，请检查服务地址和 HTTPS 证书。');

function parseEndpoint(value, allowSSE) {
  const raw = typeof value === 'string' ? value.trim() : '';
  const authority = /^https:\/\/([^/?#]+)/i.exec(raw)?.[1];
  if (!authority || /[@%]/.test(authority) || /[\\#\s\x00-\x1f\x7f]/.test(raw) ||
      (raw.includes('?') && !(allowSSE && raw.slice(raw.indexOf('?')) === '?alt=sse'))) throw invalidAddress();
  const url = URL.parse(raw);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port === '0') throw invalidAddress();
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const family = isIP(host);
  if (family) {
    // A literal skips the socket's lookup callback, including WHATWG-canonicalized IPv4.
    if (!publicAddress(host, family)) throw invalidAddress();
  } else if (host.length > 253 || !host.includes('.') || /\.(localhost|local|internal|lan|home|localdomain|arpa)$/.test(host) ||
      !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw invalidAddress();
  }
  return url;
}

export function normalizeModelBaseUrl(value) {
  return parseEndpoint(value, false).href.replace(/\/+$/, '');
}

// This is the socket's actual lookup. TLS still checks the original hostname.
// Never perform a separate check followed by another, unvalidated DNS resolution.
function publicLookup(hostname, options, callback, vod = false) {
  dns.lookup(hostname + '.', { all: true }, (error, records) => {
    if (error || !records?.length) return callback(connectionError());
    if (!records.every(({ address, family }) => publicAddress(address, family))) {
      // A local TUN proxy can answer an entire lookup with synthetic IPv4
      // addresses. This exception is never used for a configurable endpoint,
      // an IP literal, a mixed response or a nonstandard port.
      if (vod !== true) return callback(invalidAddress());
      if (!records.every(({ address, family }) =>
        family === 4 && isIP(address) === 4 && /^198\.(18|19)\./.test(address))) {
        return callback(new HttpError(502, '腾讯云域名解析到了不安全的地址，请检查本机代理和 DNS 设置。'));
      }
    }
    if (options.all) return callback(null, records);
    callback(null, records[0].address, records[0].family);
  });
}

function responseStream(message, byteLimit) {
  const reader = Readable.toWeb(message, { strategy: { highWaterMark: 1 } }).getReader();
  let total = 0;
  return new ReadableStream({
    async pull(controller) {
      try {
        const { value, done } = await reader.read();
        if (done) return controller.close();
        total += value.byteLength;
        if (total > byteLimit) {
          controller.error(new HttpError(502, '模型响应过大，请缩短本次生成内容。'));
          await reader.cancel();
          return;
        }
        controller.enqueue(value);
      } catch {
        controller.error(new HttpError(502, '模型连接中断，请稍后重试。'));
      }
    },
    cancel: () => reader.cancel(),
  });
}

export async function modelFetch(url, options = {}) {
  return send(parseEndpoint(url, true), options, 8 * 1024 * 1024);
}

// Vendor media URLs may carry short-lived signatures. Allow a query only for
// a plain download, with no authentication headers, redirects or request body.
export async function mediaFetch(url, options = {}) {
  if (options.download) return downloadMedia(url, options, false);
  return send(parseEndpoint(url, false), options, options.limit);
}

// Only the server's VOD adapter uses this entry point. Keep the DNS decision
// on the connection itself, with the original TLS hostname and no redirects.
const vodLookup = (hostname, options, callback) => publicLookup(hostname, options, callback, true);
export async function vodFetch(url, options = {}) {
  if (options.download) return downloadMedia(url, options, true);
  if (url !== 'https://vod.tencentcloudapi.com/' || options.method !== 'POST') throw invalidAddress();
  return send(parseEndpoint(url, false), options, options.limit, vodLookup);
}

// Voice design is an MPS API. Signed requests are never sent to a custom endpoint.
export async function mpsFetch(url, options = {}) {
  if (options.download) return downloadMedia(url, options, true);
  if (url !== 'https://mps.tencentcloudapi.com/' || options.method !== 'POST') throw invalidAddress();
  return send(parseEndpoint(url, false), options, options.limit, vodLookup);
}

function downloadMedia(url, options, vod) {
  if (typeof url !== 'string' || url.length > 16384 || /[\s#\\]/u.test(url)) throw invalidAddress();
  const query = url.indexOf('?');
  const endpoint = parseEndpoint(url.split('?')[0], false);
  if (query !== -1) endpoint.search = url.slice(query);
  const trusted = vod && !endpoint.port &&
    /^(?:[a-z0-9-]+\.)+(?:vod-qcloud\.com|vod\d*\.myqcloud\.com|cos(?:-accelerate|\.[a-z0-9-]+)?\.myqcloud\.com)$/.test(endpoint.hostname);
  return send(endpoint, { method: 'GET', signal: options.signal }, options.limit, trusted ? vodLookup : publicLookup);
}

async function send(endpoint, { method = 'POST', headers, body, signal }, byteLimit = 8 * 1024 * 1024, lookup = publicLookup) {
  const deadline = AbortSignal.timeout(420_000);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  stop.throwIfAborted();
  let reply;
  try {
    const safeHeaders = new Headers(headers);
    safeHeaders.delete('host');
    safeHeaders.set('accept-encoding', 'identity');
    reply = await new Promise((resolve, reject) => {
      const request = https.request(endpoint, {
        method, headers: Object.fromEntries(safeHeaders), signal: stop,
        agent: false, lookup, rejectUnauthorized: true,
      }, resolve);
      request.on('error', reject);
      request.once('upgrade', (_, socket) => {
        socket.destroy();
        reject(connectionError());
      });
      request.end(body);
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (deadline.aborted) throw new HttpError(502, '模型请求超时，请稍后重试。');
    throw error instanceof HttpError ? error : connectionError();
  }
  const status = reply.statusCode;
  // Do not forward credentials on redirects or relay a vendor's error body.
  if (status < 200 || status > 299 || status === 204 || status === 205) {
    reply.destroy();
    if (status >= 300 && status < 400) throw new HttpError(502, '模型地址发生跳转，请填写最终接口地址。');
    if (status < 200 || status > 599) throw connectionError();
    return new Response(null, { status });
  }
  return new Response(responseStream(reply, byteLimit), {
    status, headers: { 'content-type': reply.headers['content-type'] || 'application/octet-stream' },
  });
}
