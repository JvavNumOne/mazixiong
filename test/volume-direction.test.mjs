import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bookDirection, stageBookPlan, stageCheck, finishCheck, readBookPlan } from '../public/book-direction.js';
import { defaultVolumeId, volumeFor, volumeProgress, volumeTarget } from '../public/volume-data.js';

const pointer = stage => ({ stage, arcs: [], ending: '' });
const turn = '萧承渊的剑落在了雪里。';
const change = { action: 'next', bookPlan: pointer(2), stageEvidence: turn };

function sample(count = 8) {
  const volumes = Array.from({length:count}, (_, i) => ({
    id: 'v' + i, title: '计划' + (i+1), goal: '明线' + (i+1), ending: '暗线' + (i+1), targetWords: 375000,
  }));
  const chapter = { id:'c1', body:turn, volumeId:'v0' };
  const book = { volumes, chapters: [chapter] };
  return {book, chapter};
}

test('old chapters stay unassigned, a new chapter follows the last chapter, and only complete volume targets are summed', () => {
  const { book } = sample();
  assert.equal(volumeTarget(book), 3000000);
  assert.equal(defaultVolumeId({}), '');
  assert.equal(defaultVolumeId({ volumes: book.volumes }), 'v0');
  book.chapters.push({ id:'c2', volumeId:'v1' });
  assert.equal(defaultVolumeId(book), 'v1');
  assert.equal(volumeFor(book, { id:'old' }), undefined);
  assert.equal(volumeFor(book, { volumeId:'deleted' }), undefined);
  book.volumes[1].targetWords = 0;
  assert.equal(volumeTarget(book), 0);
});

test('volume progress counts indexed past chapters, never the future or another volume, and only the planner sees the next goal', () => {
  const { book, chapter } = sample();
  book.chapters.unshift({ id:'old', volumeId:'v0', _characterCount:3000, body:'' }, { id:'other', body:'不应计数。' });
  book.chapters.push({ id:'blank', volumeId:'v0', body:'后文' });
  const result = volumeProgress(book, chapter);
  assert.equal(result.written, 3000 + turn.length - 1);
  assert.equal(result.chapterNumber, 2);
  const direction = bookDirection(book, chapter, 0, 3200);
  assert.equal(direction.whole, false);
  assert.equal(direction.targetWords, 3000000);
  assert.match(direction.prompt, /明线1/);
  assert.match(direction.prompt, /暗线1/);
  assert.match(direction.prompt, /375000/);
  assert.doesNotMatch(direction.prompt, /明线2|暗线2/);
  assert.match(direction.planner, /明线2/);
  assert.doesNotMatch(direction.planner, /暗线2|明线3/);
  assert.equal(stageCheck(book, chapter, change, direction).ok, false);
});

test('the author owns the volume plan, crossing a volume requires chapter coverage and an exact original passage', () => {
  const { book, chapter } = sample();
  const dir = bookDirection(book, chapter, 3000000, 500000);
  const current = { action:'current', bookPlan:pointer(1) };
  assert.equal(stageBookPlan(book, current, dir), true);
  assert.equal(book.bookPlan.arcs[0].name, '计划1');
  assert.equal(book.bookPlan.whole, true);
  assert.equal(stageBookPlan(book, current, dir), false);
  for (const invalid of [{ ...change, bookPlan:pointer(3) }, { ...change, stageEvidence:'书中从未出现的事情' }, { ...change, action:'current' }]) {
    assert.equal(stageCheck(book, chapter, invalid, dir).ok, false);
  }
  assert.equal(finishCheck(book,chapter,{ action:'finish', bookPlan:pointer(1), finishEvidence:turn }, dir).ok, false);
  chapter.autoOutline = { goal:'活命', beats:['缴械'], ending:'落剑' };
  assert.equal(stageCheck(book, chapter, change, dir).ok, false);
  const coverage = { beatEvidence:[{ beat:1, quote:turn }], endingEvidence:turn };
  assert.equal(stageBookPlan(book, { ...change, coverage }, dir), true);
  assert.equal(book.bookPlan.stage, 2);
  assert.equal(book.bookPlan.completed[0].volumeId, 'v0');
  const next = { id:'c2', volumeId:'v1', body:'' };
  book.chapters.push(next);
  const nextDir = bookDirection(book, next, 3000000, 500000);
  assert.equal(stageCheck(book, next, {action:'current', bookPlan:pointer(2)}, nextDir).ok, true);
  chapter.body = '旧卷结尾已被编辑。';
  assert.equal(stageCheck(book, next, {action:'current', bookPlan:pointer(2)}, nextDir).ok, false);
});

test('volume numbers above eight only work for author supplied volume plans', () => {
  const { book, chapter } = sample(128);
  chapter.volumeId = 'v126';
  assert.equal(readBookPlan(pointer(128)), null);
  assert.equal(readBookPlan(pointer(128), 128).stage, 128);
  assert.equal(readBookPlan(pointer(129), 129), null);
  const direction = bookDirection(book, chapter, 3000000, 2970000);
  assert.equal(direction.stage, 127);
  assert.ok(direction.planner.length < 1000);
  assert.equal(stageCheck(book, chapter, { ...change, bookPlan: pointer(128) }, direction).ok, true);
});
