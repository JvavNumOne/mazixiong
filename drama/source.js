import { libraryKey, loadLibrary } from '../library-data.js';
import { initialStory } from '../seed.js';

// This entry point has no editor singleton, sync queue, migrations or writing commands.
export async function readShelf(get = fetch, storage) {
  const options = { cache: 'no-store', credentials: 'same-origin' };
  const response = await get('/api/v1/session', options);
  if (response.status === 404) {
    const local = storage ?? window.localStorage;
    const saved = local.getItem(libraryKey);
    const legacy = local.getItem('mazixiong-experience-v1-story-v1');
    let library;
    if (saved) {
      library = JSON.parse(saved);
    } else {
      // The initial library has no persistent book id until the first edit.
      const sample = { ...initialStory, id: 'initial-story' };
      library = loadLibrary({ getItem: (key) => (key === 'mazixiong-experience-v1-story-v1' ? legacy : null) }, sample);
      if (legacy && !JSON.parse(legacy)?.id) library.books[0].id = library.active = 'legacy-story';
    }
    if (!Array.isArray(library?.books)) throw new Error('无法读取本机书架。');
    return { workspace: 'local', books: library.books, active: library.active };
  }
  if (!response.ok) throw new Error('书架暂时无法连接，请稍后重试。');
  const session = await response.json();
  if (!session?.authenticated || !session.user?.workspace)
    throw Object.assign(new Error('请在新标签页用原账号登录码字熊，再回到这里刷新进度。'), { connection: 'login' });
  const result = await get('/api/v1/library', options);
  if (!result.ok) throw new Error('云端书架暂时不可用，请重新登录或稍后重试。');
  const library = await result.json();
  if (!Array.isArray(library?.books)) throw new Error('书架内容不完整，请稍后刷新。');
  return { workspace: session.user.workspace, user: session.user.username, books: library.books, active: library.active };
}

const clean = (value) => (typeof value === 'string' ? value.trim() : '');
const short = (text, max) => (text.length > max ? text.slice(0, max - 1) + '…' : text);
const flash = /回忆起|回到.{0,4}年前|多年前|[一二三四五六七八九十百零\d]+年前|年少时|儿时|童年|闪回/u;

// Keep only adaptation inputs. Never copy the workspace, chat history or model settings.
function chapterInput(chapter) {
  const map = chapter.map || {};
  const active = map.scenes?.find((scene) => scene.id === map.activeScene);
  return {
    id: chapter.id,
    title: clean(chapter.title) || '未命名章节',
    body: clean(chapter.body),
    actors: (map.characters || []).map((item) => clean(item.name)).filter(Boolean),
    scene: clean(active?.name || map.scenes?.[0]?.name || map.locations?.[0]?.name),
  };
}

function subjects(book, group, fallback) {
  const entries = new Map();
  function add(item) {
    const name = clean(item.name);
    if (!name || entries.has(name)) return;
    const detail = [item.role, item.personality, item.place, item.detail].map(clean).filter(Boolean).join('，');
    entries.set(name, { name, description: short([name, detail].filter(Boolean).join('，'), 180) });
  }
  for (const item of book.bible?.[group] || []) add(item);
  for (const chapter of book.chapters) for (const item of chapter.map?.[group] || []) add(item);
  if (group === 'scenes' && !entries.size) {
    for (const place of book.bible?.locations || []) add(place);
    for (const chapter of book.chapters) for (const place of chapter.map?.locations || []) add(place);
  }
  if (!entries.size) add({ name: fallback, detail: '依据原著补充外观、光线和细节。' });
  return [...entries.values()];
}

function catalog(book) {
  const people = subjects(book, 'characters', '主角');
  const actors = people.flatMap(({ name, description }, person) => {
    const now = { name, label: name + ' · 当下', description, person, art: person % 2 ? 8 : 7 };
    if (person !== 0 && !book.chapters.some((c) => clean(c.body).includes(name) && flash.test(c.body))) return [now];
    return [
      now,
      {
        ...now,
        label: name + ' · 回忆',
        description: short(description, 122) + ' 保留面部特征，按回忆时期调整年龄、发型和衣着。',
        art: 8,
        past: true,
      },
    ];
  });
  const scenes = subjects(book, 'scenes', '主场景').map((item, i) => ({
    ...item,
    label: item.name,
    art: [2, 0, 1, 3][i % 4],
  }));
  return { actors, scenes };
}

// Use contiguous ranges. Joining the ranges always recovers the chapter, even for
// a long unpunctuated paragraph. A local draft is never labelled as a model result.
export function splitText(text) {
  if (!text) return [];
  const size = Math.min(8, Math.max(1, Math.ceil(text.length / 90), Math.min(6, text.split(/\n+/u).length)));
  const parts = [];
  let start = 0;
  for (let i = 0; i < size - 1; i++) {
    const len = (text.length - start) / (size - i);
    const mid = start + Math.round(len);
    const candidates = [
      ...text.slice(start + Math.floor(len * 0.5), start + Math.ceil(len * 1.45)).matchAll(/[。！？；\n][”」]?/gu),
    ]
      .map((m) => start + Math.floor(len * 0.5) + m.index + m[0].length)
      .filter((end) => end < text.length);
    let end = candidates.sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid))[0] ?? mid;
    if (/[\uDC00-\uDFFF]/u.test(text[end])) end++;
    if (end <= start || end >= text.length) break;
    parts.push(text.slice(start, end));
    start = end;
  }
  parts.push(text.slice(start));
  return parts;
}

function draft(chapter, id, assets) {
  const parts = splitText(chapter.body);
  const count = parts.length,
    total = Math.max(30, Math.min(120, Math.max(count * 10, Math.round(chapter.body.length / 12))));
  const sec = parts.map((_, i) => Math.floor(total / count) + (i < total % count ? 1 : 0));
  const { actors, scenes } = assets;
  const people = actors.filter((a) => !a.past);
  const cast = chapter.actors.length ? people.filter((a) => chapter.actors.includes(a.name)) : people;
  const lines = [],
    refs = [],
    pics = [];
  let person = cast[0] || people[0],
    place = Math.max(
      0,
      scenes.findIndex((a) => a.name === chapter.scene),
    );
  const shots = parts.map((part, i) => {
    const text = part.trim();
    const mentioned = cast.find((p) => text.includes(p.name)) || people.find((p) => text.includes(p.name));
    person = mentioned || person;
    const past = flash.test(text);
    const actor = actors.indexOf(past ? actors.find((a) => a.past && a.person === person.person) || person : person);
    const match = scenes.findIndex((scene) => text.includes(scene.name));
    if (match !== -1) place = match;
    refs.push([actor, actors.length + place]);
    pics.push(i === 0 ? scenes[place].art : [1, 6, 4, 7, 5, 8, 2][(i - 1) % 7]);
    const quote = text.match(/[“「"]([^”」"\n]{1,100})[”」"]/u)?.[1];
    if (quote || !i)
      lines.push({ beat: i, actor, person: quote ? person.name : '旁白', word: short(quote || text || chapter.title, 12) });
    return short(text.replace(/\s+/gu, ' '), 96);
  });
  return { id, title: chapter.title, count, total, sec, parts, shots, pics, refs, lines, pic: pics[0] ?? 0 };
}

export function fromBook(book, snapshot, { manuscriptOnly = false } = {}) {
  const assets = manuscriptOnly ? { actors: [], scenes: [] } : (snapshot?.assets ?? catalog(book));
  const current = new Map(book.chapters.map((c) => [c.id, chapterInput(c)]));
  const saved = new Map(snapshot?.selected.map((c) => [c.id, c]));
  // Keep the original episode slots and imported text when the author revises
  // or reorders the book. New chapters may be appended without losing edits.
  const order = [...new Set([...(snapshot?.order || []), ...current.keys()])];
  const chapters = order.map(
    (id) => saved.get(id) || current.get(id) || { id, title: '原章节已移除', body: '', actors: [] },
  );
  const changed = [...saved].filter(
    ([id, c]) => current.get(id)?.body !== c.body || current.get(id)?.title !== c.title,
  ).length;
  const episodes = chapters.map((c, i) =>
    manuscriptOnly ? { id: i, title: c.title, count: c.body.length, lines: [], total: 0 } : draft(c, i, assets),
  );
  const all = [...assets.actors, ...assets.scenes];
  return {
    title: clean(book.title) || '未命名小说',
    genre: clean(book.genre) || '小说',
    premise: short(clean(book.premise) || chapters.find((c) => c.body)?.body || '还没有可改编的正文。', 74),
    world: short(clean(book.world), 250),
    episodes,
    chapterText: chapters.map((c) => c.body),
    available: episodes.filter((e) => e.count).map((e) => e.id),
    changed,
    cast: assets.actors.map((a) => a.name),
    actors: assets.actors,
    actorCount: assets.actors.length,
    sceneCount: assets.scenes.length,
    looks: all.map((a) => a.label),
    artIds: all.map((a) => a.art),
    material: all.map((a) => a.description),
    snapshot: (ids) => ({ order, assets, selected: ids.map((i) => chapters[i]) }),
  };
}
