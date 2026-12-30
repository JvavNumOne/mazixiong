import { asOfChapter } from './story-context.js';
import { mapLimits } from './story-map-data.js';

const list = value => Array.isArray(value) ? value : [];
const short = (value, max) => typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ').slice(0, max) : '';
const key = value => short(value, mapLimits.name).normalize('NFKC').toLowerCase();
const lead = /主角|主人公|男主|女主|核心人物|视角人物/u;
const keyRole = /重要|关键|主线|主要|反派|搭档|对手/u;

// Rebuild on save. A planned cast alone is not evidence. A name in the
// manuscript can still be a reference or a flashback, so use this for ranking
// only, never to reactivate a character or write a new state to the bible.
export function castNamesForChapter(chapter) {
  const body = chapter?.body;
  if (typeof body !== 'string' || !body.trim()) return [];
  const names = new Map();
  const add = value => {
    const name = short(value, mapLimits.name);
    if (name && body.includes(name)) names.set(key(name), name);
  };
  for (const person of list(chapter.map?.characters)) add(person?.name);
  for (const event of list(chapter.evolution)) {
    if (['person', 'state'].includes(event?.type) && typeof event.quote === 'string' && event.quote.includes(event.name) &&
        Number.isInteger(event.start) && event.start >= 0 && body.startsWith(event.quote, event.start)) add(event.name);
  }
  return [...names.values()].slice(0, mapLimits.characters);
}

// Use only changes that have already happened. The "before" of a future
// change may describe the current state but must never count as growth yet.
function latestChange(item, order) {
  return list(item?.history).findLast(change => order.has(change?.chapterId));
}

function mentionHistory(chapters, current, people, lookup) {
  // Pre-index manuscripts may have neither a cast nor a map. Bound the
  // fallback by salient names rather than scanning every chapter per actor.
  const fallback = people.filter(p => p.name.length > 1).sort((a, b) => b.rank - a.rank).slice(0, 16);
  for (let i = 0; i < current; i++) {
    const chapter = chapters[i];
    if (chapter._hasText === false) continue;
    let names = chapter.castNames;
    if (!Array.isArray(names)) {
      if (!chapter.body) continue;
      names = castNamesForChapter(chapter);
      if (!chapter.map?.characters?.length) {
        for (const p of fallback) if (chapter.body.includes(p.name)) names.push(p.name);
      }
    }
    for (const name of names) {
      const p = lookup.get(key(name));
      if (!p || p.last === i || i < p.first) continue;
      p.last = i;
      p.count++;
      if (current - i <= 12) p.recent++;
    }
  }
}

// The same compact timeline works for a full local manuscript and a worker
// snapshot containing only castNames on distant chapters. All prompts are
// suggestions. A silent interval is not proof of a missing scene.
export function castArcContext(book, chapter, focus = '', options = {}) {
  const chapters = list(book?.chapters);
  const index = chapters.findIndex(c => c === chapter || c.id && c.id === chapter?.id);
  if (index < 0 || !book.bible?.characters?.length) return '';
  const { bible } = asOfChapter(book, chapter);
  const order = new Map(chapters.slice(0, index + 1).map((c, i) => [c.id, i]));
  const original = new Map(book.bible.characters.map(c => [c.id, c]));
  const people = [], byId = new Map(), lookup = new Map();
  const outline = chapter.autoOutline;
  const query = [short(focus, 2500), chapter.title, outline?.goal, ...list(outline?.beats),
    outline?.turn, chapter.body?.slice(-1400)].join('\n');
  for (const card of bible.characters) {
    const name = short(card.name, mapLimits.name);
    if (!name) continue;
    const relevant = name.length > 1 && query.includes(name);
    const core = lead.test(card.role);
    const first = order.get(card.firstChapterId) ?? -1;
    const p = { card, name, core, relevant, first, last: -1, count: 0, recent: 0,
      rank: (relevant ? 1000 : 0) + (core ? 150 : keyRole.test(card.role) ? 80 : 0) };
    people.push(p);
    if (card.id) byId.set(card.id, p);
    lookup.set(key(name), lookup.has(key(name)) ? null : p);
  }
  for (const local of list(chapter.map?.characters)) {
    const p = local.bookPersonId ? byId.get(local.bookPersonId) : lookup.get(key(local.name));
    if (!p) continue;
    p.local = local;
    p.rank += 500;
  }
  const edges = [];
  for (const edge of bible.relations) {
    const a = byId.get(edge.from), b = byId.get(edge.to);
    if (!a || !b || (edge.fromKind || 'person') !== 'person' || (edge.toKind || 'person') !== 'person') continue;
    if (a.core || a.local || a.relevant) b.connected = true;
    if (b.core || b.local || b.relevant) a.connected = true;
    edges.push({ edge, a, b });
  }
  mentionHistory(chapters, index, people, lookup);
  for (const p of people) {
    p.change = latestChange(original.get(p.card.id), order);
    p.gap = index - Math.max(p.last, p.first) - 1;
    p.unavailable = [p.card.status, p.local?.status].find(s => s === 'dead' || s === 'absent');
    p.rank += Math.min(90, p.count * 6) + (p.connected ? 60 : 0) + (p.change ? 15 : 0);
  }
  const unambiguous = p => lookup.get(key(p.name)) === p;
  const ranked = people.filter(unambiguous).sort((a, b) => b.rank - a.rank);
  const active = ranked.filter(p => !p.unavailable);
  const selected = p => p.local || p.relevant;
  const distant = active.filter(p => Math.max(p.last, p.first) >= 0 && p.gap >= (options.closing || selected(p) ? 6 : 12)
    && (p.rank >= 60 || p.count >= 3));
  const prompt = [];
  const add = line => { if (prompt.join('\n').length + line.length < 700) prompt.push(line); };
  const describe = p => {
    const before = short(p.change?.before?.state, 22);
    const now = short(p.local?.state || p.card.state, 32);
    return [p.name, short(p.local?.role || p.card.role, 24), before && now && before !== now ? before + ' → ' + now : now]
      .filter(Boolean).join(' · ');
  };
  for (const p of ranked.filter(p => p.unavailable && selected(p)).slice(0, 2)) {
    add(p.name + (p.unavailable === 'dead' ? '已离世，仅在明确的回忆等语境中出现。' : '已退场，未交代回归理由和行程前勿直接在场。'));
  }
  const present = active.filter(p => selected(p) || p.last >= 0 && index - p.last <= 3);
  const actor = present.find(p => p.core) || present[0];
  if (actor) {
    const lastChange = order.get(actor.change?.chapterId);
    const stagnant = index >= 12 && actor.recent >= 8 && (lastChange === undefined || index - lastChange > 12);
    const advice = stagnant
      ? '近12章有' + actor.recent + '章提及，未记录新的状态变化。核实此前学到或赢得了什么，让成果改变这次的解法，别凭空升级。'
      : '让此前的得失改变可用的手段与这次的选择，给他人独立的目标和拒绝的权利。';
    add('人物选择　' + describe(actor) + '。' + advice);
  }
  if (distant.length) {
    if (chapters.slice(0, index).some(c => c._hasText && !c.castNames && !c.body)) {
      add('部分旧章缺少人物记录，间隔仅供检索，未见名字不能推定人物长期缺席。');
    }
    add(options.closing ? '临近收束，优先交代重要旧人的选择及后果，可由近况回应，勿强行团聚。'
      : '久未见名的旧人可通过行动后果影响当下，不必硬拉回场。若重返，交代离场经历、动机和到场路径，再作重大托付。');
    // Keep a requested return in view. Rotate through the rest rather than
    // repeating the same two favoured supporting characters for hundreds of chapters.
    const priority = [distant[0]];
    const queue = distant.slice(1);
    if (queue.length) priority.push(selected(queue[0]) ? queue[0] : queue[index % queue.length]);
    for (const p of priority) {
      add(describe(p) + (p.last >= 0 ? '，上次记录在第' + (p.last + 1) + '章' : '，第' + (p.first + 1) + '章入册')
        + '，其后' + p.gap + '章未见姓名记录。');
    }
  }
  const pair = edges.filter(({ a, b }) => unambiguous(a) && unambiguous(b) && !a.unavailable && !b.unavailable &&
    (selected(a) || selected(b) || a === actor || b === actor))
    .sort((x, y) => (y.a.rank + y.b.rank) - (x.a.rank + x.b.rank))[0];
  if (pair) {
    const { a, b, edge } = pair;
    const localEdge = a.local?.id && b.local?.id && list(chapter.map.relations)
      .find(link => link.from === a.local.id && link.to === b.local.id);
    const before = short(latestChange(list(book.bible.relations).find(r => r.id === edge.id), order)?.before?.label, 20);
    const now = short(localEdge?.label || edge.label, 24);
    if (now) add('关系　' + a.name + '与' + b.name + '　' + (before && before !== now && now === edge.label ? before + ' → ' : '') + now
      + '。以本章设定为准，关系变化要有可见的诱因和后果。');
  }
  return prompt.join('\n');
}
