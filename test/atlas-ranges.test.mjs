import { test } from 'node:test';
import assert from 'node:assert/strict';
import { atlasHierarchy, rangeTrail, summarizeRange } from '../public/atlas-ranges.js';

const chapters = n => Array.from({length:n}, (_,i) => ({chapterNumber:i+1, source:'chapter'}));
function validate(root) {
  if (!root.children.length) {
    assert.ok(root.hi - root.lo <= 8);
    return;
  }
  assert.ok(root.children.length <= 6);
  assert.equal(root.children[0].lo, root.lo);
  let end = root.lo;
  for (const child of root.children) {
    assert.equal(child.lo, end);
    assert.ok(child.hi > child.lo);
    end = child.hi;
    validate(child);
  }
  assert.equal(root.hi, end);
}

test('2500 chapters fit into five ranges, and every scene can jump to its exact branch', () => {
  const path = chapters(2500).flatMap((c,i) => Array(1+i%3).fill(c));
  const tree = atlasHierarchy(path);
  assert.deepEqual(tree.children.map(c => c.label), [
    '第1–500章','第501–1000章','第1001–1500章','第1501–2000章','第2001–2500章',
  ]);
  validate(tree);
  for (let i = 0; i < path.length; i++) {
    const trail = rangeTrail(tree, i);
    assert.ok(trail.length <= 7);
    assert.ok(trail.every(c => c.lo <= i && i < c.hi));
    assert.equal(trail.at(-1).children.length, 0);
    assert.equal(rangeTrail(tree, i, 0).length, 1);
    assert.equal(rangeTrail(tree, i, 1)[1], trail[1]);
  }
  const trail = rangeTrail(tree, path.findIndex(s => s.chapterNumber === 1837));
  assert.deepEqual(trail.slice(1,4).map(c => c.label), ['第1501–2000章','第1801–1900章','第1821–1840章']);
});

test('plans are separate and a single enormous chapter or a reverse-order route can always be browsed', () => {
  const plan = Array.from({length:100}, () => ({source:'plan'}));
  const mixed = atlasHierarchy(chapters(2500).concat(plan));
  assert.equal(mixed.children.at(-1).label, '全书规划');
  assert.equal(mixed.children.at(-1).lo, 2500);
  validate(mixed);
  const reverse = atlasHierarchy(chapters(200).reverse(), true);
  assert.equal(reverse.children[0].label,'第1–50幕');
  validate(reverse);
  validate(atlasHierarchy(Array(5000).fill(chapters(1)[0])));
  validate(atlasHierarchy(plan));
  for (let count=0;count<120;count++) validate(atlasHierarchy(chapters(count)));
});

test('overview distinguishes confirmed and chapter-only cast and ranks settings by frequency', () => {
  const one = {place:'故里', people:['a'], chapterPeople:['b'], beats:['first']};
  const two = {place:'新港', people:['b'], chapterPeople:['a'], beats:['last']};
  const line = new Map([[one,['归乡']]]);
  const info = summarizeRange({ lo:0, hi:3 }, [one,two,two], line, 'a');
  assert.equal(info.hits, 1);
  assert.equal(info.chapterHits, 2);
  assert.deepEqual(info.people, ['b','a']);
  assert.deepEqual(info.lines, ['归乡']);
  assert.deepEqual(info.places, ['新港','故里']);
  assert.deepEqual(info.beats, ['last','first']);
});
