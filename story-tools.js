import { choosePlots, readPlotPlan, savePlots, validPlotHistory } from './plot-direction.js';
import { mapLimits } from './story-map-data.js';
import { readChapterOutline, readBeatEvidence, outlineKey } from './story-continuity.js';
import { plotTerms } from './plots.js';

const text = (value, width) => typeof value === 'string' ? value.trim().slice(0, width) : '';
const list = value => Array.isArray(value) ? value : [];
const terms = new Set(plotTerms);
export const libraryTerms = value => [...new Set(list(value).filter(term => terms.has(term)))];

// Only pass the recent choices to the planner. No adjacent manuscript or full
// historical direction log is needed to counter repetition.
export function plotContext(chapter, previous) {
  const history = entry => validPlotHistory(entry).slice(-4).map(item => ({
    plots: libraryTerms(item?.plots), auto: libraryTerms(item?.auto), goal: text(item?.goal, 160),
  }));
  return {
    plots: libraryTerms(chapter.plots).slice(0, 12),
    blockedPlots: libraryTerms(chapter.blockedPlots),
    plotHistory: history(chapter),
    previous: { plotHistory: history(previous) },
    autoOutline: { plotPlan: readPlotPlan(chapter.autoOutline?.plotPlan) },
  };
}

export function selectDirection(input, plan = input.suggestedPlan) {
  const context = input.plotContext || { plots: input.plots || [] };
  return choosePlots(context, {
    outline: input.chapterOutline, section: input.chapterSection || 1, plan, previous: context.previous,
    beatEvidence: input.beatEvidence || [], query: [input.instruction, input.companionDirection, input.authorDirection].filter(Boolean).join(' '),
    context: [!input.chapterOutline && input.chapterDirection, input.storyMap?.activeScene?.name].filter(Boolean).join(' '),
  });
}

export function plotNotes(context) {
  if (!context) return '';
  const previous = [...list(context.previous?.plotHistory), ...list(context.plotHistory)].slice(-4);
  return [
    context.plots?.length && '作者固定的词（优先）　' + context.plots.join('、'),
    context.blockedPlots?.length && '本章禁用词　' + context.blockedPlots.join('、'),
    previous.length && '近期各节已用的手法（避免原样重复）\n' +
      previous.map(item => [item.plots.join('、'), item.goal].filter(Boolean).join('　')).join('\n'),
  ].filter(Boolean).join('\n');
}

// Auto-created beats use the same editable timeline as the author. On replan,
// remove only untouched, unfulfilled AI items. An author edit detaches the item.
function untouched(item) {
  return item.directed && item.name === item.directed.name && item.detail === item.directed.detail &&
    (item.scene || '') === (item.directed.scene || '') && !!item.done === !!item.directed.done;
}

export function stageBeats(chapter, plan, keep = false) {
  const outline = readChapterOutline(chapter.autoOutline);
  if (!outline || !chapter.map) return;
  if (!keep || !chapter.autoOutline.plotPlan) chapter.autoOutline.plotPlan = readPlotPlan(plan.plotPlan)
    .filter(item => item.beat <= outline.beats.length);
  const key = outlineKey(outline);
  const beats = chapter.map.beats ||= [];
  if (!keep) for (let i = beats.length - 1; i >= 0; i--) {
    if (untouched(beats[i]) && !beats[i].done && beats[i].directed.key !== key) beats.splice(i, 1);
  }
  if (keep && chapter.autoOutline.beatsStaged) return;
  for (const [i, action] of outline.beats.entries()) {
    if (beats.length >= mapLimits.beats) break;
    const beat = i + 1;
    if (beats.some(item => item.name === action || item.detail === action ||
        (item.directed?.key === key && item.directed.beat === beat))) continue;
    const divider = action.slice(0, mapLimits.name).search(/[，。；、！？]/u);
    const name = action.length <= mapLimits.name ? action :
      action.slice(0, divider > 3 ? divider : mapLimits.name);
    const fields = { name, detail: name === action ? '' : action, scene: '', done: false };
    beats.push({ id: crypto.randomUUID(), ...fields, directed: { ...fields, key, beat } });
  }
  chapter.autoOutline.beatsStaged = true;
}

export function updateBeats(chapter, beatEvidence) {
  const outline = readChapterOutline(chapter.autoOutline);
  if (!outline) return;
  const key = outlineKey(outline);
  const evidence = readBeatEvidence(beatEvidence, outline, chapter.body);
  for (const item of chapter.map.beats || []) {
    if (!untouched(item) || item.directed.key !== key) continue;
    const match = evidence.find(entry => entry.beat === item.directed.beat);
    if (match) {
      item.done = item.directed.done = true;
      item.directed.quote = match.quote;
    }
  }
}

export function recordSection(chapter, selection, input, plan, start, end, review) {
  if (!selection || end !== chapter.body.length || start >= end || review?.issues?.length) return;
  savePlots(chapter, selection, { start, end, goal: plan?.goal || '', section: input.chapterSection || 1 });
  if (input.automatic) updateBeats(chapter, review?.coverage?.beatEvidence);
  const sources = list(input.references).slice(0, 4);
  chapter.lastReferences = {
    chapterId: chapter.id, live: review?.mode !== 'demo', enabled: input.knowledge !== false,
    references: sources.map(entry => ({
      id: text(entry.id, 160), title: text(entry.title, 180), kind: entry.kind === 'craft' ? 'craft' : '',
      text: text(entry.text, 640),
    })),
  };
}
