// Explicit bigrams keep Chinese names searchable in PostgreSQL databases
// without a Chinese dictionary. Only letters and numbers enter the tsquery.
export function writingTerms(text, limit) {
  const terms = new Set();
  let previous = '';
  for (const letter of text.normalize('NFKC').toLowerCase()) {
    if (!/[\p{L}\p{N}]/u.test(letter)) { previous = ''; continue; }
    if (previous) terms.add(previous + letter);
    if (terms.size >= limit) break;
    previous = letter;
  }
  return [...terms];
}

export function chapterNames(map) {
  return ['characters', 'locations', 'scenes'].flatMap(field => Array.isArray(map?.[field])
    ? map[field].flatMap(node => [node?.name, node?.place]) : []).filter(Boolean).join('\n');
}

export function writingIndex(data, body) {
  const text = [data.title, chapterNames(data.map), body.slice(-1200), body].join('\n');
  return {
    title: data.title || '', characters: body.replace(/[^\p{L}\p{N}]/gu, '').length,
    written: Boolean(body.trim()), terms: writingTerms(text, 8192),
  };
}

// A one-time backfill, in batches and with the normal workspace policy active.
// It changes neither the manuscript revision nor its timestamps.
export async function indexExistingChapters(client) {
  const { rows } = await client.query('SELECT id FROM workspaces');
  for (const { id } of rows) {
    await client.query("SELECT set_config('leafdraft.workspace', $1, true)", [id]);
    for (;;) {
      const batch = await client.query(`SELECT book_id, id, body, data->>'title' AS title, data->'map' AS map
        FROM chapters WHERE workspace_id=$1 AND writing_count IS NULL LIMIT 32`, [id]);
      if (!batch.rowCount) break;
      const updates = batch.rows.map(row => ({ book_id: row.book_id, id: row.id, ...writingIndex(row, row.body) }));
      await client.query(`UPDATE chapters c SET writing_title=i.title, writing_count=i.characters,
          writing_has_text=i.written, writing_terms=array_to_tsvector(i.terms)
        FROM jsonb_to_recordset($2::jsonb) i(book_id text, id text, title text, characters int, written bool, terms text[])
        WHERE c.workspace_id=$1 AND c.book_id=i.book_id AND c.id=i.id`, [id, JSON.stringify(updates)]);
    }
  }
  await client.query("SELECT set_config('leafdraft.workspace', '', true)");
}
