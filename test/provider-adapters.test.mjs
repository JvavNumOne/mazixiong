import test from 'node:test';
import assert from 'node:assert/strict';
import { personalStream } from '../apps/provider-adapters.mjs';
import { HttpError } from '../apps/database.mjs';

const profile = { protocol: 'openai', baseUrl: 'https://example.test/v1', model: 'writer', apiKey: 'sk-test-private' };
const messages = [
  { role: 'system', content: '按要求写作。' },
  { role: 'user', content: '人物是谁？' },
  { role: 'assistant', content: '林照。' },
  { role: 'user', content: '继续。' },
];

function sse(...events) {
  const data = events.map(event => 'data: ' + (typeof event === 'string' ? event : JSON.stringify(event)) + '\n\n').join('');
  return new Response(data, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
}

async function run(result, config = {}, options = {}) {
  const requests = [];
  const usage = [];
  const chunks = [];
  const fetchImpl = async (url, init) => {
    assert.equal(init.method, 'POST');
    assert.equal(init.headers['Content-Type'], 'application/json');
    assert(!url.includes(profile.apiKey) && !init.body.includes(profile.apiKey));
    requests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return result;
  };
  for await (const text of personalStream({ ...profile, ...config }, messages, {
    fetchImpl, onUsage: data => usage.push(data), maxTokens: 256, ...options,
  })) chunks.push(text);
  assert.equal(requests.length, 1);
  return { ...requests[0], chunks, usage };
}

test('custom Chat Completions reads split UTF-8 and multiline events, ignoring reasoning and reporting usage once', async () => {
  const wire = Buffer.from(': ping\r\n\r\ndata: {"choices":[\r\ndata: {"delta":{"reasoning_content":"略","content":"雾"}}]}\r\n\r\n'
    + 'data: {"choices":[{"delta":{"content":"散了。"},"finish_reason":"stop"}]}\r\n\r\n'
    + 'data: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":3}}\r\n\r\ndata: [DONE]');
  const response = new Response(new ReadableStream({
    start(controller) {
      for (let i = 0; i < wire.length; i += 2) controller.enqueue(wire.subarray(i, i + 2));
      controller.close();
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } });
  const got = await run(response, {}, { quality: 'master' });
  assert.equal(got.url, 'https://example.test/v1/chat/completions');
  assert.equal(got.headers.Authorization, 'Bearer ' + profile.apiKey);
  assert.deepEqual(got.body, { model: 'writer', messages, max_tokens: 256, stream: true });
  assert.deepEqual(got.chunks, ['雾', '散了。']);
  assert.deepEqual(got.usage, [{ prompt_tokens: 7, completion_tokens: 3 }]);
});

test('DeepSeek and OpenAI extensions are scoped to official hosts, with reduced effort for probes', async () => {
  const result = () => Response.json({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] });
  const deepseek = { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' };
  const { body, chunks } = await run(result(), deepseek, { quality: 'master', jsonMode: true });
  assert.deepEqual(chunks, ['OK']);
  assert.equal(body.thinking.type, 'enabled');
  assert.equal(body.reasoning_effort, 'max');
  assert.equal(body.max_tokens, 256 + 12288);
  assert.equal(body.response_format.type, 'json_object');
  const probe = await run(result(), deepseek, { quality: 'master', probe: true });
  assert.equal(probe.body.thinking.type, 'disabled');
  assert.equal(probe.body.max_tokens, 256);
  const openai = await run(result(), { baseUrl: 'https://api.openai.com/v1', model: 'gpt-5-mini' }, { quality: 'refined' });
  assert.equal(openai.body.max_completion_tokens, 256 + 4096);
  assert.equal(openai.body.reasoning_effort, 'medium');
  assert.equal(openai.body.max_tokens, undefined);
  assert.equal(openai.body.stream_options.include_usage, true);
});

test('a third-party gateway can finish with just [DONE] and follow the prompt for structured output', async () => {
  const got = await run(sse({ choices: [{ delta: { content: '{"ok":true}' } }] }, '[DONE]'),
    { model: 'qwen-plus' }, { jsonMode: true });
  assert.equal(got.body.response_format, undefined);
  assert.equal(got.body.thinking, undefined);
  assert.deepEqual(got.chunks, ['{"ok":true}']);
});

test('mandatory thinking models use low effort and reserve space for thought tokens on connection tests', async () => {
  const result = () => Response.json({ choices: [{ message: { reasoning_content: '略', content: 'OK' } }] });
  for (const [baseUrl, model, tokens] of [
    ['https://api.moonshot.cn/v1', 'kimi-k3.1-pro', 'max_completion_tokens'],
    ['https://open.bigmodel.cn/api/paas/v4', 'glm-5.4', 'max_tokens'],
    ['https://api.minimax.cn/v1', 'MiniMax-M4', 'max_completion_tokens'],
  ]) {
    const config = { baseUrl, model };
    const test = await run(result(), config, { maxTokens: 96, probe: true, quality: 'master' });
    assert.equal(test.body.thinking, undefined);
    assert.equal(test.body.reasoning_effort, 'low');
    assert.equal(test.body[tokens], 512);
    assert.deepEqual(test.chunks, ['OK']);
    const master = await run(result(), config, { quality: 'master' });
    assert.equal(master.body.reasoning_effort, 'max');
    assert.equal(master.body[tokens], 256 + 12288);
    const gateway = await run(result(), { model }, { quality: 'master' });
    assert.deepEqual(gateway.body, { model, messages, max_tokens: 256, stream: true });
  }
});

test('hybrid models use provider-specific switches, without guessing the model behind an Ark endpoint', async () => {
  const result = () => Response.json({ choices: [{ message: { content: 'OK' } }] });
  const ark = 'https://ark.cn-beijing.volces.com/api/v3';
  for (const [baseUrl, model] of [
    ['https://api.moonshot.cn/v1', 'kimi-k2.6'],
    ['https://open.bigmodel.cn/api/paas/v4', 'glm-5'],
    ['https://api.minimax.cn/v1', 'MiniMax-M3'],
    [ark, 'doubao-seed-2-2-turbo-261215'],
  ]) {
    const config = { baseUrl, model };
    const probe = await run(result(), config, { probe: true });
    assert.equal(probe.body.thinking.type, 'disabled');
    const draft = await run(result(), config, { quality: 'refined' });
    assert.equal(draft.body.thinking.type, 'enabled');
    assert.equal(draft.body[baseUrl === ark ? 'max_completion_tokens' : 'max_tokens'], 256 + 4096);
  }
  const endpoint = await run(result(), { baseUrl: ark, model: 'ep-example' }, { probe: true });
  assert.equal(endpoint.body.thinking, undefined);
  for (const host of ['dashscope.aliyuncs.com', 'example.cn-beijing.maas.aliyuncs.com']) {
    const config = { baseUrl: 'https://' + host + '/compatible-mode/v1', model: 'qwen-plus' };
    const probe = await run(result(), config, { probe: true });
    assert.equal(probe.body.enable_thinking, false);
    assert.equal(probe.body.thinking_budget, undefined);
    const draft = await run(result(), config, { quality: 'refined' });
    assert.equal(draft.body.enable_thinking, true);
    assert.equal(draft.body.thinking_budget, 4096);
    assert.equal(draft.body.max_tokens, 256);
  }
});

test('inline reasoning stays out of text, including split tags, JSON replies, and interrupted thoughts', async () => {
  const delta = content => ({ choices: [{ delta: { content } }] });
  const source = '<think>思考</think>甲<THINK>略</THINK>乙，1 < 2。<';
  const streamed = await run(sse(...Array.from(source, delta), '[DONE]'));
  assert.equal(streamed.chunks.join(''), '甲乙，1 < 2。<');
  const plain = await run(Response.json({ choices: [{ message: { content: '<think>略</think>{"ok":true}' } }] }));
  assert.deepEqual(plain.chunks, ['{"ok":true}']);
  await assert.rejects(run(sse(delta('<think>未结束'), '[DONE]')), safeError);
  await assert.rejects(run(sse(delta('<think>只有思考</think>'), '[DONE]')), safeError);
  await assert.rejects(run(sse(delta('sk-test-<think>略</think>private'), '[DONE]')), safeError);
});

test('OpenAI Responses ignores reasoning and never duplicates a completed response', async () => {
  const response = {
    status: 'completed', output: [
      { type: 'reasoning', summary: [] },
      { type: 'message', content: [{ type: 'output_text', text: '雨停。' }] },
    ], usage: { input_tokens: 14, output_tokens: 6 },
  };
  const got = await run(sse(
    { type: 'response.created', response: { status: 'in_progress', output: [] } },
    { type: 'response.reasoning_summary_text.delta', delta: '略' },
    { type: 'response.output_text.delta', delta: '雨' },
    { type: 'response.output_text.delta', delta: '停。' },
    { type: 'response.output_text.done', text: '雨停。' },
    { type: 'response.completed', response },
  ), { protocol: 'responses' }, { jsonMode: true });
  assert.equal(got.url, profile.baseUrl + '/responses');
  assert.equal(got.headers.Authorization, 'Bearer ' + profile.apiKey);
  assert.equal(got.body.text.format.type, 'json_object');
  assert.equal(got.body.max_output_tokens, 256);
  assert.deepEqual(got.body.input, messages);
  assert.equal(got.body.store, false);
  assert.deepEqual(got.chunks, ['雨', '停。']);
  assert.deepEqual(got.usage, [{ prompt_tokens: 14, completion_tokens: 6 }]);
  const plain = await run(Response.json(response), { protocol: 'responses' });
  assert.deepEqual(plain.chunks, ['雨停。']);
});

test('Anthropic sends a top-level system prompt, streams text blocks and merges cumulative token counts', async () => {
  const got = await run(sse(
    { type: 'message_start', message: { usage: { input_tokens: 15, cache_read_input_tokens: 5, output_tokens: 1 } } },
    { type: 'ping' },
    { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '略' } },
    { type: 'content_block_start', content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: '来信。' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } },
    { type: 'message_stop' },
  ), { protocol: 'anthropic' });
  assert.equal(got.url, profile.baseUrl + '/messages');
  assert.equal(got.headers['x-api-key'], profile.apiKey);
  assert.ok(got.headers['anthropic-version']);
  assert.equal(got.headers.Authorization, undefined);
  assert.equal(got.body.system, messages[0].content);
  assert.deepEqual(got.body.messages, messages.slice(1));
  assert.deepEqual(got.chunks, ['来信。']);
  assert.deepEqual(got.usage, [{ prompt_tokens: 20, completion_tokens: 7 }]);
  const plain = await run(Response.json({ content: [{ type: 'thinking', thinking: '略' }, { type: 'text', text: 'OK' }] }),
    { protocol: 'anthropic' });
  assert.deepEqual(plain.chunks, ['OK']);
});

test('Gemini uses a header credential and an escaped model id, retaining text parts only', async () => {
  const result = { candidates: [{
    content: { parts: [{ thought: true, text: '略' }, { text: '潮' }, { text: '起。' }] }, finishReason: 'STOP',
  }], usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 3, thoughtsTokenCount: 1 } };
  const config = { protocol: 'gemini', model: 'models/demo?x=1' };
  const got = await run(sse(result), config, { jsonMode: true });
  assert.equal(got.url, profile.baseUrl + '/models/demo%3Fx%3D1:streamGenerateContent?alt=sse');
  assert.equal(got.headers['x-goog-api-key'], profile.apiKey);
  assert.equal(got.headers.Authorization, undefined);
  assert.deepEqual(got.body.systemInstruction.parts, [{ text: messages[0].content }]);
  assert.deepEqual(got.body.contents.map(item => item.role), ['user', 'model', 'user']);
  assert.equal(got.body.generationConfig.responseMimeType, 'application/json');
  assert.equal(got.body.generationConfig.maxOutputTokens, 256);
  assert.deepEqual(got.chunks, ['潮起。']);
  assert.deepEqual(got.usage, [{ prompt_tokens: 8, completion_tokens: 4 }]);
  const plain = await run(Response.json([result]), config);
  assert.deepEqual(plain.chunks, ['潮起。']);
});

function safeError(error) {
  assert.ok(error instanceof HttpError);
  assert.equal(error.statusCode, 502);
  assert.match(error.message, /^模型/);
  assert.ok(!error.message.includes(profile.apiKey));
  return true;
}

test('truncation, filtering, missing content, malformed and oversized frames fail without returning upstream errors', async () => {
  const key = profile.apiKey;
  for (const [protocol, response] of [
    ['openai', new Response(key, { status: 401 })],
    ['openai', sse({ error: { message: key } })],
    ['openai', sse({ choices: [{ delta: { content: '未完' } }] })],
    ['openai', sse({ choices: [{ delta: {}, finish_reason: 'content_filter' }] })],
    ['openai', sse({ choices: [{ delta: { content: '未完' }, finish_reason: 'length' }] })],
    ['openai', sse('{bad json: ' + key)],
    ['openai', sse('x'.repeat(1_048_577))],
    ['openai', Response.json({ choices: [] })],
    ['responses', sse({ type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' } } })],
    ['anthropic', sse({ type: 'error', error: { message: key } })],
    ['anthropic', Response.json({ stop_reason: 'max_tokens', content: [{ type: 'text', text: '未完' }] })],
    ['gemini', Response.json({ promptFeedback: { blockReason: 'SAFETY' } })],
  ]) await assert.rejects(run(response, { protocol }), safeError);
  await assert.rejects(run(null, {}, { fetchImpl: async () => { throw new Error(key); } }), safeError);
});

test('a reflected credential cannot be returned even when spread across text chunks', async () => {
  const stream = personalStream(profile, messages, { fetchImpl: async () => sse(
    { choices: [{ delta: { content: '前文。' + profile.apiKey.substring(0, 5) } }] },
    { choices: [{ delta: { content: profile.apiKey.substring(5) }, finish_reason: 'stop' }] },
  ) });
  assert.deepEqual(await stream.next(), { done: false, value: '前文。' });
  await assert.rejects(stream.next(), safeError);
});

test('stopping a stream closes the response and aborted requests do not reach any provider', async () => {
  const control = new AbortController();
  const { signal } = control;
  let closed = false;
  const stream = personalStream(profile, messages, { signal, fetchImpl: async (url, init) => {
    assert.equal(init.signal, signal);
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(Buffer.from('data: {"choices":[{"delta":{"content":"首字"}}]}\n\n')); },
      cancel() { closed = true; },
    }), { headers: { 'Content-Type': 'text/event-stream' } });
  } });
  assert.deepEqual(await stream.next(), { done: false, value: '首字' });
  await stream.return();
  assert.equal(closed, true);
  control.abort();
  let invoked = false;
  await assert.rejects(run(null, {}, { signal, fetchImpl: async () => { invoked = true; } }), { name: 'AbortError' });
  assert.equal(invoked, false);
});

test('abort prevents already-buffered deltas from being appended to the chapter', async () => {
  const control = new AbortController();
  const stream = personalStream(profile, messages, {
    signal: control.signal, fetchImpl: async () => sse(
      { choices: [{ delta: { content: '甲' } }] },
      { choices: [{ delta: { content: '乙' }, finish_reason: 'stop' }] },
    ),
  });
  assert.equal((await stream.next()).value, '甲');
  control.abort();
  await assert.rejects(stream.next(), { name: 'AbortError' });
});
