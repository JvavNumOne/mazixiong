import {
  batches,
  analyzeAll,
  assetIds,
  shotAssets,
  combineParts, endingScene, sectionLabels,
  episodeCatalog,
  maxImageConcurrency,
  pendingReferences,
  referenceVersion,
  scriptLock,
  seriesAssets,
  writeScript,
  writePrompts,
} from './adaptation.js';
import { localAddress, readWorkflow } from './comfy.js';
import { vodRule } from './vod.js';
import { voicePlan } from './voices.js';

export function mediaDefaults() {
  const profile = {
    address: 'http://127.0.0.1:8188',
    workflow: '',
    long: 1280,
    short: 720,
    fps: 24,
    max: 15,
    outputNode: '',
  };
  return { image: { ...profile }, video: { ...profile } };
}

export function validateProfile(profile) {
  const copy = { ...profile, address: localAddress(profile.address) };
  if (copy.workflow.trim()) readWorkflow(copy.workflow);
  for (const [key, min, max] of [
    ['long', 64, 8192],
    ['short', 64, 8192],
    ['fps', 1, 120],
    ['max', 1, 120],
  ]) {
    copy[key] = Number(copy[key]);
    if (!Number.isInteger(copy[key]) || copy[key] < min || copy[key] > max)
      throw new Error('请检查分辨率、帧率及单段秒数。');
  }
  if (copy.long < copy.short) throw new Error('长边像素不能小于短边。');
  return copy;
}

export { assetIds, shotAssets };
export function episodeAssets(s, i = s.ep, usedOnly = false, list = assetsInUse(s, i + 1)) {
  return episodeCatalog(s, i, usedOnly, list);
}

export function mediaKind(action) {
  if (action === 'image' || action === 'episodeImages') return 'image';
  if (action === 'clip' || action === 'allClips' || action === 'movieClips') return 'video';
}

// Keep the stored style and analysis signature intact. Only expand visual
// instructions for new requests, and respect explicit 2D / 3D choices.
export function drawingStyle(style = '') {
  const positive = style.replace(/(?:禁止|不要|避免|拒绝|排除|不用|非|无|去掉|不使用)[^，,。；;\n]*/gu, '');
  if (!/动漫|国漫|日漫|动画|二次元|卡通|赛璐璐|漫画|anime/iu.test(positive)) return '';
  const dimension = /3[DＤ]|三维|立体建模/iu.test(positive)
    ? '三维动画建模，风格化材质与立体光影，保留清晰的动画造型。'
    : /2[DＤ]|二维|平涂|手绘|赛璐璐/iu.test(positive)
      ? '二维手绘动画，清晰线稿、分层色块与绘制的光影。'
      : '以动画原画为准，轮廓鲜明、色块清晰，光影与材质采用风格化渲染。';
  return dimension + '主体与环境统一采用动画美术，整幅画面保持动画质感。';
}

// A legacy catalog entry consists of identity + newline + the actual look.
// Strip only that known prefix, without changing stored edits or the biography.
function lookText(s, item) {
  if (item.type !== 'look') return item.description;
  const identity = s.bible?.characters[item.person]?.identity;
  if (!identity || !item.description?.startsWith(identity + '\n')) return item.description;
  return item.description.slice(identity.length + 1).trim();
}

export function referenceInput(s, item, portrait = false) {
  const person = item.type === 'look';
  const drawing = drawingStyle(s.style);
  const composition = person
    ? (drawing ? '单人全身动画角色设定图，五官与发丝以动画造型表现' : '单人全身定妆照') +
      '，画面中只有一个人，仅出现一次。自然站立，正面或微侧面，五官清晰，从发顶到双鞋完整入画。双手放松，表情自然，背景干净素雅，柔和均匀用光。只展示当前时期的外貌与服饰，不演绎剧情。'
    : (drawing ? '无人场景动画背景原画' : '无人场景参考图') +
      '，用一个固定机位的全景展示空间布局、材质和光线。保持统一的透视和自然连续的环境。';
  const style = drawing ? s.style.replace(/真人(?=动漫|动画|国漫)/gu, '自然人体比例的') : s.style;
  const prompt = [
    style,
    drawing,
    '只生成一张单幅连续画面，禁止上下或左右分屏、拼图和多视图。',
    s.outputResolution && (s.ratio ? '16:9 横屏构图。' : '9:16 竖屏构图。'),
    composition,
    person && portrait && '图1仅供辨认同一角色，延续脸型、眉眼和五官特征。按目标年龄自然变化，不照搬参考图的年龄、服装、发型、姿态、背景或画风。',
    item.label,
    lookText(s, item),
  ].filter(Boolean).join('\n');
  const negative = [
    drawing && '真人实拍、照片级写实、摄影棚照片、真实皮肤毛孔',
    '分屏、拼贴、多格、画中画、分镜板、三视图、边框、文字标注、水印',
    person ? '多人、重复人物、背景路人、镜像分身、局部特写、裁切头脚' : '人物、路人、人影、不同视角并列',
    s.avoid,
  ].filter(Boolean).join('、');
  return { prompt, negative };
}

// Return only in-scope, current versions of OTHER looks of this same person.
// Use catalog IDs, never a name match. Old images remain available for manual
// selection, even when they have no style metadata or the style has changed.
export function portraitOptions(s, list, index, episode) {
  const item = list[index];
  if (item?.type !== 'look' || !Number.isInteger(item.person)) return [];
  const choices = [];
  for (const [id, other] of list.entries()) {
    if (id === index || other.type !== 'look' || other.archived || other.person !== item.person) continue;
    const version = referenceVersion(s.images[id], episode, s);
    const file = s.images[id]?.[version - 1];
    if (file?.type !== 'drama') continue;
    const style = file.generation?.style;
    choices.push({ id, version, file, match: style == null ? 1 : style === s.style ? 2 : 0 });
  }
  return choices.sort((a, b) => b.match - a.match || Math.abs(index - a.id) - Math.abs(index - b.id));
}

// Freeze the exact input versions at confirmation. For a new group start with
// one selected look, then fan out to its other looks after the first save.
export function portraitLinks(s, list, indices, episode, mode = 'auto') {
  const links = {};
  if (mode === 'off') return links;
  const selected = new Set(indices);
  const first = new Map();
  for (const i of indices) {
    const item = list[i];
    if (item?.type !== 'look' || !Number.isInteger(item.person)) continue;
    if (first.has(item.person)) {
      links[i] = first.get(item.person);
      continue;
    }
    const options = portraitOptions(s, list, i, episode);
    // A legacy generated photo has no style metadata. Don't use it to
    // steer a new animated cast back towards photography by default.
    const source = mode === 'auto'
      ? options.find((v) => !selected.has(v.id) && v.match > 0 &&
          (v.match === 2 || v.file.origin === 'upload' || !drawingStyle(s.style)))
      : options.find((v) => v.id === mode);
    if (source) {
      const link = { id: source.id, version: source.version };
      links[i] = link;
      first.set(item.person, link);
    } else {
      first.set(item.person, { id: i, version: s.images[i].length + 1, fresh: true });
    }
  }
  return links;
}

export function imageGroups(indices, width, links = {}, receipts = {}) {
  if (!Number.isInteger(width) || width < 1 || width > maxImageConcurrency) throw new Error('无效的生图并发数。');
  const pending = new Set([...indices].sort((a, b) => Number(!!receipts[b]) - Number(!!receipts[a])));
  const groups = [];
  while (pending.size) {
    const group = [];
    for (const i of pending) {
      if (links[i]?.fresh && pending.has(links[i].id)) continue;
      group.push(i);
      if (group.length === width) break;
    }
    if (!group.length) throw new Error('造型参考关系异常，请重新确认清单。');
    groups.push(group);
    for (const i of group) pending.delete(i);
  }
  return groups;
}
// Missing artwork becomes the series default. A remake defaults to a private
// pick unless the user explicitly updates the shared image.
export function imageTarget(s, id, scope) {
  return scope === 'series' || !referenceVersion(s.images[id], s.ep, s) ? undefined : s.ep;
}

export function bindImage(s, id, file, episode) {
  const version = { ...file };
  // A reused file must never carry the scope of its previous assignment.
  delete version.referenceEpisode;
  delete version.episodeOnly;
  delete version.protectedEpisodes;
  delete version.sharedBy;
  if (episode != null) {
    version.referenceEpisode = episode;
    version.episodeOnly = true;
  } else {
    version.sharedBy = s.ep;
    const locked = s.ids.filter((i) => {
      if (i === s.ep) return false;
      const files = s.images[id];
      if (!files.length) return false;
      if (files[referenceVersion(files, i) - 1]?.referenceEpisode === i) return true;
      const filmed = scriptVersions(s.episodes[i]).some((cut) => cut.plan?.some((_, j) => {
        const shot = cut.mod?.[j];
        return shot?.files?.length && assetIds(shot).includes(id);
      }));
      return filmed && referenceVersion(files, i, s) > 0;
    });
    if (locked.length) version.protectedEpisodes = locked;
  }
  s.images[id].push(version);
  s.refs[id] = s.images[id].length;
  const list = assetsInUse(s);
  for (const i of s.ids) {
    if ((episode != null && episode !== i) || version.protectedEpisodes?.includes(i)) continue;
    const e = s.episodes[i];
    e.plan.forEach((_, j) => {
      if (!e.use[j] || !shotAssets(e.mod[j], list).includes(id)) return;
      if (!e.flags.includes('r' + j)) e.flags.push('r' + j);
      e.k = Math.min(e.k, 5);
    });
  }
}

export const terminalMediaError = (reason) =>
  /ComfyUI 执行失败|未找到已保存|远程(?:图片|视频|音色)任务已失败/u.test(reason);

// Admit one bounded group at a time. Both provider receipts and completed
// files must be saved in order, even when the model finishes out of order.
export async function runReferenceBatch({
  s,
  indices,
  list,
  concurrency,
  timer,
  signal,
  mediaIds = {},
  imageVersions = {},
  imageScope,
  links = {},
  generate,
  persist,
}) {
  const pending = pendingReferences(s, indices, imageVersions);
  for (const group of imageGroups(pending, concurrency, links, mediaIds)) {
    signal.throwIfAborted();
    const active = new Set(group);
    const save = (event, index) => {
      const runningLabels = [...active].map((id) => list[id].label);
      return persist(
        {
          runningLabels,
          label: runningLabels[0] || list[index].label,
          mediaIds: { ...mediaIds },
        },
        event,
      );
    };
    timer.begin('image', group.length);
    await save('start', group[0]);
    let writes = Promise.resolve();
    const serialize = (work) => (writes = writes.then(work));
    const outcomes = await Promise.allSettled(
      group.map(async (index) => {
        const start = Date.now();
        const queued = (id) =>
          serialize(async () => {
            if (id) mediaIds[index] = id;
            else delete mediaIds[index];
            await save('receipt', index);
          });
        let file;
        try {
          file = await generate(index, mediaIds[index], queued);
        } catch (error) {
          // A network error must keep this ID. A terminal provider failure
          // must release only its own ID so an explicit retry can replace it.
          if (mediaIds[index] && terminalMediaError(error.message)) await queued(null);
          throw error;
        }
        const seconds = (Date.now() - start) / 1000;
        await serialize(async () => {
          bindImage(s, index, file, imageTarget(s, index, imageScope));
          delete mediaIds[index];
          active.delete(index);
          timer.finish(seconds);
          await save('image', index);
        });
      }),
    );
    await writes;
    const failed = outcomes.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
  }
}
export const assetsInUse = (s, episode) =>
  seriesAssets(s.bible).map((a, i) => {
    const version = a.versions?.find((v) => v.episodes.includes(episode));
    return {
      ...a,
      label: version?.name ?? a.label,
      description: version && s.descriptions[i] === a.description
        ? version.description
        : lookText(s, { ...a, description: s.descriptions[i] ?? a.description }),
    };
  });

// The active cut stays at the original path so renderers, jobs and old projects
// work unchanged. Inactive cuts are flat, with immutable media handles only.
export const scriptVersions = (e) => [e, ...(e.scriptHistory || [])];
export const scriptNumber = (e) => e.scriptVersion || 1;
export const nextScriptNumber = (e) =>
  e.plan.length ? Math.max(...scriptVersions(e).map(scriptNumber)) + 1 : 1;
export function scriptSettings(e) {
  const { limit, custom, goal, direction } = e.scriptDraft || e;
  return { limit, custom, goal, direction };
}
function archiveScript(e) {
  const { scriptHistory, scriptDraft, ...cut } = e;
  return { ...cut, scriptVersion: scriptNumber(e) };
}
export function switchScript(e, version) {
  const target = e.scriptHistory?.find((cut) => cut.scriptVersion === version);
  if (!target || !target.plan?.length || version === scriptNumber(e))
    throw new Error('剧本版本已变化，请重新选择。');
  const history = e.scriptHistory.filter((cut) => cut !== target);
  history.push(archiveScript(e));
  // Do not leak optional fields (e.g. a music track) from the outgoing cut.
  return { ...target, scriptHistory: history };
}

export function mergeInfo(e, from, to, { min = 1, max, durations }) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to >= e.plan.length)
    return { seconds: 0, problem: '请连续选中至少两段。' };
  const times = e.plan.slice(from, to + 1).map((p) => p[1]);
  const seconds = times.reduce((a, b) => a + b, 0);
  const parts = times.map((_, i) => e.mod[from + i]);
  const locked = parts.findIndex((q) => q?.locked);
  let problem = '';
  if (locked >= 0) problem = '第 ' + (from + locked + 1) + ' 段已锁定，请先解锁或缩小范围。';
  else if (from === to) problem = '再选一个端点，中间的分段会自动选中。';
  else if (!Number.isInteger(max) || parts.some((q) => !q?.cuts?.length || !Array.isArray(q.dialogue)))
    problem = '缺少分镜或时长信息，请检查剧本。';
  else if (seconds > max) problem = '超出上限 ' + (seconds - max) + ' 秒，请缩小范围。';
  else if (seconds < min || (durations && !durations.includes(seconds)))
    problem = '模型支持 ' + (durations ? durations.filter((d) => d <= max).join('、') : min + '–' + max) + ' 秒，请调整范围。';
  return { seconds, problem, shot: problem ? null : combineParts(parts, times) };
}

// Reindex only segment-local edits. Global subtitle indices and absolute
// soundtrack positions survive because no lines or seconds are removed.
export function mergeScript(e, from, to, bounds) {
  const { seconds, problem, shot } = mergeInfo(e, from, to, bounds);
  if (problem) throw new Error(problem);
  const delta = to - from;
  const cut = structuredClone(archiveScript(e));
  const range = [from, seconds, 0, []];
  if (e.plan[from][4] && e.plan[to][4]) range.push([e.plan[from][4][0], e.plan[to][4][1]]);
  cut.plan.splice(from, delta + 1, range);
  const mod = {}, use = [];
  cut.plan.forEach((p, i) => {
    p[0] = i;
    const original = i < from ? i : i + delta;
    mod[i] = i === from ? structuredClone(shot) : cut.mod[original];
    use.push(i === from ? 0 : (cut.use[original] || 0));
  });
  const mapIndex = (n, join) => n < from ? n : n > to || (join && n === to) ? n - delta : -1;
  function rekey(key) {
    const match = /^(cc|[rfj]?)(\d+)$/.exec(key);
    if (!match) return key;
    const i = mapIndex(+match[2], !match[1] || match[1] === 'j');
    return i < 0 ? null : match[1] + i;
  }
  const remap = (obj) => Object.fromEntries(Object.entries(obj || {})
    .map(([key, value]) => [rekey(key), value]).filter(([key]) => key !== null));
  const flags = (cut.flags || []).map(rekey).filter(Boolean);
  const next = mod[from + 1];
  if (selectedFile(next) && next.videoJoin !== 'off' && (next.videoJoin === 'on' || !next.feed))
    flags.push('r' + (from + 1));
  return Object.assign(cut, {
    mod, use, joins: remap(cut.joins), edits: remap(cut.edits), flags: [...new Set(flags)],
    k: 1, fail: -1, error: '', review: false, gateHold: false, task: 0, pause: false,
    scriptVersion: nextScriptNumber(e), scriptCreated: Date.now(),
    mergedFrom: { version: scriptNumber(e), first: from + 1, last: to + 1 },
    scriptHistory: [...(e.scriptHistory || []), archiveScript(e)],
  });
}

// Called only after the complete result passes validation. The checkpoint
// writes both editions together, never an empty timeline between two calls.
function commitScript(e, result, maxSeconds) {
  const number = nextScriptNumber(e);
  const settings = scriptSettings(e);
  if (e.plan.length) {
    const previous = structuredClone(archiveScript(e));
    (e.scriptHistory ??= []).push(previous);
  }
  delete e.scriptDraft;
  delete e.mergedFrom;
  delete e.selectedFx;
  Object.assign(e, settings, result, {
    scriptVersion: number, scriptCreated: Date.now(), usedLimit: maxSeconds,
    k: 1, flags: [], edits: {}, joins: {}, use: [], fail: -1, error: '',
    fxClips: [], mutes: [], music: 0, review: false, gateHold: false,
  });
}

export function catalogShot(s, i, key, version) {
  const e = s.episodes[i];
  const cut = version == null ? e : e.scriptHistory?.find((v) => v.scriptVersion === version);
  return Array.isArray(key) ? cut.mod[key[0]].sections[key[1]] : cut.mod[key];
}

// Keep only the catalog and its references. Restoring a catalog must never
// rewind an episode, its generated video, audio edits or a chapter draft.
export function catalogSnapshot(s) {
  const refs = [];
  s.episodes.forEach((episode, i) => {
    if (!episode) return;
    for (const cut of scriptVersions(episode))
      for (const [key, q] of Object.entries(cut.mod || {})) {
        const add = (k, part) => refs.push([i, k, { look: part.look, others: part.others, scene: part.scene },
          ...(cut === episode ? [] : [cut.scriptVersion])]);
        add(key, q);
        q.sections?.forEach((part, n) => add([key, n], part));
      }
  });
  const fields = {};
  for (const key of ['images', 'refs', 'voices', 'priorAssets', 'descriptions']) fields[key] = s[key];
  return structuredClone({ characters: s.bible.characters, scenes: s.bible.scenes, fields, refs });
}

export async function catalogStamp(s) {
  const bytes = new TextEncoder().encode(JSON.stringify(catalogSnapshot(s)));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).join('.');
}

export async function undoOrganization(s) {
  const version = s.organization;
  if (!version || version.stamp !== (await catalogStamp(s)))
    throw new Error('整理后资料或分镜引用已更改。为保留这些修改，未覆盖当前版本。');
  const { characters, scenes, fields, refs } = version.before;
  Object.assign(s.bible, { characters, scenes });
  Object.assign(s, fields);
  for (const [i, key, binding, version] of refs) Object.assign(catalogShot(s, i, key, version), binding);
  s.asset = version.selection;
  delete s.organization;
}
export const selectedFile = (shot) => shot?.files?.[shot.take];
export const currentPrompt = (shot) => shot.prompt || shot.aiPrompt || '';
export function markStale(e, j) {
  const q = e.mod[j];
  if (!q) return;
  if (q.aiPrompt || q.prompt) q.stale = true;
  if (selectedFile(q) && !e.flags.includes('r' + j)) e.flags.push('r' + j);
  e.k = Math.min(e.k, 1);
}
export function projectContext(s, project) {
  return {
    title: project.title,
    genre: project.genre,
    world: project.world,
    requirements: {
      ...(s.movie ? { movie: true } : {}),
      style: s.style,
      rules: s.rules,
      avoid: s.avoid,
      promptRules: s.promptRules,
      ratio: s.ratio ? '16:9' : '9:16',
    },
  };
}
export function signatureFor(s, project) {
  return JSON.stringify([projectContext(s, project), s.ids]);
}
export function adaptation(s, project, { call, report, checkpoint, parallel, video }) {
  // Keep space for the scene and previous tail. This also leaves room for
  // the reference video and three samples in H3's shared input budget.
  const rule = video?.mode === 'reference' && vodRule(video);
  const canCombine = rule && ((shot) => {
    const count = assetIds(shot).length;
    if (count + 1 > rule.refs) return false;
    const voice = voicePlan(s, shot, video);
    return !voice.error && (video.model !== 'Hailuo' || count + voice.refs.length + 1 <= 12);
  });
  const context = projectContext(s, project);
  const episodeContext = (i) => ({
    ...context,
    bible: s.bible.summary,
    requirements: {
      ...context.requirements,
      ...(s.movie ? { unit: s.movie.units[i] } : {}),
      style: [s.style, drawingStyle(s.style)].filter(Boolean).join('\n'),
      direction: s.episodes[i].direction,
    },
  });
  const chapters = s.ids.map((i) => ({
    number: i + 1,
    title: project.episodes[i].title,
    text: project.chapterText[i],
  }));
  // Chapter snapshots are immutable for a given import. Changing the requirements
  // or adding chapters starts a different chain of checkpoints.
  const signature = signatureFor(s, project);
  async function analyze() {
    if (s.pending?.signature !== signature) {
      s.pending = { signature, cache: {} };
      await checkpoint();
    }
    const bible = await analyzeAll({
      chapters,
      context,
      call,
      report,
      parallel,
      cache: s.pending.cache,
      checkpoint: () => checkpoint(),
    });
    const before = s.bible ? assetsInUse(s) : [];
    // Retain previously referenced variants if a fresh run renames them. Never
    // silently reassign a reviewed shot to another period or location.
    const key = (a) => JSON.stringify([a.type, a.name, a.period]);
    const previous = new Map(before.map((a, i) => [key(a), i]));
    const live = new Set(seriesAssets(bible).map(key));
    const cuts = s.ids.flatMap((i) => scriptVersions(s.episodes[i]));
    const used = new Set(cuts.flatMap((e) => Object.values(e.mod).flatMap(assetIds)));
    for (const [i, asset] of before.entries()) {
      if (live.has(key(asset)) || (!used.has(i) && !s.images[i]?.length)) continue;
      if (asset.type === 'scene') {
        bible.scenes.push({
          name: asset.name,
          description: asset.description,
          episodes: asset.episodes,
          archived: true,
        });
      } else {
        let person = bible.characters.find((c) => c.name === asset.name);
        const prior = s.bible.characters[asset.person];
        if (!person) {
          person = { name: asset.name, identity: prior.identity, looks: [] };
          bible.characters.push(person);
        }
        const variant = prior.looks.find((q) => q.period === asset.period);
        person.looks.push({ ...variant, archived: true });
      }
      live.add(key(asset));
    }
    const after = seriesAssets(bible);
    const remap = new Map(after.map((a, i) => [key(a), i]));
    s.voices = Object.fromEntries(
      bible.characters.map((person, i) => [
        i,
        s.voices?.[s.bible?.characters.findIndex((old) => old.name === person.name)] ?? 0,
      ]),
    );
    const translate = (id) => (id < 0 ? -1 : remap.get(key(before[id])));
    for (const i of s.ids)
      if (!s.episodes[i].custom) s.episodes[i].goal = bible.chapters[i + 1].seconds;
    for (const e of cuts) {
      for (const [j, q] of Object.entries(e.mod)) {
        for (const part of [q, ...(q.sections || [])]) {
          part.look = translate(part.look);
          part.scene = translate(part.scene);
          part.others = part.others.map(translate);
        }
        markStale(e, +j);
      }
    }
    const original = s.bible ? seriesAssets(s.bible) : [];
    s.descriptions = after.map((a) => {
      const i = previous.get(key(a));
      return i != null && s.descriptions[i] !== original[i].description ? s.descriptions[i] : a.description;
    });
    s.images = after.map((a) => s.images[previous.get(key(a))] || []);
    s.refs = s.images.map((v) => v.length);
    s.bible = bible;
    delete s.organization;
    delete s.organizing;
    s.configured = true;
    s.locked = false;
    s.asset = 0;
    delete s.pending;
  }
  async function script(i, maxSeconds, minSeconds = 1, durations) {
    const e = s.episodes[i];
    const settings = scriptSettings(e);
    const input = episodeContext(i);
    input.requirements.direction = settings.direction;
    const notes = s.bible.chapters[i + 1];
    const prev = s.ids[s.ids.indexOf(i) - 1];
    const prior = s.episodes[prev];
    const assets = assetsInUse(s, i + 1);
    // An opt-out belongs to this submission only. commitScript drops the draft
    // and neither the active cut nor its history inherits this permission.
    const lock = e.scriptDraft?.reselectAssets === true ? null : scriptLock(e, assets);
    const result = await writeScript({
      context: input,
      text: project.chapterText[i],
      number: i + 1,
      synopsis: notes.synopsis,
      beats: notes.beats,
      previous: prior
        ? { synopsis: s.bible.chapters[prev + 1].synopsis, ending: prior.mod[prior.plan.length - 1]?.tail }
        : null,
      assets,
      lock,
      targetSeconds: settings.custom ? settings.goal : notes.seconds,
      maxSeconds,
      minSeconds,
      durations,
      canCombine,
      call,
      report,
    });
    const unit = s.movie?.units[i];
    const priorShot = prior?.mod[prior.plan.length - 1];
    if (unit?.part > 1 && (!priorShot || result.mod[0].scene === endingScene(priorShot)))
      result.mod[0].feed = 0;
    commitScript(e, result, maxSeconds);
    await checkpoint();
  }
  async function prompts(i, only) {
    const e = s.episodes[i],
      assets = assetsInUse(s, i + 1);
    const shots = e.plan.map((item, j) => {
      const q = e.mod[j];
      return {
        number: j + 1,
        seconds: item[1],
        ...(s.bible.chapters[i + 1]?.beats && item[4]
          ? {
              performance: s.bible.chapters[i + 1].beats
                .filter((b) => b.start < item[4][1] && b.end > item[4][0])
                .map((b) => b.detail),
            }
          : {}),
        action: q.action,
        camera: q.camera,
        opening: q.opening,
        ending: q.tail,
        connection: j ? (!q.feed && q.scene === endingScene(e.mod[j - 1]) ? '连续' : '独立') :
          !q.feed && s.movie?.units[i]?.part > 1 ? '承接同场上一制作单元的末帧与动作' : '独立',
        ...(q.sections ? { sections: sectionLabels(q, assets) } : {}),
        dialogue: q.dialogue,
        cuts: q.cuts,
        sound: q.sound,
        assets: shotAssets(q, assets).map((id) => ({ label: assets[id].label, description: assets[id].description })),
      };
    });
    const indices =
      only == null ? shots.map((_, j) => j).filter((j) => !currentPrompt(e.mod[j]) || e.mod[j].stale) : [only];
    await writePrompts({
      context: episodeContext(i),
      shots,
      indices,
      number: i + 1,
      call,
      report,
      commit: async (j, prompt, model) => {
        const q = e.mod[j];
        if (selectedFile(q) && !e.flags.includes('r' + j)) e.flags.push('r' + j);
        q.aiPrompt = prompt;
        q.promptModel = model;
        q.stale = false;
        if (only != null) delete q.prompt;
      },
      parallel,
      onGroup: checkpoint,
    });
    if (shots.every((_, j) => currentPrompt(e.mod[j]) && !e.mod[j].stale)) e.k = Math.max(2, e.k);
    e.error = '';
    await checkpoint();
  }
  return { analyze, script, prompts };
}

// Deliberately excludes original chapters, credentials, workflows and media URLs.
// Validate the selected text, not browser-specific book or chapter identifiers.

async function fingerprint(s, project) {
  const parts = s.ids.map((i) => [i, project.chapterText[i].replace(/\r\n?/gu, '\n')]);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(parts)));
  return Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join('');
}

export async function exportAnalysis(s, project) {
  const signature = s.pending?.signature || signatureFor(s, project);
  const [{ requirements }] = JSON.parse(signature);
  return {
    format: 'mazixiong-analysis-v1',
    title: project.title,
    source: await fingerprint(s, project),
    requirements,
    cache: s.pending?.cache,
    bible: s.pending ? undefined : s.bible,
  };
}

const words = (v) => typeof v === 'string' && v.length > 0;
function checkAnalysis(result, chapters) {
  const linked = (v) => words(v?.description) && Array.isArray(v.episodes) && v.episodes.every(Number.isSafeInteger);
  if (
    !words(result?.summary) ||
    !Array.isArray(result.scenes) ||
    !result.scenes.length ||
    !result.scenes.every((v) => linked(v) && words(v.name)) ||
    !Array.isArray(result.characters) ||
    !result.characters.every(
      (v) =>
        words(v?.name) &&
        words(v.identity) &&
        Array.isArray(v.looks) &&
        v.looks.length &&
        v.looks.every((q) => linked(q) && words(q.period)),
    )
  )
    throw new Error('分析文件中的全剧资料无效。');
  if (chapters)
    for (const chapter of chapters) {
      const note = Array.isArray(result.chapters)
        ? result.chapters.find((x) => x.number === chapter)
        : result.chapters?.[chapter];
      if (!words(note?.synopsis) || !Number.isInteger(note.seconds) || note.seconds < 30 || note.seconds > 120)
        throw new Error('分析文件缺少章节结果。');
    }
}

export async function restoreAnalysis(data, s, project) {
  if (s.bible) throw new Error('此项目已生成全剧资料，未覆盖。');
  if (data?.format !== 'mazixiong-analysis-v1' || data.source !== (await fingerprint(s, project)))
    throw new Error('所选章节或原文与进度文件不一致，未覆盖当前进度。');
  const req = data.requirements;
  if (
    !req ||
    !['style', 'avoid', 'rules', 'promptRules'].every((k) => typeof req[k] === 'string') ||
    !['9:16', '16:9'].includes(req.ratio)
  )
    throw new Error('分析文件缺少改编要求。');
  const settings = {
    style: req.style,
    rules: req.rules,
    avoid: req.avoid,
    promptRules: req.promptRules,
    ratio: req.ratio === '9:16' ? 0 : 1,
  };
  if (data.bible) {
    checkAnalysis(
      data.bible,
      s.ids.map((i) => i + 1),
    );
    const materials = seriesAssets(data.bible);
    Object.assign(s, settings, {
      bible: data.bible,
      asset: 0,
      configured: true,
      locked: false,
      descriptions: materials.map((a) => a.description),
      images: materials.map(() => []),
      refs: materials.map(() => 0),
    });
    for (const i of s.ids) s.episodes[i].goal = data.bible.chapters[i + 1].seconds;
    delete s.pending;
    return;
  }
  const groups = batches(s.ids.map((i) => ({ number: i + 1, text: project.chapterText[i] })));
  const cache = {};
  for (const [index, g] of groups.entries()) {
    const key = 'part' + index,
      packet = data.cache?.[key];
    if (!packet) continue;
    checkAnalysis(
      packet.result,
      g.map((c) => c.number),
    );
    cache[key] = packet;
  }
  if (!cache.part0) throw new Error('还没有可转移的已完成批次。');
  if (Object.keys(cache).length === groups.length) {
    for (let n = groups.length, level = 0; n > 1; n = Math.ceil(n / 3), level++)
      for (let i = 0; i + 1 < n; i += 3) {
        const key = 'merge' + level + '-' + i;
        if (!data.cache[key]) continue;
        checkAnalysis(data.cache[key].result);
        cache[key] = data.cache[key];
      }
  }
  if (Object.keys(s.pending?.cache || {}).some((key) => !cache[key]))
    throw new Error('导入文件缺少当前项目已保存的批次，未覆盖进度。');
  if (Object.keys(cache).length <= Object.keys(s.pending?.cache || {}).length)
    throw new Error('当前进度已相同或更靠前，无需覆盖。');
  Object.assign(s, settings);
  s.pending = { signature: signatureFor(s, project), cache };
}
