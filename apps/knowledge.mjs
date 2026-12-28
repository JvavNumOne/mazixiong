import { randomUUID } from 'node:crypto';
import { catalogReferences } from '../public/reading-catalog.js';
import { plotTerms } from '../public/plots.js';
import { digest, HttpError, json, requireId, transaction } from './database.mjs';
import { enqueue, queues } from './queue.mjs';

const limit = 5 * 1024 * 1024;
const tokenize = new Intl.Segmenter('zh-CN', { granularity: 'word' });
const tags = plotTerms.map(term => typeof term === 'string' ? term : term.name).filter(Boolean);
const skip = new Set(['我们','还是','已经','继续','续写','然后','这个','什么','的时候','那个','一下','他们','自己','没有']);
function words(text, cap = 256) {
  const values = new Set();
  for (const part of tokenize.segment(text.normalize('NFKC').toLowerCase())) {
    if (!part.isWordLike || part.segment.length < 2 || skip.has(part.segment)) continue;
    values.add(part.segment);
    if (values.size >= cap) break;
  }
  return [...values];
}
export function sliceDocument(text) {
  const chunks = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + 590, text.length);
    if (end < text.length) {
      const cut = text.slice(start + 440, end);
      const offset = Math.max(...['\n','。','！','？'].map(mark => cut.lastIndexOf(mark)));
      if (offset >= 0) end = start + 441 + offset;
      if (/[\uD800-\uDBFF]/u.test(text[end - 1])) end--;
    }
    const part = text.slice(start, end).trim();
    if (part) chunks.push({ start, end, text: part, tags: tags.filter(tag => part.includes(tag)) });
    if (end === text.length) break;
    start = end - 64;
    if (/[\uDC00-\uDFFF]/u.test(text[start])) start++;
  }
  return chunks;
}

function sourceTitle(title) {
  if (typeof title !== 'string' || title.length > 180 || !/\.(txt|md|markdown)$/i.test(title)) throw new HttpError(400, '请选择 TXT 或 Markdown。');
  return title;
}

function textOf(input) {
  if (typeof input !== 'string' || !input.trim() || input.includes('\0') || Buffer.byteLength(input) > limit) {
    throw new HttpError(400, '资料为空、格式无效或超过 5 MB。');
  }
  return input.replace(/\r\n?/g, '\n').trim();
}

function decode(file) {
  const codec = file[0] === 255 && file[1] === 254 ? 'utf-16le' : file[0] === 254 && file[1] === 255 ? 'utf-16be' : 'utf-8';
  try {
    return textOf(new TextDecoder(codec, { fatal: true }).decode(file));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    return textOf(new TextDecoder('gb18030').decode(file));
  }
}

export function embeddingService(env = process.env) {
  if (!env.EMBEDDING_URL || env.LEAFDRAFT_VECTOR === 'off') return null;
  const model = env.EMBEDDING_MODEL || 'BAAI/bge-m3';
  return {
    model,
    async encode(input, signal) {
      const timeout = AbortSignal.timeout(40_000);
      const response = await fetch(env.EMBEDDING_URL, {
        method: 'POST', signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
        headers: { 'Content-Type': 'application/json', ...(env.EMBEDDING_KEY ? { Authorization: `Bearer ${env.EMBEDDING_KEY}` } : {}) },
        body: json({ model, input }),
      });
      if (!response.ok) throw new Error('向量服务暂不可用。');
      const data = (await response.json()).data;
      const ordered = Array.isArray(data) ? data.slice().sort((a, b) => (a.index || 0) - (b.index || 0)) : [];
      if (ordered.length !== input.length || ordered.some(row => !Array.isArray(row.embedding) ||
          row.embedding.length !== 1024 || row.embedding.some(value => !Number.isFinite(value)) ||
          !row.embedding.some(value => value !== 0))) throw new Error('向量服务返回了无效维度。');
      return ordered.map(row => json(row.embedding));
    },
  };
}

export async function seedCatalog(pool, vector = process.env.LEAFDRAFT_VECTOR !== 'off') {
  await transaction(pool, null, async client => {
    await client.query('SELECT pg_advisory_xact_lock(612944318)');
    for (const entry of catalogReferences.values()) {
      await client.query(`INSERT INTO catalog_chunks(source_id,ordinal,title,text_body,tags,words)
        VALUES($1,0,$2,$3,$4,to_tsvector('simple',$5))
        ON CONFLICT (source_id,ordinal) DO UPDATE SET title=excluded.title,text_body=excluded.text_body,
        tags=excluded.tags,words=excluded.words${vector ? ',embedding=NULL,embedding_model=NULL' : ''} WHERE catalog_chunks.text_body<>excluded.text_body OR catalog_chunks.tags<>excluded.tags`,
      [entry.id, entry.title, entry.text, entry.tags, words(`${entry.title} ${entry.text} ${entry.tags.join(' ')}`).join(' ')]);
    }
  });
}

export function createKnowledge(pool, queue, storage, embeddings) {
  async function saveText(client, workspace, book, source) {
    const name = source?.title;
    const title = sourceTitle(typeof name === 'string' && !/\.(txt|md|markdown)$/i.test(name) ? name + '.txt' : name);
    const text = textOf(source.text);
    const id = randomUUID();
    const hash = digest(text);
    const { rows } = await client.query(`INSERT INTO knowledge_sources(workspace_id,book_id,id,title,text_body,digest,enabled,state)
      VALUES($1,$2,$3,$4,$5,$6,$7,'queued') ON CONFLICT (workspace_id,book_id,digest) DO NOTHING RETURNING id`,
    [workspace, book, id, title, text, hash, source.enabled !== false]);
    if (!rows.length) return { duplicate: true };
    await enqueue(queue, client, queues.knowledge, { workspace, book, id });
    return { id, state: 'queued' };
  }

  async function process({ workspace, book, id, remove, publicCatalog }, signal) {
    if (publicCatalog) {
      if (!embeddings) return;
      const { rows } = await pool.query(`SELECT source_id,ordinal,text_body FROM catalog_chunks
        WHERE embedding_model IS DISTINCT FROM $1 ORDER BY source_id,ordinal`, [embeddings.model]);
      for (let offset = 0; offset < rows.length; offset += 24) {
        const batch = rows.slice(offset, offset + 24);
        const vectors = await embeddings.encode(batch.map(row => row.text_body), signal);
        await transaction(pool, null, async client => {
          for (const [index, row] of batch.entries()) {
            await client.query(`UPDATE catalog_chunks SET embedding=$3::vector,embedding_model=$4
              WHERE source_id=$1 AND ordinal=$2 AND text_body=$5`, [row.source_id, row.ordinal, vectors[index], embeddings.model, row.text_body]);
          }
        });
      }
      return;
    }
    const values = [workspace, book, id];
    if (remove) {
      if (remove !== 'text') await storage?.remove(remove);
      await transaction(pool, workspace, client => client.query("DELETE FROM knowledge_sources WHERE workspace_id=$1 AND book_id=$2 AND id=$3 AND state='deleted'", values));
      return;
    }
    const record = await transaction(pool, workspace, async client => (await client.query(`UPDATE knowledge_sources SET state='indexing',error=NULL
      WHERE workspace_id=$1 AND book_id=$2 AND id=$3 AND state IN ('queued','indexing','failed') RETURNING *`, values)).rows[0]);
    if (!record) return;
    try {
      const text = record.text_body || decode(await storage.read(record.object_key, limit));
      const chunks = sliceDocument(text);
      const vectors = [];
      let embeddingError;
      if (embeddings) {
        try {
          for (let index = 0; index < chunks.length; index += 24) {
            vectors.push(...await embeddings.encode(chunks.slice(index, index + 24).map(chunk => chunk.text), signal));
          }
        } catch (error) {
          signal?.throwIfAborted();
          vectors.length = 0;
          embeddingError = '语义向量暂不可用，已启用关键词检索。';
        }
      }
      await transaction(pool, workspace, async client => {
        const row = (await client.query('SELECT state FROM knowledge_sources WHERE workspace_id=$1 AND book_id=$2 AND id=$3 FOR UPDATE', values)).rows[0];
        if (row?.state !== 'indexing') return;
        const hash = digest(text);
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`${workspace}/${book}/${hash}`]);
        const duplicate = (await client.query(`SELECT id FROM knowledge_sources WHERE workspace_id=$1 AND book_id=$2 AND digest=$3 AND id<>$4`, [workspace, book, hash, id])).rows[0];
        if (duplicate) {
          await client.query("UPDATE knowledge_sources SET state='failed',error='同一份资料已入库。' WHERE workspace_id=$1 AND book_id=$2 AND id=$3", values);
          return;
        }
        await client.query('DELETE FROM knowledge_chunks WHERE workspace_id=$1 AND book_id=$2 AND source_id=$3', values);
        for (const [index, chunk] of chunks.entries()) {
          const data = [...values, index, chunk.start, chunk.end, chunk.text, words(chunk.text).join(' '), chunk.tags];
          if (vectors.length) data.push(vectors[index], embeddings.model);
          await client.query(`INSERT INTO knowledge_chunks(workspace_id,book_id,source_id,ordinal,start_offset,end_offset,text_body,words,tags${vectors.length ? ',embedding,embedding_model' : ''})
            VALUES($1,$2,$3,$4,$5,$6,$7,to_tsvector('simple',$8),$9${vectors.length ? ',$10::vector,$11' : ''})`, data);
        }
        await client.query(`UPDATE knowledge_sources SET text_body=$4,digest=$5,state='ready',error=$6
          WHERE workspace_id=$1 AND book_id=$2 AND id=$3`, [...values, text, hash, embeddingError || null]);
      });
    } catch (error) {
      await transaction(pool, workspace, client => client.query(`UPDATE knowledge_sources SET state='failed',error=$4
        WHERE workspace_id=$1 AND book_id=$2 AND id=$3 AND state='indexing'`,
      [...values, error instanceof HttpError ? error.message : '资料索引失败，可以重新导入或重试。']));
      throw error;
    }
  }

  async function retrieve(workspace, book, options, signal) {
    if (!options.enabled) return [];
    const tokens = words(options.query, 28);
    const q = tokens.map(value => `'${value.replace(/'/g, "''")}'`).join(' | ');
    const plots = options.plots || [];
    const preferred = options.preferred || [];
    let vector;
    if (embeddings && options.query.trim()) {
      try { [vector] = await embeddings.encode([options.query.slice(0, 2200)], signal); }
      catch { signal?.throwIfAborted(); }
    }
    return transaction(pool, workspace, async client => {
      const params = [workspace, book, q, plots, preferred];
      if (vector) params.push(vector, embeddings.model);
      const semantic = vector ? `CASE WHEN c.embedding_model=$7 AND c.embedding IS NOT NULL
        THEN greatest(0, 1-(c.embedding <=> $6::vector)-0.38) * 12 ELSE 0 END` : '0';
      const { rows } = await client.query(`WITH query AS (SELECT to_tsquery('simple',$3) AS terms),
        candidates AS (
          SELECT s.id,s.title,'upload' AS kind,c.ordinal AS index,c.start_offset AS start,c.end_offset AS end,
            c.text_body AS text,s.revision,
            ts_rank(c.words,query.terms)*12 + cardinality(ARRAY(SELECT unnest(c.tags) INTERSECT SELECT unnest($4::text[])))*3 + ${semantic} AS score
          FROM knowledge_chunks c JOIN knowledge_sources s ON
            (s.workspace_id,s.book_id,s.id)=(c.workspace_id,c.book_id,c.source_id) CROSS JOIN query
          WHERE s.workspace_id=$1 AND s.book_id=$2 AND s.enabled AND s.state='ready'
          UNION ALL
          SELECT c.source_id,c.title,'craft',c.ordinal,0,char_length(c.text_body),c.text_body,1,
            ts_rank(c.words,query.terms)*12 + cardinality(ARRAY(SELECT unnest(c.tags) INTERSECT SELECT unnest($4::text[])))*3 +
            CASE WHEN c.source_id=ANY($5::text[]) THEN 2 ELSE 0 END + ${semantic}
          FROM catalog_chunks c CROSS JOIN query
        ) SELECT * FROM candidates WHERE score>0.03 ORDER BY score DESC,id,index LIMIT 25`, params);
      const result = [];
      for (const row of rows) {
        const related = result.filter(value => value.id === row.id);
        if (related.length >= 2 || related.some(value => Math.abs(value.index - row.index) < 2)) continue;
        result.push({ ...row, text: row.text.slice(0, 620) });
        if (result.length === 4) break;
      }
      return result;
    });
  }

  function routes(app) {
    const scope = request => [request.user.workspace, requireId(request.params.book)];
    const selection = request => [...scope(request), requireId(request.params.id)];
    app.get('/api/v1/books/:book/sources', request => transaction(pool, request.user.workspace, async client => {
      const { rows } = await client.query(`SELECT id,book_id AS "bookId",title,enabled,state,error,
        coalesce(char_length(text_body),0) AS characters FROM knowledge_sources
        WHERE workspace_id=$1 AND book_id=$2 AND state<>'deleted' ORDER BY created_at,id`, scope(request));
      return { sources: rows };
    }));
    app.post('/api/v1/books/:book/sources', async request => {
      const [workspace, book] = scope(request);
      if (typeof request.body?.text === 'string') return transaction(pool, workspace, client => saveText(client, workspace, book, request.body));
      if (!storage) throw new HttpError(503, '当前环境未配置原文件存储。');
      const title = sourceTitle(request.body?.title);
      if (!Number.isInteger(request.body.size) || request.body.size <= 0 || request.body.size > limit) throw new HttpError(400, '资料为空或超过 5 MB。');
      const id = randomUUID();
      const key = `${workspace}/${id}/source`;
      await transaction(pool, workspace, client => client.query(`INSERT INTO knowledge_sources(workspace_id,book_id,id,title,object_key)
        VALUES($1,$2,$3,$4,$5)`, [workspace, book, id, title, key]));
      return { id, uploadUrl: await storage.uploadUrl(key, request.body.size) };
    });
    app.post('/api/v1/books/:book/sources/:id/complete-upload', request => transaction(pool, request.user.workspace, async client => {
      const [workspace, book, id] = selection(request);
      const result = await client.query(`UPDATE knowledge_sources SET state='queued',error=NULL
        WHERE workspace_id=$1 AND book_id=$2 AND id=$3 AND state IN ('uploading','failed')`, [workspace, book, id]);
      if (result.rowCount) await enqueue(queue, client, queues.knowledge, { workspace, book, id });
      return { accepted: Boolean(result.rowCount) };
    }));
    app.get('/api/v1/books/:book/sources/:id', request => transaction(pool, request.user.workspace, async client => {
      const row = (await client.query(`SELECT title,state,error,left(text_body,7200) AS text,char_length(text_body) AS characters
        FROM knowledge_sources WHERE workspace_id=$1 AND book_id=$2 AND id=$3 AND state<>'deleted'`, selection(request))).rows[0];
      if (!row) throw new HttpError(404, '找不到该资料。');
      return row;
    }));
    app.patch('/api/v1/books/:book/sources/:id', request => transaction(pool, request.user.workspace, async client => {
      if (typeof request.body?.enabled !== 'boolean') throw new HttpError(400, '启停值无效。');
      const updated = await client.query(`UPDATE knowledge_sources SET enabled=$4
        WHERE workspace_id=$1 AND book_id=$2 AND id=$3 AND state<>'deleted'`, [...selection(request), request.body.enabled]);
      if (!updated.rowCount) throw new HttpError(404, '找不到该资料。');
      return { ok: true };
    }));
    app.delete('/api/v1/books/:book/sources/:id', request => transaction(pool, request.user.workspace, async client => {
      const [workspace, book, id] = selection(request);
      const row = (await client.query(`UPDATE knowledge_sources SET state='deleted',enabled=false,digest=NULL,text_body=NULL
        WHERE workspace_id=$1 AND book_id=$2 AND id=$3 AND state<>'deleted' RETURNING object_key`, [workspace, book, id])).rows[0];
      if (row) {
        await client.query('DELETE FROM knowledge_chunks WHERE workspace_id=$1 AND book_id=$2 AND source_id=$3', [workspace, book, id]);
        await enqueue(queue, client, queues.knowledge, { workspace, book, id, remove: row.object_key || 'text' });
      }
      return { ok: true };
    }));
  }
  return { saveText, process, retrieve, routes };
}
