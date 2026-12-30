import { randomUUID } from 'node:crypto';
import { rebaseChapterHooks } from '../public/book-hooks.js';
import { digest, HttpError, idempotent, json, object, requireId, transaction } from './database.mjs';
import { writingIndex, writingMemory } from './writing-index.mjs';

const sourceTypes = new Set(['edit', 'ai', 'restore', 'import']);
const MAX_BODY = 1024 * 1024;
function comparable(value) {
  if (Array.isArray(value)) return value.map(comparable);
  if (!object(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, comparable(value[key])]));
}
const same = (a, b) => json(comparable(a)) === json(comparable(b));

function metadata(value, max) {
  if (!object(value) || Buffer.byteLength(json(value)) > max) throw new HttpError(400, '书稿设定无效或过长。');
  return value;
}

function title(data) {
  if (typeof data.title !== 'string' || data.title.length > 160) throw new HttpError(400, '标题无效。');
}
function bodyText(body) {
  if (typeof body !== 'string' || Buffer.byteLength(body) > MAX_BODY || body.includes('\0')) {
    throw new HttpError(400, '正文格式无效或超出单章长度。');
  }
}

export const chapterValue = row => ({ ...row.data, id: row.id, body: row.body, _revision: row.revision, _position: row.position });
export const bookValue = (row, chapters) => ({ ...row.data, id: row.id, _revision: row.revision, _position: row.position, chapters });

export async function readLibrary(client, workspace, { includeBody = true, bookId } = {}) {
  if (bookId) requireId(bookId);
  const values = bookId ? [workspace, bookId] : [workspace];
  const byBook = await client.query(`SELECT * FROM books WHERE workspace_id=$1 ${bookId ? 'AND id=$2' : ''} ORDER BY position,id`, values);
  const { rows } = await client.query(`SELECT book_id,id,data,revision,position,${includeBody ? 'body' : "'' AS body"} FROM chapters
    WHERE workspace_id=$1 ${bookId ? 'AND book_id=$2' : ''} ORDER BY position,id`, values);
  const index = new Map();
  for (const row of rows) {
    if (!index.has(row.book_id)) index.set(row.book_id, []);
    index.get(row.book_id).push(chapterValue(row));
  }
  const { preferences } = (await client.query('SELECT preferences FROM workspaces WHERE id=$1', [workspace])).rows[0] || {};
  return { ...preferences, books: byBook.rows.map(row => bookValue(row, index.get(row.id) || [])) };
}

function expected(change) {
  requireId(change?.id);
  if (!Number.isInteger(change.expectedRevision) || change.expectedRevision < 0 ||
      !Number.isInteger(change.position) || change.position < 0 || change.position > 100000) {
    throw new HttpError(400, '书稿版本或顺序无效。');
  }
}

function conflict(entity, id, row, bookId) {
  return new HttpError(409, '另一处已保存较新的版本，本机编辑仍可保留。', {
    entity, id, bookId, current: row && { revision: row.revision, position: row.position, body: row.body, data: row.data },
  });
}

export async function saveBook(client, workspace, change) {
  expected(change);
  // Book-wide cards and compact per-chapter history can span thousands of chapters.
  const data = metadata(change.data, 12 * 1024 * 1024);
  title(data);
  const values = [workspace, change.id];
  const row = (await client.query('SELECT * FROM books WHERE workspace_id=$1 AND id=$2 FOR UPDATE', values)).rows[0];
  if ((row?.revision || 0) !== change.expectedRevision) throw conflict('book', change.id, row);
  const statement = row
    ? 'UPDATE books SET position=$3,data=$4,revision=revision+1 WHERE workspace_id=$1 AND id=$2 RETURNING revision'
    : 'INSERT INTO books(workspace_id,id,position,data) VALUES($1,$2,$3,$4) RETURNING revision';
  const result = await client.query(statement, [...values, change.position, json(data)]);
  return { id: change.id, revision: result.rows[0].revision };
}

export async function saveChapter(client, workspace, change, source = 'edit') {
  expected(change);
  requireId(change.bookId);
  const data = metadata(change.data, 1024 * 1024);
  title(data);
  bodyText(change.body);
  const values = [workspace, change.bookId, change.id];
  const row = (await client.query(`SELECT id,position,revision,body,data FROM chapters
    WHERE workspace_id=$1 AND book_id=$2 AND id=$3 FOR UPDATE`, values)).rows[0];
  if ((row?.revision || 0) !== change.expectedRevision) throw conflict('chapter', change.id, row, change.bookId);
  if (row && row.body === change.body && row.position === change.position && same(row.data, data)) {
    return { bookId: change.bookId, id: change.id, revision: row.revision };
  }
  const index = writingIndex(data, change.body);
  const statement = row
    ? `UPDATE chapters SET position=$4,body=$5,data=$6,revision=revision+1,updated_at=now(),
         writing_title=$7,writing_count=$8,writing_has_text=$9,writing_terms=array_to_tsvector($10::text[]),writing_memory=$11
       WHERE workspace_id=$1 AND book_id=$2 AND id=$3 RETURNING revision`
    : `INSERT INTO chapters(workspace_id,book_id,id,position,body,data,writing_title,writing_count,writing_has_text,writing_terms,writing_memory)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,array_to_tsvector($10::text[]),$11) RETURNING revision`;
  const revision = (await client.query(statement, [...values, change.position, change.body, json(data),
    index.title, index.characters, index.written, index.terms, json(writingMemory(data, change.body))])).rows[0].revision;
  if (!row || row.body !== change.body || source === 'restore') {
    await client.query(`INSERT INTO chapter_revisions(workspace_id,book_id,chapter_id,revision,body,data,source)
      VALUES($1,$2,$3,$4,$5,$6,$7)`, [...values, revision, change.body, json(data), sourceTypes.has(source) ? source : 'edit']);
  }
  return { bookId: change.bookId, id: change.id, revision };
}

export async function readChapter(client, workspace, bookId, chapterId, lock = false) {
  requireId(bookId);
  requireId(chapterId);
  const row = (await client.query(`SELECT workspace_id,book_id,id,position,revision,body,data,updated_at FROM chapters
    WHERE workspace_id=$1 AND book_id=$2 AND id=$3 ${lock ? 'FOR UPDATE' : ''}`, [workspace, bookId, chapterId])).rows[0];
  if (!row) throw new HttpError(404, '找不到此章节。');
  return row;
}

// A tab may know the latest chapter's revision but have missed chapters in
// between. Its array index must not displace an existing chapter. Lock books
// before chapters (as in the worker), then validate the batch's final order
// so a complete swap is still possible.
async function checkChapterOrder(client, workspace, books, chapters) {
  const bookIds = new Set(books.map(book => requireId(book?.id)));
  const targets = new Map();
  const changing = new Set();
  for (const chapter of chapters) {
    expected(chapter);
    const bookId = requireId(chapter.bookId);
    bookIds.add(bookId);
    const key = bookId + '/' + chapter.position;
    const id = bookId + '/' + chapter.id;
    if (targets.has(key) || changing.has(id)) throw new HttpError(400, '同一次同步中章节或章序重复。');
    targets.set(key, chapter);
    changing.add(id);
  }
  if (bookIds.size) await client.query(
    'SELECT id FROM books WHERE workspace_id=$1 AND id=ANY($2::text[]) ORDER BY id FOR UPDATE', [workspace, [...bookIds]]);
  if (!chapters.length) return;
  const { rows } = await client.query(`SELECT c.book_id,c.id,c.position FROM chapters c
    JOIN unnest($2::text[],$3::int[]) AS target(book_id,position) USING (book_id,position)
    WHERE c.workspace_id=$1`, [workspace, chapters.map(c => c.bookId), chapters.map(c => c.position)]);
  for (const row of rows) {
    if (changing.has(row.book_id + '/' + row.id)) continue;
    const change = targets.get(row.book_id + '/' + row.position);
    throw new HttpError(409, '章节顺序已更新，请同步最新目录后再保存。本机编辑仍可保留。', {
      entity: 'chapter', bookId: row.book_id, id: change.id, occupiedBy: row.id, position: row.position,
    });
  }
}

export function syncLibrary(pool, workspace, payload) {
  if (!object(payload) || !Array.isArray(payload.books) || !Array.isArray(payload.chapters) ||
      payload.books.length > 150 || payload.chapters.length > 1500) throw new HttpError(400, '同步数据无效。');
  return transaction(pool, workspace, client => idempotent(client, workspace, 'sync', payload.operationId, payload, async () => {
    const books = [];
    const chapters = [];
    await checkChapterOrder(client, workspace, payload.books, payload.chapters);
    for (const book of [...payload.books].sort((a, b) => String(a.id).localeCompare(String(b.id)))) books.push(await saveBook(client, workspace, book));
    for (const chapter of [...payload.chapters].sort((a, b) => `${a.bookId}/${a.id}`.localeCompare(`${b.bookId}/${b.id}`))) {
      chapters.push(await saveChapter(client, workspace, chapter));
    }
    if (object(payload.preferences)) {
      const preferences = {};
      for (const key of ['active', 'sourceBook']) {
        if (payload.preferences[key]) preferences[key] = requireId(payload.preferences[key]);
      }
      if (object(payload.preferences.chapterByBook)) {
        preferences.chapterByBook = Object.fromEntries(Object.entries(payload.preferences.chapterByBook).slice(0, 250)
          .map(([book, chapter]) => [requireId(book), requireId(chapter)]));
      }
      await client.query('UPDATE workspaces SET preferences=$2 WHERE id=$1', [workspace, json(preferences)]);
    }
    return { books, chapters };
  }));
}

export async function restoreChapter(pool, workspace, bookId, chapterId, revision, payload) {
  return transaction(pool, workspace, client => idempotent(client, workspace, 'restore', payload.operationId, payload, async () => {
    const book = (await client.query('SELECT * FROM books WHERE workspace_id=$1 AND id=$2 FOR UPDATE', [workspace, requireId(bookId)])).rows[0];
    const current = await readChapter(client, workspace, bookId, chapterId, true);
    const row = (await client.query(`SELECT body,data FROM chapter_revisions
      WHERE workspace_id=$1 AND book_id=$2 AND chapter_id=$3 AND revision=$4`, [workspace, bookId, chapterId, revision])).rows[0];
    if (!row) throw new HttpError(404, '找不到此历史版本。');
    // Restoring a text revision must not undo later volume organization.
    if (current.data.volumeId) row.data.volumeId = current.data.volumeId;
    else delete row.data.volumeId;
    const result = await saveChapter(client, workspace, {
      id: chapterId, bookId, position: current.position, expectedRevision: payload.expectedRevision, body: row.body, data: row.data,
    }, 'restore');
    const hooks = json(book.data.hooks);
    rebaseChapterHooks(book.data, chapterId, current.body, row.body);
    const updated = hooks !== json(book.data.hooks) ? await saveBook(client, workspace, {
      id: bookId, position: book.position, expectedRevision: book.revision, data: book.data,
    }) : { revision: book.revision };
    return { chapter: { ...row.data, id: chapterId, body: row.body, _revision: result.revision, _position: current.position },
      book: { revision: updated.revision, hooks: book.data.hooks || [] } };
  }));
}

export async function importLibrary(pool, workspace, payload, storeSource) {
  if (!object(payload) || payload.format !== 'leafdraft-workspace-v1' || !Array.isArray(payload.library?.books) ||
      payload.library.books.length > 150 || !Array.isArray(payload.sources) || payload.sources.length > 200) {
    throw new HttpError(400, '请选择码字熊导出的工作区迁移包。');
  }
  const packageHash = digest(json(payload));
  return transaction(pool, workspace, client => idempotent(client, workspace, 'import', packageHash, payload, async () => {
    const existing = await readLibrary(client, workspace);
    const report = [];
    const bookMap = new Map();
    let position = existing.books.length ? Math.max(...existing.books.map(book => book._position)) + 1 : 0;
    for (const raw of payload.library.books) {
      requireId(raw?.id);
      if (bookMap.has(raw.id) || !Array.isArray(raw.chapters) || raw.chapters.length > 10000) throw new HttpError(400, '迁移包的书或章节重复，或章节超量。');
      const sameId = existing.books.find(book => book.id === raw.id);
      const { id, chapters, _position, _revision, incomingDraftDigests, ...data } = raw;
      const chapterRecords = chapters.map(chapter => {
        if (!object(chapter)) throw new HttpError(400, '迁移包中的章节无效。');
        const { id: chapterId, body, _revision: version, _position: order, ...fields } = chapter;
        requireId(chapterId);
        bodyText(body);
        if (incomingDraftDigests?.[chapterId] && incomingDraftDigests[chapterId] !== digest(body)) {
          throw new HttpError(400, '迁移包包含校验失败的正文。');
        }
        return { id: chapterId, body, data: fields };
      });
      const identical = sameId && (() => {
        const { id: bookId, chapters: stored, _revision: revision, _position: bookPosition, ...storedData } = sameId;
        return same(data, storedData) && same(chapterRecords, stored.map(ch => {
          const { id: chapterId, body, _revision: chapterVersion, _position: chapterPosition, ...fields } = ch;
          return { id: chapterId, body, data: fields };
        }));
      })();
      const target = identical || !sameId ? id : randomUUID();
      bookMap.set(id, target);
      if (!identical) {
        if (sameId) data.title = `${data.title.slice(0, 150)}（迁移副本）`;
        await saveBook(client, workspace, { id: target, position: position++, expectedRevision: 0, data });
        for (const [index, chapter] of chapterRecords.entries()) {
          await saveChapter(client, workspace, { ...chapter, bookId: target, position: index, expectedRevision: 0 }, 'import');
        }
      }
      report.push({
        id: target, title: data.title, chapters: chapterRecords.length,
        characters: chapterRecords.reduce((n, ch) => n + ch.body.replace(/[^\p{L}\p{N}]/gu, '').length, 0),
        sha256: digest(json(chapterRecords.map(ch => [ch.id, digest(ch.body)]))),
      });
    }
    let sources = 0;
    for (const source of payload.sources) {
      const target = bookMap.get(source?.bookId || payload.library.sourceBook);
      if (!target) throw new HttpError(400, '迁移包中的资料缺少对应书籍。');
      await storeSource(client, workspace, target, source);
      sources++;
    }
    return { books: report, sources };
  }));
}
