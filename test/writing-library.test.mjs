import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { migrate, openDatabase } from '../apps/database.mjs';
import { saveBook, saveChapter } from '../apps/library.mjs';
import { indexExistingChapters, writingIndex, writingTerms } from '../apps/writing-index.mjs';
import { readWritingBook } from '../apps/writing-library.mjs';
import { hooksForWriting } from '../public/book-hooks.js';
import { selectStoryArchive } from '../public/story-continuity.js';

test('writing index keeps Unicode counts, punctuation-only drafts and bounded name pairs', () => {
  const index = writingIndex({ title: '渡口', map: { scenes: [{ place: '太白桥' }] } }, '𠮷川说：“过桥。” ２！');
  assert.equal(index.characters, 7);
  assert.equal(index.written, true);
  assert(index.terms.includes('白桥'));
  assert(index.terms.includes('𠮷川'));
  assert(!index.terms.includes('桥𠮷'));
  assert.equal(writingIndex({}, '……').written, true);
  assert.equal(writingIndex({}, '　\n').written, false);
  assert.deepEqual(writingTerms("沈水生 | 沈水生 & !'AB:*", 3), ['沈水', '水生', 'ab']);
});

test('worker loads a bounded, ordered archive with old manuscripts, verified hooks and protected future chapters', {
  skip: !process.env.TEST_DATABASE_URL,
}, async t => {
  const pool = openDatabase(process.env.TEST_DATABASE_URL);
  t.after(() => pool.end());
  await migrate(pool, { vector: false });
  const client = await pool.connect();
  const workspace = randomUUID();
  const bookId = 'long';
  const setScope = id => client.query("SELECT set_config('leafdraft.workspace', $1, true)", [id]);
  const load = () => readWritingBook(client, workspace, bookId, 'c50', '去找傅南星');
  try {
    await client.query('BEGIN');
    await setScope(workspace);
    await client.query('INSERT INTO users(id,identity) VALUES ($1,$2)', [workspace, workspace]);
    await client.query('INSERT INTO workspaces(id,user_id) VALUES ($1,$1)', [workspace]);
    const origin = { chapterId: 'c0', quote: '阿默把小印藏好', start: 0 };
    const payoff = { chapterId: 'c1', quote: '小印终于重见天日', start: 0 };
    await saveBook(client, workspace, {
      id: bookId, position: 0, expectedRevision: 0, data: { title: '书', hooks: [{ id: '印', origin, payoff }] },
    });
    const bodies = {
      0: origin.quote, 1: payoff.quote, 2: '重回太白桥，已是寒冬。', 3: '沈水生在码头卖鱼。',
      4: '傅南星把篓子扔下了。', 50: '渡口灯火通明。', 51: '  \n', 52: '……', 53: '沈水生晚年重访太白桥。',
    };
    const currentMap = { characters: [{ name: '沈水生' }], locations: [{ name: '太白桥' }] };
    const save = (position, body, expectedRevision = 0) => saveChapter(client, workspace, {
      id: 'c' + position, bookId, position, expectedRevision, body,
      data: { title: String(position), map: position === 50 ? currentMap : { notes: '保留章节设定' } },
    });
    for (let i = 53; i >= 0; i--) {
      if (i === 4) {
        // An existing chapter as stored before migration 006.
        await client.query(`INSERT INTO chapters(workspace_id,book_id,id,position,body,data)
          VALUES($1,$2,'c4',4,$3,'{"title":"离别"}')`, [workspace, bookId, bodies[4]]);
      } else await save(i, bodies[i] ?? '旧章空无一物。');
    }
    await indexExistingChapters(client);
    await setScope(workspace);
    const book = await load();
    const all = book.chapters;
    assert.equal(all.length, 54);
    assert.equal(all[50].id, 'c50');
    assert.deepEqual(all[50].map, currentMap);
    assert.deepEqual(all.filter(item => item.map).map(item => item._position), [46, 47, 48, 49, 50, 51]);
    assert.equal(all[51].map.notes, '保留章节设定');
    assert.equal(all[51]._hasText, false);
    assert.equal(all[52]._hasText, true);
    assert.equal(all[52]._characterCount, 0);
    assert.equal(all[53].body, '');
    assert.equal(all[53]._hasText, true);
    assert.equal(all[10].body, '');
    assert.equal(all[10]._characterCount, 6);
    assert.equal(all[10]._revision, 1);
    assert.equal(all[4].title, '离别');
    assert.equal(all[4]._revision, 1);
    for (let i = 0; i < 5; i++) assert.equal(all[i].body, bodies[i]);
    assert.equal(hooksForWriting(book, all[50])[0].state, 'resolved');
    const entries = selectStoryArchive(all, 50, [], ['沈水生', '太白桥'], '去找傅南星');
    assert(entries.some(item => item.number === 4 && item.quote.includes('沈水生')));
    assert(entries.every(item => item.number <= 50));
    await save(3, '改写为另外的故事。', 1);
    const revised = await load();
    assert.equal(revised.chapters[3].body, '');
    assert.equal(revised.chapters[3]._revision, 2);
    const common = await readWritingBook(client, workspace, bookId, 'c50', '旧章空无一物');
    assert.equal(common.chapters.filter(item => item.body.includes('旧章')).length, 4 + 8);
    const foreign = randomUUID();
    assert.equal(await readWritingBook(client, foreign, bookId, 'c50'), undefined);
    await setScope(foreign);
    if ((await client.query("SELECT row_security_active('books') AS active")).rows[0].active) {
      assert.equal(await load(), undefined);
    }
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});
