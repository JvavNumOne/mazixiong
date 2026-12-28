import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { HttpError } from '../apps/database.mjs';
import { modelFetch, normalizeModelBaseUrl, mediaFetch, vodFetch } from '../apps/model-transport.mjs';

const endpoint = 'https://model.example.org/v1/chat/completions';
const publicRecords = [{ family: 4, address: '1.1.1.1' }, { family: 6, address: '2001:4860:4860::8888' }];
const badAddress = error => error instanceof HttpError && error.statusCode === 400;

// The test never opens a socket. Run the exact lookup passed to the HTTPS client.
function mockTransport(t, { status = 200, contentType = 'application/json', records = publicRecords } = {}) {
  const calls = [];
  const incoming = Object.assign(new PassThrough(), { statusCode: status, headers: { 'content-type': contentType } });
  const lookup = t.mock.method(dns, 'lookup', (_, __, done) => process.nextTick(done, null, records));
  t.mock.method(https, 'request', (url, options, respond) => {
    const request = new EventEmitter();
    request.end = body => {
      options.lookup(url.hostname, { all: true }, (error, addresses) => {
        if (error) return request.emit('error', error);
        calls.push({ url, options, body, addresses });
        respond(incoming);
      });
    };
    return request;
  });
  return { calls, incoming, lookup };
}

test('normalizes HTTPS origins, paths, ports and IP literals and rejects credentials and ambiguous URLs', () => {
  assert.equal(normalizeModelBaseUrl('  HTTPS://API.EXAMPLE.ORG:443/v1///  '), 'https://api.example.org/v1');
  assert.equal(normalizeModelBaseUrl('https://api.deepseek.com/'), 'https://api.deepseek.com');
  assert.equal(normalizeModelBaseUrl('https://1.1.1.1:8443/gateway'), 'https://1.1.1.1:8443/gateway');
  assert.equal(normalizeModelBaseUrl('https://[2001:4860:4860::8888]/'), 'https://[2001:4860:4860::8888]');
  for (const value of [
    null, '', {}, 'http://a.example.org', 'data:text/plain,x', '//api.example.org', 'https:///api.example.org',
    'https://user:secret@api.example.org/', 'https://@api.example.org/v1', 'https://bad\n.example.org',
    'https://api.example.org:0', 'https://api.example.org\\private', 'https://api.example.org?key=secret',
    'https://api.example.org?#', 'https://api.example.org?alt=sse', 'https://api.example.org/v1#secret',
  ]) assert.throws(() => normalizeModelBaseUrl(value), e => badAddress(e) && !e.message.includes('secret'));
});

test('private and special destinations never reach the HTTP client', async t => {
  const request = t.mock.method(https, 'request', () => { throw new Error('Unexpected request'); });
  for (const address of [
    'localhost', 'localhost.', 'svc.localhost', 'metadata.google.internal', 'router.lan', 'print.local', 'db',
    '0', '0.1.2.3', '127.1', '0x7f000001', '0177.0.0.1', '2130706433', '127.0.0.1.', '%31%32%37.1',
    '10.0.0.3', '100.100.100.200', '168.63.129.16', '169.254.169.254', '172.31.255.255', '192.168.1.1',
    '192.0.0.1', '192.0.2.1', '198.18.0.1', '203.0.113.1', '224.0.0.1', '255.255.255.255',
    '[::]', '[::1]', '[fe80::1]', '[fc00::1]', '[::ffff:127.0.0.1]', '[::ffff:8.8.8.8]',
    '[::7f00:1]', '[64:ff9b::7f00:1]', '[2001:db8::1]', '[2002:7f00:1::1]', '[ff02::1]', '[3fff::1]',
  ]) {
    const url = 'https://' + address + '/v1';
    assert.throws(() => normalizeModelBaseUrl(url), badAddress, address);
    await assert.rejects(modelFetch(url), badAddress);
  }
  assert.equal(request.mock.callCount(), 0);
});

test('mixed private and public results block the entire connection', async t => {
  const records = [...publicRecords, { address: '::ffff:10.0.0.1', family: 6 }];
  const { calls, lookup } = mockTransport(t, { records });
  await assert.rejects(modelFetch(endpoint), badAddress);
  assert.equal(calls.length, 0);
  assert.equal(lookup.mock.callCount(), 1);
});

test('pins validated answers while preserving TLS hostname, rechecks on every new request', async t => {
  const { calls, incoming, lookup } = mockTransport(t);
  incoming.end('{"ok":true}');
  const result = await modelFetch(endpoint, { headers: { host: 'ignored', Authorization: 'Bearer test' }, body: '{}' });
  assert.deepEqual(await result.json(), { ok: true });
  assert.equal(lookup.mock.callCount(), 1);
  assert.equal(lookup.mock.calls[0].arguments[1].all, true);
  assert.deepEqual(calls[0].addresses, publicRecords);
  assert.equal(calls[0].url.hostname, 'model.example.org');
  assert.equal(calls[0].options.headers.host, undefined);
  assert.equal(calls[0].options.headers.authorization, 'Bearer test');
  assert.equal(calls[0].options.rejectUnauthorized, true);
  assert.equal(calls[0].options.agent, false);
  lookup.mock.mockImplementation((_, __, done) => done(null, [{ address: '169.254.169.254', family: 4 }]));
  await assert.rejects(modelFetch(endpoint), badAddress);
  assert.equal(calls.length, 1);
});

test('Gemini streaming works before response end and downstream cancellation closes the upstream', async t => {
  const { incoming } = mockTransport(t, { contentType: 'text/event-stream' });
  const response = await modelFetch('https://model.example.org/v1beta/models/name:streamGenerateContent?alt=sse');
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  const reader = response.body.getReader();
  incoming.write('data: {"text":"叶稿"}\n\n');
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'data: {"text":"叶稿"}\n\n');
  await reader.cancel();
  assert.equal(incoming.destroyed, true);
  await assert.rejects(modelFetch(endpoint + '?key=secret&alt=sse'), badAddress);
});

test('redirects are rejected without a second request', async t => {
  const { incoming, calls } = mockTransport(t, { status: 307 });
  incoming.headers.location = 'https://elsewhere.example.org/';
  await assert.rejects(modelFetch(endpoint), /跳转/);
  assert.equal(incoming.destroyed, true);
  assert.equal(calls.length, 1);
});

test('refuses protocol upgrades and closes the transferred socket', async t => {
  const socket = new PassThrough();
  t.mock.method(https, 'request', () => {
    const request = new EventEmitter();
    request.end = () => request.emit('upgrade', {}, socket);
    return request;
  });
  await assert.rejects(modelFetch(endpoint), { statusCode: 502 });
  assert.equal(socket.destroyed, true);
});

test('transport errors, provider error bodies and redirects do not expose credentials', async t => {
  const { incoming, lookup } = mockTransport(t, { status: 401 });
  incoming.end('Do not echo this token');
  const response = await modelFetch(endpoint);
  assert.equal(response.status, 401);
  assert.equal(response.body, null);
  lookup.mock.mockImplementation((_, __, done) => done(new Error('Do not echo this token')));
  await assert.rejects(modelFetch(endpoint), e => e.statusCode === 502 && !e.message.includes('token'));
  await assert.rejects(modelFetch(endpoint, { signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(lookup.mock.callCount(), 2);
});

test('oversized responses are stopped while streaming', async t => {
  const { incoming } = mockTransport(t);
  const response = await modelFetch(endpoint);
  incoming.end(Buffer.alloc(8 * 1024 * 1024 + 1));
  await assert.rejects(response.text(), /响应过大/);
});

const vodUrl = 'https://vod.tencentcloudapi.com/';
const fakeIP = [{ family: 4, address: '198.18.0.83' }];
test('only fixed Tencent VOD RPC accepts proxy DNS while preserving the original TLS host', async t => {
  const { incoming, calls } = mockTransport(t, { records: fakeIP });
  incoming.end('{}');
  const options = { method: 'POST', headers: { authorization: 'tc3' }, body: '{}' };
  for (const send of [modelFetch, mediaFetch]) await assert.rejects(send(vodUrl, options), badAddress);
  for (const url of [vodUrl + 'path', vodUrl + '?a=1', 'https://198.18.0.83/', 'https://vod.tencentcloudapi.com.evil.example/', 'https://vod.tencentcloudapi.com:444/'])
    await assert.rejects(vodFetch(url, options), badAddress);
  await (await vodFetch(vodUrl, options)).json();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.rejectUnauthorized, true);
  assert.equal(calls[0].options.headers.authorization, 'tc3');
  assert.equal(calls[0].url.hostname, 'vod.tencentcloudapi.com');
  assert.deepEqual(calls[0].addresses, fakeIP);
});
test('VOD never accepts a private, local or mixed DNS response', async t => {
  const { calls, lookup } = mockTransport(t);
  for (const address of ['192.168.1.7','10.0.0.1','127.0.0.1','169.254.169.254','192.0.2.3']) {
    const bad = { family: 4, address };
    for(const records of [[bad], [...fakeIP,bad], [...publicRecords,bad]]) {
      lookup.mock.mockImplementation((_, __, done) => done(null,records));
      await assert.rejects(vodFetch(vodUrl, {method:'POST'}), /DNS/);
    }
  }
  lookup.mock.mockImplementation((_, __, done) => done(null,[...fakeIP,...publicRecords]));
  await assert.rejects(vodFetch(vodUrl,{method:'POST'}), /DNS/);
  assert.equal(calls.length,0);
});
test('VOD signed downloads use trusted domains only for proxy DNS and strip all authentication', async t => {
  const {calls, incoming} = mockTransport(t, { records: fakeIP });
  incoming.end('result');
  const options = {download:true,method:'POST',body:'no',headers:{authorization:'secret'}};
  for(const origin of ['https://example.com','https://cdn.vod-qcloud.com.evil.example','https://fakevod-qcloud.com','https://a.vod2.myqcloud.com:8443','http://cdn.vod-qcloud.com','https://198.18.0.83'])
    await assert.rejects(vodFetch(origin+'/result',options),badAddress);
  const url = 'https://123.vod2.myqcloud.com/result?sig=xyz';
  await assert.rejects(mediaFetch(url, options),badAddress);
  assert.equal(await (await vodFetch(url,options)).text(),'result');
  assert.equal(calls.length,1);
  assert.equal(calls[0].url.href,url);
  assert.equal(calls[0].options.method,'GET');
  assert.equal(calls[0].options.headers.authorization,undefined);
  assert.equal(calls[0].body,undefined);
});
