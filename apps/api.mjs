import Fastify from 'fastify';
import { pathToFileURL } from 'node:url';
import { openDatabase, HttpError, json, requireId, transaction } from './database.mjs';
import { installPoints } from './points.mjs';
import { installRecharges } from './recharges.mjs';
import { installAuth } from './auth.mjs';
import { installActivity } from './activity.mjs';
import { installAdmin } from './admin.mjs';
import { installAdminReads } from './admin-reads.mjs';
import { chapterValue, importLibrary, readChapter, readLibrary, restoreChapter, syncLibrary } from './library.mjs';
import { createKnowledge, embeddingService, seedCatalog } from './knowledge.mjs';
import { objectStore } from './object-store.mjs';
import { openQueue, queues } from './queue.mjs';
import { writingService } from './writing.mjs';
import { workspaceModels, modelStatus } from './model.mjs';
import { dramaJobs } from './drama-jobs.mjs';
import { dramaProjects } from './drama-projects.mjs';
import { dramaTask } from './drama.mjs';
import { cinemaService } from './cinema.mjs';

export function createApi({ pool, queue, env = process.env, modelOptions = {}, storage = objectStore(env), paymentFetch }) {
  const app = Fastify({ bodyLimit: 32 * 1024 * 1024, logger: false, requestTimeout: 30_000 });
  app.decorateRequest('user', null);
  installActivity(app, pool);
  installAuth(app, pool, env);
  installAdmin(app, pool);
  installAdminReads(app, pool);
  installPoints(app, pool);
  const recharges = installRecharges(app, pool, env, paymentFetch);
  const knowledge = createKnowledge(pool, queue, storage, embeddingService(env));
  const dailyLimit = Number(env.LEAFDRAFT_DAILY_MODEL_STEPS) || 120;
  const models = workspaceModels(pool, { dailyLimit, env, ...modelOptions });
  const writing = writingService(pool, queue, knowledge, { models });
  app.setErrorHandler((error, request, reply) => {
    const code = error.statusCode;
    if (code >= 400 && code < 500) {
      return reply.code(code).send({ message: error instanceof HttpError ? error.message : '请求格式无效。', details: error.details });
    }
    if ([23503, '23503'].includes(error.code)) return reply.code(404).send({ message: '找不到对应的书籍或章节。' });
    if (error.code === '23505') return reply.code(409).send({ message: '这份数据已经保存。' });
    console.error('接口执行异常', request.id, error.code || error.name);
    return reply.code(code === 502 ? 502 : 500).send({ message: code === 502 && error instanceof HttpError ? error.message : '服务暂未完成请求，请稍后重试。' });
  });
  app.get('/healthz', async () => {
    await pool.query('SELECT 1');
    return { ok: true };
  });
  models.routes(app);
  dramaProjects(app, pool);
  const cinema = cinemaService(app, {pool,models});
  const short = dramaJobs(app, { pool, models, env });
  const drama = {
    ...short,
    start() { short.start(); cinema.start(); },
    async stop() { await Promise.all([short.stop(),cinema.stop()]); },
  };
  const authenticate = request => request.user.workspace;
  const manuscript = (request, work) => transaction(pool, authenticate(request), client => work(client, authenticate(request)));
  app.get('/api/v1/library', request => manuscript(request, (client, workspace) => readLibrary(client, workspace)));
  app.get('/api/v1/books/:book/writing-update/:chapter', request => manuscript(request, async (client, workspace) => {
    const bookId = requireId(request.params.book);
    const chapterId = requireId(request.params.chapter);
    const known = Number(request.query.revision);
    // One snapshot covers both the manuscript and any changes to the story map.
    const { rows } = await client.query(`SELECT c.*, b.revision AS book_revision, b.position AS book_position,
        CASE WHEN b.revision <> $4 THEN b.data END AS book_data
      FROM chapters c JOIN books b ON b.workspace_id=c.workspace_id AND b.id=c.book_id
      WHERE c.workspace_id=$1 AND c.book_id=$2 AND c.id=$3`,
    [workspace, bookId, chapterId, Number.isSafeInteger(known) && known > 0 && known <= 2147483647 ? known : 0]);
    const row = rows[0];
    if (!row) throw new HttpError(404, '找不到此章节。');
    return {
      book: row.book_data ? { ...row.book_data, id: bookId, _revision: row.book_revision, _position: row.book_position } : null,
      chapter: chapterValue(row),
    };
  }));
  app.get('/api/v1/books', request => manuscript(request, (client, workspace) => readLibrary(client, workspace, { includeBody: false })));
  app.get('/api/v1/books/:book', request => manuscript(request, async (client, workspace) => {
    const { books } = await readLibrary(client, workspace, { bookId: request.params.book, includeBody: false });
    if (!books.length) throw new HttpError(404, '找不到这本书。');
    return books[0];
  }));
  app.post('/api/v1/library/sync', request => syncLibrary(pool, authenticate(request), request.body));
  app.post('/api/v1/imports', request => importLibrary(pool, authenticate(request), request.body, knowledge.saveText));
  app.get('/api/v1/workspace-export', request => manuscript(request, async (client, workspace) => {
    const library = await readLibrary(client, workspace);
    const { rows: sources } = await client.query(`SELECT id,book_id AS "bookId",title,text_body AS text,enabled
      FROM knowledge_sources WHERE workspace_id=$1 AND text_body IS NOT NULL AND state<>'deleted'`, [workspace]);
    return { format: 'leafdraft-workspace-v1', library, sources };
  }));
  app.get('/api/v1/books/:book/chapters/:id', request => manuscript(request, async (client, workspace) =>
    chapterValue(await readChapter(client, workspace, request.params.book, request.params.id))));
  app.patch('/api/v1/books/:book/chapters/:id', request => syncLibrary(pool, authenticate(request), {
    operationId: request.body?.operationId, books: [],
    chapters: [{ ...request.body, bookId: requireId(request.params.book), id: requireId(request.params.id) }],
  }));
  app.get('/api/v1/books/:book/chapters/:id/revisions', request => manuscript(request, async (client, workspace) => {
    await readChapter(client, workspace, request.params.book, request.params.id);
    const { rows } = await client.query(`SELECT revision,source,created_at AS "createdAt",char_length(body) AS characters FROM chapter_revisions
      WHERE workspace_id=$1 AND book_id=$2 AND chapter_id=$3 ORDER BY revision DESC LIMIT 80`, [workspace, request.params.book, request.params.id]);
    return { revisions: rows };
  }));
  app.get('/api/v1/books/:book/chapters/:id/revisions/:revision', request => manuscript(request, async (client, workspace) => {
    const revision = Number(request.params.revision);
    if (!Number.isInteger(revision) || revision < 1) throw new HttpError(400, '版本号无效。');
    const row = (await client.query(`SELECT revision,body,source,created_at AS "createdAt" FROM chapter_revisions
      WHERE workspace_id=$1 AND book_id=$2 AND chapter_id=$3 AND revision=$4`,
    [workspace, requireId(request.params.book), requireId(request.params.id), revision])).rows[0];
    if (!row) throw new HttpError(404, '找不到此版本。');
    return row;
  }));
  app.post('/api/v1/books/:book/chapters/:id/revisions/:revision/restore', request => {
    const revision = Number(request.params.revision);
    if (!Number.isInteger(revision) || revision < 1) throw new HttpError(400, '版本号无效。');
    return restoreChapter(pool, authenticate(request), request.params.book, request.params.id, revision, request.body);
  });
  knowledge.routes(app);
  writing.routes(app);

  for (const action of ['blueprint', 'companion', 'review', 'chapter-assessment', 'drama']) {
    app.post(`/api/${action}`, { bodyLimit: 520 * 1024 }, async (request, reply) => {
      const workspace = authenticate(request);
      if (action === 'drama') {
        if (request.body?.workspace !== workspace) throw new HttpError(409, '书房已切换，请刷新短剧工作台。');
        try { dramaTask(request.body); } catch (error) { throw new HttpError(400, error.message); }
      }
      const raw = reply.raw;
      const controller = new AbortController();
      raw.on('close', () => controller.abort());
      const invoke = await models.prepare(workspace, action);
      const settings = { signal: controller.signal };
      const stream = action === 'companion' && request.headers.accept?.includes('application/x-ndjson');
      if (stream) {
        reply.hijack();
        raw.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
        settings.onPacket = packet => { if (!raw.destroyed) raw.write(`${json(packet)}\n`); };
      }
      try {
        const result = await invoke(request.body, settings);
        if (!stream) return result;
      } catch (error) {
        if (!stream) throw error;
        request.activityStatus = error instanceof HttpError ? error.statusCode : 500;
        if (!raw.destroyed) raw.write(`${json({ message: error instanceof HttpError ? error.message : '小书童暂时无法回复。' })}\n`);
      } finally {
        if (stream && !raw.destroyed) raw.end();
      }
    });
  }
  return { app, knowledge, writing, recharges, drama, cinema };
}

async function main() {
  const env = process.env;
  if (env.NODE_ENV === 'production' && ((modelStatus.mode !== 'live' && !env.LEAFDRAFT_MODEL_KEY?.trim()) || !env.S3_BUCKET)) {
    throw new Error('生产环境需要平台模型或个人密钥加密配置，并配置私有对象桶。');
  }
  const pool = openDatabase();
  const queue = await openQueue();
  await seedCatalog(pool);
  if (embeddingService(env)) await queue.send(queues.knowledge, { publicCatalog: true }, { singletonKey: 'leafdraft-catalog' });
  const { app, drama } = createApi({ pool, queue });
  const close = async () => {
    await app.close();
    await queue.stop();
    await pool.end();
  };
  process.once('SIGTERM', close);
  process.once('SIGINT', close);
  const address = await app.listen({ port: Number(env.API_PORT) || 8081, host: env.API_HOST || '127.0.0.1' });
  drama.start();
  console.log('码字熊 API', address, modelStatus.mode);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
