import { digest, HttpError } from './database.mjs';
import { bookValue, chapterValue } from './library.mjs';
import { chapterNames, writingTerms } from './writing-index.mjs';
import { hookSources } from '../public/book-hooks.js';

// Keep positions for the complete timeline, but load only the maps that may be
// needed to write the current chapter or continue into a prepared blank one.
export async function readWritingBook(client, workspace, bookId, chapterId, query = '', automatic = false) {
  const scope = [workspace, bookId];
  const book = (await client.query('SELECT id,revision,position,data FROM books WHERE workspace_id=$1 AND id=$2', scope)).rows[0];
  if (!book) return;
  const volumeColumn = book.data.volumes?.length ? ", data->>'volumeId' AS volume_id" : '';
  const { rows } = await client.query(`SELECT id,position,revision,writing_title,writing_count,writing_has_text${volumeColumn}${automatic ? ',writing_memory' : ''}
    FROM chapters WHERE workspace_id=$1 AND book_id=$2 ORDER BY position,id`, scope);
  const order = new Map(rows.map((row, index) => [row.id, index]));
  const current = order.get(chapterId);
  if (current === undefined) return;
  const chapters = rows.map(row => ({
    id: row.id, _revision: row.revision, _position: row.position, body: '', title: row.writing_title,
    _characterCount: row.writing_count, _hasText: row.writing_has_text,
    ...(row.volume_id && { volumeId: row.volume_id }),
  }));
  const full = chapters.slice(0, current).filter(item => item._hasText).slice(-4).map(item => item.id);
  full.push(chapterId);
  const next = chapters[current + 1];
  if (next && !next._hasText) full.push(next.id);
  const nearby = await client.query(`SELECT id,position,revision,data,body FROM chapters
    WHERE workspace_id=$1 AND book_id=$2 AND id=ANY($3::text[])`, [...scope, full]);
  if (nearby.rows.length !== full.length) return;
  for (const row of nearby.rows) {
    const entry = chapters[order.get(row.id)];
    if (entry._revision !== row.revision) return;
    Object.assign(entry, chapterValue(row), { _characterCount: entry._characterCount, _hasText: entry._hasText });
  }
  if (automatic) for (let i = 0; i <= current; i++) {
    const memory = rows[i].writing_memory;
    if (!memory) continue;
    // Derived fields must never be written back into chapter.data.
    Object.defineProperties(chapters[i], {
      castNames: { value: memory.cast }, _ledgerCues: { value: memory.cues },
    });
  }
  const chapter = chapters[current];
  const distant = new Set(hookSources(bookValue(book, chapters), chapter));
  // Whole-book phase checks compare the recorded turning point with the actual
  // prose, including stages that ended outside this chapter's retrieval window.
  const stages = book.data.bookPlan?.completed;
  if (Array.isArray(stages)) for (const record of stages.slice(-8)) {
    if (order.get(record?.chapterId) <= current) distant.add(record.chapterId);
  }

  // Reserve independent budgets for the instruction and cast so a long prompt
  // cannot push the chapter's people and places out of the retrieval query.
  const names = writingTerms(chapterNames(chapter.map), 48);
  const direction = [...new Set([...writingTerms(query, 24), ...writingTerms([chapter.autoOutline?.goal,
    ...(Array.isArray(chapter.autoOutline?.beats) ? chapter.autoOutline.beats : []), chapter.title].join('\n'), 32)])];
  if (!names.length && !direction.length) direction.push(...writingTerms(chapter.body.slice(-180), 48));
  const terms = [...new Set([...names, ...direction])];
  if (current > 4 && terms.length) {
    const matches = await client.query(`SELECT id FROM chapters WHERE workspace_id=$1 AND book_id=$2
      AND (position,id)<($3,$4) AND NOT (id=ANY($5::text[])) AND writing_has_text
      AND writing_terms @@ $6::tsquery
      ORDER BY ts_rank(writing_terms,$6::tsquery) + 2*ts_rank(writing_terms,$7::tsquery) DESC,
        position DESC,id DESC LIMIT 8`, [...scope, chapter._position, chapterId, full, terms.join(' | '),
      (direction.length ? direction : names).join(' | ')]);
    for (const row of matches.rows) distant.add(row.id);
  }
  for (const id of full) distant.delete(id);
  if (distant.size) {
    const archive = await client.query(`SELECT id,revision,body,data->'writingReview' AS review FROM chapters
      WHERE workspace_id=$1 AND book_id=$2 AND id=ANY($3::text[])`, [...scope, [...distant]]);
    for (const row of archive.rows) {
      const entry = chapters[order.get(row.id)];
      if (entry._revision !== row.revision) return;
      entry.body = row.body;
      if (row.review) entry.writingReview = row.review;
    }
  }
  return bookValue(book, chapters);
}

// A surprise reference in the draft can pull in a different old chapter for
// review. Retain only the selected evidence, not every historical body.
export async function loadLedgerSources(client, workspace, book, selected) {
  const entries = new Map(selected.map(({ i }) => [book.chapters[i].id, book.chapters[i]]));
  const ids = [...entries.values()].filter(c => !c.body && c._hasText).map(c => c.id);
  if (!ids.length) return;
  const { rows } = await client.query(`SELECT id,revision,body,data->'writingReview' AS review
    FROM chapters WHERE workspace_id=$1 AND book_id=$2 AND id=ANY($3::text[])`, [workspace, book.id, ids]);
  if (rows.length !== ids.length) throw new HttpError(409, '前文目录已变化，请重新核实。');
  for (const row of rows) {
    const chapter = entries.get(row.id);
    if (chapter._revision !== row.revision) throw new HttpError(409, '引用的前文已更新，请重新核实。');
    if (row.review && digest(row.body.slice(0, row.review.length)) === row.review.digest) {
      chapter.body = row.body;
      chapter.writingReview = row.review;
    }
  }
}

// A chapter-only edit need not change the book revision. Recheck the bounded
// set of source chapters under the book lock before accepting a model result.
export async function verifyWritingSources(client, workspace, { book, index }) {
  const sources = book.chapters.slice(0, index).filter(c => c.body);
  if (!sources.length) return;
  const versions = new Map(sources.map(c => [c.id, c._revision]));
  const { rows } = await client.query(`SELECT id,revision FROM chapters
    WHERE workspace_id=$1 AND book_id=$2 AND id=ANY($3::text[]) FOR SHARE`, [workspace, book.id, [...versions.keys()]]);
  if (rows.length !== versions.size || rows.some(row => versions.get(row.id) !== row.revision)) {
    throw new HttpError(409, '创作期间引用的前文有修改，请重新核对后续写。');
  }
}
