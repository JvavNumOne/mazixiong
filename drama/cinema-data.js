import { checkedSelection, selectionReport } from './cinema-selection.js';
// Share the exact chapter order and numbering between the browser and the worker.
// Empty chapters keep their place in the manuscript, but incur no model usage.
export function cinemaChapters(book) {
  return book.chapters.map((c, i) => ({
    id: c.id || 'chapter-' + (i + 1), number: i + 1,
    title: c.title?.trim() || '未命名章节', text: c.body?.trim() || '',
  })).filter(c => c.text);
}

export const cinemaForms = Object.freeze({
  auto:'自动识别', novel:'小说', prose:'散文 / 随笔', poetry:'诗歌', memoir:'纪实 / 回忆录', other:'其他文本',
});
export const cinemaActions = { read: '全书解析', outline: '核心主线与剧情取舍', plans: '电影方案', scenes: '电影分场' };
export const working = job => ['queued', 'running', 'pausing'].includes(job?.status);
export const suggestedMinutes = form => form === 'poetry' ? 5 : form === 'prose' ? 10 : 90;
export const optionsFor = (edits = {}) => ({
  minutes: edits.minutes ?? suggestedMinutes(edits.form), direction: edits.direction || '', planIndex: edits.planIndex || 0,
  form: edits.form || 'auto', selection: edits.selection ?? null,
});

export function changedSource(book) {
  return [book._revision, ...book.chapters.map(c => [c.id, c._revision])];
}

// Keep author edits separate from the last successful generation. A new
// generation can be previewed without rewriting a production already underway.
export function cutFor(state, edits) {
  const { cut = {} } = safeCinemaEdits(edits, state);
  const shots = state.scenes || [];
  const positions = new Map((cut.order || []).map((number, i) => [number, i]));
  const scenes = shots.map(scene => ({ ...scene, ...cut.changes?.[scene.number], number: scene.number }))
    .sort((a, b) => (positions.get(a.number) ?? a.number) - (positions.get(b.number) ?? b.number));
  const removed = new Set(cut.removed || []);
  const kept = scenes.filter(scene => !removed.has(scene.number));
  const times = new Map();
  let seconds = 0;
  for (const scene of kept) {
    times.set(scene.number, seconds);
    seconds += scene.seconds;
  }
  return { scenes, kept, removed, times, seconds };
}

const record = value => value !== null && typeof value === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const fields = (value, keys) => {
  if (!record(value) || Object.keys(value).some(k => !keys.includes(k))) throw new Error('电影编辑包含无效字段。');
};
const validText = value => typeof value === 'string' && value.isWellFormed() && !value.includes('\0');
const plainText = (value, limit = 3000) => {
  if (!validText(value)) throw new Error('请填写有效文本。');
  if (value.length > limit) throw new Error('内容超过 ' + limit + ' 字。');
  return value;
};
const decimal = value => typeof value === 'string' && /^\d+$/u.test(value) ? Number(value) : value;
const sceneFields = ['title','seconds','summary','chapters','location','characters','opening','ending','transition'];

// A form sends decimal strings and comma-separated lists. The saved edit
// contains numbers and arrays. Check both forms without implicit coercions.
export function editedScene(values, scene, chapters) {
  fields(values, sceneFields);
  const text = (key, limit = 3000) => {
    const value = Object.hasOwn(values, key) ? values[key] : '';
    return plainText(value, limit).trim();
  };
  const seconds = decimal(values.seconds);
  if (!Number.isInteger(seconds) || seconds < 30 || seconds > 1200) throw new Error('单场时长须为 30 至 1,200 秒的整数。');
  if (!text('title', 120) || !text('summary')) throw new Error('请填写场名和剧情。');
  if (!text('location')) throw new Error('请填写场景。');
  const sources = Array.isArray(values.chapters) ? values.chapters : text('chapters').split(/[、，,\s]+/u).map(decimal);
  if (!sources.length || !sources.every(n => Number.isSafeInteger(n) && n > 0 && (!chapters || chapters.has(n))) ||
      sources.join(',').length > 3000) throw new Error('请填写有正文的原章号，多个章号用逗号分隔。');
  const people = Array.isArray(values.characters) ? values.characters : text('characters').split(/[、，,]+/u);
  const names = people.map(name => plainText(name).trim()).filter(Boolean);
  if (names.join(',').length > 3000 || names.some(name => /[、，,]/u.test(name))) throw new Error('请核对出场人物。');
  return { ...scene, title: text('title', 120), summary: text('summary'), seconds, chapters: [...new Set(sources)],
    location: text('location'), opening: text('opening'), ending: text('ending'), transition: text('transition'),
    characters: [...new Set(names)] };
}

const settings = {
  form: value => typeof value === 'string' && Object.hasOwn(cinemaForms,value),
  minutes: n => Number.isInteger(n) && n >= 2 && n <= 240,
  planIndex: n => n === 0 || n === 1,
  direction: value => validText(value) && value.length <= 3000,
};
const fixedFields = ['number','act','dependsOn','risk'];

// Full scenes echoed by the editor include read-only fields. Never take a
// scene's identity, dependencies or risk assessment from the request.
function checkedChange(patch, scene, chapters) {
  fields(patch, [...sceneFields, ...fixedFields]);
  for (const key of fixedFields) {
    if (!Object.hasOwn(patch, key)) continue;
    const value = patch[key], original = scene[key];
    const same = Array.isArray(original)
      ? Array.isArray(value) && value.length === original.length && original.every((n,i) => value[i] === n)
      : value === original;
    if (!same) throw new Error('场号、幕次和依赖信息不可修改。');
  }
  const values = Object.fromEntries(sceneFields.map(k => [k, Object.hasOwn(patch, k) ? patch[k] : scene[k]]));
  if (!Number.isInteger(values.seconds) || !Array.isArray(values.chapters) || !Array.isArray(values.characters))
    throw new Error('请核对场次时长、来源章号和出场人物。');
  const result = editedScene(values, scene, chapters);
  if (result.chapters.length !== values.chapters.length || result.characters.length !== values.characters.length)
    throw new Error('章号和出场人物不可为空或重复。');
  return result;
}

function checkedCut(cut, state, chapters, recover = false) {
  fields(cut, ['key','order','removed','changes']);
  if (!state.scenes?.length || typeof cut.key !== 'string' || !cut.key || cut.key !== state.sceneKey)
    throw new Error('分场版本已变化，请刷新后重试。');
  const originals = new Map(state.scenes.map(s => [s.number, s]));
  const result = { key: state.sceneKey };
  for (const key of ['order','removed']) {
    if (!Object.hasOwn(cut, key)) continue;
    const ids = cut[key];
    if (!Array.isArray(ids) || ids.length > originals.size || (key === 'order' && ids.length !== originals.size) ||
        new Set(ids).size !== ids.length || !ids.every(n => Number.isSafeInteger(n) && originals.has(n)))
      throw new Error('场次排序或试删清单无效。');
    result[key] = [...ids];
  }
  if (Object.hasOwn(cut, 'changes')) {
    if (!record(cut.changes)) throw new Error('场次修改格式无效。');
    result.changes = {};
    for (const [key, patch] of Object.entries(cut.changes)) {
      const scene = originals.get(Number(key));
      if (!scene || String(scene.number) !== key) throw new Error('找不到要修改的场次。');
      try {
        result.changes[key] = checkedChange(patch, scene, chapters);
      } catch (error) {
        if (!recover) throw error;
        // A missing chapter invalidates only the affected scene edit.
      }
    }
  }
  return result;
}

// Validate writes strictly. Old local drafts and earlier cuts are read
// defensively so changing the source never locks the author out of the book.
const chapterSet = chapters => Array.isArray(chapters) ? new Set(chapters.map(c => c.number)) : chapters;
export function validateCinemaEdits(edits, state, chapters) {
  fields(edits, [...Object.keys(settings), 'cut', 'selection']);
  const result = {};
  for (const [key, value] of Object.entries(edits)) {
    if (key === 'selection') result.selection = checkedSelection(value, state.outline);
    else if (key === 'cut') result.cut = checkedCut(value, state, chapterSet(chapters));
    else if (settings[key](value)) result[key] = value;
    else throw new Error('请核对目标片长、改编要求和所选方案。');
  }
  return result;
}

// Validate after merging a partial patch, using the actual saved runtime.
export function checkConfirmedSelection(edits, state) {
  if (!edits.selection?.confirmed) return;
  const { outline } = state;
  if (!outline || outline.analysisKey !== state.analysisKey || (outline.form || 'auto') !== (edits.form || 'auto'))
    throw new Error('原文或文体已改变，请重新提炼主线。');
  const report = selectionReport(outline, edits.selection, edits.minutes ?? 90);
  const issue = report.issues.find(r=>r.blocking);
  if (issue) throw new Error(issue.message);
}

export function safeCinemaEdits(edits, state, chapters) {
  if (!record(edits)) return {};
  const result = {};
  for (const key of Object.keys(settings)) {
    if (Object.hasOwn(edits, key) && settings[key](edits[key])) result[key] = edits[key];
  }
  if (edits.cut && edits.cut.key === state.sceneKey) {
    try { result.cut = checkedCut(edits.cut, state, chapterSet(chapters), true); }
    catch { /* Use the original scenes if the saved cut is no longer valid. */ }
  }
  if (edits.selection && state.outline && state.outline.analysisKey === state.analysisKey &&
      (state.outline.form || 'auto') === (result.form || 'auto')) {
    try { result.selection = checkedSelection(edits.selection, state.outline); }
    catch { /* A newer outline replaces the old choices. */ }
  }
  return result;
}

export function storyIndex(state, chapters) {
  const index = new Map();
  for (const c of chapters) {
    const row = state.chapters?.[c.number];
    if (!row || row.id !== c.id) continue;
    for (const fact of row.facts || []) {
      const key = fact.type + '/' + fact.name;
      if (!index.has(key)) index.set(key, { key, name: fact.name, type: fact.type, events: [] });
      index.get(key).events.push({ ...fact, number: c.number, title: c.title });
    }
  }
  return [...index.values()].sort((a,b) => b.events.length - a.events.length);
}

export function quoteRange(text, fact) {
  if (!fact?.quote) return null;
  const start = text.slice(fact.start, fact.end) === fact.quote ? fact.start : text.indexOf(fact.quote);
  return start < 0 ? null : [start, start + fact.quote.length];
}
