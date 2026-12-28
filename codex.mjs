import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const args = ['app-server', '--listen', 'stdio://', '-c', 'model_provider="openai"', '-c', 'web_search="disabled"'];
for (const feature of ['shell_tool', 'shell_snapshot', 'apps', 'plugins', 'hooks', 'view_image', 'multi_agent_v2',
  'unified_exec', 'browser_use', 'computer_use', 'in_app_browser', 'in_app_local_automation', 'image_generation', 'code_mode_host']) {
  args.push('--disable', feature);
}

// Only pass the CLI's runtime and sign-in environment, never server credentials.
const cliEnvironment = ['PATH', 'HOME', 'USER', 'LOGNAME', 'CODEX_HOME', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL',
  'USERPROFILE', 'SystemRoot', 'APPDATA', 'LOCALAPPDATA', 'HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'https_proxy', 'http_proxy', 'all_proxy', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR'];

function turnError(error) {
  switch (error?.codexErrorInfo) {
    case 'usageLimitExceeded':
    case 'sessionBudgetExceeded': return new Error('模型的 Codex 用量已达到上限，请在 ChatGPT 的用量页面查看。');
    case 'rateLimitExceeded': return new Error('模型请求太频繁，请稍后再试。');
    case 'unauthorized': return new Error('模型的 ChatGPT 登录已过期，请在本机运行 codex login。');
    default: return new Error('模型的 Codex 续写未完成，已写入的正文会保留。');
  }
}

const startupStages = {
  initialize: '连接本机 CLI',
  'account/read': '读取 ChatGPT 登录状态',
  'config/read': '读取本机配置',
  'thread/start': '创建临时写作会话',
};

function startupError(method, error) {
  const detail = String(error?.message || '');
  const status = error?.data?.codexErrorInfo;
  if (status === 'unauthorized' || /unauthorized|authentication required|not logged in/i.test(detail)) return turnError({ codexErrorInfo: 'unauthorized' });
  if (status === 'usageLimitExceeded' || status === 'rateLimitExceeded') return turnError({ codexErrorInfo: status });
  const stage = startupStages[method];
  const retryable = !error || error.code === -32603 || /busy|locked|temporar|timed? out|try again/i.test(detail);
  const hints = {
    initialize: '请检查本机 Codex CLI 能否运行。',
    'account/read': '请确认本机 Codex 已使用 ChatGPT 登录。',
    'config/read': '请检查本机 Codex 配置。',
    'thread/start': '请稍后重试，若持续失败请检查本机 Codex 的会话配置。',
  };
  return Object.assign(new Error(`模型的 Codex 在${stage}时失败。${hints[method]}`), { retryableStartup: retryable });
}

export async function* codexStream(prompt, instructions, signal, options) {
  try {
    yield* runCodexTurn(prompt, instructions, signal, options);
  } catch (error) {
    if (!error.retryableStartup || signal.aborted) throw error;
    // A new process is safe here because the failed startup has not submitted a turn.
    await delay(350, undefined, { signal });
    yield* runCodexTurn(prompt, instructions, signal, options);
  }
}

async function* runCodexTurn(prompt, instructions, signal, { outputSchema, developerInstructions, effort = 'low', onStructuredEvent } = {}) {
  signal.throwIfAborted();
  const cwd = await mkdtemp(join(tmpdir(), 'leafdraft-writing-'));
  const env = Object.fromEntries(cliEnvironment.filter(name => process.env[name]).map(name => [name, process.env[name]]));
  const child = spawn(process.env.CODEX_BIN || 'codex', args, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] });
  const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const lines = reader[Symbol.asyncIterator]();
  let launchError;
  child.on('error', error => { launchError = error; });
  child.stdin.on('error', () => reader.close());
  const closed = new Promise(resolve => child.once('close', resolve));
  let id = 0;
  let threadId;
  let turnId;
  let completed = false;
  let interruptRequested = false;
  let abortTimer;
  let phase = 'initialize';

  function send(method, params, request = true) {
    const requestId = request ? ++id : undefined;
    if (child.stdin.writable) child.stdin.write(`${JSON.stringify({ id: requestId, method, params })}\n`);
    return requestId;
  }

  async function receive() {
    const { value, done } = await lines.next();
    if (!done) return JSON.parse(value);
    signal.throwIfAborted();
    if (launchError?.code === 'ENOENT') throw new Error('模型启动失败。请安装 Codex CLI，或在 .env 设置 CODEX_BIN。');
    if (Object.hasOwn(startupStages, phase)) throw startupError(phase);
    throw new Error('模型的本机 Codex 连接提前关闭，请确认 Codex CLI 可以启动。');
  }

  async function request(method, params) {
    signal.throwIfAborted();
    phase = method;
    const requestId = send(method, params);
    for (;;) {
      const event = await receive();
      if (event.id !== requestId || event.method) continue;
      if (event.error) throw startupError(method, event.error);
      return event.result;
    }
  }

  function interrupt() {
    if (turnId && !completed && !interruptRequested) {
      interruptRequested = true;
      send('turn/interrupt', { threadId, turnId });
    }
    abortTimer ??= setTimeout(() => child.kill(), 500);
  }

  signal.addEventListener('abort', interrupt, { once: true });
  try {
    await request('initialize', { clientInfo: { name: 'leafdraft', title: 'Leafdraft', version: '1.0.0' } });
    send('initialized', undefined, false);
    const { account } = await request('account/read', { refreshToken: false });
    if (account?.type !== 'chatgpt') {
      throw new Error('模型需要用 ChatGPT 登录 Codex 才能使用 Codex 用量。请在本机运行 codex login。');
    }
    const { config } = await request('config/read', { cwd, includeLayers: false });
    const mcpServers = Object.fromEntries(Object.keys(config.mcp_servers || {}).map(name => [name, { enabled: false }]));
    const result = await request('thread/start', {
      cwd, ephemeral: true, modelProvider: 'openai', sandbox: 'read-only', approvalPolicy: 'never',
      baseInstructions: instructions,
      developerInstructions: developerInstructions || (outputSchema
        ? '这是全书创作蓝图。按照提供的结构输出 JSON。不要调用工具或发送进度消息。'
        : '这是纯文本小说续写。直接输出新增正文。不要调用工具、说明过程或发送进度消息。'),
      config: { mcp_servers: mcpServers },
    });
    threadId = result.thread.id;
    if (result.modelProvider !== 'openai') throw new Error('模型当前未使用 OpenAI 的 ChatGPT 登录，请检查 Codex 的模型提供方。');
    signal.throwIfAborted();
    phase = 'turn/start';
    const startId = send('turn/start', {
      threadId, effort, serviceTierForTurn: 'default',
      outputSchema,
      sandboxPolicy: { type: 'readOnly', networkAccess: false },
      input: [{ type: 'text', text: prompt }],
    });
    const started = new Map();
    const sent = new Map();
    for (;;) {
      const event = await receive();
      const params = event.params;
      if (event.id === startId && !event.method) {
        if (event.error) throw new Error('模型无法开始 Codex 续写。请检查 CLI 版本、模型权限和所选写作档位。');
        turnId = event.result.turn.id;
        if (signal.aborted) interrupt();
      }
      if (event.id !== undefined && event.method) {
        child.stdin.write(`${JSON.stringify({ id: event.id, error: { code: -32601, message: 'Unsupported by Leafdraft' } })}\n`);
      }
      if (params?.threadId !== threadId) continue;
      if (event.method === 'turn/started') {
        turnId = params.turn.id;
        onStructuredEvent?.('accepted');
        if (signal.aborted) interrupt();
      }
      if (event.method === 'turn/completed') {
        completed = true;
        signal.throwIfAborted();
        if (params.turn.status !== 'completed') throw turnError(params.turn.error);
        return;
      }
      if (signal.aborted) continue;
      if (event.method === 'item/started' && params.item.type === 'agentMessage') {
        started.set(params.item.id, params.item.phase);
      }
      // Some structured answers have no phase until item/completed. Observe
      // their output without changing what the existing text stream yields.
      if (onStructuredEvent && event.method === 'item/agentMessage/delta' && started.has(params.itemId)) {
        const phase = started.get(params.itemId);
        if (phase == null || phase === 'final_answer' || phase === 'partial_answer')
          onStructuredEvent('delta', params.delta);
      }
      if (event.method === 'item/agentMessage/delta' && ['final_answer', 'partial_answer'].includes(started.get(params.itemId))) {
        sent.set(params.itemId, (sent.get(params.itemId) || '') + params.delta);
        yield params.delta;
      }
      if (event.method === 'item/completed' && params.item.type === 'agentMessage' && params.item.phase !== 'commentary') {
        const previous = sent.get(params.item.id) || '';
        if (params.item.text.startsWith(previous)) yield params.item.text.slice(previous.length);
      }
    }
  } finally {
    signal.removeEventListener('abort', interrupt);
    reader.close();
    const hardStop = setTimeout(() => child.kill('SIGKILL'), 1500);
    // Keep the pipe alive briefly so Codex can handle an interrupt even if HTTP already closed.
    if (interruptRequested && !completed) await closed;
    else child.kill();
    clearTimeout(abortTimer);
    await closed;
    clearTimeout(hardStop);
    await rm(cwd, { recursive: true, force: true });
  }
}

// Some models lead with a copy of the draft's last phrase. Hold only a potential match.
export async function* removeDraftEcho(stream, draft) {
  const tail = draft.trimEnd().slice(-180);
  const candidates = [];
  for (let start = 0; start <= tail.length - 7; start++) candidates.push(tail.slice(start));
  let opening = '';
  let checked = candidates.length === 0;
  function removeOverlap() {
    const text = opening.trimStart();
    const echo = candidates.find(candidate => text.startsWith(candidate));
    return echo ? text.slice(echo.length) : opening;
  }
  for await (const text of stream) {
    if (checked) { yield text; continue; }
    opening += text;
    const normalized = opening.trimStart();
    if (opening.length <= 200 && candidates.some(candidate => candidate.length > normalized.length && candidate.startsWith(normalized))) continue;
    checked = true;
    yield removeOverlap();
  }
  if (!checked) yield removeOverlap();
}
