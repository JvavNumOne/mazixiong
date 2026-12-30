import assert from 'node:assert/strict';
import test from 'node:test';
import { applyReviewedHooks, hookGuidance, hookSources, hooksForWriting } from '../public/book-hooks.js';

function novel(size = 80, chapters = 140) {
  const entries = Array.from({ length: chapters }, (_, index) => ({
    id: 'c' + index, title: '旧事', body: '渡口的木箱里有一枚旧铜钱。', map: {},
  }));
  const hooks = entries.slice(0, size).map((item, index) => ({
    id: 'h' + index, title: '旧木箱' + index, note: '查清木箱来历',
    origin: { chapterId: item.id, start: 0, quote: item.body },
  }));
  return { chapters: entries, hooks };
}

test('old, relevant and starred setups survive a flood of recent hooks, with bounded deterministic rotation', () => {
  const book = novel();
  book.hooks[18].note = '解释程望川为何离船';
  book.hooks[21].starred = true;
  book.hooks[29].title = '天梯上的活人';
  book.hooks[35].note = '主线悬念';
  const seen = new Set();
  for (const chapter of book.chapters.slice(80, 112)) {
    chapter.map.characters = [{ name: '程望川' }];
    chapter.autoOutline = { goal: '查明天梯上的活人是怎么回事' };
    const hooks = hooksForWriting(book, chapter);
    assert.equal(hooks.length, 24);
    assert.deepEqual(hooks, hooksForWriting(book, chapter));
    for (const id of ['h0', 'h18', 'h21', 'h29', 'h35', 'h79']) assert(hooks.some(hook => hook.id === id));
    for (const hook of hooks) seen.add(hook.id);
  }
  assert.equal(seen.size, 80);
});

test('selection keeps rotating while new hooks keep arriving', () => {
  const book = novel(120, 120);
  const seen = new Set();
  for (const chapter of book.chapters.slice(60)) {
    for (const hook of hooksForWriting(book, chapter)) seen.add(hook.id);
  }
  for (let i = 0; i < 60; i++) assert(seen.has('h' + i));
});

test('partial worker fetch covers both anchors and does not expose future payoffs', () => {
  const book = novel();
  const current = book.chapters[98];
  current.title = '断桥与旧令';
  const [resolved, pending] = book.hooks;
  resolved.title = '断桥';
  pending.title = '旧令';
  book.chapters[34].body = '这座桥原来是他父亲拆掉的。';
  book.chapters[108].body = '以后才会出现的秘密。';
  resolved.payoff = { chapterId: 'c34', start: 0, quote: book.chapters[34].body };
  pending.payoff = { chapterId: 'c108', start: 0, quote: book.chapters[108].body };
  const partial = structuredClone(book);
  for (const item of partial.chapters) if (!['c97', 'c98'].includes(item.id)) item.body = '';
  const sources = new Set(hookSources(partial, partial.chapters[98]));
  assert(sources.size <= 48);
  assert(sources.has('c0') && sources.has('c34') && sources.has('c1') && !sources.has('c108'));
  for (const [index, item] of partial.chapters.entries()) if (sources.has(item.id)) item.body = book.chapters[index].body;
  const selected = hooksForWriting(partial, partial.chapters[98]);
  assert.deepEqual(selected, hooksForWriting(book, current));
  assert.equal(selected.find(hook => hook.id === 'h0').state, 'resolved');
  assert.equal(selected.find(hook => hook.id === 'h1').state, 'later');
  const guidance = hookGuidance(partial, partial.chapters[98], { closing: true });
  assert.match(guidance, /共 78 条/);
  assert.match(guidance, /桥原来是他父亲拆掉的/);
  assert.doesNotMatch(guidance + JSON.stringify(selected), /以后才会出现的秘密/);
});

test('edited evidence never reopens a payoff, deliberate removal allows verified payoff once', () => {
  const book = novel(2, 6);
  const chapter = book.chapters[4];
  const [settled, stale] = book.hooks;
  stale.origin.start = null;
  settled.payoff = { chapterId: 'c2', start: 0, quote: '已经被改写的回收原句' };
  assert.deepEqual(hooksForWriting(book, chapter), []);
  assert.equal(hookGuidance(book, chapter), '');
  delete settled.payoff;
  assert.equal(hooksForWriting(book, chapter)[0].state, 'open');
  const text = '这只木箱本来就是渔夫拿来还债的。';
  const changes = { payoffs: [{ id: settled.id, quote: text }] };
  assert.equal(applyReviewedHooks(book, chapter, 0, chapter.body.length, changes), 0);
  chapter.body = text;
  assert.equal(applyReviewedHooks(book, chapter, 0, text.length, changes), 1);
  assert.equal(applyReviewedHooks(book, chapter, 0, text.length, changes), 0);
  assert.equal(hooksForWriting(book, chapter)[0].state, 'resolved');
});

test('volume and endgame guidance prioritizes unresolved promises without mandating closure', () => {
  const book = novel();
  const chapter = book.chapters[95];
  book.volumes = [{ id: 'v', title: '归港', targetWords: 100 }];
  chapter.volumeId = 'v';
  chapter._characterCount = 92;
  const near = hookGuidance(book, chapter);
  assert.match(near, /转卷前/);
  const end = hookGuidance(book, chapter, { closing: true });
  assert.match(end, /终局前/);
  assert.match(end, /有意留白/);
  assert.match(end, /第1章/);
  assert(end.length <= 400);
  assert.equal(hookGuidance({ ...book, hooks: [] }, chapter), '');
});
