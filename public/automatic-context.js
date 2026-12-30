import { castArcContext } from './cast-arcs.js';
import { hookGuidance } from './book-hooks.js';
import { ledgerEvidence, selectLedger } from './story-ledger.js';
import { paceContext, paceIssue, pacePolish } from './narrative-pace.js';
import { volumeProgress } from './volume-data.js';
const list = value => Array.isArray(value) ? value : [];

// The same bounded recall runs at chapter planning, drafting and again on
// the actual candidate. In workers the callback hydrates only missing sources.
export async function automaticContext(book, chapter, direction, focus = '', loadSources) {
  const index = book.chapters.indexOf(chapter);
  if (index < 0) return {};
  const volume = volumeProgress(book, chapter);
  const closing = direction?.arcs?.length
    ? direction.stage === direction.arcs.length && (!volume?.target || volume.written >= 0.7 * volume.target)
    : direction?.progress >= 0.9;
  const outline = chapter.autoOutline;
  const stage = direction?.arcs?.[direction.stage - 1];
  const query = [focus.slice(0, 4500), chapter.title, outline?.goal, ...list(outline?.beats),
    outline?.turn, outline?.reward, chapter.body?.slice(-850), book.chapters[index - 1]?.body?.slice(-420),
    stage?.goal || volume?.volume.goal,
    closing && (stage?.exit || volume?.volume.ending), ...list(chapter.map?.characters).map(c => c?.name)]
    .filter(Boolean).join('\n');
  const selected = selectLedger(book.chapters, index, query, closing);
  if (loadSources) await loadSources(selected);
  const ledger = ledgerEvidence(book.chapters, selected);
  const outcomes = new Map();
  for (const e of ledger) {
    if (e.number >= index + 1 - 6 && (e.kind === 'gain' || e.kind === 'setback')) outcomes.set(e.number, e.kind);
  }
  const lastTwo = [...outcomes.values()].slice(-2);
  const guidance = [
    castArcContext(book, chapter, query, { closing }),
    hookGuidance(book, chapter, { closing }),
    paceContext(book.chapters, index),
    lastTwo.length === 2 && lastTwo.every(kind => kind === 'setback') &&
      '最近两次跨章得失记录都以受挫告终。先核实是否与主角有关。若符合作者基调且铺垫充分，让主角主动利用已有筹码赢一次，留下真实改变。勿强行扭转悲剧。',
    closing && '接近全书收束。检查核心人物和组织的去向、关键承诺与胜负造成的实际变化。把余波放在约定的最后一幕前面。',
  ].filter(Boolean).join('\n');
  return { ledger, guidance, chapterNumber: index + 1 };
}

// Reuse the existing bounded revision pass. A soft style suggestion alone
// never pauses a run or invalidates chapter coverage.
export function auditCandidate(chapters, index, text, result) {
  const issue = paceIssue(chapters, index, text);
  if (issue && !result.review.issues.some(i => i.evidence === issue.evidence)) {
    result.review.issues.unshift(issue);
    result.review.chapterComplete = false;
  }
  if (!result.review.issues.length && !result.polish?.instruction) result.polish = pacePolish(chapters, index, text);
}
