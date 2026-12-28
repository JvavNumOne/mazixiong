import { randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { HttpError } from './database.mjs';
import { mediaKind } from '../public/drama/production.js';
import { imageSize } from '../public/drama/output.js';
import { projectVideo } from '../public/drama/vod.js';
import { localCodexWorkspace } from './model-settings.mjs';
import { normalizeModelBaseUrl, mediaFetch, vodFetch, mpsFetch } from './model-transport.mjs';
import { mediaRoot, writePrivate, imageLimit, videoLimit } from './drama-files.mjs';

import { vodBase, vodSettings, generateVod, generateVoice } from './drama-tencent.mjs';

const ark = 'https://ark.cn-beijing.volces.com/api/v3';
const kinds = ['image', 'video'];
const enabled = (env, workspace) => workspace && localCodexWorkspace(env) === workspace;
const forbidden = () => new HttpError(403, '请使用本机账号版的短剧工作台。');
const stale = () => new HttpError(409, '媒体配置已变更，请刷新工作台后核对服务商。');
const binding = (workspace, kind, profile) =>
  Buffer.from(
    JSON.stringify([
      workspace,
      kind,
      profile.provider,
      profile.baseUrl,
      profile.model,
      profile.revision,
      ...(profile.provider === 'tencent' ? [profile.region, profile.subAppId, profile.version] : []),
    ]),
  );

async function localKey(env, workspace, create) {
  const dir = mediaRoot(env, workspace);
  const path = join(dir, 'media.key');
  if (create) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(path, randomBytes(32), { flag: 'wx', mode: 0o600 }).catch((e) => {
      if (e.code !== 'EEXIST') throw e;
    });
  }
  return readFile(path);
}
function decrypt(key, workspace, kind, profile) {
  try {
    const bytes = Buffer.from(profile.sealed, 'base64');
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    cipher.setAAD(binding(workspace, kind, profile));
    cipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString('utf8');
  } catch {
    throw new HttpError(409, '本机媒体密钥不可用，请重新填写 API Key。');
  }
}
async function read(env, workspace) {
  if (!enabled(env, workspace)) throw forbidden();
  try {
    return JSON.parse(await readFile(join(mediaRoot(env, workspace), 'providers.json'), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw e;
  }
}
function describe(data) {
  return Object.fromEntries(
    kinds.map((kind) => {
      if (!data[kind]) return [kind, null];
      const { sealed, ...profile } = data[kind];
      return [kind, profile];
    }),
  );
}
export async function mediaProviders(env, workspace) {
  return enabled(env, workspace) ? describe(await read(env, workspace)) : null;
}
export async function saveProviders(env, workspace, settings) {
  const old = await read(env, workspace);
  const next = {};
  for (const kind of kinds) {
    const p = settings?.[kind];
    if ((p?.revision ?? null) !== (old[kind]?.revision ?? null)) throw stale();
    if (p?.provider === 'local') continue;
    const provider = p?.provider;
    if (!['ark', 'ark-relay', 'openai', 'tencent'].includes(provider)) throw new HttpError(400, '请选择服务商协议。');
    const vod = provider === 'tencent';
    const baseUrl = vod ? vodBase : provider === 'ark' ? ark : normalizeModelBaseUrl(p.baseUrl);
    if (
      baseUrl.length > 1024 ||
      /\/(images\/generations|videos|contents\/generations\/tasks|chat\/completions)$/iu.test(baseUrl)
    )
      throw new HttpError(400, '请填写基础地址，去掉具体接口路径。');
    const model = typeof p.model === 'string' ? p.model.trim() : '';
    if (!model || model.length > 200 || /\p{C}/u.test(model))
      throw new HttpError(400, '请填写模型 ID 或推理接入点 ID。');
    const profile = { provider, baseUrl, model };
    if (kind === 'video') {
      const max = Number(p.max);
      if (
        !Number.isInteger(max) ||
        max < 1 ||
        max > 120 ||
        !['first', 'text', 'reference'].includes(p.mode) ||
        (provider === 'openai' && p.mode === 'reference')
      )
        throw new HttpError(400, '请核对视频时长上限和参考图模式。');
      Object.assign(profile, { max, mode: p.mode });
    } else {
      const size = String(p.size || '').trim();
      if (!vod && !/^(?:auto|[124]K|[1-9]\d{2,3}x[1-9]\d{2,3})$/u.test(size))
        throw new HttpError(400, '请核对图片尺寸，如 2K 或 1024x1536。');
      profile.size = size;
    }
    const previous = old[kind];
    const same = previous?.provider === provider && previous.baseUrl === baseUrl;
    let apiKey = vod ? vodSettings(p, profile, kind) : typeof p.apiKey === 'string' ? p.apiKey.trim() : '';
    if (vod && kind === 'video' && p.useImageKey === true) {
      if (
        next.image?.provider !== 'tencent' ||
        next.image.region !== profile.region ||
        next.image.subAppId !== profile.subAppId
      )
        throw new HttpError(400, '请先核对生图和视频的腾讯云地域与应用 ID。');
      apiKey = decrypt(await localKey(env, workspace), workspace, 'image', next.image);
    }
    if (vod && !apiKey && !same) throw new HttpError(400, '首次配置腾讯云请填写 SecretId 和 SecretKey。');
    if (!apiKey && !same) throw new HttpError(400, '首次配置或更换服务地址、协议后，请填写对应的 API Key。');
    if (!apiKey && Object.keys(profile).every((k) => previous[k] === profile[k])) {
      next[kind] = previous;
      continue;
    }
    const key = await localKey(env, workspace, !!apiKey);
    if (!apiKey) apiKey = decrypt(key, workspace, kind, previous);
    if (!/^[!-~]{1,4096}$/u.test(apiKey)) throw new HttpError(400, '请检查 API Key 是否包含空格或换行。');
    profile.revision = randomUUID();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(binding(workspace, kind, profile));
    profile.sealed = Buffer.concat([iv, cipher.update(apiKey, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString(
      'base64',
    );
    next[kind] = profile;
  }
  const dir = mediaRoot(env, workspace);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writePrivate(join(dir, 'providers.json'), JSON.stringify(next));
  return describe(next);
}

export async function providerSpec(env, workspace, body) {
  const kind = body.action === 'voice' ? 'video' : mediaKind(body.action);
  const media = (await mediaProviders(env, workspace))?.[kind];
  if (!media || media.revision !== body.profile?.revision) throw stale();
  return { model: media.model, media };
}

export async function runProvider(env, workspace, profile, input) {
  const kind = input.kind === 'voice' ? 'video' : input.kind;
  const stored = (await read(env, workspace))[kind];
  if (!stored || stored.revision !== profile.revision) throw stale();
  const apiKey = decrypt(await localKey(env, workspace), workspace, kind, stored);
  // Authenticate the saved configuration first. A project can only choose a
  // fixed VOD model, never change the destination or credential binding.
  const target = input.kind === 'video' ? projectVideo(stored, profile.continuation) : stored;
  return generateRemote(target, apiKey, input);
}

const taskId = (id) => {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,256}$/u.test(id))
    throw new HttpError(502, '未收到有效视频任务编号，请核对中转站协议。');
  return id;
};
export async function generateRemote(
  profile,
  apiKey,
  input,
  request = input.kind === 'voice' ? mpsFetch : profile.provider === 'tencent' ? vodFetch : mediaFetch,
) {
  if (input.kind === 'voice') {
    if (profile.provider !== 'tencent') throw new HttpError(400, '请先配置腾讯云视频模型。');
    return generateVoice(apiKey, input, request);
  }
  if (profile.provider === 'tencent') return generateVod(profile, apiKey, input, request);
  const { signal, kind, duration, landscape, resumeId, onQueued, report, refs, previous, load } = input;
  const openai = profile.provider === 'openai';
  const prompt = [input.prompt, input.negative && '避免：' + input.negative].filter(Boolean).join('\n');
  async function send(path, data, binary = false) {
    const headers = { authorization: 'Bearer ' + apiKey };
    let body;
    if (data instanceof FormData) {
      const form = new Response(data);
      headers['content-type'] = form.headers.get('content-type');
      body = Buffer.from(await form.arrayBuffer());
    } else if (data) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(data);
    }
    const res = await request(profile.baseUrl + path, {
      signal,
      method: data ? 'POST' : 'GET',
      headers,
      body,
      limit: binary ? videoLimit : 18 * 1024 * 1024,
    });
    if (!res.ok) {
      const reason = [401, 403].includes(res.status)
        ? '请检查 API Key 和模型权限。'
        : res.status === 429
          ? '请求限流或额度不足。'
          : '请检查接口协议、模型 ID、时长或尺寸。';
      throw new HttpError(502, '媒体服务返回 ' + res.status + '，' + reason);
    }
    if (binary) return Buffer.from(await res.arrayBuffer());
    return res.json().catch(() => {
      throw new HttpError(502, '媒体接口没有返回有效 JSON，请检查基础地址。');
    });
  }
  async function download(url, limit) {
    if (typeof url !== 'string') throw new HttpError(502, '生成结果缺少下载地址，请核对接口协议。');
    const res = await request(url, { download: true, method: 'GET', signal, limit });
    if (!res.ok) throw new HttpError(502, '生成结果下载失败，请检查任务状态。');
    return Buffer.from(await res.arrayBuffer());
  }
  if (kind === 'image') {
    const result = await send('/images/generations', {
      model: profile.model,
      prompt,
      size: imageSize(profile, input.format),
      ...(openai ? { n: 1 } : { response_format: 'url' }),
    });
    const item = result?.data?.[0];
    return item?.b64_json ? Buffer.from(item.b64_json, 'base64') : download(item?.url, imageLimit);
  }

  const path = openai ? '/videos' : '/contents/generations/tasks';
  let id = resumeId && taskId(resumeId);
  if (!id) {
    const first = previous || refs.find((v) => v.file)?.file;
    const files =
      profile.mode === 'text'
        ? []
        : profile.mode === 'first'
          ? first
            ? [{ file: first }]
            : []
          : [
              ...(previous ? [{ file: previous, label: '上一段尾帧，延续位置、光线和动作' }] : []),
              ...refs.filter((v) => v.file),
            ];
    if (!files.length && profile.mode !== 'text')
      throw new HttpError(409, '本段缺少参考图。请生成或上传本段图片，或选择纯文字模式。');
    if (files.length > 9) throw new HttpError(400, '当前多图模式最多传入 9 张图，含连续段尾帧。请精简本段出镜角色。');
    let data;
    if (openai) {
      data = new FormData();
      data.set('model', profile.model);
      data.set('prompt', prompt);
      data.set('seconds', String(duration));
      data.set(
        'size',
        input.format ? input.format.width + 'x' + input.format.height : landscape ? '1280x720' : '720x1280',
      );
      if (first && files.length) {
        const blob = await load(first, first === previous);
        data.set('input_reference', blob, 'reference.' + blob.type.split('/')[1]);
      }
    } else {
      const names = files.map((v, i) => v.label && '图' + (i + 1) + '：' + v.label).filter(Boolean);
      const content = [{ type: 'text', text: [prompt, ...names].join('\n') }];
      let size = Buffer.byteLength(prompt);
      for (const { file } of files) {
        const blob = await load(file, file === previous);
        size += Math.ceil((blob.size * 4) / 3);
        if (size > 60 * 1024 * 1024) throw new HttpError(400, '本段图片合计过大，请压缩后再提交。');
        const url = 'data:' + blob.type + ';base64,' + Buffer.from(await blob.arrayBuffer()).toString('base64');
        content.push({
          type: 'image_url',
          role: profile.mode === 'first' ? 'first_frame' : 'reference_image',
          image_url: { url },
        });
      }
      const adaptive = profile.mode === 'first' && /seedance[-.]2[-.][56]/iu.test(profile.model);
      data = {
        model: profile.model,
        content,
        duration,
        ratio: adaptive ? 'adaptive' : input.format?.ratio || (landscape ? '16:9' : '9:16'),
        return_last_frame: true,
      };
      if (input.format) data.resolution = input.format.resolution.toLowerCase();
    }
    id = taskId((await send(path, data))?.id);
    await onQueued(id);
  }
  report('等待视频服务完成任务');
  while (true) {
    signal.throwIfAborted();
    const result = await send(path + '/' + id);
    if (['succeeded', 'completed'].includes(result?.status)) {
      report('正在保存生成视频');
      if (openai) return send(path + '/' + id + '/content', null, true);
      const bytes = await download(result.content?.video_url, videoLimit);
      if (result.content?.last_frame_url && input.saveFrame)
        await input.saveFrame(await download(result.content.last_frame_url, imageLimit));
      return bytes;
    }
    if (['failed', 'cancelled', 'canceled', 'expired'].includes(result?.status))
      throw new HttpError(502, '远程视频任务已失败或过期，请在服务商控制台核对原因后重试。');
    if (!['queued', 'pending', 'running', 'in_progress'].includes(result?.status))
      throw new HttpError(502, '视频任务状态无法识别，请核对中转站协议。');
    await delay(5000, null, { signal });
  }
}
