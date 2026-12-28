import test from 'node:test';
import assert from 'node:assert/strict';
import { actionLabels, checkedSelection, selectionReport } from '../public/drama/cinema-selection.js';

// Several beats from one poem can share a source without sharing a decision.
const outline = {
  key: 'draft.1',
  beats: ['雾起', '水声', '靠岸', '回声'].map((title, i) => ({
    number: i + 1, title, summary: '江面上的声响', from: 1, to: 1, action: 'keep', seconds: 30,
    dependsOn: i === 3 ? [2] : [], mergeInto: 0, reason: '保持节奏', repair: '提前带出' + title + '。',
  })),
};
const selection = changes => ({ key: outline.key, confirmed: false, changes });
const report = (changes, minutes = 2) => selectionReport(outline, selection(changes), minutes);
const blockers = result => result.issues.filter(i => i.blocking);
const seconds = result => result.beats.map(b => b.seconds);

test('selection changes belong to the current outline, are deeply copied, and cannot replace evidence', () => {
  assert.equal(checkedSelection(null, outline), null);
  const original = selection({ 1: { action: 'rewrite', locked: true, note: '保留江上的钟声', seconds: 40 } });
  const validated = checkedSelection(original, outline);
  assert.deepEqual(validated, original);
  original.changes[1].seconds = 123;
  assert.equal(validated.changes[1].seconds, 40);
  const invalid = [
    [], 'x', {}, { ...validated, key: 'other' }, { ...validated, confirmed: 1 },
    { ...validated, notes: ['x'] }, selection([]), selection({ 5: {} }), selection({ '01': {} }),
    selection(JSON.parse('{"__proto__":{}}')),
    ...[{ seconds: 1.2 }, { seconds: 0 }, { seconds: '12' }, { seconds: 14401 }, { locked: 1 },
      { mergeInto: -1 }, { mergeInto: '2' }, { note: '不能保存\0' }, { note: '声'.repeat(301) },
      { action: '__proto__' }, { action: 'constructor' }, { action: ['keep'] }, { title: '篡改' },
      { dependsOn: [] }, { from: 3 }, null, []].map(value => selection({ 2: value })),
  ];
  for (const value of invalid) assert.throws(() => checkedSelection(value, outline));
  assert.throws(() => checkedSelection(validated, null));
});

test('the budget preserves explicit lengths, allots positive seconds to merges and scales only changed treatments', () => {
  assert.deepEqual(Object.keys(actionLabels), ['keep','compress','merge','drop','rewrite']);
  assert.deepEqual(seconds(selectionReport(outline, null, 2)), [30,30,30,30]);
  const original = structuredClone(outline);
  const adapted = report({
    1: { seconds: 60, locked: true }, 2: { action: 'compress' },
    3: { action: 'merge', mergeInto: 2 }, 4: { action: 'drop', seconds: 95 },
  });
  assert.deepEqual(seconds(adapted), [60,40,20,0]);
  assert.deepEqual(adapted.beats.map(b => b.fixed), [true,false,false,false]);
  assert.equal(adapted.beats[0].locked, true);
  assert.equal(adapted.totalSeconds, adapted.targetSeconds);
  assert.equal(blockers(adapted).length, 0);
  assert.deepEqual(outline, original);
  const suggested = structuredClone(outline);
  Object.assign(suggested.beats[0], { seconds: 60 });
  Object.assign(suggested.beats[1], { action: 'compress', seconds: 40 });
  Object.assign(suggested.beats[2], { action: 'merge', mergeInto: 2, seconds: 20 });
  Object.assign(suggested.beats[3], { action: 'drop', seconds: 0 });
  assert.deepEqual(seconds(selectionReport(suggested, null, 2)), [60,40,20,0]);
  const restored = selectionReport(suggested, selection({ 4:{ action:'keep', locked:true } }), 2);
  assert.equal(restored.totalSeconds, 120);
  assert(restored.beats[3].seconds > 0);
});

test('rounding is deterministic for very short films and leaves conflicts visible instead of rewriting fixed seconds', () => {
  const short = report({ 1:{seconds:116} });
  assert.deepEqual(seconds(short), [116,2,1,1]);
  assert.deepEqual(short.issues, []);
  const uneven = structuredClone(outline);
  uneven.beats[3].seconds = 14400;
  assert.deepEqual(seconds(selectionReport(uneven, null, 2)), [1,1,1,117]);
  const over = report({ 1:{seconds:122} });
  assert.deepEqual(seconds(over), [122,1,1,1]);
  assert.equal(over.totalSeconds, 125);
  assert.match(blockers(over)[0].message, /超出.*5 秒/);
  const under = report({1:{seconds:24},2:{seconds:23},3:{seconds:22},4:{seconds:21}});
  assert.equal(under.totalSeconds, 90);
  assert.match(blockers(under)[0].message, /30 秒未分配/);
  assert.equal(blockers(under)[0].number, 0);
  assert.throws(() => report({}, 241));
  assert.throws(() => report({}, 3.5));
});

test('retained beats see missing setups, shifted merges and neutral opening and closing guidance', () => {
  const gap = report({ 2:{ action:'drop', note:'改用滴水声过渡' } });
  assert.equal(gap.issues.length, 1);
  assert.equal(gap.issues[0].number, 4);
  assert.equal(gap.issues[0].blocking, false);
  assert.match(gap.issues[0].message, /回声.*水声.*提前带出水声.*改用滴水声过渡/);
  assert.deepEqual(report({2:{action:'merge',mergeInto:3}}).issues, []);
  assert.deepEqual(report({2:{action:'merge',mergeInto:4}}).issues, []);
  assert.match(report({4:{action:'merge',mergeInto:1}}).issues[0].message, /晚于/);
  const edges = report({1:{action:'drop'},4:{action:'drop'}});
  assert.deepEqual(edges.issues.map(i => i.number), [1,4]);
  assert.match(edges.issues[0].message, /开篇/);
  assert.match(edges.issues[1].message, /收束/);
  assert.equal(blockers(edges).length, 0);
});

test('conflicting drafts can be saved while impossible merges, lock conflicts and empty selections block confirmation', () => {
  const merge = mergeInto => ({ action:'merge',mergeInto });
  const drop = {action:'drop'};
  for (const changes of [
    {1:merge(1)}, {1:merge(0)}, {1:merge(6)}, {1:merge(2),2:drop},
    {1:merge(2),2:merge(1)}, {1:merge(2),2:merge(3)},
    {1:{locked:true,...drop}}, {1:{locked:true,...merge(2)}},
  ]) {
    assert.doesNotThrow(() => checkedSelection(selection(changes), outline));
    assert(blockers(report(changes)).some(i => i.number === 1));
  }
  const empty = report({1:drop,2:drop,3:drop,4:drop});
  assert.equal(empty.totalSeconds, 0);
  assert.equal(blockers(empty)[0].number, 0);
});
