import assert from 'node:assert/strict';
import test from 'node:test';
import { libraryKey } from '../public/library-data.js';
import { demo } from '../public/drama/demo.js';
import { fromBook, readShelf, splitText } from '../public/drama/source.js';
import { mergeClips, sourceRange, splitClip, subtitles, suggested } from '../public/drama/timeline.js';

const book = {
  id: 'b',
  title: '风中的钟声',
  world: '清晨的江南小镇',
  bible: { characters: [{ name: '小文', role: '学生' }], scenes: [{ name: '学校', detail: '操场上有一株红枫' }] },
  chapters: [
    { id: 'one', title: '第一天', body: '小文在学校读书。“要下雨了。”' },
    { id: 'two', title: '草稿', body: '   ' },
    { id: 'three', title: '三年前', body: '她回到三年前的学校。\n小文沿着石板路走过去。', prompt: '私人写作对话' },
  ],
};
const sample = () => structuredClone(book);

test('local shelf is read-only and real books never acquire demo chapters', async () => {
  const original = { active: 'b', books: [sample()] };
  const local = { getItem: (key) => (key === libraryKey ? JSON.stringify(original) : null) };
  const shelf = await readShelf(async () => new Response('', { status: 404 }), local);
  const source = fromBook(shelf.books[0]);
  assert.equal(shelf.workspace, 'local');
  assert.deepEqual(source.available, [0, 2]);
  assert.equal(source.episodes.length, 3);
  assert.equal(source.episodes[0].lines[0].word, '要下雨了。');
  assert.equal(source.episodes[0].refs[0][0], 0);
  assert.equal(source.episodes[2].refs[0][0], 1);
  assert.ok(source.looks.includes('学校'));
  assert.deepEqual(shelf.books, original.books);
  assert.equal(fromBook({ ...book, chapters: [] }).available.length, 0);
});

test('cloud shelf only reads authenticated library, without touching local drafts', async () => {
  const calls = [];
  const session = { authenticated: true, user: { workspace: 'test-id' } };
  const get = async (path, options) => {
    calls.push([path, options.method || 'GET']);
    return Response.json(path.endsWith('session') ? session : { books: [sample()] });
  };
  const local = { getItem: () => assert.fail('should not use local manuscript') };
  const shelf = await readShelf(get, local);
  assert.equal(shelf.workspace, 'test-id');
  assert.deepEqual(calls, [
    ['/api/v1/session', 'GET'],
    ['/api/v1/library', 'GET'],
  ]);
  session.authenticated = false;
  await assert.rejects(readShelf(get, local), /登录/);
  await assert.rejects(
    readShelf(async () => new Response('', { status: 503 }), local),
    /连接/,
  );
  assert.equal(calls.length, 3);
});

test('import snapshots keep the selected manuscript only and tolerate later reordering and deletion', () => {
  const source = fromBook(sample());
  const snapshot = source.snapshot([2]);
  assert.equal(snapshot.selected.length, 1);
  assert.doesNotMatch(JSON.stringify(snapshot), /私人写作对话|要下雨了/);
  const updated = sample();
  updated.chapters.reverse();
  updated.chapters[0].body = '修订过的正文';
  updated.chapters[1].body = '新增正文';
  updated.chapters.push({ id: 'four', title: '尾声', body: '雨停了。' });
  let next = fromBook(updated, snapshot);
  assert.equal(next.changed, 1);
  assert.equal(next.chapterText[2], book.chapters[2].body);
  assert.equal(next.episodes[3].title, '尾声');
  assert.deepEqual(next.available, [0, 1, 2, 3]);
  updated.chapters.shift();
  next = fromBook(updated, snapshot);
  assert.equal(next.chapterText[2], book.chapters[2].body);
});

test('recommended and custom plans preserve exact duration and obey model limits', () => {
  for (const ep of [...demo.episodes, fromBook(sample()).episodes[2]]) {
    for (const cap of [15, 30])
      for (const target of [30, 47, 60, ep.total, 119, 120]) {
        const plan = suggested(ep, target, cap);
        assert.equal(
          plan.reduce((sum, q) => sum + q[1], 0),
          target,
        );
        assert.ok(plan.every((q) => q[1] > 0 && q[1] <= cap));
      }
  }
});

test('splitting and merging preserves source offsets, punctuation and emoji', () => {
  const text = '“回来吧。”她说。\n\n山谷深处，响起一阵铃声。🌕'.repeat(27);
  assert.equal(splitText(text).join(''), text);
  const [ep] = fromBook({ ...book, chapters: [{ id: 'a', title: '开场', body: text }] }).episodes;
  const plan = suggested(ep, 120, 15);
  const original = () => plan.map((_, i) => sourceRange(text, plan, i)).join('');
  assert.equal(original(), text);
  plan.splice(0, 1, ...splitClip(plan[0], text));
  assert.equal(original(), text);
  plan.splice(1, 2, mergeClips(plan[1], plan[2]));
  assert.equal(original(), text);
  assert.ok(plan.every((_, i) => sourceRange(text, plan, i).isWellFormed()));
});

test('SRT exports use edited subtitles and round at minute boundaries', () => {
  assert.equal(
    subtitles([{ subAt: 59.9999, subEnd: 63.25, subtitle: '字幕测试' }]),
    '1\r\n00:01:00,000 --> 00:01:03,250\r\n字幕测试',
  );
});
