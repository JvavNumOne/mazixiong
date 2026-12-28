import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chapterUrl, matchingChapters, restorePicks } from '../public/drama/chapter-desk.js';

const episodes = Array.from({ length: 261 }, (_, i) => ({
  title: i === 47 ? '断桥 夜雨' : '新章 ' + (i + 1),
  count: i === 2 ? 0 : 100,
}));
const find = (text, filter = 'all') => matchingChapters(episodes, text, filter, new Set([0, 47]), new Set([1, 3]));

test('chapter desk distinguishes exact chapter numbers, titles and inclusive ranges', () => {
  assert.deepEqual(find('48'), [47]);
  assert.deepEqual(find('第 ０４８ 章'), [47]);
  assert.deepEqual(find('断桥夜'), [47]);
  assert.deepEqual(find('第12章至第14章'), [11, 12, 13]);
  assert.deepEqual(find('２５９－２６３'), [258, 259, 260]);
  assert.deepEqual(find('24-12'), []);
  assert.deepEqual(find('0'), []);
  assert.deepEqual(find('无此章'), []);
});

test('chapter desk intersects a search with imported, new and picked filters', () => {
  assert.deepEqual(find('1-4', 'imported'), [0]);
  assert.deepEqual(find('1-5', 'new'), [1, 3, 4]);
  assert.deepEqual(find('1-5', 'picked'), [1, 3]);
  assert.deepEqual(find('3'), [2]); // The reader can still show the empty chapter.
});

test('chapter selections follow chapter IDs, exclude imported or unavailable slots and preserve an empty draft', () => {
  const order = ['new', 'b', 'c', 'a', 'empty'];
  assert.deepEqual(restorePicks(order, [0, 1, 2, 3], [], ['a', 'b', 'empty', 'gone']), [1, 3]);
  assert.deepEqual(restorePicks(order, [0, 1, 2, 3], [1], ['a', 'b', 'empty', 'gone']), [3]);
  assert.deepEqual(restorePicks(order, [0, 1, 2, 3], [], []), []);
  assert.deepEqual(restorePicks(order, [0, 1, 2, 3], []), [0, 1, 2, 3]);
  assert.deepEqual(restorePicks(order, [0, 1, 2, 3], [3]), []);
});

test('chapter navigation is bound to a single book ID even with reserved characters', () => {
  const id = '原文 & 章节?/#+&view=assets';
  assert.deepEqual(
    [...new URLSearchParams(chapterUrl(id))],
    [
      ['book', id],
      ['view', 'source'],
    ],
  );
});
