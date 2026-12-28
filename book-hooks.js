export const hookQuoteLimit = 400;

export function uniqueOccurrence(text, quote) {
  if (!quote) return -1;
  const start = text.indexOf(quote);
  return start >= 0 && text.indexOf(quote, start + 1) < 0 ? start : -1;
}

export function anchorMatches(body, anchor) {
  return Boolean(anchor?.quote && Number.isSafeInteger(anchor.start) && anchor.start >= 0 && body.startsWith(anchor.quote, anchor.start));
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

export function hooksForWriting(book, chapter) {
  const chapters = book.chapters;
  const current = chapters.indexOf(chapter);
  const hooks = [];
  for (const hook of book.hooks || []) {
    const origin = chapters.findIndex(item => item.id === hook.origin.chapterId);
    if (origin < 0 || origin > current || !anchorMatches(chapters[origin].body, hook.origin)) continue;
    const payoff = chapters.findIndex(item => item.id === hook.payoff?.chapterId);
    const state = payoff > current ? 'later' : payoff >= 0 && anchorMatches(chapters[payoff].body, hook.payoff) ? 'resolved' : 'open';
    hooks.push({ id: hook.id, title: hook.title, note: hook.note, chapter: chapters[origin].title, quote: hook.origin.quote, state, origin });
  }
  const priority = { open: 0, later: 1, resolved: 2 };
  return hooks.sort((a, b) => priority[a.state] - priority[b.state] || b.origin - a.origin).slice(0, 24);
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
