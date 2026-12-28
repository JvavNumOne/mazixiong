import { seriesAssets } from './adaptation.js';
import { projectDefaults } from './project-defaults.js';
import { fromBook } from './source.js';
import { openProject, openAccountProject, localSnapshots } from './store.js';

const clip = (v, max) => String(v ?? '').trim().slice(0, max).toWellFormed();
const unique = items => [...new Set(items)];
const movieUrl = id => '/mazixiong/drama.html?book=' + encodeURIComponent(id);
export function unitName(unit) {
  return '第 ' + String(unit.scene).padStart(2, '0') + ' 场' +
    (unit.parts > 1 ? ' · ' + unit.part + '/' + unit.parts : '');
}

// Keep the edit's duration exact. A 121 s scene should never turn into 120 + 1.
export function unitDurations(seconds) {
  if (!Number.isSafeInteger(seconds) || seconds < 30 || seconds > 24 * 3600)
    throw new Error('请检查电影分场时长，每场至少需要 30 秒。');
  const n = Math.ceil(seconds / 120);
  return Array.from({ length: n }, (_, i) =>
    Math.round(seconds * (i + 1) / n) - Math.round(seconds * i / n));
}

// Assign each story beat once. A short synopsis can leave some intermediate
// units without their own sentence. Give them an explicit handoff instead of
// replaying the same action or cutting a sentence in the middle of a word.
function sceneText(scene, parts) {
  const summary = scene.summary.trim();
  const sentences = summary.split(/(?<=[。？！；\n])/u).filter(s => s.trim());
  if (parts === 1) return [summary];
  const beats = sentences.length >= parts ? sentences : summary.split(/(?<=[。？！；，、：\n])/u).filter(s => s.trim());
  const sections = Array.from({ length: parts }, () => []);
  for (const [i, beat] of beats.entries()) {
    const pos = beats.length >= parts ? Math.floor(i * parts / beats.length) :
      beats.length === 1 ? Math.floor(parts / 2) : Math.round(i * (parts - 1) / (beats.length - 1));
    sections[pos].push(beat);
  }
  return sections.map((group, i) => [
    i === 0 && scene.opening,
    group.join('').trim() || (i === parts - 1 ? '' : '延续此刻的动作和反应，衔接下一段。'),
    i === parts - 1 && scene.ending,
  ].filter(Boolean).join('\n') || '承接前段，收束本场。');
}

// Each reference points into the exact imported novel. Shorten context around
// the best matching real quote, never present a generated summary as a quote.
function sceneEvidence(scene, sources, archive) {
  const keys = new Set([...scene.characters, scene.location]);
  const score = f => Number(keys.has(f.name)) * 3 +
    Number(!!f.name && scene.summary.includes(f.name)) * 2 + Number(f.type === '事件');
  const budget = Math.max(1, Math.min(470, Math.floor(2400 / scene.chapters.length)));
  return scene.chapters.map(number => {
    const source = sources.get(number);
    if (!source?.text?.trim()) throw new Error('缺少第 ' + number + ' 章正文，请检查分场依据。');
    const facts = archive?.[number]?.facts || [];
    const match = facts.filter(f => f.quote && source.text.slice(f.start, f.end) === f.quote)
      .sort((a, b) => score(b) - score(a))[0];
    let start = Math.max(0, Math.min(source.text.length - budget, (match?.start || 0) - Math.floor(budget / 3)));
    if (/[\uDC00-\uDFFF]/u.test(source.text[start])) start--;
    let end = Math.min(start + budget, source.text.length);
    if (/[\uDC00-\uDFFF]/u.test(source.text[end])) end++;
    return { number, title: clip(source.title, 80), start, end, text: source.text.slice(start, end) };
  });
}

export function buildMovieProject({ book, chapters, scenes, plan, minutes, summary, direction, archive }) {
  if (!book?.id || !Array.isArray(scenes) || !scenes.length || !Array.isArray(chapters) || !plan?.title)
    throw new Error('请先选择电影方案并保留至少一场戏。');
  const sources = new Map(chapters.map(c => [c.number, c]));
  const title = clip(book.title || '未命名小说', 180);
  const units = [], selected = [], notes = {}, people = new Map(), places = new Map(), sceneIds = new Set();
  let offset = 0;
  for (const scene of scenes) {
    if (!Number.isSafeInteger(scene.number) || scene.number < 1 || sceneIds.has(scene.number) || !scene.summary?.trim() ||
      !scene.location?.trim() || !scene.chapters?.length || !Array.isArray(scene.characters))
      throw new Error('电影分场信息不完整或场号重复，请核对场次。');
    sceneIds.add(scene.number);
    const seconds = unitDurations(scene.seconds);
    const story = sceneText(scene, seconds.length);
    const references = sceneEvidence(scene, sources, archive);
    const cast = unique(scene.characters.map(name => name.trim()).filter(Boolean));
    const location = scene.location.trim();
    const scope = seconds.map((_, j) => units.length + j + 1);
    const facts = scene.chapters.flatMap(n => archive?.[n]?.facts || []);
    for (const name of cast) {
      if (!people.has(name)) {
        const record = facts.find(f => f.type === '人物' && f.name === name);
        const detail = clip(record?.detail || '', 220);
        people.set(name, {
          name,
          identity: detail || name,
          looks: [{
            period: '主造型',
            description: (detail ? '角色资料为「' + detail + '」。' : '') +
              '只取年龄、面容和衣饰线索，保持同一时期的外观一致。',
            episodes: [],
          }],
        });
      }
      people.get(name).looks[0].episodes.push(...scope);
    }
    if (!places.has(location)) {
      const record = facts.find(f => f.type === '场景' && f.name === location);
      places.set(location, { name: location, description: clip(record?.detail || location, 240), episodes: [] });
    }
    places.get(location).episodes.push(...scope);
    for (const [i, duration] of seconds.entries()) {
      const unit = {
        act: scene.act, scene: scene.number, title: scene.title, part: i + 1, parts: seconds.length,
        location, characters: cast, seconds: duration, offset, chapters: [...scene.chapters],
        opening: scene.opening, ending: scene.ending, transition: scene.transition, summary: scene.summary, references,
      };
      units.push(unit);
      const body = story[i];
      selected.push({ id: 'u' + units.length, title: scene.title, body, actors: cast, scene: location });
      notes[units.length] = { number: units.length, synopsis: body, seconds: duration };
      offset += duration;
    }
  }
  const premise = clip(plan.logline || book.premise, 200);
  const world = clip(book.world, 250);
  const movie = { bookId: book.id, title, plan: plan.title, minutes, seconds: offset, units };
  const originBook = {
    title: plan.title.startsWith(title) ? plan.title : title + ' · ' + plan.title,
    genre: book.genre || '电影', premise, world, movieBookId: book.id,
    movie: { bookId: book.id, title, plan: plan.title, minutes, seconds: offset, units: units.length },
  };
  const snapshot = { order: selected.map(c => c.id), selected, originBook };
  const project = fromBook({ ...originBook, chapters: [] }, snapshot, { manuscriptOnly: true });
  const bible = {
    model: '分场表与原著档案',
    summary: [premise, plan.theme, plan.ending, clip(summary, 2800)].filter(Boolean).join('\n'),
    characters: [...people.values()], scenes: [...places.values()], chapters: notes,
  };
  const assets = seriesAssets(bible);
  const state = {
    ...projectDefaults(project),
    imported: true, configured: true, locked: false, page: 'home', ratio: 1, movie, bible,
    rules: ['依据已确认的电影分场表，保持动作、道具、情绪和人物关系连续。遵守各场的叙事顺序，避免分集回顾和片尾悬念。',
      clip(direction, 5000)].filter(Boolean).join('\n'),
    descriptions: assets.map(a => a.description), refs: assets.map(() => 0), images: assets.map(() => []),
  };
  for (const [i, ep] of state.episodes.entries()) {
    ep.custom = true;
    ep.goal = units[i].seconds;
  }
  return { state, snapshot };
}

// An edit creates a new immutable cut. Reopening the same cut must not
// overwrite saved scenes, render versions, images, voices or running jobs.
export async function createMovieProject(input, open) {
  const { workspace } = input;
  const { state, snapshot } = buildMovieProject(input);
  const data = JSON.stringify(['film-v1', state.movie, state.rules, state.bible, snapshot]);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
  const id = 'snapshot.' + Array.from(new Uint8Array(hash), v => v.toString(16).padStart(2, '0')).join('');
  const store = open ? await open(workspace, id) : workspace === 'local'
    ? await openProject(workspace, 'book:' + id) : await openAccountProject(workspace, id);
  try {
    if (store.state && store.state.movie?.bookId !== input.book.id)
      throw new Error('电影项目与小说版本不一致，未覆盖原有项目。');
    if (!store.state) await store.save(state, snapshot);
    return { id, url: movieUrl(id), existing: !!store.state };
  } finally {
    store.close?.();
  }
}

export async function localMovieBooks(workspace = 'local') {
  return (await localSnapshots(workspace)).filter(b => b.metadata?.movieBookId);
}

export async function listMovieProjects(workspace, bookId) {
  let books;
  if (workspace === 'local') books = await localMovieBooks(workspace);
  else {
    const res = await fetch('/api/drama/projects?workspace=' + encodeURIComponent(workspace), {
      cache: 'no-store', credentials: 'same-origin',
    });
    if (!res.ok) throw new Error('无法连接电影制作工作台。');
    books = (await res.json()).books;
  }
  return books.filter(b => b.metadata?.movie && (!bookId || b.metadata.movieBookId === bookId))
    .map(({ id, metadata }) => ({ ...metadata.movie, id, url: movieUrl(id) }));
}
