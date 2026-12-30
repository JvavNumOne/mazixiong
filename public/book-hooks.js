import { volumeProgress } from './volume-data.js';

export const hookQuoteLimit = 400;

export function uniqueOccurrence(text, quote) {
  if (!quote) return -1;
  const start = text.indexOf(quote);
  return start >= 0 && text.indexOf(quote, start + 1) < 0 ? start : -1;
}

export function anchorMatches(body, anchor) {
  return Boolean(typeof body === 'string' && typeof anchor?.quote === 'string' && anchor.quote &&
    Number.isSafeInteger(anchor.start) && anchor.start >= 0 && body.startsWith(anchor.quote, anchor.start));
}

export function chapterHookMarks(book, chapterId) {
  return (book.hooks || []).flatMap(hook => [
    { hook, anchor: hook.origin, payoff: false },
    { hook, anchor: hook.payoff, payoff: true },
  ].filter(mark => mark.anchor?.chapterId === chapterId));
}

export function rebaseChapterHooks(book, chapterId, before, after) {
  const marks = chapterHookMarks(book, chapterId);
  if (!marks.length || before === after) return;
  const length = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < length && before[prefix] === after[prefix]) prefix++;
  let suffix = 0;
  while (suffix < length - prefix && before[before.length - suffix - 1] === after[after.length - suffix - 1]) suffix++;
  const shift = after.length - before.length;
  for (const { anchor } of marks) {
    if (anchorMatches(before, anchor) && anchor.start + anchor.quote.length <= prefix) continue;
    if (anchorMatches(before, anchor) && anchor.start >= before.length - suffix) {
      anchor.start += shift;
      continue;
    }
    const oldMatch = uniqueOccurrence(before, anchor.quote);
    const newMatch = uniqueOccurrence(after, anchor.quote);
    anchor.start = newMatch >= 0 && (anchor.start === null || oldMatch === anchor.start) ? newMatch : null;
  }
}

const hookLimit = 24;
const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const list = value => Array.isArray(value) ? value : [];

// Only use context available *before* the worker fetches distant passages.
// An old anchor becoming visible must not change which anchors get selected.
function hookScorer(book, current) {
  const chapter = book.chapters[current];
  const outline = chapter.autoOutline;
  const volume = list(book.volumes).find(item => item?.id === chapter.volumeId);
  const names = ['characters', 'locations', 'scenes', 'beats'].flatMap(field =>
    list(chapter.map?.[field]).flatMap(node => [node?.name, node?.place]));
  const focus = [
    chapter.title, ...names, outline?.authorDirection, outline?.goal, ...list(outline?.beats), outline?.ending,
    volume?.goal, volume?.ending, book.chapters[current - 1]?.body?.slice(-380), chapter.body?.slice(-640),
  ].join('\n').toLowerCase();
  const terms = new Set(Array.from(focus.matchAll(/(?=([\p{L}\p{N}]{2}))/gu), pair => pair[1]));
  return hook => {
    const title = clean(hook.title, 48);
    const note = clean(hook.note, 240);
    const key = (title + '\n' + note + '\n' + clean(hook.origin.quote, 120)).toLowerCase();
    const matches = new Set();
    let previous = '';
    for (const char of key) {
      const pair = previous + char;
      if (terms.has(pair)) matches.add(pair);
      if (matches.size >= 18) break;
      previous = char;
    }
    return (hook.starred ? 80 : 0) + (/主线|核心|必收|终局|全书关键/.test(title + note) ? 20 : 0)
      + (title.length >= 2 && focus.includes(title.toLowerCase()) ? 40 : 0) + matches.size;
  };
}

// Rank once by the same rules on the server and in the editor. A missing,
// edited or unloaded payoff is never permission to write a second payoff.
function hookQueue(book, chapter) {
  const { chapters, hooks } = book;
  if (!list(hooks).length) return { selected: [], total: 0 };
  const order = new Map(chapters.map((entry, i) => [entry.id, i]));
  const current = order.get(chapter.id);
  if (current === undefined) return { selected: [], total: 0 };
  const score = hookScorer(book, current);
  const open = [], closed = [];
  for (const hook of hooks) {
    const origin = order.get(hook?.origin?.chapterId);
    if (origin === undefined || origin > current || !hook?.origin?.quote || !Number.isSafeInteger(hook.origin.start) || hook.origin.start < 0) continue;
    const payoff = order.get(hook.payoff?.chapterId);
    if (hook.payoff && (payoff === undefined || payoff < origin || payoff === origin &&
        hook.payoff.start < hook.origin.start + hook.origin.quote.length)) continue;
    const state = hook.payoff ? (payoff > current ? 'later' : 'resolved') : 'open';
    (state === 'open' ? open : closed).push({ hook, origin, payoff, state, score: score(hook) });
  }
  const selected = new Set();
  const take = rows => {
    for (const row of rows) {
      if (selected.size >= hookLimit) break;
      selected.add(row);
    }
  };
  const byScore = (a, b) => b.score - a.score || b.origin - a.origin;
  closed.sort(byScore);
  open.sort((a, b) => a.origin - b.origin);
  // Keep room for the earliest promises, recent setups and resolved callbacks.
  // Rotate four slots even if the protagonist and their keyword matches never
  // change. Power-of-two pages avoid chasing the tail as new hooks are added.
  take(open.slice(0, 2));
  take(open.slice(-3));
  if (open.length > 4) {
    const pages = 2 ** Math.ceil(Math.log2(open.length / 4));
    const offset = (current % pages) * 4;
    for (let i = 0; i < 4; i++) selected.add(open[(offset + i) % open.length]);
  }
  take(closed.slice(0, 2).filter(row => row.score > 0));
  take(open.sort(byScore));
  take(closed);
  return { selected: [...selected].sort((a, b) => Number(!!a.hook.payoff) - Number(!!b.hook.payoff) || byScore(a, b)), total: open.length };
}

export function hookSources(book, chapter) {
  return hookQueue(book, chapter).selected.flatMap(({ hook, state }) =>
    state === 'resolved' ? [hook.origin.chapterId, hook.payoff.chapterId] : [hook.origin.chapterId]);
}

function verified(book, { hook, origin, payoff, state }) {
  return anchorMatches(book.chapters[origin].body, hook.origin) &&
    (state !== 'resolved' || anchorMatches(book.chapters[payoff].body, hook.payoff));
}

export function hooksForWriting(book, chapter) {
  return hookQueue(book, chapter).selected.filter(row => verified(book, row)).map(({ hook, origin, state }) => ({
    id: hook.id, title: hook.title, note: hook.note, chapter: book.chapters[origin].title, quote: hook.origin.quote, state, origin,
  }));
}

export function hookGuidance(book, chapter, { closing = false } = {}) {
  const { selected, total } = hookQueue(book, chapter);
  const valid = selected.filter(row => verified(book, row));
  const pending = valid.filter(row => row.state === 'open');
  const settled = valid.find(row => row.state === 'resolved');
  if (!pending.length && !settled) return '';
  const volume = volumeProgress(book, chapter);
  const volumeEnd = volume?.target && volume.written >= volume.target * 0.9;
  const lines = [];
  if (pending.length) {
    const count = total - selected.filter(row => row.state === 'open').length + pending.length;
    lines.push(`待回收标注共 ${count} 条，本轮核实埋点 ${pending.length} 条。`);
    if (closing) lines.push('终局前逐项核对主线承诺，优先让人物的选择和后果回答关键悬念。保留有意留白，别在尾声集中解释或另开支线。');
    else if (volumeEnd) lines.push('转卷前盘点本卷承诺。该兑现的写出后果，跨卷悬念可推进一条证据，别提前揭底。');
    else lines.push('先看当前选择是否触发旧线索。条件不足就保留，提及或重现不算兑现，不按章数强行回收。');
    const oldest = pending.reduce((a, b) => a.origin < b.origin ? a : b);
    const review = [...new Set([pending[0], oldest, ...pending])].slice(0, 4);
    lines.push('优先核对　' + review.map(({ hook, origin }) => `第${origin + 1}章「${clean(hook.title || hook.origin.quote, 20)}」`).join('、'));
  }
  if (settled) {
    const { hook, payoff } = settled;
    lines.push(`「${clean(hook.title, 20)}」已在第${payoff + 1}章兑现，勿重新设谜。原文「${clean(hook.payoff.quote, 70)}」`);
  }
  return lines.join('\n').slice(0, 400);
}

export function canMarkPayoff(book, hook, anchor) {
  const planted = book.chapters.findIndex(item => item.id === hook.origin.chapterId);
  const paid = book.chapters.findIndex(item => item.id === anchor.chapterId);
  return planted >= 0 && paid >= planted && anchorMatches(book.chapters[planted].body, hook.origin)
    && (paid > planted || anchor.start >= hook.origin.start + hook.origin.quote.length);
}

export function markOverlaps(book, anchor) {
  return chapterHookMarks(book, anchor.chapterId).some(({ anchor: existing }) => Number.isSafeInteger(existing.start)
    && anchor.start < existing.start + existing.quote.length && anchor.start + anchor.quote.length > existing.start);
}

export function applyReviewedHooks(book, chapter, start, end, changes) {
  const passage = chapter.body.slice(start, end);
  const hooks = book.hooks;
  let count = 0;
  function findAnchor(quote) {
    if (typeof quote !== 'string' || quote.length < 6 || quote.length > hookQuoteLimit) return null;
    const offset = uniqueOccurrence(passage, quote);
    return offset >= 0 ? { chapterId: chapter.id, start: start + offset, quote } : null;
  }
  for (const item of Array.isArray(changes?.payoffs) ? changes.payoffs : []) {
    const hook = hooks.find(entry => entry.id === item?.id);
    const anchor = findAnchor(item?.quote);
    if (!hook || hook.payoff || !anchor || !canMarkPayoff(book, hook, anchor) || markOverlaps(book, anchor)) continue;
    hook.payoff = anchor;
    count++;
  }
  for (const item of Array.isArray(changes?.newHooks) ? changes.newHooks : []) {
    const anchor = findAnchor(item?.quote);
    const title = typeof item?.title === 'string' ? item.title.trim().slice(0, 48) : '';
    const note = typeof item?.note === 'string' ? item.note.trim().slice(0, 240) : '';
    if (!title || !note || !anchor || hooks.some(hook => hook.title === title) || markOverlaps(book, anchor)) continue;
    hooks.push({ id: crypto.randomUUID(), title, note, origin: anchor });
    count++;
  }
  return count;
}
