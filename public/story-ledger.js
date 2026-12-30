// Chapter-local, source-backed records. The book timeline is rebuilt in reading
// order, so deleting, moving or editing a chapter cannot leave orphaned facts.
export const ledgerKinds = ['event', 'lost', 'restored', 'change', 'thread', 'settled', 'gain', 'setback'];
const labels = {
  event: '既往事件经过', lost: '失去或失效', restored: '重新取得', change: '状态变更',
  thread: '主线牵挂', settled: '已经兑现', gain: '所获成果', setback: '损失', note: '旧稿记录', turn: '此前解法',
};
const clean = (x, max) => typeof x === 'string' ? x.trim().slice(0, max) : '';
const list = a => Array.isArray(a) ? a : [];
const key = s => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
const unique = (text, quote) => text.includes(quote) && text.indexOf(quote) === text.lastIndexOf(quote);
const limit = 32;

export function readLedger(rows, body) {
  if (typeof body !== 'string' || !body) return [];
  const kept = [];
  for (const row of list(rows).slice(0, limit)) {
    const quote = clean(row?.quote, 150);
    const subject = clean(row?.subject, 30);
    const detail = clean(row?.detail, 96);
    if (!ledgerKinds.includes(row?.kind) || !detail || subject.length < 2 || !quote.includes(subject) ||
        quote.length < 6 || !unique(body, quote)) continue;
    kept.push({ kind: row.kind, subject, detail, quote });
  }
  return kept.sort((a, b) => body.indexOf(a.quote) - body.indexOf(b.quote));
}

export function mergeLedger(earlier, additions, body) {
  const rows = new Map();
  for (const row of [...readLedger(earlier, body), ...readLedger(additions, body)]) {
    rows.set([row.kind, row.subject, row.quote].join('\n'), row);
  }
  return [...rows.values()].slice(-limit);
}

export function chapterRecords(chapter) {
  const result = chapter.writingReview?.result;
  if (!result || !chapter.body) return [];
  const entries = readLedger(result.ledger, chapter.body);
  // Older installations only stored free-form notes. They can inform a
  // comparison but cannot assert that an object is gone or a thread is closed.
  const notes = list(result.storyNotes).slice(-12).flatMap(note => {
    if (entries.length && note?.kind !== 'turn') return [];
    const quote = clean(note?.quote, 140);
    const detail = clean(note?.detail, 96);
    const kind = note?.kind === 'turn' ? 'turn' : 'note';
    return quote.length >= 6 && detail && unique(chapter.body, quote)
      ? [{ kind, subject: detail.slice(0, 24), detail, quote }] : [];
  });
  return [...entries, ...notes.slice(entries.length ? -2 : -12)];
}

// Only short search keys travel with the chapter list. Full quotes are fetched
// after ranking and checked against the same revision, never inferred from a cue.
export function ledgerCues(chapter) {
  return chapterRecords(chapter).map(({ kind, subject, detail }) => [kind, subject, detail.slice(0, 36)]);
}

function pairs(text) {
  const result = new Set();
  for (const part of key(text).match(/[\p{L}\p{N}]+/gu) || []) {
    for (let i = 1; i < part.length; i++) result.add(part.slice(i - 1, i + 1));
  }
  return result;
}

export function selectLedger(chapters, index, focus, closing = false) {
  const candidates = [], pending = new Map(), possession = new Map(), frequency = new Map();
  const gains = new Map();
  const query = key(focus);
  const terms = pairs(query);
  for (let i = 0; i <= index; i++) {
    const chapter = chapters[i];
    const cues = chapter._ledgerCues ?? ledgerCues(chapter);
    cues.forEach(([kind, subject, hint], slot) => {
      const name = key(subject);
      const hits = [...pairs(subject + ' ' + hint)].filter(term => terms.has(term));
      const entry = { i, slot, name, kind, hits, direct: query.includes(name) };
      candidates.push(entry);
      for (const hit of hits) frequency.set(hit, (frequency.get(hit) || 0) + 1);
      if (kind === 'thread') pending.set(name, entry);
      if (kind === 'settled') pending.delete(name);
      if (kind === 'gain') gains.set(name, entry);
      if (kind === 'lost' || kind === 'settled') gains.delete(name);
      if (kind === 'lost' || kind === 'restored') possession.set(name, entry);
    });
  }
  const selected = new Set();
  const add = item => { if (item && selected.size < 12) selected.add(item); };
  const active = [...pending.values()].sort((a, b) => a.i - b.i);
  const recent = new Map();
  for (const row of candidates) {
    if (row.i >= index - 6 && ['gain', 'setback'].includes(row.kind)) recent.set(row.i, row);
  }
  for (const entry of candidates) {
    entry.score = (entry.direct ? 20 + Math.min(entry.name.length, 12) : 0) +
      entry.hits.reduce((score, hit) => score + 5 / Math.sqrt(frequency.get(hit)), 0);
  }
  const ranked = candidates.filter(e => e.direct || e.score >= 2)
    .sort((a, b) => b.score - a.score || b.i - a.i || b.slot - a.slot);
  // State changes and the original account of an incident get separate slots.
  // A rare detail from the original loss can match even if a later recovery
  // does not repeat that detail. Always promote the latest state of that item.
  const states = new Set(ranked.filter(e => ['lost', 'restored'].includes(e.kind)).map(e => possession.get(e.name)));
  [...states].slice(0, 3).forEach(add);
  ranked.filter(e => e.kind === 'event').sort((a, b) => b.score - a.score || a.i - b.i).slice(0, 2).forEach(add);
  if (active.length) {
    add(active[0]);
    for (let i = 0; i < (closing ? 4 : 1); i++) add(active[(index + i) % active.length]);
  }
  const lastTwo = [...recent.values()].slice(-2);
  lastTwo.forEach(add);
  // Even a blank instruction after two setbacks can call back a resource
  // earned much earlier. An exhausted one-shot favour cannot fill this slot.
  if (lastTwo.length === 2 && lastTwo.every(row => row.kind === 'setback')) {
    add([...gains.values()].sort((a, b) => b.score - a.score || b.i - a.i)[0]);
  }
  // Reserve a comparison with a similar solution outside the immediate
  // scene. A common character name alone must not trigger this comparison.
  add(ranked.find(e => e.kind === 'turn' && e.i < index - 4 && e.hits.length >= 3));
  // Never show an obsolete loss without the newer recovery.
  for (const e of ranked) {
    if (selected.size >= 12) break;
    if (['lost', 'restored'].includes(e.kind) && possession.get(e.name) !== e) continue;
    if (e.kind === 'thread' && pending.get(e.name) !== e) continue;
    if (e.kind === 'gain' && !gains.has(e.name)) continue;
    add(e);
  }
  return [...selected].sort((a, b) => a.i - b.i || a.slot - b.slot);
}

export function ledgerEvidence(chapters, selected) {
  const cache = new Map();
  const seen = new Set();
  return selected.flatMap(({ i, slot, name, kind }) => {
    if (!cache.has(i)) cache.set(i, chapterRecords(chapters[i]));
    const entry = cache.get(i)[slot];
    if (!entry || key(entry.subject) !== name || entry.kind !== kind) return [];
    const id = i + ':' + entry.quote;
    if (entry.kind === 'turn' && seen.has(id)) return [];
    seen.add(id);
    return [{ ...entry, number: i + 1 }];
  });
}

export function readEvidence(rows) {
  return list(rows).slice(0, 12).flatMap(row => {
    if (!Number.isSafeInteger(row?.number) || row.number < 1 || !Object.hasOwn(labels, row.kind)) return [];
    const quote = clean(row.quote, 150), detail = clean(row.detail, 96), subject = clean(row.subject, 30);
    return subject && detail && quote.length >= 6 ? [{ kind: row.kind, subject, detail, quote, number: row.number }] : [];
  });
}

export function describeLedger(evidence) {
  return evidence.map(e => '第' + e.number + '章 · ' + labels[e.kind] + ' · ' + e.subject + '｜' +
    e.detail + '　原文「' + e.quote + '」').join('\n');
}

// The reviewer must locate BOTH sides of a retrospective contradiction. A
// contested account, flashback or explicitly repaired object can be legitimate.
export function conflictingEvidence(conflict, records, segment) {
  const earlier = clean(conflict?.earlierQuote, 150);
  const evidence = clean(conflict?.newQuote, 150);
  const reason = clean(conflict?.problem, 118);
  const suggestion = clean(conflict?.suggestion, 150);
  const source = records.find(r => earlier.length >= 6 && r.quote.includes(earlier));
  if (!source || !reason || !suggestion || evidence.length < 6 || !unique(segment, evidence)) return null;
  return { problem: '与第' + source.number + '章「' + earlier + '」冲突。' + reason, evidence, suggestion };
}

// Review a small, explicit list when the model proposes the last page. Open
// hooks remain open unless a review has anchored a payoff in the manuscript.
export function finaleItems(input) {
  const threads = input.ledger.filter(e => e.kind === 'thread').slice(0, 5)
    .map(e => ({ title: e.subject + '（第' + e.number + '章）', quote: e.quote, number: e.number }));
  const pending = input.hooks.filter(h => h.state === 'open');
  const oldest = pending.reduce((first, h) => !first || h.origin < first.origin ? h : first, null);
  const hooks = [...new Set([...pending.slice(0, 3), oldest])].filter(Boolean);
  return [...threads, ...hooks.map(h => ({ title: h.title + '（' + h.chapter + '）', quote: h.quote,
    number: h.origin < Number.MAX_SAFE_INTEGER ? h.origin + 1 : 0 }))];
}

export function checkFinale(input, items, answers) {
  const passages = [{ number: input.chapterNumber, quote: input.draft },
    { number: input.chapterNumber - 1, quote: input.previous }, ...input.storyArchive,
    ...input.ledger.filter(e => e.kind !== 'thread')];
  for (const [index, { title, quote: seed, number }] of items.entries()) {
    const answer = list(answers).find(row => row?.item === index + 1);
    const quote = clean(answer?.quote, 150);
    const reason = clean(answer?.reason, 120);
    if (answer?.verdict === 'open' && reason.length >= 6) continue;
    if (answer?.verdict === 'shown' && quote.length >= 6 && !(seed && (seed.includes(quote) || quote.includes(seed))) &&
        passages.some(p => {
          if (input.chapterNumber && (p.number < number || p.number > input.chapterNumber)) return false;
          const at = p.quote.indexOf(quote);
          const start = seed && p.quote.indexOf(seed);
          return at >= 0 && (!seed || start < 0 || at >= start + seed.length);
        })) continue;
    return '暂未确认完结。请核实「' + title + '」的去向。' +
      (answer?.verdict === 'missing' && reason ? reason : '尚缺兑现原句或明确的留白理由。');
  }
  return '';
}
