import { HttpError } from './database.mjs';
import { normalizeWritingQuality, writingQualities } from '../public/writing-quality.js';

// Only local, fixed diagnostics may enter a writing run or the browser.
class ProviderError extends HttpError {
  constructor(message) { super(502, '模型' + message); }
}

function statusError(status) {
  if (status === 401 || status === 403) return new ProviderError('鉴权失败，请检查个人 API Key 和模型权限。');
  if (status === 402) return new ProviderError('服务余额不足，请检查供应商账户。');
  if (status === 404 || status === 405) return new ProviderError('接口不存在，请核对协议、基础地址和模型名称。');
  if (status === 429) return new ProviderError('服务已限流或额度不足，请检查供应商配额。');
  if (status === 400 || status === 422) return new ProviderError('服务拒绝了请求，请核对模型名称、协议和上下文长度。');
  return new ProviderError('服务暂不可用，请核对基础地址或稍后重试。');
}

// Limit vendor options to known hosts AND model families. In particular, a
// user-supplied gateway or an Ark endpoint ID may point at a different model.
function chatLimits(host, model, maxTokens, quality, probe) {
  const extra = writingQualities[quality].reasoningTokens;
  const thinking = { type: extra ? 'enabled' : 'disabled' };
  const kimi = host === 'api.moonshot.cn';
  const glm = host === 'open.bigmodel.cn';
  const minimax = host === 'api.minimax.cn' || host === 'api.minimaxi.com';
  const qwen = /^dashscope(?:-intl|-us)?\.aliyuncs\.com$/u.test(host) || host.endsWith('.maas.aliyuncs.com');
  // These models reject thinking.disabled. Reasoning and visible text share
  // the output budget, so leave room even for a quick draft or an OK probe.
  const combined = probe ? Math.max(maxTokens, 512) : maxTokens + (extra || 2048);
  const reasoning_effort = { quick: 'low', refined: 'high', master: 'max' }[quality];
  if (kimi && /^kimi-k3(?:\.1-pro(?:-highspeed)?)?$/u.test(model)) {
    return { max_completion_tokens: combined, reasoning_effort };
  }
  if (glm && /^glm-5\.(?:4|3(?:-flashx?)?)$/iu.test(model)) {
    return { max_tokens: combined, reasoning_effort };
  }
  if (minimax && /^MiniMax-M(?:4(?:-Highspeed)?|3\.1-Flash)$/iu.test(model)) {
    return { max_completion_tokens: combined, reasoning_effort, stream_options: { include_usage: true } };
  }
  if ((kimi && model === 'kimi-k2.6') || (glm && /^glm-(?:5(?:\.[12]|-turbo)?|4\.[567])$/iu.test(model))
    || (minimax && model === 'MiniMax-M3')) {
    return { max_tokens: maxTokens + extra, thinking };
  }
  if (host === 'ark.cn-beijing.volces.com' && /^doubao-seed-2-[012]-(?:pro|lite|mini|turbo)-\d{6}$/u.test(model)) {
    return { max_completion_tokens: maxTokens + extra, thinking };
  }
  if (qwen && /^qwen(?:(?:3\.[5678]|4)-(?:plus|flash|max)|-(?:plus|flash)(?:-latest)?)$/u.test(model)) {
    // Older Plus / Flash versions cap the answer separately from reasoning.
    const max_tokens = model === 'qwen4-max' ? maxTokens + extra : maxTokens;
    return { max_tokens, enable_thinking: !!extra, ...(extra && { thinking_budget: extra }), stream_options: { include_usage: true } };
  }
  return { max_tokens: maxTokens };
}

function requestFor({ protocol, baseUrl, model, apiKey }, messages, options) {
  const { jsonMode, maxTokens = 1300, probe } = options;
  const headers = { 'Content-Type': 'application/json' };
  const system = messages.filter(item => item.role === 'system').map(item => item.content).join('\n\n');
  const turns = messages.filter(item => item.role !== 'system');
  if (protocol === 'anthropic') {
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
    const body = { model, messages: turns, stream: true, max_tokens: maxTokens };
    if (system) body.system = system;
    // The existing system prompt already supplies the JSON schema.
    return { url: baseUrl + '/messages', headers, body };
  }
  if (protocol === 'gemini') {
    headers['x-goog-api-key'] = apiKey;
    const id = encodeURIComponent(model.replace(/^models\//, ''));
    const contents = turns.map(({ role, content }) => ({
      role: role === 'assistant' ? 'model' : 'user', parts: [{ text: content }],
    }));
    const generationConfig = { maxOutputTokens: maxTokens };
    if (jsonMode) generationConfig.responseMimeType = 'application/json';
    const body = { contents, generationConfig };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    return { url: baseUrl + '/models/' + id + ':streamGenerateContent?alt=sse', headers, body };
  }

  // Keep vendor-only options off compatible third-party gateways.
  headers.Authorization = 'Bearer ' + apiKey;
  const host = new URL(baseUrl).hostname;
  const openai = host === 'api.openai.com';
  const deepseek = host === 'api.deepseek.com';
  const quality = probe ? 'quick' : normalizeWritingQuality(options.quality);
  const reasoning = openai && /^gpt-[56](?:\.\d+)?(?:-(?:mini|nano|astra|sol))?(?:-\d{4}-\d{2}-\d{2})?$/u.test(model);
  const { effort, reasoningTokens } = writingQualities[quality];
  const limit = maxTokens + (deepseek || reasoning ? reasoningTokens : 0);
  if (protocol === 'responses') {
    const body = { model, input: messages, stream: true, max_output_tokens: limit, store: false };
    if (jsonMode) body.text = { format: { type: 'json_object' } };
    if (reasoning) body.reasoning = { effort };
    return { url: baseUrl + '/responses', headers, body };
  }
  if (protocol !== 'openai') throw new ProviderError('协议不受支持，请重新选择。');
  const body = { model, messages, stream: true };
  if (openai) body.max_completion_tokens = limit;
  else if (deepseek) body.max_tokens = limit;
  else Object.assign(body, chatLimits(host, model, maxTokens, quality, probe));
  // Other providers may reject JSON mode when their model thinks by default.
  // All structured tasks also describe the expected JSON in their instructions.
  if (openai || deepseek) {
    if (jsonMode) body.response_format = { type: 'json_object' };
    body.stream_options = { include_usage: true };
  }
  if (deepseek) {
    body.thinking = { type: quality === 'quick' ? 'disabled' : 'enabled' };
    if (quality !== 'quick') body.reasoning_effort = quality === 'master' ? 'max' : 'high';
  } else if (reasoning) body.reasoning_effort = effort;
  return { url: baseUrl + '/chat/completions', headers, body };
}

const invalid = () => new ProviderError('返回格式不正确，请核对所选协议。');
const tooLarge = () => new ProviderError('返回内容过大，请缩短本次请求。');
const blocked = () => new ProviderError('服务拒绝生成此次内容。');
const truncated = () => new ProviderError('达到本次输出上限，请缩短请求后重试。');

function parse(text) {
  try { return JSON.parse(text); }
  catch { throw invalid(); }
}

// Stream only complete SSE events, preserving UTF-8 characters split over TCP chunks.
// Some providers ignore stream=true and reply with one ordinary JSON document.
async function* frames(response, signal) {
  if (!response.body) throw invalid();
  const type = response.headers.get('content-type')?.toLowerCase() || '';
  let streaming = type.includes('text/event-stream') ? true : type.includes('json') ? false : null;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  let size = 0;
  let data = '';
  const limit = 1024 * 1024;
  for await (const chunk of response.body) {
    signal?.throwIfAborted();
    size += chunk.byteLength;
    if (size > 8 * limit) throw tooLarge();
    try { buffer += decoder.decode(chunk, { stream: true }); }
    catch { throw invalid(); }
    if (streaming === null && buffer.trimStart()) streaming = !['{', '['].includes(buffer.trimStart()[0]);
    if (!streaming) continue;
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end).trimEnd();
      buffer = buffer.slice(end + 1);
      if (line.startsWith('data:')) {
        data += (data ? '\n' : '') + line.slice(5).trimStart();
        if (data.length > limit) throw tooLarge();
      } else if (!line && data) {
        if (data === '[DONE]') { yield { done: true }; return; }
        yield { event: parse(data), streaming: true };
        data = '';
      }
    }
    if (buffer.length > limit) throw tooLarge();
  }
  try { buffer += decoder.decode(); }
  catch { throw invalid(); }
  if (!streaming) {
    const result = parse(buffer);
    for (const event of Array.isArray(result) ? result : [result]) yield { event, streaming: false };
  } else {
    if (buffer.startsWith('data:')) data += (data ? '\n' : '') + buffer.slice(5).trim();
    if (data.length > limit) throw tooLarge();
    if (data) yield data === '[DONE]' ? { done: true } : { event: parse(data), streaming: true };
  }
}

function textParts(parts, kind) {
  if (!Array.isArray(parts)) throw invalid();
  let text = '';
  for (const part of parts) {
    if (part?.type === 'refusal') throw blocked();
    if (part?.thought || part?.type !== kind || typeof part?.text !== 'string') continue;
    text += part.text;
  }
  return text;
}

function tokenCount(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 0x7fffffff ? value : 0;
}

// Usage snapshots are cumulative. A later Anthropic event may only contain output_tokens.
function recordUsage(state, source) {
  if (!source) return;
  const usage = state.usage ||= { prompt_tokens: 0, completion_tokens: 0 };
  if (source.prompt_tokens != null) usage.prompt_tokens = tokenCount(source.prompt_tokens);
  if (source.completion_tokens != null) usage.completion_tokens = tokenCount(source.completion_tokens);
  if (source.input_tokens != null) {
    usage.prompt_tokens = tokenCount(source.input_tokens) + tokenCount(source.cache_read_input_tokens)
      + tokenCount(source.cache_creation_input_tokens);
  }
  if (source.output_tokens != null) usage.completion_tokens = tokenCount(source.output_tokens);
  if (source.promptTokenCount != null) usage.prompt_tokens = tokenCount(source.promptTokenCount);
  if (source.candidatesTokenCount != null) {
    usage.completion_tokens = tokenCount(source.candidatesTokenCount) + tokenCount(source.thoughtsTokenCount);
  }
}

// A few Chat gateways put reasoning inside content, sometimes splitting
// <think> over several deltas. Buffer only a possible tag, never the reasoning.
function visibleChatText(content, state) {
  if (typeof content !== 'string') throw invalid();
  const text = (state.tag || '') + content;
  let visible = '';
  let offset = 0;
  for (const tag of text.matchAll(/<\/?think>/giu)) {
    if (!state.thinking) visible += text.slice(offset, tag.index);
    state.thinking = tag[0][1] !== '/';
    offset = tag.index + tag[0].length;
  }
  const last = text.lastIndexOf('<');
  const suffix = last >= offset && text.length - last < 8 ? text.slice(last) : '';
  state.tag = ['<think>', '</think>'].some(tag => tag.startsWith(suffix.toLowerCase())) ? suffix : '';
  if (!state.thinking) visible += text.slice(offset, text.length - state.tag.length);
  return visible;
}

function chatText(event, state) {
  const choice = event.choices?.[0];
  if (!choice) return '';
  const message = choice.delta || choice.message;
  if (message?.refusal || choice.finish_reason === 'content_filter') throw blocked();
  if (choice.finish_reason === 'length') throw truncated();
  if (choice.finish_reason && choice.finish_reason !== 'stop') throw invalid();
  if (choice.finish_reason === 'stop') state.done = true;
  const content = message?.content;
  return visibleChatText(Array.isArray(content) ? textParts(content, 'text') : content ?? '', state);
}

function responseText(event, state) {
  const result = event.response || event;
  if (result.error || result.status === 'failed' || event.type === 'response.failed') throw statusError();
  if (result.status === 'incomplete' || event.type === 'response.incomplete') {
    if (result.incomplete_details?.reason === 'content_filter') throw blocked();
    throw truncated();
  }
  if (event.type === 'response.refusal.delta' || event.type === 'response.refusal.done') throw blocked();
  if (event.type === 'response.output_text.delta') return event.delta;
  if (event.type !== 'response.completed' && !Array.isArray(result.output) && !result.output_text) return '';
  if (result.status && result.status !== 'completed') return '';
  state.done = true;
  // response.completed often repeats every earlier delta.
  if (state.hasText) return '';
  if (typeof result.output_text === 'string') return result.output_text;
  return (result.output || []).filter(item => item?.type === 'message')
    .map(item => textParts(item.content, 'output_text')).join('');
}

function anthropicText(event, state) {
  const stop = event.delta?.stop_reason || event.stop_reason;
  if (stop === 'max_tokens' || stop === 'model_context_window_exceeded') throw truncated();
  if (stop === 'refusal') throw blocked();
  if (stop && !['end_turn', 'stop_sequence'].includes(stop)) throw invalid();
  if (event.type === 'message_stop') state.done = true;
  if (event.type === 'content_block_start' && event.content_block?.type === 'text') return event.content_block.text ?? '';
  if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') return event.delta.text;
  return event.content ? textParts(event.content, 'text') : '';
}

function geminiText(event, state) {
  if (event.promptFeedback?.blockReason) throw blocked();
  const candidate = event.candidates?.[0];
  const reason = candidate?.finishReason;
  if (reason === 'MAX_TOKENS') throw truncated();
  if (reason && !['STOP', 'FINISH_REASON_UNSPECIFIED'].includes(reason)) throw blocked();
  if (reason === 'STOP') state.done = true;
  return candidate?.content?.parts ? textParts(candidate.content.parts, undefined) : '';
}

const readers = { openai: chatText, responses: responseText, anthropic: anthropicText, gemini: geminiText };

export async function* personalStream(profile, messages, options = {}) {
  const { signal, fetchImpl, onUsage } = options;
  const state = { done: false, hasText: false };
  try {
    signal?.throwIfAborted();
    const { url, headers, body } = requestFor(profile, messages, options);
    const response = await fetchImpl(url, { method: 'POST', headers, signal, body: JSON.stringify(body) });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw statusError(response.status);
    }
    let pending = '';
    const key = profile.apiKey;
    for await (const { event, streaming, done } of frames(response, signal)) {
      signal?.throwIfAborted();
      if (done) {
        if (profile.protocol === 'openai') state.done = true;
        break;
      }
      if (event?.error || event?.type === 'error') throw statusError();
      if (!event || typeof event !== 'object' || Array.isArray(event)) throw invalid();
      recordUsage(state, event.usage || event.message?.usage || event.response?.usage || event.usageMetadata);
      const text = readers[profile.protocol](event, state);
      if (!streaming) state.done = true;
      if (typeof text !== 'string') throw invalid();
      if (!text) continue;
      if (text.trim()) state.hasText = true;
      // A gateway can echo its authorization header in a nominally successful reply.
      // Withhold only a partial key at the end, never a whole token window.
      const value = pending + text;
      if (value.includes(key)) throw invalid();
      let end = value.length;
      for (let i = Math.max(0, end - key.length + 1); i < end; i++) {
        if (value[i] === key[0] && key.startsWith(value.slice(i))) { end = i; break; }
      }
      pending = value.slice(end);
      if (end) yield value.slice(0, end);
    }
    signal?.throwIfAborted();
    if (state.thinking) throw new ProviderError('未结束思考，请重试或调整思考档位。');
    if (state.tag) pending += state.tag;
    if (pending.includes(key)) throw invalid();
    if (!state.hasText && !pending.trim()) throw new ProviderError('未返回可用文本，请检查协议和模型名称。');
    if (!state.done) throw new ProviderError('连接提前结束，已保留收到的正文。');
    if (pending) yield pending;
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof ProviderError) throw error;
    throw new ProviderError('连接失败，请核对服务地址和网络后重试。');
  } finally {
    if (state.usage) onUsage?.(state.usage);
  }
}
