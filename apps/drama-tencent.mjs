import { createHash, createHmac } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { HttpError } from './database.mjs';
import { imageLimit, videoLimit } from './drama-files.mjs';
import { imageSize, vodVideoInput } from '../public/drama/output.js';
import { voiceError, voiceSupport } from '../public/drama/voices.js';
import { vodRule, videoError, portraitSupport } from '../public/drama/vod.js';

const host = 'vod.tencentcloudapi.com';
export const vodBase = 'https://' + host;
const invalid = (message) => {
  throw new HttpError(400, message);
};
const failed = (message) => {
  throw new HttpError(502, message);
};

export function vodSettings(p, profile, kind) {
  const value = (...names) => String(names.map((k) => p[k]).find((v) => v != null) ?? '').trim();
  const region = value('region', 'VOD_REGION');
  const app = value('subAppId', 'VOD_SUB_APP_ID', 'OD_SUB_APP_ID');
  const version = value('version');
  if (!/^[a-z]{2,8}-[a-z][a-z0-9-]{1,45}$/u.test(region)) invalid('请填写腾讯云地域代码，如 ap-guangzhou。');
  if (!/^[1-9]\d{0,15}$/u.test(app) || !Number.isSafeInteger(Number(app))) invalid('请填写有效的数字点播应用 ID。');
  if (![profile.model, version].every((v) => /^[a-zA-Z0-9._-]{1,80}$/u.test(v)))
    invalid('请按点播文档填写模型名称和版本。');
  Object.assign(profile, { region, subAppId: Number(app), version });
  if (kind === 'video') {
    const resolution = p.resolution || 'auto',
      audio = p.audio || 'auto';
    if (
      !['auto', '540P', '720P', '768P', '1080P', '2K', '4K'].includes(resolution) ||
      !['auto', 'Enabled', 'Disabled'].includes(audio)
    )
      invalid('请核对视频分辨率与音频设置。');
    Object.assign(profile, { resolution, audio });
    const rule = vodRule(profile);
    if (rule) {
      profile.max = rule.max;
      if (!rule.modes.includes(profile.mode)) profile.mode = rule.modes[0];
      if (resolution !== 'auto' && !rule.sizes.includes(resolution)) invalid('所选模型不支持这个默认分辨率。');
    }
  } else if (!['auto', '720P', '1K', '2K', '4K'].includes(profile.size)) invalid('请按点播模型选择图片分辨率。');
  const secretId = value('secretId', 'SECRET_ID'),
    secretKey = value('secretKey', 'SECRET_KEY');
  if (!secretId && !secretKey) return '';
  if (!/^[A-Za-z0-9_-]{1,160}$/u.test(secretId) || !/^[A-Za-z0-9+/=_-]{1,256}$/u.test(secretKey))
    invalid('请成对填写腾讯云 SecretId 和 SecretKey。');
  return JSON.stringify({ secretId, secretKey });
}

// TC3 signs the exact UTF-8 bytes subsequently sent to the fixed Tencent service host.
const sha = (data) => createHash('sha256').update(data).digest('hex');
const mac = (key, data) => createHmac('sha256', key).update(data).digest();
function sign({ secretId, secretKey }, region, action, body, service = 'vod') {
  const host = service + '.tencentcloudapi.com';
  const timestamp = Math.floor(Date.now() / 1000);
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const type = 'application/json; charset=utf-8';
  const signed = 'content-type;host;x-tc-action';
  const canonical = [
    'POST',
    '/',
    '',
    'content-type:' + type,
    'host:' + host,
    'x-tc-action:' + action.toLowerCase(),
    '',
    signed,
    sha(body),
  ].join('\n');
  const scope = date + '/' + service + '/tc3_request';
  const digest = ['TC3-HMAC-SHA256', timestamp, scope, sha(canonical)].join('\n');
  const key = mac(mac(mac('TC3' + secretKey, date), service), 'tc3_request');
  return {
    'content-type': type,
    'x-tc-action': action,
    'x-tc-version': service === 'mps' ? '2019-06-12' : '2018-07-17',
    ...(service === 'vod' ? { 'x-tc-region': region } : {}),
    'x-tc-timestamp': String(timestamp),
    authorization:
      'TC3-HMAC-SHA256 Credential=' +
      secretId +
      '/' +
      scope +
      ', SignedHeaders=' +
      signed +
      ', Signature=' +
      mac(key, digest).toString('hex'),
  };
}
async function videoFiles(profile, input, { files, video, error }) {
  if (profile.mode === 'text') return [];
  if (error) invalid(error);
  if (!files.length && !video) invalid('本段缺少参考图。请先生成或上传。');
  let size = 0;
  const list = [];
  for (const { file, tail } of files) {
    const blob = await input.load(file, !!tail);
    size += blob.size;
    if (size > 7 * 1024 * 1024) invalid('腾讯云直传图片合计上限 7 MB，请压缩图片或改用首帧模式。');
    if (!/^image\/(jpeg|png|webp)$/u.test(blob.type)) invalid('腾讯云需要 JPG、PNG 或 WebP 参考图。');
    list.push({
      Type: 'Base64',
      Category: 'Image',
      Usage: profile.mode === 'first' ? 'FirstFrame' : 'Reference',
      Base64: Buffer.from(await blob.arrayBuffer()).toString('base64'),
    });
  }
  for (const { file } of input.voices || []) {
    const blob = await input.loadVoice(file);
    if (!blob.size || blob.type !== 'audio/mpeg' || blob.size > 200000) invalid('请检查角色参考音频。');
    size += blob.size;
    if (size > 7 * 1024 * 1024) invalid('腾讯云直传参考图与音频合计上限 7 MB，请压缩参考图。');
    list.push({
      Type: 'Base64',
      Category: 'Audio',
      Usage: 'Reference',
      Base64: Buffer.from(await blob.arrayBuffer()).toString('base64'),
    });
  }
  if (video) {
    const budget = 7 * 1024 * 1024 - size;
    const clip = await input.loadVideo(video, budget);
    if (!Buffer.isBuffer(clip) || clip.length > budget || clip.toString('ascii', 4, 8) !== 'ftyp')
      invalid('上段视频无法在 7 MB 直传限制内使用，请检查文件或减少参考图。');
    list.push({ Type: 'Base64', Category: 'Video', Usage: 'Reference', Base64: clip.toString('base64') });
  }
  return list;
}

// A provider message can include a signed URL, user input or credentials.
// Translate known errors and keep raw messages out of persisted job state.
const taskHints = new Map([
  ['RequestLimitExceeded', '已达并发上限，请稍后重试。'],
  ['InvalidParameter.VoilationContent', '提示词未通过内容审核，请检查本段内容。'],
  ['InvalidParameter.ViolationContent', '提示词未通过内容审核，请检查本段内容。'],
  ['ContentModerationFailed', '内容审核未通过，请检查提示词和参考图。'],
  ['InvalidParameter.MediaFormat', '素材格式不受支持，请检查参考图。'],
  ['InvalidParameter', '参数不符合模型要求，请核对参考图数量、时长和画面规格。'],
  ['InvalidParameterValue', '参数值不受支持，请核对模型版本、时长和画面规格。'],
  ['FailedOperation', '服务繁忙，请稍后重试。'],
  ['InternalError', '服务内部错误，请稍后重试。'],
  ['ResourceInsufficient', '资源不足，请检查点播资源和额度。'],
  ['ResourceNotFound', '资源不存在，请检查模型和输入素材。'],
  ['OperationCanceled', '任务已取消。'],
  ['ModelGenerateFailed', '模型生成失败，请核对输入素材后重试。'],
  ['TaskTimeout', '任务已超时，请稍后重试。'],
]);
function taskFailure(label, task) {
  const code = Number(task.ErrCode);
  const ext = taskHints.has(task.ErrCodeExt) ? task.ErrCodeExt : '';
  const detail = [Number.isSafeInteger(code) && code !== 0 ? code : null, ext].filter(Boolean).join(' · ');
  const limit = String(task.Message || '').match(
    /number of images and elements exceeds the limit,\s*max number is (\d{1,3})\b/i,
  );
  const inputs = task.Input?.FileInfos;
  const count = Array.isArray(inputs) ? inputs.filter((f) => !f?.Category || f.Category === 'Image').length : null;
  const hint = limit
    ? '参考图和主体合计最多 ' +
      limit[1] +
      ' 个' +
      (Number.isInteger(count) ? '，本次提交 ' + count + ' 张图' : '') +
      (inputs?.some?.((f) => f?.Category === 'Video') ? '，请检查混合素材总数。' : '，尾帧也计入上限。')
    : taskHints.get(ext) || '请在腾讯云点播核对任务详情。';
  return '远程' + label + '任务已失败。腾讯云点播' + (detail ? '（' + detail + '）' : '') + '：' + hint;
}

export async function generateVod(profile, sealedInput, input, request) {
  const credentials = JSON.parse(sealedInput);
  const { signal, kind, report } = input;
  const video = kind === 'video',
    type = video ? 'AigcVideoTask' : 'AigcImageTask';
  const label = video ? '视频' : '图片';
  async function api(action, params) {
    const body = JSON.stringify({ SubAppId: profile.subAppId, ...params });
    if (Buffer.byteLength(body) > 10 * 1024 * 1024) invalid('腾讯云请求超过 10 MB，请缩小参考图。');
    const polling = action === 'DescribeTaskDetail';
    let res;
    try {
      res = await request(vodBase + '/', {
        signal,
        method: 'POST',
        body,
        headers: sign(credentials, profile.region, action, body),
        limit: 2 * 1024 * 1024,
      });
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof HttpError)) throw error;
      failed((polling ? '查询腾讯云任务失败，重试将接续原任务。' : '连接腾讯云点播失败。') + error.message);
    }
    if (!res.ok) failed('腾讯云点播请求失败（HTTP ' + res.status + '），请检查服务权限和限流。');
    const data = (await res.json().catch(() => null))?.Response;
    if (!data) failed('腾讯云未返回有效任务信息。');
    if (data.Error) {
      const code = String(data.Error.Code);
      const hint = /AuthFailure|Unauthorized/.test(code)
        ? '请核对密钥、地域、应用 ID 和点播权限。'
        : /Limit|Quota/.test(code)
          ? '请检查额度或稍后重试。'
          : '请核对模型名称、版本、参考图模式、时长和分辨率。';
      const reason =
        /^(?:AuthFailure|UnauthorizedOperation|InvalidParameter(?:Value)?|LimitExceeded|RequestLimitExceeded|ResourceUnavailable|ResourceNotFound|ResourceInsufficient|FailedOperation|UnsupportedOperation|InternalError|MissingParameter|InvalidAction)(?:\.[A-Za-z0-9]{1,40})?$/u.test(
          code,
        ) && ![credentials.secretId, credentials.secretKey].some((v) => v && code.includes(v))
          ? '（' + code + '）'
          : '';
      failed(
        (polling ? '腾讯云任务查询失败' : '腾讯云提交失败') +
          reason +
          '。' +
          hint +
          (!polling && input.voices?.length ? ' 本次含参考音频，请核对点播模型是否支持音频直传。' : '') +
          (/^[a-f0-9-]{36}$/i.test(data.RequestId) ? ' 请求 ID ' + data.RequestId : ''),
      );
    }
    return data;
  }
  let id = input.resumeId;
  if (!id) {
    if (video) {
      const voiceIssue = voiceError(profile, input.voices);
      if (voiceIssue) invalid(voiceIssue);
      const error = videoError(profile, input.duration, input.format?.resolution || profile.resolution);
      if (error) invalid(error + '，请检查视频模型和分段设置。');
    }
    const plan = video ? vodVideoInput(profile, input) : null;
    const files = video ? await videoFiles(profile, input, plan) : [];
    if (!video && input.portraitFile) {
      if (!portraitSupport(profile)) invalid('当前生图模型未启用同角色参考。');
      const picture = await input.load(input.portraitFile, false);
      if (!/^image\/(jpeg|png|webp)$/u.test(picture.type) || !picture.size || picture.size > 7 * 1024 * 1024)
        invalid('同角色参考图需要 7 MB 以内的 JPG、PNG 或 WebP 文件。');
      // Image FileInfos has no video Usage field. OG ReferenceType=mask
      // is only for masks and must not be set for identity references.
      files.push({ Type: 'Base64', Base64: Buffer.from(await picture.arrayBuffer()).toString('base64') });
    }
    const out = { StorageMode: 'Temporary' };
    if (!video || profile.mode !== 'first')
      out.AspectRatio = input.format?.ratio || (input.landscape ? '16:9' : '9:16');
    const resolution = video ? input.format?.resolution || profile.resolution : imageSize(profile, input.format);
    if (resolution && resolution !== 'auto') out.Resolution = resolution;
    if (video) {
      out.Duration = input.duration;
      if (voiceSupport(profile)) out.AudioGeneration = 'Enabled';
      else if (profile.audio && profile.audio !== 'auto') out.AudioGeneration = profile.audio;
    }
    const data = await api('Create' + type, {
      ModelName: profile.model,
      ModelVersion: profile.version,
      Prompt: plan?.prompt ?? input.prompt,
      ...(input.negative ? { NegativePrompt: input.negative } : {}),
      ...(files.length ? { FileInfos: files } : {}),
      OutputConfig: out,
    });
    id = data.TaskId;
  }
  if (typeof id !== 'string' || !/^[A-Za-z0-9_.-]{1,256}$/u.test(id))
    failed('腾讯云没有返回可用的任务编号，请先在点播控制台核对任务。');
  if (!input.resumeId) await input.onQueued(id);
  report('等待腾讯云生成' + label);
  while (true) {
    signal.throwIfAborted();
    const data = await api('DescribeTaskDetail', { TaskId: id });
    const task = data[type],
      status = task?.Status || data.Status;
    if (['WAITING', 'PROCESSING'].includes(status)) {
      await delay(5000, null, { signal });
      continue;
    }
    if (status !== 'FINISH' || !task) failed('腾讯云任务状态未能确认，重试将继续查询原任务。');
    if (Number(task.ErrCode || 0) !== 0 || task.ErrCodeExt) failed(taskFailure(label, task));
    const files = task.Output?.FileInfos;
    const url = files?.find(
      (f) => f.FileUrl && (!video || !['image_url', 'point_url', 'mesh_url'].includes(f.UsageType)),
    )?.FileUrl;
    if (!url) failed('腾讯云未返回可下载的' + label + '，请在点播控制台检查结果。');
    report('正在保存腾讯云' + label);
    try {
      const res = await request(url, { download: true, method: 'GET', signal, limit: video ? videoLimit : imageLimit });
      if (res.ok) return Buffer.from(await res.arrayBuffer());
    } catch {
      signal.throwIfAborted();
    }
    failed('腾讯云已生成' + label + '，下载失败。请检查网络、代理或临时链接有效期，重试将重新获取原任务结果。');
  }
}

// Only request a preview. A temporary MPS VoiceId isn't a Vidu voice ID.
export async function generateVoice(key, input, request) {
  const { signal, report, text, prompt } = input;
  const credentials = JSON.parse(key);
  async function api(action, params) {
    const body = JSON.stringify(params);
    const res = await request('https://mps.tencentcloudapi.com/', {
      signal,
      method: 'POST',
      body,
      headers: sign(credentials, null, action, body, 'mps'),
      limit: 256 * 1024,
    });
    const data = res.ok && (await res.json().catch(() => null))?.Response;
    if (!data || data.Error)
      failed(
        '腾讯云 MPS 音色设计请求失败，请确认已开通媒体处理并授权 DesignVoiceAsync 和 DescribeDesignTask，核对额度与试听文本。',
      );
    return data;
  }
  let id = input.resumeId;
  if (!id) {
    const result = await api('DesignVoiceAsync', {
      Prompt: prompt,
      Text: text,
      ExtParam: JSON.stringify({ engine: 'minimax' }),
    });
    id = result.TaskId;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_.-]{1,256}$/.test(id))
      failed('腾讯云 MPS 未返回音色任务编号，请先核对任务。');
    await input.onQueued(id);
  }
  report('等待腾讯云 MPS 设计音色');
  while (true) {
    signal.throwIfAborted();
    const data = await api('DescribeDesignTask', { TaskId: id });
    if (data.Status === 'fail') failed('远程音色任务已失败。请在腾讯云 MPS 检查描述、试听台词与额度。');
    if (data.Status === 'processing' || Number(data.ErrorCode) === 100) {
      await delay(3000, null, { signal });
      continue;
    }
    if (data.Status !== 'success' || Number(data.ErrorCode) !== 0 || !data.AudioUrl)
      failed('音色结果尚未确认，重试将继续查询原任务。');
    report('正在保存试听样音');
    try {
      const res = await request(data.AudioUrl, { download: true, method: 'GET', signal, limit: 4 * 1024 * 1024 });
      if (res.ok) return Buffer.from(await res.arrayBuffer());
    } catch {
      signal.throwIfAborted();
    }
    failed('样音下载失败，重试将继续获取原任务结果。');
  }
}
