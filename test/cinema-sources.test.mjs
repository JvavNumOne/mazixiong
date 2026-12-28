import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createApi } from '../apps/api.mjs';
import { migrate, openDatabase, transaction } from '../apps/database.mjs';

test('cinema lists upload metadata across books and reads only the selected workspace, book and source',
  { skip: !process.env.TEST_DATABASE_URL, timeout: 30000 }, async (t) => {
    const pool = openDatabase(process.env.TEST_DATABASE_URL);
    t.after(() => pool.end());
    await migrate(pool, { vector: false });
    const origin = 'http://localhost:5173';
    const { app } = createApi({ pool, env: { APP_ORIGIN: origin }, queue: {}, storage: null });
    t.after(() => app.close());
    const path = '/api/drama/cinema-sources';
    async function account(title) {
      const auth = await app.inject({
        method: 'POST', url: '/api/v1/auth/register', headers: { origin },
        payload: { username: 's_' + randomUUID().slice(0, 8), password: randomUUID() },
      });
      assert.equal(auth.statusCode, 201);
      const headers = { origin, authorization: 'Bearer ' + auth.json().accessToken };
      const { user: { workspace } } = (await app.inject({ url: '/api/v1/session', headers })).json();
      const books = [{ id: 'sources', title, chapters: [] }, { id: 'second', title: '旧城', chapters: [] }];
      const imported = await app.inject({
        method: 'POST', url: '/api/v1/imports', headers,
        payload: { format: 'leafdraft-workspace-v1', library: { books }, sources: [] },
      });
      assert.equal(imported.statusCode, 200);
      async function get(url = path, status = 200, ws = workspace) {
        const r = await app.inject({ url: url + '?workspace=' + ws, headers });
        assert.equal(r.statusCode, status, url);
        assert.equal(r.headers['cache-control'], 'no-store');
        return r.json();
      }
      async function seed(entries) {
        await transaction(pool, workspace, async (client) => {
          for (const [book, id, filename, state, enabled, text] of entries)
            await client.query(`INSERT INTO knowledge_sources
              (workspace_id, book_id, id, title, state, enabled, text_body, object_key, error)
              VALUES ($1,$2,$3,$4,$5,$6,$7,'private/location','private detail')`,
              [workspace, book, id, filename, state, enabled, text]);
        });
      }
      return { workspace, get, seed };
    }

    const owner = await account('归雁渡');
    const other = await account('另一个书房');
    assert.equal((await app.inject({ url: path + '?workspace=' + owner.workspace })).statusCode, 401);
    assert.deepEqual(await owner.get(), { sources: [] });
    const text = '  第一章\n' + '雪落归雁渡。'.repeat(1500) + '\n尾声\n🚣渡人。\n';
    await owner.seed([
      ['sources', 'shared', '全书.md', 'queued', false, text],
      ['sources', 'missing', '未上传.txt', 'uploading', true, null],
      ['sources', 'removed', '已删除.txt', 'deleted', false, '不得取出的文字'],
      ['second', 'shared', '另一稿.txt', 'ready', true, '独立作品'],
      ['second', 'draft', '草稿.txt', 'failed', true, '未建立索引的正文'],
      ['second', 'blank', '空白稿.txt', 'failed', false, '  \n'],
    ]);
    await other.seed([
      ['sources', 'shared', '另一个书房的稿件.txt', 'ready', true, '另一份私人稿件'],
      ['second', 'private', '其他人的书.txt', 'ready', true, '另一部书'],
    ]);

    const { sources } = await owner.get();
    assert.equal(sources.length, 5);
    assert.deepEqual(sources.map((s) => s.bookId), ['sources', 'sources', 'second', 'second', 'second']);
    assert(sources.every((s) => s.bookTitle === (s.bookId === 'sources' ? '归雁渡' : '旧城')));
    assert(sources.every((s) => Object.keys(s).sort().join(',') === 'bookId,bookTitle,characters,enabled,id,state,title'));
    assert(!sources.some((s) => s.id === 'removed' || s.id === 'private'));
    assert.deepEqual(sources.find((s) => s.bookId === 'sources' && s.id === 'shared'), {
      bookId: 'sources', id: 'shared', title: '全书.md', bookTitle: '归雁渡',
      characters: [...text].length, state: 'queued', enabled: false,
    });
    assert.equal(sources.find((s) => s.id === 'missing').characters, 0);
    const original = await owner.get('/api/v1/books/sources/sources/shared');
    assert.equal(original.text.length, 7200);
    assert.deepEqual(await owner.get(path + '/sources/shared'), {
      title: '全书.md', text, characters: [...text].length,
    });
    assert.equal((await owner.get(path + '/second/shared')).text, '独立作品');
    assert.equal((await owner.get(path + '/second/draft')).text, '未建立索引的正文');
    assert.equal((await other.get(path + '/sources/shared')).text, '另一份私人稿件');
    assert.equal((await owner.get('/api/drama/cinema/sources')).book.title, '归雁渡');
    await owner.get(path + '/sources/missing', 409);
    await owner.get(path + '/second/blank', 409);
    await owner.get(path + '/sources/removed', 404);
    await owner.get(path + '/second/private', 404);
    await owner.get(path + '/sources/draft', 404);
    await owner.get(path + '/absent/shared', 404);
    await owner.get(path + '/sources/invalid%20id', 400);
    await owner.get(path + '/invalid%20book/shared', 400);
    await owner.get(path, 409, other.workspace);
    await owner.get(path + '/sources/shared', 409, other.workspace);
    assert.deepEqual(await owner.get(), { sources });
    assert.deepEqual(await owner.get('/api/v1/books/sources/sources/shared'), original);
  });
