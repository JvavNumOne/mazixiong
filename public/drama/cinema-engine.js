// The book stays outside the checkpoint. Only evidence ranges and short quotations
// are persisted, so a subsequent request never has to send the entire manuscript.
import { batches, dramaPromptLimit } from './adaptation.js';
import { selectionReport } from './cinema-selection.js';

const readSize = 16000;
const excerpt = (text, length) => String(text ?? '').slice(0, length).toWellFormed();
// Long split chapters must retain their ending as well as their opening.
const synopsisOf = (text, max) => text.length <= max ? text :
  excerpt(text, max / 2) + ' … ' + text.slice(-max / 2).toWellFormed();
const sample = (items, max) => items.length <= max ? items :
  Array.from({ length: max }, (_, i) => items[Math.round((items.length - 1) * i / (max - 1))]);
const groups = (rows, width) => {
  const result = [];
  for (let i = 0; i < rows.length; i += width) result.push(rows.slice(i, i + width));
  return result;
};

// Synchronous cache tags, not authentication. The per-object cache avoids scanning
// the same five million characters on each UI render and still notices an edit.
function tag(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  let left = 2166136261, right = 5381;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    left = Math.imul(left ^ c, 16777619);
    right = Math.imul(right, 33) ^ c;
  }
  return text.length + '.' + (left >>> 0).toString(36) + '.' + (right >>> 0).toString(36);
}
const fingerprints = new WeakMap();
function sourceKey(chapter) {
  const { id, title, text } = chapter;
  const previous = fingerprints.get(chapter);
  if (previous && previous.id === id && previous.title === title && previous.text === text) return previous.key;
  const key = tag([id, title, tag(text)]);
  fingerprints.set(chapter, { id, title, text, key });
  return key;
}

function inventory(state, chapters, forceNumbers = [], jobId) {
  const saved = new Map(Object.values(state.chapters || {}).map((c) => [c.id, c]));
  const forced = new Set(forceNumbers);
  const ids = new Set(), numbers = new Set();
  const rows = [], staleNumbers = [], pendingNumbers = [];
  let moved = false;
  for (const source of [...chapters].sort((a, b) => a.number - b.number)) {
    const { id, number, text } = source;
    if (typeof text !== 'string' || !text.trim()) continue;
    if (!Number.isSafeInteger(number) || number < 1 || id == null || ids.has(id) || numbers.has(number))
      throw new Error('电影原文的章节编号或标识无效，请重新读取书架。');
    ids.add(id);
    numbers.add(number);
    const key = sourceKey(source);
    const old = saved.get(id);
    const refresh = forced.has(number) && !(jobId && old?.readJob === jobId);
    const note = old?.sourceKey === key && !refresh ? old : null;
    const complete = note?.through === text.length;
    if (!complete) (old && !note ? staleNumbers : pendingNumbers).push(number);
    if (old && old.number !== number) moved = true;
    rows.push({ source, number, key, note, complete, revision: note?.revision ?? ((old?.revision || 0) + 1) });
  }
  const unread = rows.filter((row) => !row.complete).map(({ source, number, note }) => ({
    number, title: excerpt(source.title, 150), text: source.text.slice(note?.through || 0),
  }));
  return {
    rows, staleNumbers, pendingNumbers, work: batches(unread, readSize),
    moved: moved || [...saved.keys()].some((id) => !ids.has(id)),
  };
}

// A stable 50-chapter volume is the smallest reduction. Eight children per
// subsequent call keep prompt size bounded even for arbitrarily many volumes.
function tree(state, rows) {
  const volumes = new Map((state.volumes || []).map((v) => [v.from, v]));
  const levels = [];
  let children = rows.map(({ number, key, revision, complete }) => ({
    from: number, to: number, key: complete ? tag([number, key, revision]) : '',
  }));
  for (let level = 0; children.length; level++) {
    const nodes = groups(children, level ? 8 : 50).map((parts) => {
      if (level && parts.length === 1) return parts[0];
      const from = parts[0].from, to = parts.at(-1).to;
      const id = [level, from, to].join('.');
      const key = parts.every((p) => p.key) ? tag([id, ...parts.map((p) => p.key)]) : '';
      const prior = level ? state.reductions?.[id] : volumes.get(from);
      return { id, from, to, key, level, parts, value: key && key === prior?.key ? prior : null };
    });
    levels.push(nodes);
    if (nodes.length === 1) break;
    children = nodes;
  }
  const nodes = levels.flatMap((items, i) => items.filter((node) => node.level === i));
  return { levels, nodes, root: levels.at(-1)?.[0] };
}

function progress(state, data) {
  const { rows, work, staleNumbers, pendingNumbers, moved } = data;
  const { root, nodes } = tree(state, rows);
  const read = work.length, summary = nodes.filter((node) => !node.value).length;
  return {
    total: rows.length,
    done: rows.length - pendingNumbers.length - staleNumbers.length,
    stale: staleNumbers.length, pending: pendingNumbers.length, staleNumbers, pendingNumbers,
    ready: !!root?.key && !moved && !summary && root.key === state.analysisKey && !!state.summary,
    batches: read, estimates: { read, summary, total: read + summary },
  };
}
export function cinemaProgress(state, chapters, forceNumbers = []) {
  return progress(state, inventory(state, chapters, forceNumbers));
}
function planBaseTag({ state, minutes = 90, direction = '', form = 'auto' }) {
  // Keep the exact key originally used by projects without an adaptation brief.
  const values = [state.analysisKey, Number(minutes), direction.trim()];
  if (form !== 'auto') values.push(form);
  return tag(values);
}
function outlineCurrent({ state, form = 'auto' }) {
  const outline = state.outline;
  return !!outline?.key && outline.analysisKey === state.analysisKey && (outline.form || 'auto') === form;
}
function selectionState(opts) {
  const { state, selection, minutes = 90 } = opts;
  if (!outlineCurrent(opts) || !selection?.confirmed || selection.key !== state.outline.key) return null;
  const report = selectionReport(state.outline, selection, minutes);
  return report.issues.some(issue => issue.blocking) ? null : report;
}
function planTag(opts, report) {
  const base = planBaseTag(opts);
  if (!report) return base;
  // Fingerprint effective decisions in story order, never object insertion order.
  return tag([base, opts.state.outline.key, report.beats.map(beat =>
    [beat.number, beat.action, beat.seconds, beat.fixed, beat.locked, beat.mergeInto, beat.note, beat.repair])]);
}
function plansCurrent(opts, report) {
  const { state } = opts;
  if (state.plans?.length !== 2) return false;
  // Changes to an unconfirmed draft must not block using the previous plan.
  // Its original brief is kept alongside it for subsequent scene generation.
  if (report || (opts.selection?.confirmed && opts.selection.key === state.outline?.key))
    return !!report && state.planKey === planTag(opts, report);
  return (state.planBaseKey || state.planKey) === planBaseTag(opts);
}
function sceneTag({ state, planIndex = 0 }) {
  const plan = state.plans?.[planIndex];
  // JSONB and some storage drivers reorder object fields.
  return tag([state.planKey, Number(planIndex), plan?.title, plan?.logline, plan?.theme, plan?.keep,
    plan?.merge, plan?.cut, plan?.ending, plan?.acts?.map((a) => [a.title, a.summary, a.seconds, a.chapters])]);
}
export function cinemaStatus(opts) {
  const { state, chapters } = opts;
  const result = cinemaProgress(state, chapters);
  const outlineReady = result.ready && outlineCurrent(opts);
  const report = outlineReady && selectionState(opts);
  const plansReady = result.ready && plansCurrent(opts, report);
  const scenesReady = plansReady && !!state.scenes?.length && !!state.sceneKey?.startsWith(sceneTag(opts) + '/');
  return { ...result, outlineReady, selectionReady: !!report, plansReady, scenesReady };
}

// These are the only dictionaries in the incremental persistence protocol.
// Other (small) fields are replaced atomically. Null deletes a dictionary key.
async function commit({ state, checkpoint }, patch) {
  for (const [field, value] of Object.entries(patch)) {
    if (field !== 'chapters' && field !== 'reductions') state[field] = value;
    else {
      const entries = state[field] ??= {};
      for (const [key, item] of Object.entries(value)) {
        if (item === null) delete entries[key];
        else entries[key] = item;
      }
    }
  }
  await checkpoint?.(state, patch);
}

function complete(opts, patch) {
  if (opts.jobId) patch.completedJob = opts.jobId;
  return commit(opts, patch);
}

function report(opts, stage, done, total, message) {
  opts.report?.({ stage, done, total, message });
}
function modelInput(opts, kind, data) {
  const direction = kind === 'cinemaRead' || kind === 'cinemaSummary' ? '' : (opts.direction || '').trim();
  const form = data.adaptation?.form || opts.form || 'auto';
  return { title: excerpt(opts.title, 250), requirements: { direction, form }, ...data };
}

async function request(opts, kind, data) {
  const input = modelInput(opts, kind, data);
  if (JSON.stringify(input).length > dramaPromptLimit) throw new Error('本批电影资料过长，请精简改编要求或来源。');
  const packet = await opts.call(kind, input);
  if (!packet?.result) throw new Error('模型未返回电影资料，请重试。');
  return { result: packet.result, model: String(packet.model || '') };
}

// A model can normalize whitespace while quoting a paragraph. Always return
// the original UTF-16 slice, never a fabricated offset or a normalized quote.
function locate(text, quote) {
  const literal = quote.trim();
  if (!literal) return null;
  const start = text.indexOf(literal);
  if (start >= 0) return [start, start + literal.length];
  const positions = [];
  let compact = '';
  for (let i = 0; i < text.length; i++) {
    if (/\s/u.test(text[i])) continue;
    compact += text[i];
    positions.push(i);
  }
  const needle = literal.replace(/\s+/gu, '');
  const at = compact.indexOf(needle);
  return at < 0 ? null : [positions[at], positions[at + needle.length - 1] + 1];
}

function chapterNote(row, part, answer) {
  const { source, number, key, note, revision } = row;
  const offset = note?.through || 0;
  const facts = [];
  for (const { type, name, detail, quote } of answer.facts) {
    const hit = locate(part.text, quote);
    if (!hit) continue;
    let stop = Math.min(hit[1], hit[0] + 48);
    if (/[\uDC00-\uDFFF]/u.test(part.text[stop])) stop--;
    const original = part.text.slice(hit[0], stop);
    const start = offset + hit[0];
    facts.push({ type, name: excerpt(name, 32), detail: excerpt(detail, 72), quote: original,
      start, end: start + original.length });
    if (facts.length === 7) break;
  }
  if (!facts.length) throw new Error('第 ' + number + ' 章未找到可核对的原句，请重试。');
  return {
    id: source.id, number, title: excerpt(source.title, 150), sourceKey: key, revision,
    through: offset + part.text.length,
    synopsis: [note?.synopsis, excerpt(answer.synopsis, 220)].filter(Boolean).join('\n'),
    facts: [...(note?.facts || []), ...facts],
  };
}

function chapterSection(note) {
  return {
    number: note.number, title: note.title, synopsis: synopsisOf(note.synopsis, 650),
    clues: sample(note.facts, 8).map((f) => [f.type, f.name, f.detail]),
  };
}
function volumeSection({ from, to, summary, highlights }) {
  return { from, to, summary, highlights };
}

export async function analyzeCinema(opts) {
  const { state, chapters, forceNumbers, jobId } = opts;
  if (jobId && jobId === state.completedJob) return state;
  const data = inventory(state, chapters, forceNumbers, jobId);
  const { rows, work } = data;
  if (!rows.length) throw new Error('请先选择有正文的章节。');
  const initial = progress(state, data);
  if (initial.ready) return state;
  const index = new Map(rows.map((row, i) => {
    row.previous = rows[i - 1];
    return [row.number, row];
  }));
  const changes = {};
  for (const n of Object.keys(state.chapters || {})) if (!index.has(Number(n))) changes[n] = null;
  for (const row of rows) {
    if (row.note && row.note.number !== row.number) row.note = { ...row.note, number: row.number };
    const old = state.chapters?.[row.number];
    // Keep an older analysis until this particular chapter has a replacement.
    if (!row.note && old?.id === row.source.id) continue;
    if (row.note !== old && (old || row.note)) changes[row.number] = row.note;
  }
  // A revision invalidates downstream work but never erases an edited scene list.
  if (!work.length && Object.keys(changes).length) await commit(opts, { analysisKey: '', chapters: changes });
  let done = initial.done;
  for (const [i, group] of work.entries()) {
    const parts = group.map((part, at) => {
      const { note, previous } = index.get(part.number);
      if (note?.synopsis) return { ...part, continued: true, prior: note.synopsis.slice(-480).toWellFormed() };
      if (previous?.complete && previous.number !== group[at - 1]?.number)
        return { ...part, prior: previous.note.synopsis.slice(-300).toWellFormed() };
      return part;
    });
    report(opts, 'read', done, rows.length, '正在阅读第 ' + group[0].number + ' 章起的原文');
    const { result, model } = await request(opts, 'cinemaRead', { chapters: parts });
    const notes = {};
    for (const part of parts) {
      const row = index.get(part.number);
      const answer = result.chapters.find((c) => c.number === row.number);
      if (!answer) throw new Error('电影解析缺少第 ' + row.number + ' 章。');
      row.note = notes[part.number] = chapterNote(row, part, answer);
      if (jobId) row.note.readJob = jobId;
      row.complete = row.note.through === row.source.text.length;
      if (row.complete) done++;
    }
    report(opts, 'read', done, rows.length, '已读 ' + done + ' 章，正在保存原文证据');
    await commit(opts, { ...(i ? {} : { analysisKey: '' }), chapters: i ? notes : { ...changes, ...notes }, model });
  }

  const { root, nodes, levels } = tree(state, rows);
  const missing = nodes.filter((n) => !n.value);
  for (const [i, node] of missing.entries()) {
    const { level, parts, from, to, key, id } = node;
    const sections = level ? parts.map((p) => volumeSection(p.value)) :
      parts.map((p) => chapterSection(index.get(p.from).note));
    report(opts, 'summary', i, missing.length, '正在汇总第 ' + from + ' 至 ' + to + ' 章');
    const { result, model } = await request(opts, 'cinemaSummary', { level, sections });
    const highlights = result.highlights.slice(0, 12).map(({ number, detail }) => ({
      number, detail: excerpt(detail, 64),
    }));
    node.value = { from, to, key, highlights, summary: synopsisOf(result.summary, 800) };
    const patch = level ? { reductions: { [id]: node.value } } :
      { volumes: levels[0].map((v) => v.value).filter(Boolean) };
    report(opts, 'summary', i + 1, missing.length, '已汇总第 ' + from + ' 至 ' + to + ' 章');
    await commit(opts, { ...patch, model });
  }
  const valid = new Set(nodes.filter((n) => n.level).map((n) => n.id));
  const obsolete = Object.keys(state.reductions || {}).filter((id) => !valid.has(id));
  await complete(opts, {
    analysisKey: root.key, summary: root.value.summary,
    volumes: levels[0].map((node) => node.value),
    reductions: Object.fromEntries(obsolete.map((id) => [id, null])),
  });
  report(opts, 'summary', missing.length, missing.length, '全书解析完成');
  return state;
}

// Keep the relative pace chosen by the writer while repairing an approximate
// model total. Water filling respects both bounds before rounding to seconds.
function durations(weights, total, max = total) {
  if (!weights.length || weights.some((n) => !Number.isSafeInteger(n) || n < 1) ||
      total < weights.length * 30 || total > max * weights.length)
    throw new Error('电影段落时长无效，请重新生成。');
  const fit = (weight, scale) => Math.min(max, Math.max(30, scale * weight));
  let lo = 0, hi = total;
  for (let i = 0; i < 64; i++) {
    const mid = (lo + hi) / 2;
    if (weights.reduce((sum, weight) => sum + fit(weight, mid), 0) <= total) lo = mid;
    else hi = mid;
  }
  const exact = weights.map((weight) => fit(weight, lo));
  const seconds = exact.map(Math.floor);
  const remaining = total - seconds.reduce((sum, n) => sum + n, 0);
  const order = seconds.map((n, i) => ({ i, fraction: exact[i] - n }))
    .filter(({ i }) => seconds[i] < max).sort((a, b) => b.fraction - a.fraction);
  for (const { i } of order.slice(0, remaining)) seconds[i]++;
  return seconds;
}

function target({ minutes = 90 }) {
  const value = Number(minutes);
  if (!Number.isInteger(value) || value < 2 || value > 240) throw new Error('电影时长请填写 2 至 240 分钟的整数。');
  return value * 60;
}

// A volume's highlights are editorial picks, not an inventory. A synopsis can
// mention many more chapters. Give the planner explicit, citable evidence from
// the completed notes without sending the manuscript or changing checkpoints.
function planningSections(opts, rows, kind, brief) {
  const { state } = opts;
  const fits = sections => JSON.stringify(modelInput(opts, kind, { ...brief, sections })).length <= dramaPromptLimit;
  // Use the reviewer's sections after confirmation. A repeated end number is
  // a second beat inside the same source (e.g. a poem) and shares its evidence.
  const selected = brief.adaptation?.beats.filter(beat => beat.action !== 'drop');
  const available = selected ? rows.filter(row =>
    selected.some(b => row.number >= b.from && row.number <= b.to)) : rows;
  if (!available.length) throw new Error('请至少保留一段有原文依据的内容。');
  if (available.length <= 50) {
    const chapters = available.map(row => chapterSection(row.note));
    if (fits(chapters)) return chapters;
  }
  const parts = selected || tree(state, rows).levels.find(nodes => nodes.length <= 50).map(node => node.value);
  // Only actual, nonblank chapters qualify. Group by position in the tree,
  // never by assuming that every integer between from and to exists.
  let i = 0;
  const volumes = parts.map(value => {
    const start = i;
    while (i < available.length && available[i].number <= value.to) i++;
    return { value, notes: available.slice(start, i) };
  }).filter(v => v.notes.length);
  // On large manuscripts reduce the per-chapter excerpt before dropping detail.
  for (const size of [160, 64, 32, 16, 10]) {
    if ((size + 24) * available.length > dramaPromptLimit) continue;
    const sections = volumes.map(({value, notes}) => ({
      from: value.from, to: value.to, summary: synopsisOf(value.summary, size < 32 ? 360 : 800),
      highlights: notes.map(({ number, note }) => ({
        number, detail: excerpt((size >= 64 && note.title ? note.title.slice(0, 32).toWellFormed() + ' · ' : '') +
          note.synopsis.trim(), size),
      })),
    }));
    if (fits(sections)) return sections;
  }
  // Extremely long manuscripts still get coverage from every section. Always
  // include its last actual chapter, even when the volume highlights omitted
  // it, so that a valid final beat and every locked endpoint remain citable.
  for (const count of [12, 5, 2]) {
    const sections = volumes.map(({ value, notes }) => {
      const highlights = value.highlights?.length ? sample(value.highlights, count).slice() :
        sample(notes, count).map(({number, note}) => ({number, detail: excerpt(note.synopsis, 72)}));
      const last = notes.at(-1);
      if (!highlights.some(h => h.number === last.number))
        highlights.push({number: last.number, detail: excerpt(last.note.synopsis, 72)});
      return {from: value.from, to: value.to, summary: synopsisOf(value.summary, 400), highlights};
    });
    if (fits(sections)) return sections;
  }
  throw new Error('改编资料过长，请精简改编要求或取舍备注。');
}

export async function outlineCinema(opts) {
  const { state, chapters, minutes = 90, direction = '', form = 'auto', planIndex = 0, jobId } = opts;
  if (jobId && jobId === state.completedJob) return state;
  const data = inventory(state, chapters);
  if (!progress(state, data).ready) throw new Error('请先完成当前原文的全书解析。');
  const brief = { summary: state.summary, targetSeconds: target(opts) };
  if (plansCurrent(opts, selectionState(opts)) && state.plans[planIndex]) {
    const {title, logline, theme, keep, merge, cut, ending} = state.plans[planIndex];
    brief.priorPlan = {title, logline, theme, keep, merge, cut, ending};
  }
  const sections = planningSections(opts, data.rows, 'cinemaOutline', brief);
  report(opts, 'outline', 0, 1, '正在提炼核心主线与剧情取舍');
  const { result, model } = await request(opts, 'cinemaOutline', { ...brief, sections });
  const { protagonist, goal, conflict, stakes, arc, ending } = result;
  const positions = new Map(data.rows.map((row, index) => [row.number, index]));
  let previous = -1;
  const beats = result.beats.map(({endChapter, ...beat}, index) => {
    const last = positions.get(endChapter);
    if (last === undefined || last < previous) throw new Error('第 ' + (index + 1) + ' 段的原文范围无效。');
    const from = last === previous ? endChapter : data.rows[previous + 1].number;
    previous = last;
    return { ...beat, number: index + 1, from, to: endChapter };
  });
  if (previous !== data.rows.length - 1) throw new Error('主线遗漏原文末段，请重新提炼。');
  const outline = {
    analysisKey: state.analysisKey, minutes: Number(minutes), direction, form,
    detectedForm: form === 'auto' ? result.detectedForm : form,
    protagonist, goal, conflict, stakes, arc, ending, beats,
  };
  // An explicit regeneration must not pick up an older confirmation, even
  // when the model returns exactly the same breakdown.
  outline.key = tag([jobId || crypto.randomUUID(), outline]);
  await complete(opts, { outline, model });
  report(opts, 'outline', 1, 1, '核心主线和剧情取舍已生成');
  return state;
}

function adaptationFor(outline, report) {
  const { protagonist, goal, conflict, stakes, arc, ending } = outline;
  const form = outline.detectedForm || outline.form || 'auto';
  const beats = report.beats.map(({number, title, summary, from, to, action, seconds, locked, mergeInto, note, repair}) =>
    ({number, title, summary, from, to, action, seconds, locked, mergeInto, note, repair}));
  const requiredChapters = [...new Set(beats.filter(b => b.locked).map(b => b.to))];
  return { protagonist, goal, conflict, stakes, arc, ending, form, beats, requiredChapters };
}

function timedPlan(plan, targetSeconds, adaptation) {
  const times = durations(plan.acts.map(act => act.seconds), targetSeconds);
  const acts = plan.acts.map((act, i) => ({ ...act, seconds: times[i], chapters: [...act.chapters] }));
  // Anchor a missing required citation to the act that contains the midpoint
  // of that beat's allocated running time. Never displace an existing source.
  let start = 0;
  for (const beat of adaptation?.beats || []) {
    const midpoint = start + beat.seconds / 2;
    start += beat.seconds;
    if (!beat.locked || acts.some(act => act.chapters.includes(beat.to))) continue;
    const act = acts[midpoint < times[0] ? 0 : midpoint < times[0] + times[1] ? 1 : 2];
    if (act.chapters.length >= 30)
      throw new Error('无法加入第 ' + beat.number + ' 段必留依据，该幕已有 30 个来源章号。');
    act.chapters.push(beat.to);
  }
  return { ...plan, acts };
}

export async function planCinema(opts) {
  const { state, chapters } = opts;
  if (opts.jobId && opts.jobId === state.completedJob) return state;
  const data = inventory(state, chapters);
  if (!progress(state, data).ready) throw new Error('请先完成当前原文的全书解析。');
  const targetSeconds = target(opts);
  if (state.outline && !outlineCurrent(opts)) throw new Error('原文或体裁已变化，请重新提炼核心主线。');
  const review = selectionState(opts);
  if ((state.outline || opts.selection) && !review)
    throw new Error('请先检查剧情取舍，解决冲突并确认后再生成方案。');
  const adaptation = review ? adaptationFor(state.outline, review) : null;
  const brief = { summary: state.summary, targetSeconds, ...(adaptation ? { adaptation } : {}) };
  const sections = planningSections(opts, data.rows, 'cinemaPlans', brief);
  report(opts, 'plans', 0, 1, '正在设计两种电影改编方案');
  const { result, model } = await request(opts, 'cinemaPlans', { ...brief, sections });
  const plans = result.plans.map(plan => timedPlan(plan, targetSeconds, adaptation));
  await complete(opts, { plans, planKey: planTag(opts, review), planBaseKey: planBaseTag(opts),
    planAdaptation: adaptation, model });
  report(opts, 'plans', 1, 1, '电影方案已生成');
  return state;
}

// A long act is written over several bounded calls. Every batch has a stable
// range of scene numbers and seconds, independent of the number of chapters.
function sceneBatches(plan) {
  let number = 1;
  return plan.acts.flatMap((act, i) => {
    const count = Math.max(1, Math.round(act.seconds / 90));
    const size = Math.ceil(count / Math.ceil(count / 9));
    const batches = groups(Array.from({ length: count }, () => number++), size);
    const at = (index) => Math.round(act.seconds * Math.min(count, index * size) / count);
    return batches.map((numbers, j) => ({
      act: i + 1, batch: j + 1, totalBatches: batches.length, numbers,
      targetSeconds: at(j + 1) - at(j),
    }));
  });
}

function sceneSource(note, text, factLimit = 7) {
  const { number, title, synopsis } = note;
  const facts = sample(note.facts, factLimit).map(({ type, name, detail, start, end }) => ({
    type, name, detail, quote: text.slice(start, end),
  }));
  return { number, title, synopsis: synopsisOf(synopsis, factLimit === 7 ? 520 : 240), facts };
}

export async function sceneCinema(opts) {
  const { chapters, state, planIndex = 0 } = opts;
  if (opts.jobId && opts.jobId === state.completedJob) return state;
  if (!cinemaStatus(opts).plansReady) throw new Error('请先按当前片长和要求生成电影方案。');
  const plan = state.plans[planIndex];
  if (!plan || plan.acts.reduce((sum, act) => sum + act.seconds, 0) !== target(opts))
    throw new Error('电影方案或时长已变化，请重新生成方案。');
  const sources = new Map(chapters.map((c) => [c.number, c.text]));
  const key = sceneTag(opts);
  const work = sceneBatches(plan);
  const scenes = state.sceneWork?.key === key ? [...state.sceneWork.scenes] : [];
  for (const [i, batch] of work.entries()) {
    if (batch.numbers.at(-1) <= scenes.length) continue;
    const act = plan.acts[batch.act - 1];
    const evidence = factLimit => act.chapters.map((number) => {
      if (!sources.has(number)) throw new Error('第 ' + number + ' 章缺少原文，请检查方案。');
      return sceneSource(state.chapters[number], sources.get(number), factLimit);
    });
    report(opts, 'scenes', i, work.length, '正在编写第 ' + batch.act + ' 幕 · 第 ' + batch.numbers[0] + ' 场起');
    const brief = {
      ...batch, plan, sources: evidence(7),
      ...(state.planAdaptation ? { adaptation: state.planAdaptation } : {}),
      previous: scenes.at(-1) || null,
      history: scenes.map((s) => [s.number, excerpt(s.title, 30), excerpt(s.summary, 55)]),
    };
    // Preserve every chapter and all author choices in a dense late act.
    // Reduce quotation count before the call, never retry a paid response.
    if (brief.adaptation && JSON.stringify(modelInput(opts, 'cinemaScenes', brief)).length > dramaPromptLimit)
      brief.sources = evidence(2);
    const { result, model } = await request(opts, 'cinemaScenes', brief);
    const seconds = durations(result.scenes.map((scene) => scene.seconds), batch.targetSeconds, 180);
    scenes.push(...result.scenes.map((scene, j) => ({ ...scene, seconds: seconds[j], act: batch.act })));
    // Only publish a complete cut. A changed result must not inherit a previous
    // cut's per-scene edits merely because the author reused the same parameters.
    const patch = i + 1 === work.length ?
      { scenes, sceneKey: key + '/' + tag(scenes), sceneWork: null } :
      { sceneWork: { key, scenes: [...scenes] } };
    report(opts, 'scenes', i + 1, work.length, '已编写至第 ' + scenes.length + ' 场');
    if (patch.sceneWork) await commit(opts, { ...patch, model });
    else await complete(opts, { ...patch, model });
  }
  report(opts, 'scenes', work.length, work.length, '全片分场已生成');
  return state;
}

export function cinemaRisks(scenes, removedNumbers = []) {
  const removed = new Set(removedNumbers);
  const seen = new Set(), risks = [];
  const riskOf = new Map(scenes.map((scene) => [scene.number, scene.risk]));
  for (const scene of scenes) {
    if (removed.has(scene.number)) continue;
    const missing = scene.dependsOn.filter((number) => !seen.has(number));
    if (missing.length) risks.push({
      number: scene.number, missing, risk: missing.map((n) => riskOf.get(n)).filter(Boolean).join('；') || scene.risk,
    });
    seen.add(scene.number);
  }
  return risks;
}
