import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bookDirection, bookPlanSchema, chapterDirectorPrompt, finishCheck, readBookPlan, stageBookPlan, stageCheck,
} from '../public/book-direction.js';

const opening = '张顺把半袋小米放在船舷上。';
const crossing = '岸上的哨声已经听不见了。';
const closing = '她把门楣上的旧木牌翻过来，刻下了自己的名字。';
const start = {
  action: 'current',
  bookPlan: {
    ending: '母女俩在码头开店，亲手写上自己的名字。',
    arcs: [
      { name: '渡口', goal: '用小米换两人的船票', exit: '母女俩登上最后一条船，离开故乡' },
      { name: '扎根', goal: '在码头自立', exit: '母女自营的铺子挂上招牌' },
    ],
    stage: 1,
  },
};
const pointer = stage => ({ ending: '', arcs: [], stage });
const advance = { action: 'next', stageEvidence: crossing, bookPlan: pointer(2) };
const finish = { action: 'finish', finishEvidence: closing, bookPlan: pointer(2) };
const setup = () => {
  const chapter = { id: 'one', body: opening + crossing };
  const book = { chapters: [chapter] };
  const direction = bookDirection(book, chapter, 200000, 130000);
  return { chapter, book, direction };
};
const midBook = () => {
  const { book, direction } = setup();
  assert.equal(stageBookPlan(book, start, direction), true);
  assert.equal(stageBookPlan(book, advance, direction), true);
  const chapter = { id: 'two', body: closing };
  book.chapters.push(chapter);
  return { book, chapter, direction: bookDirection(book, chapter, 200000, 195000) };
};

test('book schema accepts a staged outline or a pointer, never model-generated facts or spending limits', () => {
  const schema = bookPlanSchema;
  assert.deepEqual(schema.required, Object.keys(schema.properties));
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.properties.arcs.items.additionalProperties, false);
  assert.match(chapterDirectorPrompt, /stageEvidence/);
  const input = { ...start.bookPlan, complete: true, completed: [{ quote: '模型臆测' }], targetWords: 9 };
  assert.deepEqual(readBookPlan(input), start.bookPlan);
  assert.deepEqual(readBookPlan(pointer(2)), pointer(2));
  for (const bad of [null, {}, pointer(-1), pointer(1.5), pointer(9), { ...input, stage: 3 },
    { ...input, ending: ' ' }, { ...input, arcs: [{ name: '起', goal: '离家', exit: '' }] },
    { ...input, arcs: [...input.arcs, input.arcs[0]] }]) {
    assert.equal(readBookPlan(bad), null);
  }
});

test('whole-book mode plans the remaining story from the old manuscript without changing limited runs', () => {
  const { book, chapter, direction } = setup();
  const limited = bookDirection(book, chapter, 0, 130000);
  assert.equal(limited.whole, false);
  assert.equal(limited.prompt, '');
  assert.equal(stageBookPlan(book, start, limited), false);
  assert.equal(book.bookPlan, undefined);
  assert.equal(direction.progress, 0.65);
  assert.match(direction.prompt, /还余约 70000 字/);
  for (const invalid of [{ action: 'current' }, { ...start, bookPlan: pointer(1) },
    { ...start, bookPlan: { ...start.bookPlan, stage: 2 } }]) {
    assert.equal(stageCheck(book, chapter, invalid, direction).ok, false);
    assert.equal(stageBookPlan(book, invalid, direction), false);
  }
  assert.equal(stageBookPlan(book, start, direction), true);
  assert.deepEqual(book.bookPlan.completed, []);
  assert.equal(book.bookPlan.finished, false);
  // Simulate storage returning a different field order.
  book.bookPlan = Object.fromEntries(Object.entries(book.bookPlan).reverse());
  const proposal = { ...start, bookPlan: { ...start.bookPlan, ending: '更换了主线' } };
  assert.equal(stageBookPlan(book, proposal, direction), false);
  assert.equal(book.bookPlan.ending, start.bookPlan.ending);
  const newTarget = bookDirection(book, chapter, 250000, 130000);
  assert.equal(stageBookPlan(book, { action: 'current' }, newTarget), true);
  assert.equal(book.bookPlan.targetWords, 250000);
  assert.equal(book.bookPlan.ending, start.bookPlan.ending);
});

test('a transition needs an exact, unique exit and a complete chapter, and cannot skip ahead', () => {
  const { chapter, book, direction } = setup();
  stageBookPlan(book, start, direction);
  for (const invalid of [{ ...advance, action: 'current' }, { ...advance, bookPlan: pointer(3) },
    { ...advance, stageEvidence: '她没有真的走。' }, { ...advance, stageEvidence: '岸上' }]) {
    assert.equal(stageCheck(book, chapter, invalid, direction).ok, false);
    assert.equal(stageBookPlan(book, invalid, direction), false);
    assert.equal(book.bookPlan.stage, 1);
  }
  chapter.body += crossing;
  assert.equal(stageBookPlan(book, advance, direction), false);
  chapter.body = opening + crossing;
  chapter.autoOutline = { goal: '渡河', beats: ['交钱', '离岸'], ending: '离乡' };
  assert.equal(stageBookPlan(book, advance, direction), false);
  const coverage = { beatEvidence: [{ beat: 1, quote: opening }, { beat: 2, quote: crossing }], endingEvidence: crossing };
  assert.equal(stageBookPlan(book, { ...advance, coverage }, direction), true);
  assert.equal(book.bookPlan.stage, 2);
  assert.deepEqual(book.bookPlan.completed, [{ stage: 1, chapterId: 'one', start: opening.length, quote: crossing }]);
  assert.equal(stageBookPlan(book, { ...advance, coverage }, direction), false);
  assert.equal(book.bookPlan.completed.length, 1);
});

test('finishing needs the last phase, chapter evidence and a final scene even if the word target is reached', () => {
  const early = setup();
  stageBookPlan(early.book, start, early.direction);
  const rushed = { ...finish, bookPlan: pointer(1), finishEvidence: crossing };
  assert.equal(finishCheck(early.book, early.chapter, rushed, bookDirection(early.book, early.chapter, 120000, 130000)).ok, false);
  const { book, chapter, direction } = midBook();
  assert.match(direction.prompt, /当前阶段 2 \/ 2/);
  assert.ok(direction.prompt.includes(crossing));
  assert.equal(stageBookPlan(book, { ...finish, finishEvidence: '花木牌是新的。' }, direction), false);
  chapter.body += '耗'.repeat(700);
  assert.equal(stageBookPlan(book, finish, direction), false);
  chapter.body = closing;
  chapter.autoOutline = { goal: '开店', beats: ['挂牌'], ending: '写下自己的名字' };
  assert.equal(stageBookPlan(book, finish, direction), false);
  const coverage = { beatEvidence: [{ beat: 1, quote: closing }], endingEvidence: closing };
  chapter.writingReview = { length: closing.length, result: { coverage, chapterComplete: true } };
  assert.equal(stageBookPlan(book, finish, bookDirection(book, chapter, 200000, 1500)), false);
  assert.equal(book.bookPlan.finished, false);
  assert.equal(finishCheck(book, chapter, finish, direction).ok, true);
  assert.equal(stageBookPlan(book, finish, direction), true);
  assert.equal(stageBookPlan(book, finish, direction), false);
  assert.equal(book.bookPlan.finished, true);
  assert.deepEqual(book.bookPlan.completed.map(item => item.quote), [crossing, closing]);
  assert.equal(stageBookPlan(book, { action: 'next' }, direction), false);
});

test('old checked chapters keep working as bounded worker placeholders, changed evidence blocks finalization', () => {
  const { chapter, book, direction } = midBook();
  book.chapters[0] = { id: 'one', _hasText: true, body: '' };
  assert.equal(finishCheck(book, chapter, finish, direction).ok, true);
  book.chapters[0].body = opening;
  assert.equal(finishCheck(book, chapter, finish, direction).ok, false);
  book.chapters[0]._hasText = false;
  book.chapters[0].body = '';
  assert.equal(finishCheck(book, chapter, finish, direction).ok, false);
  book.chapters.shift();
  assert.equal(finishCheck(book, chapter, finish, direction).ok, false);
});
