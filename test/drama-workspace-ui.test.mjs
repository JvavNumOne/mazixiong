import { test } from 'node:test';
import assert from 'node:assert/strict';
import { segmentRanges } from '../public/drama/render-center.js';
import { coverTone } from '../public/drama/chapter-desk.js';

test('export preflight shortens consecutive clip numbers without hiding gaps', () => {
  assert.equal(segmentRanges([]), '');
  assert.equal(segmentRanges([2]), '2');
  assert.equal(segmentRanges([1, 2, 3, 7, 10, 11, 13]), '1–3、7、10–11、13');
  assert.equal(segmentRanges(Array.from({ length: 14 }, (_, i) => i + 1)), '1–14');
});

test('book cover tones are stable for a given title and accept unnamed works', () => {
  const title = '测试书 · 月下';
  const palette = [title, undefined, '', '🌙', 'new'].map(coverTone);
  for (const value of palette) assert.match(value, /^-?\d+deg$/);
  assert.equal(coverTone(title), palette[0]);
  assert.equal(coverTone(null), palette[1]);
  assert.ok(new Set(palette).size > 1);
});
