import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { migrate, openDatabase, transaction } from '../apps/database.mjs';
import { readLibrary, syncLibrary } from '../apps/library.mjs';
import { writingService } from '../apps/writing.mjs';

const bookId = 'book';
const chapter = (id, position, expectedRevision = 0) => ({
  id, bookId, position, expectedRevision, data: { title: id }, body: id + '正文',
});

async function fixture(t) {
  const pool = openDatabase(process.env.TEST_DATABASE_URL);
  const workspace = randomUUID();
  t.after(() => pool.end());
  await migrate(pool, { vector: false });
  const inside = fn => transaction(pool, workspace, fn);
  await inside(async client => {
    await client.query('INSERT INTO users(id,identity) VALUES ($1,$2)', [workspace, workspace]);
    await client.query('INSERT INTO workspaces(id,user_id) VALUES ($1,$1)', [workspace]);
  });
  const sync = (chapters, books = []) => syncLibrary(pool, workspace, { operationId: randomUUID(), books, chapters });
  const read = () => inside(async client => (await readLibrary(client, workspace)).books[0]);
  await sync(Array.from({ length: 32 }, (_, index) => chapter('c' + (index + 1), index)),
    [{ id: bookId, position: 0, expectedRevision: 0, data: { title: '山门' } }]);
  return { pool, workspace, sync, read, inside };
}

const options = { skip: !process.env.TEST_DATABASE_URL, timeout: 30000 };
test('partial chapter lists cannot renumber the latest chapter or discard edits in the same sync', options, async t => {
  const { sync, read } = await fixture(t);
  const original = await read();
  const stale = chapter('c32', 22, 1);
  const edited = { ...chapter('c1', 0, 1), body: '另一段本机修改' };
  await assert.rejects(sync([edited, stale]), {
    statusCode: 409, details: { entity: 'chapter', bookId, id: 'c32', occupiedBy: 'c23', position: 22 },
  });
  await assert.rejects(sync([chapter('new', 22)]), { statusCode: 409 });
  await assert.rejects(sync([chapter('new', 32), chapter('another', 32)]), { statusCode: 400 });
  assert.deepEqual(await read(), original);
  await sync([edited, chapter('c32', 22, 1), chapter('c23', 31, 1)]);
  const after = await read();
  assert.equal(after.chapters[0].body, edited.body);
  assert.equal(after.chapters[22].id, 'c32');
  assert.equal(after.chapters[31].id, 'c23');
  await assert.rejects(sync([chapter('c32', 22, 1)]), { statusCode: 409 });
});

test('a chapter added while the worker plans keeps its position and body', options, async t => {
  const { pool, workspace, sync, read, inside } = await fixture(t);
  const jobs = [];
  const models = {
    select: async () => ({ status: { mode: 'demo' } }),
    prepare: async () => async () => {
      await sync([chapter('manual', 32)]);
      return { plan: { action: 'next', title: '候选' } };
    },
  };
  const worker = writingService(pool, { send: async (_, job) => jobs.push(job) }, null, { models });
  const { id } = await worker.start(workspace, {
    kind: 'auto', operationId: randomUUID(), bookId, chapterId: 'c32', expectedRevision: 1, expectedBookRevision: 1,
  });
  await worker.process(jobs.shift());
  const run = await inside(async client => (await client.query('SELECT state,error FROM writing_runs WHERE id=$1', [id])).rows[0]);
  assert.equal(run.state, 'conflict', run.error);
  assert.match(run.error, /已新增章节/);
  const { chapters } = await read();
  assert.equal(chapters.length, 33);
  assert.equal(chapters.at(-1).body, 'manual正文');
  assert.equal(chapters.at(-1)._position, 32);
  assert.equal(jobs.length, 0);
});
