import { referenceFile, endingScene, sectionLabels, shotSections } from './adaptation.js';
import { assetsInUse, currentPrompt, selectedFile, shotAssets } from './production.js';
import { voicePlan, voiceInstruction } from './voices.js';
import { vodRule, videoError, usesVideo } from './vod.js';

const sizes = {
  '540P': [960, 540],
  '720P': [1280, 720],
  '768P': [1366, 768],
  '1080P': [1920, 1080],
  '2K': [2560, 1440],
  '4K': [3840, 2160],
};

export function resolutions(profile) {
  const rule = vodRule(profile);
  if (rule) return rule.sizes;
  if (profile?.provider === 'tencent') {
    if (profile.model === 'Hailuo')
      return /^H3/i.test(profile.version) ? ['768P', '1080P', '2K', '4K'] : ['768P', '1080P'];
    if (profile.model === 'OS') return ['720P'];
    if (profile.model === 'PixVerse') return ['720P', '1080P', '2K', '4K'];
  }
  return ['720P', '1080P'];
}

export function projectFormat(s) {
  const resolution = s.outputResolution ?? '720P';
  if (![0, 1].includes(s.ratio ?? 0) || !Object.hasOwn(sizes, resolution) || typeof resolution !== 'string')
    throw new Error('请在全剧设定中选择画面比例和分辨率。');
  const [long, short] = sizes[resolution];
  const [width, height] = s.ratio ? [long, short] : [short, long];
  return { resolution, ratio: s.ratio ? '16:9' : '9:16', width, height };
}

export function formatLabel(format) {
  return format.ratio + ' · ' + format.resolution + ' · ' + format.width + ' × ' + format.height;
}

// Image tier names are provider-specific. The project canvas remains exact
// even when a provider offers no image tier with the same name as the video.
export function imageSize(profile, format) {
  if (!format) return profile.size;
  const { resolution, width, height } = format;
  if (profile?.provider === 'tencent') {
    const { model, version } = profile;
    if (['Hunyuan', 'Qwen'].includes(model)) return 'auto';
    if (model === 'Vidu') return ['540P', '720P', '768P', '1080P'].includes(resolution) ? '1080P' : resolution;
    if (model === 'GG' && version === '3.1' && resolution === '720P') return '720P';
    if (model === 'SI' && version !== '4.0') return '2K';
    if (resolution === '4K' && !(model === 'Kling' && version === '3.0')) return '4K';
    return ['540P', '720P', '768P'].includes(resolution) ? '1K' : '2K';
  }
  if (['ark', 'ark-relay'].includes(profile?.provider)) {
    // Seedream accepts explicit pixels. A tier alone does not specify a ratio.
    return width > height ? '2560x1440' : '1440x2560';
  }
  if (profile?.provider === 'openai' && /^gpt-image-1|^gpt-image-mini/i.test(profile.model))
    return width > height ? '1536x1024' : '1024x1536';
  return width + 'x' + height;
}

// A production-unit boundary is not a cut. Continue only inside a split
// scene, never from another scene, another project or an earlier version.
export function previousShot(s, i) {
  let episode = s.ep, index = i - 1;
  if (i === 0) {
    const unit = s.movie?.units?.[s.ep];
    const prior = s.movie?.units?.[s.ep - 1];
    if (!unit || unit.part <= 1 || prior?.scene !== unit.scene || prior.part + 1 !== unit.part) return null;
    episode--;
    index = s.episodes[episode].plan.length - 1;
  }
  const e = s.episodes[episode], shot = e.mod[index];
  return shot ? { episode, index, shot, seconds: e.plan[index]?.[1] } : null;
}

export function continuousShot(e, i, s) {
  const previous = i === 0 && s?.movie ? previousShot(s, i)?.shot : i > 0 && e.mod[i - 1];
  return !!previous && !!e.mod[i] && !e.mod[i].feed && e.mod[i].scene === endingScene(previous);
}

export function needsPrevious(e, i, profile, s) {
  const choice = usesVideo(profile) && e.mod[i]?.videoJoin;
  if (choice === 'off') return false;
  if (choice === 'on') return i > 0 || !!(s?.movie && previousShot(s, i));
  return continuousShot(e, i, s);
}

export function videoPrompt(shot, format, list = []) {
  const text = currentPrompt(shot);
  if (!text || !format) return text;
  // Keep saved prompts and dialogue intact. Only update the leading camera
  // specification, and tell the model which canvas to use for this request.
  const heading = format.ratio + (format.width > format.height ? ' 横屏' : ' 竖屏');
  const body = text.replace(
    /^(\s*(?:画幅|画面比例)?[：:\s]*)(?:9[:∶]16|16[:∶]9)\s*(?:竖屏|横屏)?/u,
    '$1' + heading + ' ',
  );
  const timeline = shot.sections && list.length
    ? '按下列时段依次切换场景和造型，同一人的不同时期不可同时出现。\n' + sectionLabels(shot, list).join('\n') + '\n'
    : '';
  return '本次输出画幅以 ' + heading + '、' + format.resolution + ' 为准。\n' + timeline + body;
}

// Rank only when the provider cannot accept the whole shot. Keep catalog IDs
// and the order of retained pictures stable for the numbered prompt.
export function shotReferences(shot, list, images, episode, project) {
  const speakers = new Set(shot.dialogue?.map((line) => line.speaker) || []);
  const prompt = currentPrompt(shot);
  return shotAssets(shot, list).map((id) => {
    const asset = list[id];
    const name = asset?.name;
    const priority =
      id === shot.scene || id === shot.look ? 3 : speakers.has(name) ? 2 : name && prompt.includes(name) ? 1 : 0;
    return { id, file: referenceFile(images[id], episode, project), label: asset?.label, name, priority };
  });
}

// Keep the clip out of the image numbering. The same plan drives preview and submission.
export function vodVideoInput(profile, { refs, previous, prompt, voices = [], dialogue, duration, continuous }) {
  if (profile.mode === 'text') return { files: [], textOnly: [], prompt };
  const h3 = usesVideo(profile);
  const video = h3 && previous ? previous : null;
  const files = [
    ...(previous && !video ? [{ file: previous, tail: true, label: '上一段尾帧，延续位置、光线和动作' }] : []),
    ...refs.filter((v) => v.file),
  ];
  const limit = h3
    ? Math.min(9, 12 - voices.length - Number(!!video))
    : profile.mode === 'first'
      ? 1
      : (vodRule(profile)?.refs ?? Infinity);
  const requested = files.length;
  let selected = files;
  let textOnly = [];
  if (profile.mode === 'first') selected = files.slice(0, 1);
  else if (requested > limit) {
    const rank = (v) => (v.tail ? 4 : (v.priority ?? 0));
    const keep = new Set([...files].sort((a, b) => rank(b) - rank(a)).slice(0, limit));
    selected = files.filter((v) => keep.has(v));
    textOnly = files.filter((v) => !keep.has(v));
  }
  const names = selected.map(({ label }, i) => label && '图' + (i + 1) + '：' + label);
  const descriptions = textOnly.map((v) => v.label).filter(Boolean);
  const note = descriptions.length ? '其他出镜角色按文字设定呈现：' + descriptions.join('；') + '。' : '';
  const continuation =
    video &&
    [
      '参考视频1是紧邻本段的上一个镜头。接着生成，只输出它结束之后新增的' + duration + '秒。',
      '从视频1最后一帧的下一瞬间起镜，延续人物站位、视线、手势、道具位置、光线、镜头方向和运动速度。角色图和场景图仅用于保持身份、服装及环境一致。',
      '若下文起镜描述与视频结尾冲突，以视频实际结尾为准。顺势完成未完动作再进入本段剧情，不跳位、不重置姿势、不回放上段画面、不重复上段对白。',
    ].join('\n');
  const finalPrompt = [continuation, prompt, ...names, note, voiceInstruction(voices, selected, dialogue)]
    .filter(Boolean)
    .join('\n');
  let error = '';
  if (h3) {
    if (continuous && !video) error = '请先生成上一段视频，或将本段设为独立起镜';
    else if (video && video !== true && (video.type !== 'drama' || !video.filename?.endsWith('.mp4')))
      error = '请先选择已保存在本项目的上一段 MP4 视频';
    else if ([...finalPrompt].length > 7000) error = '完整输入超过海螺 H3 的 7000 字限制，请精简本段提示词';
  }
  return {
    video,
    error,
    files: selected,
    textOnly,
    requested,
    limit,
    voices,
    prompt: finalPrompt,
  };
}

export function previewVodShot(s, i, profile, list, planned = false) {
  if (profile?.provider !== 'tencent' || !s.bible) return null;
  const episode = s.episodes[s.ep];
  const shot = episode?.mod?.[i];
  if (!shot) return null;
  list ??= assetsInUse(s, s.ep + 1);
  return vodVideoInput(profile, {
    refs: shotReferences(shot, list, s.images, s.ep, s),
    previous: needsPrevious(episode, i, profile, s) && (selectedFile(previousShot(s, i)?.shot) || planned),
    continuous: needsPrevious(episode, i, profile, s),
    duration: episode.plan[i][1],
    prompt: videoPrompt(shot, projectFormat(s), list),
    voices: voicePlan(s, shot, profile).refs,
    dialogue: shot.dialogue,
  });
}

export function videoBatch(s, profile, { includePreviousUnit = false } = {}) {
  const e = s.episodes[s.ep];
  const list = s.bible ? assetsInUse(s, s.ep + 1) : [];
  const workflow = profile.workflow || '';
  const first = profile.mode === 'first' || workflow.includes('{{first_frame}}');
  const multi = profile.mode === 'reference';
  const slots = [
    ...new Set([...workflow.matchAll(/\{\{reference(?:_(\d+))?\}\}/gu)].map((m) => Number(m[1] || 1) - 1)),
  ];
  const rows = e.plan.map((part, i) => {
    const q = e.mod[i] || { others: [] };
    const existing = selectedFile(q);
    const continuous = needsPrevious(e, i, profile, s);
    const prior = previousShot(s, i);
    const video = continuous && usesVideo(profile);
    const tail = continuous && !video && (first || multi);
    const refs = shotAssets(q, list);
    const available = refs.filter((id) => referenceFile(s.images[id], s.ep, s));
    const count = available.length + Number(tail);
    const seconds = part[1];
    const voice = voicePlan(s, q, profile);
    const planned = i > 0 || includePreviousUnit;
    const input = !existing && multi ? previewVodShot(s, i, profile, list, planned) : null;
    let error = existing ? '' : videoError(profile, seconds, s.outputResolution) || voice.error || input?.error || '';
    if (!existing) {
      if (!currentPrompt(q).trim()) error = '缺少视频提示词';
      else if (continuous && !planned && (tail || video) && !selectedFile(prior?.shot))
        error = '请先完成同场上一单元的末段，或改为独立起镜';
      else if (
        !error &&
        ((first && !tail && (profile.provider ? !available.length : !referenceFile(s.images[refs[0]], s.ep, s))) ||
          (multi && !count && !video) ||
          slots.some((k) => !referenceFile(s.images[refs[k]], s.ep, s)))
      )
        error = '缺少必要参考图';
      else if (!error && multi && profile.provider !== 'tencent' && count > 9) error = '参考图和尾帧合计超过 9 张';
    }
    const handoff = !i && s.movie
      ? continuous ? '承接同场上一单元' : '独立起镜'
      : !i
      ? '本集开场'
      : !continuous
        ? '独立起镜'
        : video
          ? '接第 ' + i + ' 段视频' + (input?.video === true ? ' · 生成后自动带入' : ' V' + (e.mod[i - 1].take + 1))
          : first
            ? '上段尾帧作首帧'
            : multi
              ? '上段尾帧作参考'
              : '文字接续';
    return {
      i,
      seconds,
      scene: shotSections(q).map((part) => list[part.scene]?.label).filter(Boolean).join(' → '),
      existing,
      handoff,
      voice,
      input,
      previousSeconds: prior?.seconds,
      error,
      missing: multi ? refs.length - available.length : 0,
    };
  });
  const pending = rows.filter((row) => !row.existing);
  return {
    rows,
    pending,
    indices: pending.map((row) => row.i),
    seconds: pending.reduce((sum, row) => sum + row.seconds, 0),
    blocked: pending.filter((row) => row.error),
  };
}

export function movieVideoBatch(s, profile) {
  const indices = [], pending = [], blocked = [];
  if (!s.movie || s.ids.length !== s.movie.units?.length || s.ids.some((id, i) => id !== i))
    throw new Error('电影场次与制作单元不匹配，请检查分场表。');
  for (const episode of s.ids) {
    const e = s.episodes[episode];
    if (!e.plan.length) {
      blocked.push({ episode, i: 0, error: '请先生成分镜与视频提示词' });
      continue;
    }
    const batch = videoBatch({ ...s, ep: episode }, profile, { includePreviousUnit: true });
    if (batch.indices.length) indices.push({ episode, indices: batch.indices });
    for (const item of batch.pending) {
      const row = { ...item, episode };
      if (e.mod[row.i]?.stale) row.error = '视频提示词待更新';
      pending.push(row);
      if (row.error) blocked.push(row);
    }
  }
  return { indices, pending, blocked, seconds: pending.reduce((total, row) => total + row.seconds, 0) };
}
