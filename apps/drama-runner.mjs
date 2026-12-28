import { adaptation, signatureFor, mediaKind, selectedFile, assetsInUse, portraitLinks, imageGroups, scriptSettings } from '../public/drama/production.js';
import { projectFormat, resolutions, videoBatch, movieVideoBatch, previewVodShot } from '../public/drama/output.js';
import { vodRule, videoError, videoBounds, projectVideo, usesVideo, portraitSupport } from '../public/drama/vod.js';
import {
  taskPlan,
  tracker,
  promptCalls,
  analysisProgress,
  maxTextConcurrency,
  maxImageConcurrency,
  referenceBatch,
  pendingReferences,
} from '../public/drama/adaptation.js';
import { HttpError } from './database.mjs';
import { dramaTask } from './drama.mjs';
import { mediaSpec, runMedia } from './drama-media.mjs';
import { voicePlan, roleName, bindVoice, validVoicePeriod, voiceCost } from '../public/drama/voices.js';
import { prepareVoice } from './drama-audio.mjs';
import { saveMediaFile } from './drama-files.mjs';
import { providerSpec, mediaProviders, runProvider } from './drama-cloud.mjs';
import { randomUUID } from 'node:crypto';
import { prepareOrganization, applyOrganization } from './drama-organize.mjs';

const titles = {
  voice: 'AI 设计音色',
  organize: 'AI 整理角色与场景',
  extract: '全文分析',
  analyze: '剧本分段',
  prompts: '视频提示词',
  regen: '重写单段提示词',
  batchRun: '批量生成',
  image: '生成参考图',
  episodeImages: '生成本集参考图',
  clip: '生成视频',
  allClips: '批量生成视频',
  movieClips: '全片生成视频',
};

export async function bindModel(client, models, workspace, spec) {
  if (mediaKind(spec.action) || spec.action === 'voice') return;
  const { revision, status } = await models.select(client, workspace);
  if (status.mode !== 'live') throw new HttpError(409, '请先在小说页配置写作模型。');
  spec.modelRevision = revision;
  spec.model = status.model || status.provider;
}

function context(row, spec) {
  const s = row.project;
  if (spec.action === 'voice') {
    const historyKey = '音色 · ' + spec.model;
    const timer = tracker({ counts: { voice: 1 } }, s.durations?.[historyKey] || {});
    return { s, historyKey, timer };
  }
  if (spec.action === 'organize') {
    const organization = prepareOrganization(s, spec);
    const historyKey = '文字 · ' + spec.model;
    const timer = tracker(organization.plan, s.durations?.[historyKey] || {});
    return { s, historyKey, timer, organization };
  }
  const project = { ...spec.source, chapterText: [], episodes: [] };
  for (const [n, i] of s.ids.entries()) {
    const chapter = row.snapshot.selected[n];
    if (!chapter?.body?.trim() || chapter.id !== row.snapshot.order[i])
      throw new HttpError(409, '导入的章节与原文快照不匹配，请核对项目。');
    project.chapterText[i] = chapter.body;
    project.episodes[i] = { title: chapter.title };
  }
  if (spec.action === 'extract' && s.pending && s.pending.signature !== signatureFor(s, project))
    throw new HttpError(409, '原文或设定已变化，未覆盖已保存的分析。请恢复原设定再继续。');
  const cap = (e) => {
    const { limit } = scriptSettings(e);
    return limit >= (spec.min ?? 1) && (!spec.durations || spec.durations.includes(limit))
      ? Math.min(spec.max, limit)
      : spec.max;
  };
  const historyKey = spec.media
    ? (mediaKind(spec.action) === 'image' ? '生图' : '视频') + ' · ' + spec.model
    : '文字 · ' + spec.model;
  const pendingImages =
    spec.action === 'episodeImages' ? pendingReferences(s, spec.imageIndices, spec.imageVersions) : undefined;
  const plan = taskPlan(spec.action, s, project, cap, spec.concurrency ?? 1, pendingImages?.length);
  if (pendingImages && spec.portraitLinks)
    plan.waves.image = imageGroups(pendingImages, spec.concurrency, spec.portraitLinks, row.progress?.mediaIds).length;
  if (spec.clipIndices) {
    plan.counts.video = spec.clipIndices.filter((i) => !selectedFile(s.episodes[s.ep].mod[i])).length;
  }
  if (spec.movieIndices) {
    plan.counts.video = spec.movieIndices.reduce((sum, {episode,indices}) =>
      sum + indices.filter(i => !selectedFile(s.episodes[episode].mod[i])).length, 0);
  }
  if (spec.action !== 'extract') plan.before = row.progress?.completed || 0;
  const done = plan.before && ['analyze', 'regen', 'image', 'clip'].includes(spec.action);
  if (done) plan.counts = {};
  const timer = tracker(plan, s.durations?.[historyKey] || {});
  return { s, project, cap, historyKey, timer, done, pendingImages };
}

function jobWidth(action, concurrency) {
  const max = action === 'episodeImages' ? maxImageConcurrency : maxTextConcurrency;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > max)
    throw new HttpError(400, '并发数须为 1 到 ' + max + ' 之间的整数。');
  return ['extract', 'organize', 'batchRun', 'prompts', 'episodeImages'].includes(action) ? concurrency : 1;
}

// Only an explicit change on resume/retry can resize a submitted job.
// The manuscript, signature, IDs, ordered caches and previous timings stay put.
export function resizeJob({ spec, progress }, source, requested) {
  spec.concurrency = jobWidth(spec.action, requested);
  const { timer } = context({ ...source, progress }, spec);
  Object.assign(progress, timer.view(), {
    elapsed: progress.elapsed,
    concurrency: spec.concurrency,
    runningLabels: [],
  });
}
export async function planJob(client, models, env, workspace, row, body) {
  const { action, source, max = 15, concurrency = 1 } = body;
  const width = jobWidth(action, concurrency);
  const s = row.project;
  if (
    !Object.hasOwn(titles, action) ||
    typeof action !== 'string' ||
    typeof source?.title !== 'string' ||
    !source.title.trim() ||
    !Number.isInteger(max) ||
    max < 1 ||
    max > 120 ||
    !s?.ids.includes(s.ep) ||
    !row.snapshot
  )
    throw new HttpError(400, '请先导入小说并选择有效的生成任务。');
  if (action !== 'extract' && !s.bible) throw new HttpError(409, '请先完成全文分析。');
  if (action === 'batchRun' && (!s.locked || !Array.isArray(s.arm) || s.arm.some((i) => !s.ids.includes(i))))
    throw new HttpError(409, '请先确认全剧资料和所选剧集。');
  if (['prompts', 'regen', 'clip', 'allClips'].includes(action) && !s.episodes[s.ep].plan?.[s.index])
    throw new HttpError(409, '请先生成本集剧本并选择分段。');
  const spec = {
    action,
    ...(action === 'organize' ? { organizeId: randomUUID() } : {}),
    title: titles[action],
    concurrency: width,
    max,
    source: { title: source.title, genre: source.genre, world: source.world },
  };
  if (action === 'episodeImages') {
    const { indices, versions } = referenceBatch(s);
    const selected = body.imageIndices;
    const requested = body.imageVersions;
    if (!indices.length && requested === undefined) throw new HttpError(409, '本集没有待生成的参考图。');
    if (!Array.isArray(selected) || !selected.length) throw new HttpError(400, '请至少勾选一张待生成的参考图。');
    // Existing images require an explicit, matching version for every selection.
    // A missing-only client cannot accidentally pay for a regeneration.
    if (
      body.episode !== s.ep ||
      new Set(selected).size !== selected.length ||
      (requested !== undefined &&
        (!requested || typeof requested !== 'object' || Array.isArray(requested) ||
          Object.keys(requested).length !== selected.length)) ||
      selected.some((i) => !Number.isInteger(i) || !Object.hasOwn(versions, i) ||
        (requested === undefined ? 0 : requested[i]) !== versions[i])
    )
      throw new HttpError(409, '本集参考图清单或版本已变化，请重新确认。');
    spec.episode = s.ep;
    spec.imageIndices = [...selected];
    spec.imageVersions = Object.fromEntries(selected.map((i) => [i, versions[i]]));
    const redo = selected.filter((i) => !indices.includes(i)).length;
    spec.title = '第 ' + (s.ep + 1) + ' 集 · ' + (redo === selected.length ? '重新生成参考图' : '生成参考图');
  }
  if (action === 'voice') {
    const { media } = await providerSpec(env, workspace, body);
    if (media.provider !== 'tencent') throw new HttpError(400, '请配置腾讯云视频模型。');
    const { name, prompt, text, period } = body.voice || {};
    if (
      typeof name !== 'string' ||
      !name ||
      roleName(s, name) !== name ||
      typeof prompt !== 'string' ||
      !prompt.trim() ||
      prompt.length > 500 ||
      typeof text !== 'string' ||
      text.trim().length < 12 ||
      text.length > 70
    )
      throw new HttpError(400, '请选择唯一的角色，填写音色描述和 12–70 字的试听台词。');
    if (!validVoicePeriod(s, name, period)) throw new HttpError(409, '时期与造型已变化，请重新选择。');
    spec.media = media;
    spec.model = 'MPS · MiniMax';
    spec.title = '设计音色 · ' + name + (period ? ' · ' + period : ' · 角色默认');
    spec.voice = { name, prompt: prompt.trim(), text: text.trim(), estimate: voiceCost(text) };
    if (period !== undefined) spec.voice.period = period;
  } else if (mediaKind(action)) {
    Object.assign(
      spec,
      body.profile?.revision ? await providerSpec(env, workspace, body) : mediaSpec(env, workspace, body),
    );
    if (mediaKind(action) === 'image') {
      spec.imageRecipe = 1;
      if (body.imageScope !== undefined) {
        if (!['episode', 'series'].includes(body.imageScope))
          throw new HttpError(400, '请选择仅本集或全剧共用。');
        if (body.episode !== s.ep || (action === 'image' &&
            (body.imageIndex !== s.asset || body.imageVersion !== s.images[s.asset]?.length)))
          throw new HttpError(409, '参考图或所选剧集已变化，请重新确认。');
        spec.imageScope = body.imageScope;
      }
      // New clients confirm the plan and input charges. Never infer uploads
      // from a request made by an older client, or trust client file handles.
      if (body.portraitLinks !== undefined) {
        const mode = body.portraitMode;
        const scoped = action === 'episodeImages' || ['episode', 'used'].includes(s.catalogScope);
        if (!portraitSupport(spec.media) ||
            (!['off', 'auto'].includes(mode) && !(action === 'image' && Number.isInteger(mode))))
          throw new HttpError(400, '请核对生图模型与角色参考方式。');
        const list = assetsInUse(s);
        const links = portraitLinks(s, list, spec.imageIndices || [s.asset], scoped ? s.ep : undefined, mode);
        if ((Number.isInteger(mode) && !links[s.asset]) || JSON.stringify(body.portraitLinks) !== JSON.stringify(links))
          throw new HttpError(409, '角色参考图或版本已变化，请重新确认。');
        spec.portraitLinks = links;
      }
    }
    if (mediaKind(action) === 'video') {
      if ((body.profile?.continuation === 'h3') !== (s.videoContinuation === 'h3'))
        throw new HttpError(409, '续拍方式已变化，请刷新后确认模型、素材和费用。');
      if (s.videoContinuation === 'h3') {
        spec.media = projectVideo(spec.media, s.videoContinuation);
        if (!usesVideo(spec.media)) throw new HttpError(400, '视频续拍需配置腾讯云视频服务。');
        spec.model = spec.media.model;
      }
    }
    if (s.outputResolution != null || spec.media.provider === 'tencent') {
      try {
        spec.format = projectFormat(s);
      } catch (error) {
        throw new HttpError(400, error.message);
      }
      if (mediaKind(action) === 'video' && !resolutions(spec.media).includes(spec.format.resolution))
        throw new HttpError(400, '所选视频模型不支持当前分辨率，请调整全剧设定。');
    }
    if (action === 'clip') {
      const { error } = voicePlan(s, s.episodes[s.ep].mod[s.index], spec.media);
      if (error) throw new HttpError(400, error);
    }
    if (mediaKind(action) === 'video' && vodRule(spec.media)) {
      spec.max = videoBounds(spec.media, spec.format.resolution).max;
      spec.media.max = spec.max;
      if (action === 'clip') {
        const error = videoError(spec.media, s.episodes[s.ep].plan[s.index][1], spec.format.resolution);
        if (error) throw new HttpError(400, error + '，请先调整分段。');
        const preview = previewVodShot(s, s.index, spec.media);
        if (preview?.error) throw new HttpError(400, preview.error);
        if (spec.media.mode !== 'text' && !preview?.files.length && !preview?.video)
          throw new HttpError(400, '本段缺少参考图，请先生成或上传。');
      }
    }
    if (action === 'movieClips') {
      if (!s.movie || !s.ids.length || s.ids.some(i => !s.episodes[i]?.plan?.length))
        throw new HttpError(409, '请先完成全片分镜和提示词。');
      const { indices, blocked } = movieVideoBatch(s, spec.media);
      if (blocked.length) {
        const b = blocked[0];
        throw new HttpError(409, '制作单元 ' + (b.episode + 1) + ' · 第 ' + (b.i + 1) + ' 段' + b.error);
      }
      if (!indices.length || JSON.stringify(body.movieIndices) !== JSON.stringify(indices))
        throw new HttpError(409, '全片待生成清单已变化，请重新核对。');
      spec.movieIndices = indices;
    }
    if (action === 'allClips') {
      const { indices, blocked } = videoBatch(s, spec.media);
      if (!indices.length) throw new HttpError(409, '本集所有分段均已有视频。');
      if (
        (body.episode != null && body.episode !== s.ep) ||
        (body.clipIndices != null && JSON.stringify(body.clipIndices) !== JSON.stringify(indices))
      )
        throw new HttpError(409, '本集视频清单已变化，请重新核对。');
      if (blocked.length)
        throw new HttpError(409, '第 ' + (blocked[0].i + 1) + ' 段' + blocked[0].error + '，请先检查。');
      spec.episode = s.ep;
      spec.clipIndices = indices;
      spec.title = '第 ' + (s.ep + 1) + ' 集 · 顺序生成视频';
    }
  } else {
    if (action === 'analyze' || action === 'batchRun') {
      const video = projectVideo((await mediaProviders(env, workspace))?.video, s.videoContinuation);
      if (vodRule(video)) {
        const bounds = videoBounds(video, s.outputResolution);
        if (body.max != null && bounds.max !== body.max)
          throw new HttpError(409, '视频模型的时长限制已变化，请刷新后确认。');
        // Pin public capabilities only, never credentials or the provider profile.
        const { provider, model, version, mode, audio, continuation } = video;
        spec.scriptVideo = { provider, model, version, mode, audio, continuation };
        spec.min = bounds.min;
        spec.max = bounds.max;
        if (bounds.durations) spec.durations = bounds.durations;
      }
    }
    await bindModel(client, models, workspace, spec);
  }
  const { timer, project } = context(row, spec);
  const progress = {
    ...timer.view(),
    concurrency: spec.concurrency,
    label: '等待后台开始',
    ...(action === 'extract' ? analysisProgress(s, project) : {}),
  };
  return { spec, progress };
}

// The observer receives only answer text. Parse one complete top-level item
// at a time, even when a chunk splits an escape, a string or a nested array.
// Only stats can be exposed to a polling browser. A malformed preview must
// never replace the normal end-of-stream parser or affect job success.
export function observeOutput(kind, input, now = Date.now) {
  const stats = { kind, stage: 'waiting', startedAt: now(), chars: 0 };
  const script = kind === 'script';
  const prompts = kind === 'prompts';
  if (script) Object.assign(stats, {
    units: 0, cuts: 0, seconds: 0, target: input.targetSeconds, sources: input.sources.length, through: 0,
  });
  if (prompts) Object.assign(stats, { units: 0, target: input.shots.length });
  let depth = 0, quoted = false, escape = false, buffer = '', from = -1;
  let scan = script || prompts;
  function readItem(item) {
    if (!item || typeof item !== 'object') return;
    if (script) {
      if (!Number.isInteger(item.seconds) || item.seconds < 1 || item.seconds > 120 ||
          !Array.isArray(item.cuts) || !item.cuts.length) return;
      stats.cuts += item.cuts.length;
      stats.seconds += item.seconds;
      if (Number.isInteger(item.through) && item.through >= stats.through && item.through <= stats.sources)
        stats.through = item.through;
    } else if (typeof item.prompt !== 'string' || !input.shots.some((s) => s.number === item.number)) return;
    stats.units++;
  }
  function onDramaEvent(event, text) {
    if (event === 'accepted' && stats.stage === 'waiting') stats.stage = 'accepted';
    if (event === 'checking') stats.stage = 'checking';
    if (event !== 'delta' || !text || typeof text !== 'string') return;
    stats.stage = 'output';
    stats.chars += text.length;
    stats.lastOutputAt = now();
    if (!scan || stats.chars > 72000) return;
    const start = buffer.length;
    buffer += text;
    for (let i = start; i < buffer.length; i++) {
      const ch = buffer[i];
      if (quoted) {
        if (escape) escape = false;
        else if (ch === '\\') escape = true;
        else if (ch === '"') quoted = false;
      } else if (ch === '"') quoted = true;
      else if (ch === '{' || ch === '[') {
        if (depth === 1 && ch === '[') {
          const field = script ? /"segments"\s*:\s*$/u : /"prompts"\s*:\s*$/u;
          if (!field.test(buffer.slice(0, i))) { scan = false; return; }
        }
        if (depth === 2 && ch === '{') from = i;
        depth++;
      } else if (ch === '}' || ch === ']') {
        depth--;
        if (depth === 2 && ch === '}' && from >= 0) {
          try { readItem(JSON.parse(buffer.slice(from, i + 1))); }
          catch { scan = false; return; }
          from = -1;
        }
      }
    }
  }
  return { stats, onDramaEvent };
}

// A checkpoint and its confirmed count are committed together. No database
// transaction remains open while a model is running.
export async function runJob(row, { models, env, signal, update, activity }) {
  const { workspace_id: workspace, spec, progress } = row;
  const { action } = spec;
  const { s, project, cap, historyKey, timer, done, organization, pendingImages } = context(row, spec);
  if (action === 'episodeImages') s.imageConcurrency = spec.concurrency;
  if (spec.concurrency && ['extract', 'batchRun', 'prompts'].includes(action)) s.textConcurrency = spec.concurrency;
  let current = [];
  let label = progress.label,
    prefix = '';
  const report = (text) => {
    label = prefix + text;
  };
  const view = () => {
    const value = timer.view();
    const counts =
      action === 'extract'
        ? {
            groups: progress.groups,
            merges: progress.merges,
            reads: Math.min(progress.groups, value.completed),
            unified: Math.max(0, value.completed - progress.groups),
          }
        : {};
    return {
      ...value,
      ...counts,
      label,
      concurrency: spec.concurrency ?? 1,
      runningLabels: current.map((task) => prefix + task.label),
      elapsed: value.elapsed + (progress.elapsed || 0),
    };
  };
  const checkpoint = async (details) => {
    (s.durations ??= {})[historyKey] = timer.history;
    await update({ ...view(), ...details }, s);
  };
  async function measure(kind, fn) {
    signal.throwIfAborted();
    timer.begin(kind);
    await update(view());
    const result = await fn();
    timer.finish();
    return result;
  }
  const invokeModel = async (kind, input) => {
    const request = { workspace, kind, input };
    try {
      dramaTask(request);
    } catch (e) {
      throw new HttpError(400, e.message);
    }
    const invoke = await models.prepare(workspace, 'drama', { input: { modelRevision: spec.modelRevision } });
    if (!activity) return invoke(request, { signal });
    const { stats, onDramaEvent } = observeOutput(kind, input);
    activity.add(stats);
    try {
      return await invoke(request, { signal, onDramaEvent });
    } finally {
      activity.delete(stats);
    }
  };
  const call = (kind, input) => measure(kind, () => invokeModel(kind, input));
  // One admission check for the entire bounded window. Save each result as it
  // arrives, but serialize mutations and writes so snapshots cannot race.
  // On pause or error, drain every admitted request before relinquishing the job.
  async function runWindow(tasks, commit) {
    signal.throwIfAborted();
    current = tasks.slice();
    report(tasks[0].label);
    timer.begin(tasks[0].kind, tasks.length);
    await update(view());
    let writes = Promise.resolve();
    const outcomes = await Promise.allSettled(
      tasks.map(async (task) => {
        const start = Date.now();
        const packet = await invokeModel(task.kind, task.input);
        const seconds = (Date.now() - start) / 1000;
        writes = writes.then(async () => {
          current = current.filter((t) => t !== task);
          report(current[0]?.label || task.label);
          timer.finish(seconds);
          await commit(task, packet);
        });
        await writes;
      }),
    );
    // A lost lease / failed database write must take precedence over a
    // concurrent model error. Never keep writing a divergent snapshot.
    await writes;
    const failed = outcomes.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
  }
  const parallel = spec.concurrency > 1 ? { limit: spec.concurrency, run: runWindow } : undefined;
  const ai = organization || action === 'voice'
    ? null
    : adaptation(s, project, { call, checkpoint, report, parallel, video: spec.scriptVideo });
  if (action === 'voice') {
    const { name, prompt, text, period } = spec.voice;
    if (roleName(s, name) !== name) throw new HttpError(409, '角色已变化，请重新选择。');
    if (!validVoicePeriod(s, name, period)) throw new HttpError(409, '时期与造型已变化，请重新选择。');
    report('正在设计角色音色');
    const sample = await measure('voice', async () => {
      const bytes = await runProvider(env, workspace, spec.media, {
        kind: 'voice',
        prompt,
        text,
        report,
        signal: AbortSignal.any([signal, AbortSignal.timeout(600000)]),
        resumeId: progress.mediaId,
        onQueued: async (mediaId) => {
          report('等待腾讯云 MPS 返回试听音频');
          await update({ ...view(), mediaId }, null, false, true);
        },
      });
      const { data, seconds } = await prepareVoice(env, bytes, true);
      const file = await saveMediaFile(env, workspace, row.book_id, data, 'voice');
      return { file, seconds, source: 'AI 设计', prompt, text };
    });
    bindVoice(s, name, sample, period);
    (s.durations ??= {})[historyKey] = timer.history;
    s.page = 'assets';
  } else if (organization) {
    const { tasks, pending, saved } = organization;
    s.organizing = { id: spec.organizeId, results: saved };
    for (let i = 0; i < pending.length; i += spec.concurrency) {
      await runWindow(pending.slice(i, i + spec.concurrency), async (task, packet) => {
        saved[task.key] = packet.result;
        await checkpoint();
      });
    }
    await applyOrganization(s, tasks, saved);
    s.page = 'assets';
  } else if (action === 'extract') {
    await ai.analyze();
    s.page = 'assets';
  } else if (action === 'batchRun') {
    const ids = [...new Set(s.arm.length ? s.arm : s.ids)].sort((a, b) => a - b);
    for (const [pos, i] of ids.entries()) {
      prefix = '第 ' + (pos + 1) + ' / ' + ids.length + ' 集 · ';
      s.ep = i;
      s.index = 0;
      const e = s.episodes[i];
      if (!e.plan.length) await ai.script(i, cap(e), spec.min, spec.durations);
      if (s.withPrompts) {
        timer.adjust(i, promptCalls(e));
        await ai.prompts(i);
      }
    }
    s.arm = [];
    s.page = 'home';
  } else if (action === 'analyze') {
    if (!done) await ai.script(s.ep, cap(s.episodes[s.ep]), spec.min, spec.durations);
    s.index = 0;
    s.page = 'script';
  } else if (action === 'prompts' || action === 'regen') {
    if (!done) await ai.prompts(s.ep, action === 'regen' ? s.index : undefined);
    else if (!promptCalls(s.episodes[s.ep])) s.episodes[s.ep].k = Math.max(2, s.episodes[s.ep].k);
    s.page = 'prompt';
  } else if (action === 'movieClips') {
    // A provider receipt is valid only for the first outstanding shot, even
    // when a later unit starts at the very same shot index.
    let completed = progress.completed || 0, receipt = progress;
    for (const { episode, indices } of spec.movieIndices) {
      if (completed >= indices.length) { completed -= indices.length; continue; }
      s.ep = episode;
      prefix = '第 ' + s.movie.units[episode].scene + ' 场 · ';
      await runMedia({
        s, spec: { ...spec, action: 'allClips', episode, clipIndices: indices }, timer,
        env, workspace, book: row.book_id, signal, measure, report, checkpoint, update, view,
        progress: { ...receipt, completed },
      });
      completed = 0;
      receipt = {};
    }
    s.page = 'home';
  } else if (!done) {
    await runMedia({
      s,
      spec,
      timer,
      pendingImages,
      env,
      workspace,
      book: row.book_id,
      signal,
      measure,
      report,
      checkpoint,
      update,
      view,
      progress,
    });
  }
  if (s.continuation?.action === action) delete s.continuation;
  s.events = [spec.title + '已完成 · ' + new Date().toLocaleString('zh-CN'), ...(s.events || [])].slice(0, 50);
  label = '生成完成';
  await update(view(), s, true);
}
