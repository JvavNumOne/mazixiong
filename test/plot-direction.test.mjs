import test from 'node:test';
import assert from 'node:assert/strict';
import { plotGroups, plotTerms } from '../public/plots.js';
import { choosePlots, displayPlots, plotMenu, readPlotPlan, savePlots, validPlotHistory } from '../public/plot-direction.js';

const plotPlan = [
  { beat: 1, terms: ['互相试探'], reason: '船主先报双倍价，观察来人的反应。' },
  { beat: 2, terms: ['公开决裂'], reason: '他当着伙计撕了契书。' },
];
const outline = {
  goal: '取回契书', beats: ['问清船价和契书去向', '当着伙计撕掉契书'], plotPlan,
};

test('menus use the exact source vocabulary, with a smaller set for recurring calls', () => {
  const read = menu => menu.split('\n').flatMap(row => row.split('　')[1].split('、'));
  assert.deepEqual(read(plotMenu()), plotTerms);
  const short = plotMenu(true);
  assert.ok(short.length < plotMenu().length / 2);
  for (const group of plotGroups) assert.ok(short.includes(group.name));
  for (const term of read(short)) assert.ok(plotTerms.includes(term), term);
});

test('chapter plot plans accept one validated suggestion per beat and discard invented terms', () => {
  assert.deepEqual(readPlotPlan([
    null, ...[0, '2', 2.5, 5].map(beat => ({ beat, terms: ['高燃'] })),
    { beat: 1, terms: ['自造词', {}, null, '节奏与情绪'] },
    plotPlan[1], { beat: 2, terms: ['高燃'] },
    { beat: 1, terms: [' 互相试探 ', '互相试探', '针锋相对', '代价兑现'], reason: '先谈价。' },
  ]), [{ beat: 1, terms: ['互相试探', '针锋相对'], reason: '先谈价。' }, plotPlan[1]]);
  assert.deepEqual(readPlotPlan(''), []);
});

test('only verified actions advance the chosen beat, even if a section spans several calls', () => {
  const chapter = { plots: ['日常生活流'], autoOutline: outline };
  const context = { section: 3, beatEvidence: [] };
  const first = choosePlots(chapter, context);
  assert.deepEqual(first, { manual: ['日常生活流'], auto: ['互相试探'], plots: ['日常生活流', '互相试探'],
    beat: 1, reason: plotPlan[0].reason });
  const next = choosePlots(chapter, { ...context, beatEvidence: [{ beat: 1, quote: '他得知船价已涨。' }] });
  assert.deepEqual(next.auto, ['公开决裂']);
  assert.equal(next.beat, 2);
  const end = choosePlots(chapter, { ...context, beatEvidence: [{ beat: 1 }, { beat: 2 }] });
  assert.equal(end.beat, 0);
  assert.ok(!end.plots.includes('公开决裂'));
  assert.deepEqual(chapter.plots, ['日常生活流']);
});

test('manual and blocked words survive planner overlap, including when the manual list is full', () => {
  const chapter = { plots: ['慢烧', '高燃'], blockedPlots: ['反转', '互相试探'], autoOutline: outline };
  const plan = { goal: '观察对方的反应', plotTerms: ['反转', '高燃'], plotReason: '用反转制造悬念。' };
  const before = structuredClone(chapter);
  const selection = choosePlots(chapter, { plan, query: '反转' });
  assert.deepEqual(selection.plots, chapter.plots);
  assert.deepEqual(selection.auto, []);
  assert.equal(selection.reason, '');
  assert.deepEqual(chapter, before);
  const full = plotTerms.slice(0, 12);
  assert.deepEqual(choosePlots({ plots: full }, { outline, plan }).plots, full);
});

test('recent techniques lose priority across chapters unless there is a strong reason to repeat', () => {
  const previous = { plotHistory: [{ auto: ['互相试探'] }] };
  const plan = { plotTerms: ['互相试探', '针锋相对'], plotReason: '双方同时开价。' };
  const pick = choosePlots({}, { previous, plan });
  assert.deepEqual(pick.auto, ['针锋相对']);
  assert.equal(pick.reason, plan.plotReason);
  assert.ok(choosePlots({}, { previous, plan, outline }).auto.includes('互相试探'));
  assert.ok(choosePlots({}, { previous, query: '这节继续互相试探' }).auto.includes('互相试探'));
  assert.deepEqual(choosePlots({}, { previous, plan }), pick);
});

test('scene names are hints only, never persistent mandates', () => {
  const context = '黄昏邮局';
  assert.deepEqual(choosePlots({}, { context }).auto, ['黄昏邮局']);
  assert.deepEqual(choosePlots({}, { context, plan: { plotTerms: ['线索递进'] } }).auto, ['线索递进']);
  const recent = { plotHistory: [{ auto: ['黄昏邮局'] }] };
  assert.deepEqual(choosePlots(recent, { context }).auto, []);
  assert.deepEqual(choosePlots(recent, { context, plan: { plotTerms: ['黄昏邮局'], goal: '二人在此重逢' } }).auto, ['久别重逢']);
});

test('fallback keys off planned actions, respects negation, and does not invent a conflict for blank input', () => {
  assert.deepEqual(choosePlots({}, { section: 6 }).plots, []);
  assert.deepEqual(choosePlots({}, { plan: { goal: '让二人在码头重逢' } }).auto, ['久别重逢']);
  assert.deepEqual(choosePlots({ blockedPlots: ['久别重逢'] }, { plan: { goal: '二人重逢' } }).auto, []);
  const chosen = choosePlots({}, { query: '不要反转，只写两难抉择', plan: { plotTerms: ['反转', '自造词'] } });
  assert.deepEqual(chosen.auto, ['两难抉择']);
  assert.deepEqual(choosePlots({}, { query: '不要反转改成高燃' }).auto, ['高燃']);
  assert.deepEqual(choosePlots({}, { query: '让他们久别重逢，主角明确拒绝继承' }).auto, ['久别重逢', '拒绝继承']);
});

test('only a saved passage has a direction, duplicate commits are idempotent, edits invalidate stale evidence', () => {
  const passage = '船主提了提嗓门，隔着河问了一声。'.repeat(4);
  const chapter = { body: '序。', plots: ['慢烧'], autoOutline: outline };
  const pick = choosePlots(chapter);
  const range = { start: 2, end: 2 + passage.length, goal: '问价', section: 1 };
  savePlots(chapter, pick, range);
  assert.equal(chapter.plotHistory, undefined);
  chapter.body += passage;
  savePlots(chapter, pick, range);
  savePlots(chapter, pick, range);
  assert.deepEqual(chapter.plotDirection, pick);
  assert.deepEqual(displayPlots(chapter), pick);
  assert.equal(chapter.plotHistory.length, 1);
  assert.equal(chapter.plotHistory[0].quote, passage.slice(0, 45));
  assert.deepEqual(chapter.plots, ['慢烧']);
  chapter.blockedPlots = ['互相试探'];
  assert.deepEqual(displayPlots(chapter).plots, ['慢烧']);
  chapter.blockedPlots = [];
  chapter.plots.push('互相试探');
  assert.deepEqual(displayPlots(chapter).auto, []);
  chapter.plots.pop();
  const start = chapter.body.length;
  chapter.body += '\n\n契书裂成两半。';
  assert.deepEqual(displayPlots(chapter).auto, []);
  const second = choosePlots(chapter, { beatEvidence: [{ beat: 1 }] });
  savePlots(chapter, second, { start, end: chapter.body.length, goal: '撕毁契书', section: 2 });
  assert.equal(validPlotHistory(chapter).length, 2);
  assert.deepEqual(displayPlots(chapter), second);
  assert.equal(chapter.plotHistory[1].quote, '\n\n契书裂成两半。');
  chapter.body = chapter.body.slice(0, -2) + '片。';
  assert.equal(validPlotHistory(chapter).length, 1);
  assert.deepEqual(displayPlots(chapter).plots, ['慢烧']);
  chapter.body = '序。' + passage.slice(0, -2) + '下。';
  assert.equal(validPlotHistory(chapter).length, 0);
});
