import test from 'node:test';
import assert from 'node:assert/strict';
import { sceneChoices, searchRows } from '../public/atlas-picker.js';

const cast = new Map([['person', { name: '余家平' }]]);
const beats = new Map([['beat', { name: '遗失的钥匙', detail: '解开旧案的关键证物' }]]);
const sample = [
  { id: 'other', chapterNumber: 183, name: '1837', chapterTitle: '故人', place: '老宅' },
  { id: 'first', chapterNumber: 1837, name: '夜渡', chapterTitle: '夜难眠', place: '东河',
    chapterPeople: ['person'], chapterBeats: ['beat'] },
  { id: 'last', chapterNumber: 1837, name: '认亲', chapterTitle: '夜难眠', place: '老宅',
    people: ['person'], beats: ['beat'], detail: '供桌下藏着一枚铜钱' },
  { id: 'plan', chapterNumber: 0, name: '寻人', place: '老宅', people: ['unknown'] },
];
const choices = sceneChoices(sample, cast, beats);
const ids = term => searchRows(choices, term).map(item => item.id);

test('atlas lookup prioritizes exact chapter numbers and preserves order among multiple scenes', () => {
  assert.deepEqual(ids('1837'), ['first','last','other']);
  for (const term of ['第1837章', '第 1837 章', '１８３７章', '第01837章']) {
    assert.deepEqual(ids(term), ['first','last']);
  }
  assert.deepEqual(ids('第183章'), ['other']);
  assert.deepEqual(ids('第0章'), []);
  assert.deepEqual(ids('1837 老宅'), ['last','other']);
  assert.deepEqual(ids('老宅 第 1837 章'), ['last']);
  assert.deepEqual(ids('第 1837 章 夜难眠 东河'), ['first']);
  assert.deepEqual(ids('老宅'), ['other','last','plan']);
});

test('scene lookup ranks direct people and plot links above chapter-level context', () => {
  for (const term of ['余家平', '遗失的钥匙', '关键证物', '余家平 证物', '第1837章 余家平']) {
    const hits = searchRows(choices, term);
    assert.deepEqual(hits.map(item => item.id), ['last','first']);
    assert.match(hits[0].hit, /^关联/);
    assert.match(hits[1].hit, /^同章/);
  }
  assert.deepEqual(ids('铜钱'), ['last']);
  assert.deepEqual(ids('未发生'), []);
  assert.equal(searchRows(choices, '')[1].hit, undefined);
});

test('direct jump finds chapter 1837 among 2500 chapters using only indexed scene information', () => {
  const entries = sceneChoices(Array.from({ length: 2500 }, (_, index) => ({
    id: 'chapter-' + (index + 1), name: '进城', chapterNumber: index + 1,
    get body() { throw Error('unexpected manuscript access'); },
  })), cast, beats);
  assert.equal(searchRows(entries, '1837')[0].id, 'chapter-1837');
  assert.equal(searchRows(entries, '第 2500 章')[0].id, 'chapter-2500');
  assert.equal(searchRows(entries, '第 2501 章').length, 0);
  assert.deepEqual(searchRows([], '第10章'), []);
});
