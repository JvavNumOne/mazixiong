import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeStoryNotes, readStoryNotes, selectStoryArchive } from '../public/story-continuity.js';
import { readSegmentReview } from '../writing-cycle.mjs';

const arrest = '戚怀交回仓印，被县役押进牢房。';
const charge = '赵三娘摊开粮牌，当面问吕延粮去了哪里。';
const decision = '吕延承认扣粮是他下令，拒绝让军吏替他担责。';
const ending = '赵三娘把写着自己姓名的领粮凭据收进衣襟。';
const outline = { goal: '公开对质', beats: ['赵三娘当面问粮', '吕延承认扣粮'], ending: '赵三娘拿到凭据' };

test('an old manuscript can supply distant evidence without saved reviews or chosen characters', () => {
  const book = [
    { title: '交印', body: arrest },
    ...Array.from({ length: 8 }, (_, index) => ({ title: `途中 ${index}`, body: '江上起雾，几个渡客在等船。' })),
    { title: '临津旧仓', body: '' },
  ];
  const archive = selectStoryArchive(book, 9, [], [], '接着写戚怀交回仓印之后的去向');
  assert(archive.some(entry => entry.number === 1 && entry.quote === arrest));
  assert(!archive.some(entry => entry.number > 9));
  assert(archive.length <= 18);
});

test('continuity notes are grounded in the current text and can survive later reviews', () => {
  const note = { kind: 'state', detail: '戚怀失去仓印，目前羁押。', quote: arrest };
  const invented = { kind: 'state', detail: '戚怀已复职。', quote: '戚怀升任县令，当堂用印。' };
  assert.deepEqual(readStoryNotes([note, invented], arrest), [note]);
  assert.deepEqual(readStoryNotes([note], '戚怀告老还乡。'), []);
  assert.deepEqual(mergeStoryNotes([note], [note]), [note]);
});

test('a natural-sounding ending cannot complete an automatic chapter while a required event is missing', () => {
  const model = { summary: '赵三娘收下粮凭。', issues: [], chapterComplete: true, endingEvidence: ending,
    beatEvidence: [{ beat: 1, quote: charge }, { beat: 2, quote: '吕延承认自己截粮。' }] };
  const incomplete = readSegmentReview(model, 'live', [], ending, { outline, draft: charge, segment: ending });
  assert.equal(incomplete.chapterComplete, false);
  assert.deepEqual(incomplete.coverage.missing, ['吕延承认扣粮']);
  const complete = readSegmentReview({ ...model, beatEvidence: [{ beat: 2, quote: decision }] }, 'live', [], ending, {
    outline, beatEvidence: incomplete.coverage.beatEvidence, segment: decision + ending,
  });
  assert.equal(complete.chapterComplete, true);
  assert.deepEqual(complete.coverage.beatEvidence.map(item => item.beat), [1, 2]);
});

test('a reported repetition needs evidence from both the new passage and earlier prose', () => {
  const model = { summary: '再问扣粮。', issues: [], chapterComplete: false, storyNotes: [
    { kind: 'turn', detail: '吕延承认扣粮', quote: decision },
  ], repeatedScene: { problem: '重复已经完成的对质', newQuote: decision, earlierQuote: charge, suggestion: '继续写对质的后果。' } };
  const review = earlier => readSegmentReview(model, 'live', [], '', { segment: decision, earlierText: [earlier] });
  assert.equal(review(arrest).issues.length, 0);
  assert.equal(review(arrest).storyNotes.length, 1);
  assert.equal(review(charge).issues.length, 1);
  assert.equal(review(charge).storyNotes.length, 0);
});
