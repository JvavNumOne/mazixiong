import { PassThrough, Readable } from 'node:stream';
import { platformStatus as modelStatus, modelUsage, postRoutes } from '../server.mjs';
import { HttpError, json, transaction } from './database.mjs';
import { meterModel, requirePoints } from './points.mjs';
import { createModelSettings } from './model-settings.mjs';

export { modelStatus };

export async function callModel(action, input, { signal, onPacket, onUsage, meter, personal, beforeWrite, onDramaEvent } = {}) {
  const handler = postRoutes.get(`/api/${action}`);
  if (!handler) throw new Error('模型操作无效。');
  signal?.throwIfAborted();
  const request = Readable.from([Buffer.from(json(input))]);
  if (action === 'drama') request.onDramaEvent = onDramaEvent;
  request.headers = { accept: onPacket ? 'application/x-ndjson' : 'application/json' };
  const response = new PassThrough();
  response.writeHead = (status, headers) => {
    response.statusCode = status;
    response.headers = headers;
  };
  const abort = () => response.destroy();
  signal?.addEventListener('abort', abort, { once: true });
  const task = modelUsage.run({ onUsage, meter, personal, beforeWrite }, async () => {
    try { await handler(request, response); }
    finally { if (!response.writableEnded && !response.destroyed) response.end(); }
  });
  task.catch(() => response.destroy());
  let body = '';
  try {
    response.setEncoding('utf8');
    for await (const chunk of response) {
      body += chunk;
      const ndjson = response.headers?.['Content-Type']?.startsWith('application/x-ndjson');
      if (!ndjson || !onPacket) continue;
      let end;
      while ((end = body.indexOf('\n')) !== -1) {
        const line = body.slice(0, end);
        body = body.slice(end + 1);
        if (line.trim()) await onPacket(JSON.parse(line));
      }
    }
    await task;
    if (signal?.aborted) signal.throwIfAborted();
    const data = body.trim() ? JSON.parse(body) : undefined;
    if (response.statusCode >= 400) throw new HttpError(response.statusCode, data?.message || '模型调用失败。');
    if (data && onPacket) await onPacket(data);
    return data;
  } finally {
    signal?.removeEventListener('abort', abort);
    if (!response.destroyed) response.destroy();
    await task.catch(() => {});
  }
}

// Both interactive requests and background jobs resolve account settings on
// the server. Client-supplied model names, keys and billing flags are ignored.
export function workspaceModels(pool, options = {}) {
  const { env = process.env, dailyLimit = 120, invoke = callModel } = options;
  const platform = { ...modelStatus };
  if (options.model) platform.model = options.model;
  if (options.demo !== undefined) platform.mode = options.demo ? 'demo' : 'live';
  const settings = createModelSettings(pool, env, platform, options.modelFetch);

  async function select(client, workspace, expectedRevision) {
    const target = await settings.resolve(client, workspace, expectedRevision);
    if (!target.personal && target.status.mode === 'live') await requirePoints(client, workspace);
    return target;
  }

  // Check the selection and quota before a streaming route sends its headers.
  async function prepare(workspace, action, run) {
    const { target, sequence } = await transaction(pool, workspace, async client => {
      const target = await select(client, workspace, run ? run.input.modelRevision ?? null : undefined);
      // Local Codex uses the signed-in account's own allowance. Keep its
      // usage history, but do not charge it against either API mode's limit.
      if (!target.personal?.localCodex) {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`quota/${workspace}`]);
        const total = await client.query(`SELECT count(*),min(created_at) + interval '24 hours 5 seconds' AS available FROM usage_events WHERE workspace_id=$1
          AND action <> 'model-test' AND created_at > now()-interval '24 hours'
          AND units->>'codex' IS DISTINCT FROM 'true'`, [workspace]);
        if (Number(total.rows[0].count) >= dailyLimit) throw new HttpError(429, '最近 24 小时的模型调用次数已达上限。', {
          quotaReset: total.rows[0].available?.toISOString(),
        });
      }
      const log = await client.query(`INSERT INTO usage_events(workspace_id,run_id,model,action,units)
        VALUES($1,$2,$3,$4,$5) RETURNING sequence`, [workspace, run?.id, target.status.model || 'demo', action,
        json({ requests: 1, personal: Boolean(target.personal), codex: Boolean(target.personal?.localCodex) })]);
      return { target, sequence: log.rows[0].sequence };
    });
    const personal = target.personal;
    const units = { requests: 1, personal: Boolean(personal), codex: Boolean(personal?.localCodex), providerCalls: 0, inputTokens: 0, outputTokens: 0 };
    return async (input, parameters) => {
      try {
        return await invoke(action, input, {
          ...parameters, personal, meter: personal ? undefined : meterModel(pool, workspace, action, env),
          onUsage(data) {
            units.providerCalls++;
            units.inputTokens += Number(data.prompt_tokens) || 0;
            units.outputTokens += Number(data.completion_tokens) || 0;
          },
        });
      } finally {
        if (units.providerCalls) await transaction(pool, workspace, client => client.query(
          'UPDATE usage_events SET units=$3 WHERE workspace_id=$1 AND sequence=$2', [workspace, sequence, json(units)]));
      }
    };
  }
  return { routes: settings.routes, select, prepare };
}
