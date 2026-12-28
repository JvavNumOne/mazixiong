import { randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto';
import { HttpError, json, object, transaction } from './database.mjs';
import { normalizeModelBaseUrl, modelFetch } from './model-transport.mjs';
import { personalStream } from './provider-adapters.mjs';
import { identifyPreset, presets } from '../public/model-presets.js';
import { codexStatus } from '../server.mjs';

const protocols = new Set(['openai', 'responses', 'anthropic', 'gemini']);
const labels = { openai: 'OpenAI 兼容', responses: 'OpenAI Responses', anthropic: 'Anthropic', gemini: 'Gemini' };
const path = '/api/v1/model-settings';
const unavailable = () => new HttpError(409, '服务端尚未配置个人密钥加密，请联系管理员。');
const localHosts = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const codexUnavailable = '本机 Codex 不可用，请在原电脑启动本地版或手动选择其他模型。';

// The database records a preference, never an authorization. Both the API and
// the queue consumer independently require a local server-side workspace ID.
export function localCodexWorkspace(env) {
  const id = env.LEAFDRAFT_CODEX_WORKSPACE?.trim().toLowerCase();
  if (!id || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) ||
      env.NODE_ENV === 'production' || !localHosts.has(env.API_HOST || '127.0.0.1')) return null;
  const origin = URL.parse(env.APP_ORIGIN || 'http://localhost:5173');
  if (!origin || !['http:', 'https:'].includes(origin.protocol) || !localHosts.has(origin.hostname)) return null;
  if (env.DATABASE_URL && !localHosts.has(URL.parse(env.DATABASE_URL)?.hostname)) return null;
  return id;
}

// Authenticate the destination as well as the owner. Copying ciphertext to a
// second account or changing the URL directly in SQL must not redirect a key.
function binding(workspace, config) {
  return Buffer.from(json(['leafdraft-key-v1', workspace, config.protocol, config.baseUrl, config.model]));
}
function seal(secret, workspace, config, value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secret, iv);
  cipher.setAAD(binding(workspace, config));
  return Buffer.concat([iv, cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()]);
}
function unseal(secret, workspace, row) {
  if (!secret) throw unavailable();
  try {
    const bytes = row.encrypted_key;
    const decipher = createDecipheriv('aes-256-gcm', secret, bytes.subarray(0, 12));
    decipher.setAAD(binding(workspace, row));
    decipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString('utf8');
  } catch {
    throw new HttpError(409, '个人模型密钥无法解密，请重新填写密钥或切回平台模型。');
  }
}

async function read(client, workspace) {
  return (await client.query(`SELECT w.local_codex_revision AS "codexRevision",
      m.protocol, m.base_url AS "baseUrl", m.model, m.enabled, m.encrypted_key, m.revision
    FROM workspaces w LEFT JOIN model_settings m ON m.workspace_id=w.id WHERE w.id=$1`, [workspace])).rows[0];
}
function readConfig(body, row, secret, workspace) {
  if (!secret) throw unavailable();
  if (!object(body) || !protocols.has(body.protocol)) throw new HttpError(400, '请选择模型接口协议。');
  const { protocol } = body;
  if (typeof body.baseUrl !== 'string' || body.baseUrl.length > 1024) throw new HttpError(400, '请填写模型基础地址。');
  const baseUrl = normalizeModelBaseUrl(body.baseUrl);
  if (/\/(?:chat\/completions|responses|messages|models\/[^/]+:(?:streamGenerateContent|generateContent))$/iu.test(baseUrl)) {
    throw new HttpError(400, '请填写基础地址，去掉末尾的具体接口路径。');
  }
  const model = typeof body.model === 'string' ? body.model.trim() : '';
  if (!model || model.length > 200 || /\p{C}/u.test(model)) throw new HttpError(400, '请填写模型名称，最多 200 个字符。');
  if (body.apiKey != null && typeof body.apiKey !== 'string') throw new HttpError(400, '请填写有效的 API Key。');
  let apiKey = body.apiKey?.trim();
  if (!apiKey) {
    if (!row?.encrypted_key) throw new HttpError(400, '请填写 API Key。');
    if (protocol !== row.protocol || baseUrl !== row.baseUrl) {
      throw new HttpError(400, '更换接口地址或协议时，请重新填写 API Key。');
    }
    apiKey = unseal(secret, workspace, row);
  }
  if (!/^[!-~]{1,4096}$/.test(apiKey)) throw new HttpError(400, '请检查 API Key 的长度、空格或换行。');
  return { protocol, model, baseUrl, apiKey };
}

export function createModelSettings(pool, env, platform, fetchImpl = modelFetch) {
  const localWorkspace = localCodexWorkspace(env);
  const allowed = workspace => Boolean(localWorkspace && localWorkspace === workspace);
  if (env.AI_PROVIDER?.trim() === 'codex' && !localWorkspace) {
    throw new Error('账号版使用 Codex 需要指定本机工作区，并让服务仅在本机运行。线上请使用 AI_PROVIDER=api。');
  }
  const hex = env.LEAFDRAFT_MODEL_KEY?.trim();
  if (hex && !/^[0-9a-f]{64}$/i.test(hex)) throw new Error('LEAFDRAFT_MODEL_KEY 必须是 32 字节的十六进制密钥。');
  const secret = hex ? Buffer.from(hex, 'hex') : null;
  function statusOf(row, workspace) {
    if (row?.codexRevision) return allowed(workspace)
      ? { ...codexStatus, personal: false }
      : { mode: 'unavailable', message: codexUnavailable, personal: false };
    if (!row?.enabled) return { ...platform, personal: false };
    const preset = identifyPreset(row.baseUrl);
    const provider = preset === 'custom' ? labels[row.protocol] : presets[preset].label;
    return { mode: 'live', model: row.model, provider, personal: true };
  }
  const describe = (row, workspace) => ({
    available: Boolean(secret), configured: Boolean(row?.encrypted_key), enabled: Boolean(row?.enabled),
    codexAvailable: allowed(workspace),
    source: row?.codexRevision ? 'codex' : row?.enabled ? 'personal' : 'platform',
    protocol: row?.protocol || 'openai', baseUrl: row?.baseUrl || '', model: row?.model || '',
    status: statusOf(row, workspace), platform,
  });

  async function resolve(client, workspace, expectedRevision) {
    const row = await read(client, workspace);
    const revision = row?.codexRevision || (row?.enabled ? row.revision : null);
    if (expectedRevision !== undefined && revision !== expectedRevision) {
      throw new HttpError(409, '模型设置已变更，本轮已停止。请确认模型后重新开始创作。');
    }
    const status = statusOf(row, workspace);
    if (row?.codexRevision) {
      if (!allowed(workspace)) throw new HttpError(409, codexUnavailable);
      return { status, revision, personal: { status, localCodex: true } };
    }
    if (!row?.enabled) {
      if (env.NODE_ENV === 'production' && status.mode !== 'live') throw new HttpError(409, '请先在模型设置中启用个人模型。');
      return { status, revision };
    }
    const profile = { protocol: row.protocol, baseUrl: row.baseUrl, model: row.model, apiKey: unseal(secret, workspace, row) };
    // The only value passed through the model pipeline is an in-process stream
    // factory. The key is absent from run inputs, status packets and job payloads.
    return { status, revision, personal: {
      status, stream: (messages, options) => personalStream(profile, messages, { ...options, fetchImpl }),
    } };
  }

  async function update(client, workspace, body) {
    await client.query('SELECT id FROM workspaces WHERE id=$1 FOR UPDATE', [workspace]);
    if (body === null) {
      await client.query('DELETE FROM model_settings WHERE workspace_id=$1', [workspace]);
      return describe(await read(client, workspace), workspace);
    }
    const codex = body.source === 'codex';
    if (codex && !allowed(workspace)) throw new HttpError(403, '当前工作区未授权使用本机 Codex。');
    if (!codex && (body.source !== undefined || typeof body.enabled !== 'boolean')) throw new HttpError(400, '请选择模型来源。');
    if (codex) {
      await client.query('UPDATE workspaces SET local_codex_revision=$2 WHERE id=$1 AND local_codex_revision IS NULL',
        [workspace, randomUUID()]);
    } else {
      await client.query('UPDATE workspaces SET local_codex_revision=NULL WHERE id=$1 AND local_codex_revision IS NOT NULL', [workspace]);
    }
    if (codex || !body.enabled) {
      await client.query('UPDATE model_settings SET enabled=false,revision=$2,updated_at=now() WHERE workspace_id=$1 AND enabled',
        [workspace, randomUUID()]);
    } else {
      const prior = await read(client, workspace);
      const config = readConfig(body, prior, secret, workspace);
      // A harmless save with the existing key must not invalidate queued work.
      if (prior?.enabled && !body.apiKey?.trim() && config.model === prior.model) return describe(prior, workspace);
      const encrypted = seal(secret, workspace, config, config.apiKey);
      await client.query(`INSERT INTO model_settings (workspace_id,protocol,base_url,model,enabled,encrypted_key,revision)
        VALUES ($1,$2,$3,$4,true,$5,$6)
        ON CONFLICT (workspace_id) DO UPDATE SET protocol=EXCLUDED.protocol, base_url=EXCLUDED.base_url,
          model=EXCLUDED.model,enabled=true,encrypted_key=EXCLUDED.encrypted_key,revision=EXCLUDED.revision,updated_at=now()`,
        [workspace, config.protocol, config.baseUrl, config.model, encrypted, randomUUID()]);
    }
    return describe(await read(client, workspace), workspace);
  }

  function routes(app) {
    const run = (req, fn) => transaction(pool, req.user.workspace, client => fn(client, req.user.workspace));
    app.get('/api/status', req => run(req, async (client, workspace) => statusOf(await read(client, workspace), workspace)));
    app.get(path, req => run(req, async (client, workspace) => describe(await read(client, workspace), workspace)));
    app.put(path, { bodyLimit: 8192 }, req => {
      if (!object(req.body)) throw new HttpError(400, '模型设置格式无效。');
      return run(req, (client, workspace) => update(client, workspace, req.body));
    });
    app.delete(path, req => run(req, (client, workspace) => update(client, workspace, null)));
    app.post(path + '/test', { bodyLimit: 8192 }, async (req, reply) => {
      const abort = new AbortController();
      reply.raw.once('close', () => abort.abort());
      const profile = await run(req, async (client, workspace) => {
        const config = readConfig(req.body, await read(client, workspace), secret, workspace);
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['model-probe/' + workspace]);
        const count = await client.query(`SELECT count(*) FROM usage_events WHERE workspace_id=$1
          AND action='model-test' AND created_at>now()-interval '1 minute'`, [workspace]);
        if (Number(count.rows[0].count) >= 6) throw new HttpError(429, '测试过于频繁，请稍后重试。');
        await client.query(`INSERT INTO usage_events(workspace_id,model,action,units)
          VALUES ($1,$2,'model-test',$3)`, [workspace, config.model, json({ personal: true, requests: 1 })]);
        return config;
      });
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(30_000)]);
      try {
        const messages = [{ role: 'user', content: '只回复 OK' }];
        for await (const text of personalStream(profile, messages, { signal, maxTokens: 96, probe: true, fetchImpl })) {
          if (text.trim()) return { ok: true };
        }
        throw new HttpError(502, '模型未返回文本，请确认模型支持对话。');
      } catch (error) {
        if (signal.aborted) throw new HttpError(502, '模型连接已超时或取消。');
        if (error instanceof HttpError) throw error;
        throw new HttpError(502, '模型测试失败，请检查地址、密钥和模型名称。');
      }
    });
  }
  return { routes, resolve };
}
