import test from 'node:test';
import assert from 'node:assert/strict';
import { openCloud } from '../public/cloud.js';

// Keep the same tab across reloads, including snapshots from older clients.
let cache;
Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: { getItem: () => 'tab', setItem() {} } });
globalThis.indexedDB = {
  open() {
    const request = { result: {
      transaction() {
        const tx = { objectStore: () => ({
          get() { return { result: structuredClone(cache) }; },
          put(value) { cache = structuredClone(value); return {}; },
          delete() { cache = null; return {}; },
        }) };
        queueMicrotask(() => tx.oncomplete());
        return tx;
      },
    } };
    queueMicrotask(() => request.onsuccess());
    return request;
  },
};

const chapter = n => ({ id: 'c' + n, _revision: 1, _position: n - 1, title: '第' + n + '章', body: '正文' + n });
function library(size) {
  return {
    active: 'book', chapterByBook: { book: 'c1' },
    books: [{ id: 'book', _revision: 1, _position: 0, title: '山门',
      chapters: Array.from({ length: size }, (_, i) => chapter(i + 1)) }],
  };
}

async function open(t, remote, cached = null) {
  cache = cached;
  const api = { remote, reads: [], writes: [] };
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    const [route] = path.split('?');
    const [book] = api.remote.books;
    if (route === '/api/v1/session') return Response.json({ online: true, authenticated: true, user: { workspace: 'A' } });
    if (route === '/api/v1/library') return Response.json(api.remote);
    if (route === '/api/v1/library/sync') {
      const payload = JSON.parse(init.body);
      api.writes.push(payload);
      if (api.conflict) return Response.json({ message: '冲突' }, { status: 409 });
      return Response.json({ books: [], chapters: payload.chapters.map(c => ({
        bookId: c.bookId, id: c.id, revision: c.expectedRevision + 1,
      })) });
    }
    api.reads.push(route);
    if (route === '/api/v1/books/book') {
      return Response.json({ ...book, chapters: book.chapters.map(c => ({ ...c, body: '' })) });
    }
    const item = book.chapters.find(c => c.id === route.split('/').at(-1));
    assert.ok(item, route);
    if (route.includes('/writing-update/')) {
      const { chapters, ...metadata } = book;
      return Response.json({ book: metadata, chapter: item });
    }
    assert.equal(route, '/api/v1/books/book/chapters/' + item.id);
    api.onRead?.(item);
    return Response.json(item);
  });
  const cloud = await openCloud();
  const local = structuredClone(cloud.initial);
  return { api, cloud, local, book: local.books[0] };
}

test('jump from chapter 22 to 32 catches up every missing chapter and never uploads the observed order', async t => {
  const { api, cloud, local, book } = await open(t, library(22));
  const previous = book.chapters[21];
  api.remote = library(32);
  const newest = api.remote.books[0];
  Object.assign(newest, { _revision: 9, title: '守山门' });
  Object.assign(newest.chapters[21], { _revision: 4, body: '第二十二章已写完' });
  assert.equal(await cloud.refresh(local, 'book', 'c32'), book);
  assert.deepEqual(book.chapters, newest.chapters);
  assert.equal(book.title, '守山门');
  assert.equal(book.chapters[21], previous);
  assert.equal(book.active, 'c1');
  assert.equal(api.reads.filter(route => route.includes('/chapters/')).length, 10);
  assert.equal(cloud.hasLocalEdits(local, 'book'), false);
  await cloud.flush(local);
  assert.deepEqual(api.writes, []);
  book.active = 'c32';
  await cloud.flush(local);
  assert.deepEqual(api.writes[0].chapters, []);
  assert.deepEqual(api.writes[0].books, []);
  assert.equal(api.writes[0].preferences.chapterByBook.book, 'c32');
});

test('book catch-up retains edits made during the read and keeps true conflicts on the old revision', async t => {
  const { api, cloud, local, book } = await open(t, library(2));
  api.remote = library(4);
  Object.assign(api.remote.books[0], { title: '新版书名', _revision: 2 });
  Object.assign(api.remote.books[0].chapters[1], { body: '云端修改', _revision: 2 });
  api.onRead = item => {
    if (item.id !== 'c2') return;
    book.title = '我的书名';
    book.chapters[1].body = '我的修改';
    book.chapters.push({ id: 'draft', title: '待保存', body: '草稿' });
  };
  assert.equal(await cloud.refreshBook(local, 'book'), book);
  assert.equal(book.title, '我的书名');
  assert.equal(book.chapters[1].body, '我的修改');
  assert.deepEqual(book.chapters.map(c => c.id), ['c1', 'c2', 'c3', 'c4', 'draft']);
  assert.equal(cloud.hasLocalEdits(local, 'book'), true);
  assert.equal(cloud.hasLocalEdits(local, 'book', 'c2'), true);
  assert.equal(cloud.hasLocalEdits(local, 'book', 'c3'), false);
  api.conflict = true;
  await assert.rejects(cloud.flush(local), { status: 409 });
  assert.equal(api.writes[0].books[0].expectedRevision, 1);
  assert.deepEqual(api.writes[0].chapters.map(c => [c.id, c.expectedRevision, c.position]), [['c2', 1, 1], ['draft', 0, 4]]);
  assert.equal(cache.local.books[0].chapters[1].body, '我的修改');
});

test('a failed read never leaves half a directory or replaces known text with a blank manifest body', async t => {
  const { api, cloud, local, book } = await open(t, library(1));
  const original = structuredClone(local);
  api.remote = library(6);
  api.onRead = item => { if (item.id === 'c4') throw new Error('断线'); };
  await assert.rejects(cloud.refresh(local, 'book', 'c6'), /断线/);
  assert.deepEqual(local, original);
  api.onRead = null;
  await cloud.refreshBook(local, 'book');
  assert.deepEqual(book.chapters, api.remote.books[0].chapters);
  await cloud.flush(local);
  assert.deepEqual(api.writes, []);
});

test('startup drops a legacy pending renumber, catches up, and saves a real edit only at its canonical position', async t => {
  const base = library(22);
  base.books[0].chapters.push(chapter(32));
  const cached = structuredClone(base);
  cached.books[0].chapters[22].body = '修订文字';
  const pending = { snapshot: structuredClone(base), operation: {
    operationId: 'legacy', chapters: [{ bookId: 'book', id: 'c32', position: 22 }],
  } };
  const { api, cloud, local, book } = await open(t, library(32), { base, local: cached, pending });
  assert.equal(book.chapters.length, 32);
  assert.equal(book.chapters[31].body, '修订文字');
  await cloud.flush(local);
  assert.equal(api.writes.length, 1);
  assert.notEqual(api.writes[0].operationId, 'legacy');
  assert.deepEqual(api.writes[0].chapters.map(c => [c.id, c.position, c.body]), [['c32', 31, '修订文字']]);
});

test('a pending edit that used the correct position is retried with its original operation id', async t => {
  const base = library(2);
  const cached = structuredClone(base);
  cached.books[0].chapters[1].body = '断线前的稿子';
  const operation = { operationId: 'retry', chapters: [{ bookId: 'book', id: 'c2', position: 1, expectedRevision: 1,
    body: '断线前的稿子', data: { title: '第2章' } }], books: [] };
  const pending = { snapshot: structuredClone(cached), operation };
  const { api, cloud, local } = await open(t, library(2), { base, local: cached, pending });
  await cloud.flush(local);
  assert.deepEqual(api.writes, [operation]);
  assert.equal(cache, null);
});

test('existing sparse positions never generate ordering changes, even when editing text', async t => {
  const remote = library(1);
  remote.books[0].chapters.push(chapter(5));
  const { api, cloud, local, book } = await open(t, remote);
  await cloud.flush(local);
  assert.equal(api.writes.length, 0);
  book.chapters[1].body = '校对';
  await cloud.flush(local);
  assert.equal(api.writes[0].chapters[0].position, 4);
  assert.equal(book.chapters[1]._position, 4);
});

test('ordinary sequential updates use the chapter endpoint alone, without losing newer edits', async t => {
  const { api, cloud, local, book } = await open(t, library(1));
  api.remote = library(2);
  await cloud.refresh(local, 'book', 'c2');
  Object.assign(api.remote.books[0].chapters[1], { _revision: 2, body: '新的进度' });
  await cloud.refresh(local, 'book', 'c2');
  assert.equal(book.chapters[1].body, '新的进度');
  assert.equal(cloud.hasLocalEdits(local, 'book'), false);
  book.chapters[1].body = '未保存的修改';
  await cloud.refresh(local, 'book', 'c2');
  assert.equal(book.chapters[1].body, '未保存的修改');
  assert.equal(cloud.hasLocalEdits(local, 'book', 'c2'), true);
  assert.equal(api.reads.length, 3);
  assert.ok(api.reads.every(path => path.includes('/writing-update/')));
});
