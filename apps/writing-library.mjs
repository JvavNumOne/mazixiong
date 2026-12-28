import { bookValue, chapterValue } from './library.mjs';
import { chapterNames, writingTerms } from './writing-index.mjs';

// Keep the same priority as hooksForWriting. Both anchors of a paid-off hook
// must be verifiable against real text or it will appear to be open again.
function hookSources(hooks, order, current) {
  const candidates = [];
  for (const hook of hooks || []) {
    const origin = order.get(hook.origin?.chapterId);
    if (origin === undefined || origin > current) continue;
    const payoff = order.get(hook.payoff?.chapterId);
    const priority = payoff === undefined ? 0 : payoff > current ? 1 : 2;
    candidates.push({ priority, origin, payoff });
  }
  return candidates.sort((a, b) => a.priority - b.priority || b.origin - a.origin).slice(0, 24)
    .flatMap(({ origin, payoff }) => payoff <= current ? [origin, payoff] : [origin]);
}

// Keep positions for the complete timeline, but load only the maps that may be
// needed to write the current chapter or continue into a prepared blank one.
export async function readWritingBook(client, workspace, bookId, chapterId, query = '') {
  const scope = [workspace, bookId];
  const book = (await client.query('SELECT id,revision,position,data FROM books WHERE workspace_id=$1 AND id=$2', scope)).rows[0];
  if (!book) return;
  const volumeColumn = book.data.volumes?.length ? ", data->>'volumeId' AS volume_id" : '';
  const { rows } = await client.query(`SELECT id,position,revision,writing_title,writing_count,writing_has_text${volumeColumn}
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
  const chapter = chapters[current];
  const distant = new Set(hookSources(book.data.hooks, order, current).map(i => chapters[i].id));
  // Whole-book phase checks compare the recorded turning point with the actual
  // prose, including stages that ended outside this chapter's retrieval window.
  const stages = book.data.bookPlan?.completed;
  if (Array.isArray(stages)) for (const record of stages.slice(-8)) {
    if (order.get(record?.chapterId) <= current) distant.add(record.chapterId);
  }

  // Reserve independent budgets for the instruction and cast so a long prompt
  // cannot push the chapter's people and places out of the retrieval query.
  const names = writingTerms(chapterNames(chapter.map), 48);
  const direction = writingTerms([query, chapter.autoOutline?.goal, chapter.title].join('\n'), 48);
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
    const archive = await client.query(`SELECT id,body,data->'writingReview' AS review FROM chapters
      WHERE workspace_id=$1 AND book_id=$2 AND id=ANY($3::text[])`, [...scope, [...distant]]);
    for (const row of archive.rows) {
      const entry = chapters[order.get(row.id)];
      entry.body = row.body;
      if (row.review) entry.writingReview = row.review;
    }
  }
  return bookValue(book, chapters);
}
