import { validId } from './database.mjs';

export async function recordActivity(client, actor, category, action, { targetId = null, detail = '', status = 200 } = {}) {
  await client.query(`INSERT INTO activity_log(user_id,target_id,category,action,detail,status)
    VALUES ($1,$2,$3,$4,$5,$6)`, [actor, targetId, category, action, detail, status]);
}

// Match Fastify route templates, never arbitrary URLs or raw query strings.
// Leave out background polls, session checks, streams of job events and
// individual media range requests. Only explicitly safe fields enter detail.
const routes = new Map([
  ['GET /api/v1/library', ['novel', '打开书架']],
  ['GET /api/v1/books', ['novel', '查看小说列表']],
  ['GET /api/v1/books/:book', ['novel', '查看小说']],
  ['GET /api/v1/books/:book/chapters/:id', ['novel', '查看章节']],
  ['PATCH /api/v1/books/:book/chapters/:id', ['novel', '修改章节']],
  ['GET /api/v1/books/:book/chapters/:id/revisions', ['novel', '查看版本列表']],
  ['GET /api/v1/books/:book/chapters/:id/revisions/:revision', ['novel', '查看历史版本']],
  ['POST /api/v1/books/:book/chapters/:id/revisions/:revision/restore', ['novel', '恢复章节版本']],
  ['GET /api/v1/books/:book/sources', ['novel', '查看资料列表']],
  ['GET /api/v1/books/:book/sources/:id', ['novel', '查看资料']],
  ['POST /api/v1/books/:book/sources', ['novel', '新增资料']],
  ['POST /api/v1/books/:book/sources/:id/complete-upload', ['novel', '完成资料上传']],
  ['PATCH /api/v1/books/:book/sources/:id', ['novel', '修改资料']],
  ['DELETE /api/v1/books/:book/sources/:id', ['novel', '删除资料']],
  ['POST /api/v1/imports', ['novel', '迁移稿件']],
  ['GET /api/v1/workspace-export', ['novel', '导出工作区']],
  ['POST /api/v1/writing-runs/:id/pause', ['novel', '暂停创作']],
  ['POST /api/v1/writing-runs/:id/commit', ['novel', '保存创作结果']],
  ['POST /api/blueprint', ['novel', '生成创作蓝图']],
  ['POST /api/companion', ['novel', '咨询小书童']],
  ['POST /api/review', ['novel', '审校稿件']],
  ['POST /api/chapter-assessment', ['novel', '评估章节']],
  ['GET /api/v1/points', ['points', '查看积分明细']],
  ['GET /api/v1/recharges', ['points', '查看充值方式']],
  ['POST /api/v1/recharges', ['points', '创建充值订单']],
  ['POST /api/v1/recharges/:id/cancel', ['points', '取消充值订单']],
  ['GET /api/v1/model-settings', ['model', '查看模型设置']],
  ['PUT /api/v1/model-settings', ['model', '保存模型设置']],
  ['DELETE /api/v1/model-settings', ['model', '删除模型设置']],
  ['POST /api/v1/model-settings/test', ['model', '测试模型连接']],
  ['POST /api/drama', ['drama', '生成短剧内容']],
  ['POST /api/drama/cinema/:book', ['drama', '更新电影项目']],
  ['GET /api/drama/projects', ['drama', '查看短剧列表']],
  ['GET /api/drama/projects/:book', ['drama', '打开短剧']],
  ['PUT /api/drama/media', ['drama', '保存媒体服务设置']],
  ['POST /api/drama/projects/:book/media', ['drama', '上传短剧素材']],
  ['POST /api/drama/projects/:book/media/audio', ['drama', '上传配乐音效']],
  ['POST /api/drama/projects/:book/captions', ['drama', '识别字幕']],
  ['POST /api/drama/projects/:book/exports', ['drama', '导出短剧']],
  ['POST /api/drama/projects/:book/exports/:id/cancel', ['drama', '取消导出短剧']],
  ['GET /api/drama/projects/:book/exports/:id/:kind', ['drama', '下载短剧文件']],
]);

const commands = new Map([
  ['start', '启动短剧任务'], ['pause', '暂停短剧任务'], ['resume', '继续短剧任务'],
  ['retry', '重试短剧任务'], ['release', '取消短剧任务'],
]);
const tasks = new Map([
  ['extract', '提取资料'], ['organize', '整理资料'], ['voice', '角色样音'], ['analyze', '分析剧集'],
  ['batchRun', '批量改编'], ['prompts', '生成提示词'], ['regen', '重写提示词'], ['image', '生成图片'],
  ['episodeImages', '批量生图'], ['clip', '生成视频'], ['allClips', '批量生成视频'],
]);
const idText = value => validId(value) ? value : '';
const uuidOrNull = value => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) ? value : null;

function describe(request, status) {
  const { method, body, params, routeOptions: { url } } = request;
  if (url?.startsWith('/api/v1/admin/')) {
    const targetId = uuidOrNull(params.id && url.includes('/users/') ? params.id : params.userId);
    if (status >= 400) return ['admin', '后台请求失败', url, targetId];
    // Successful mutations are recorded once, atomically, inside admin.mjs.
    if (method !== 'GET') return;
    if (url.endsWith('/users/:id')) return ['admin', '查看用户详情', '', targetId];
    if (params.userId) return ['admin', url.includes('/novels/') ? '查看小说详情' : '查看短剧详情',
      idText(params.id ?? request.query.bookId), targetId];
    return;
  }
  const route = method + ' ' + url;
  // The account badge refreshes automatically every six seconds.
  if (route === 'GET /api/v1/points' && !request.query.before && request.query.view !== 'detail') return;
  if (route === 'POST /api/v1/library/sync') {
    const books = Array.isArray(body?.books) ? body.books.length : 0;
    const chapters = Array.isArray(body?.chapters) ? body.chapters.length : 0;
    if (!books && !chapters) return ['novel', '同步阅读进度'];
    const book = idText(body?.books?.[0]?.id || body?.chapters?.[0]?.bookId);
    const action = books && body.books.some(change => change?.expectedRevision === 0) ? '新建小说'
      : chapters && body.chapters.some(change => change?.expectedRevision === 0) ? '新建章节' : '保存稿件';
    return ['novel', action, [book, `${books} 部 · ${chapters} 章`].filter(Boolean).join(' · ')];
  }
  if (route === 'POST /api/v1/writing-runs')
    return ['novel', body?.kind === 'auto' ? '启动自动创作' : '分节续写', idText(body?.bookId)];
  if (route === 'PUT /api/drama/projects/:book')
    return ['drama', body?.state === null ? '清空短剧' : body?.revision === 0 ? '创建短剧' : '保存短剧', idText(params.book)];
  if (route === 'POST /api/drama/jobs/:book')
    return ['drama', commands.get(body?.command) || '操作短剧任务',
      [idText(params.book), tasks.get(body?.action)].filter(Boolean).join(' · ')];
  const label = routes.get(route);
  if (label) return [...label, [idText(params.book), idText(params.id)].filter(Boolean).join(' · ')];
}

export function installActivity(app, pool) {
  app.decorateRequest('loginTarget', null);
  app.decorateRequest('activityStatus', null);
  app.decorateRequest('activityHandled', false);
  async function log(request, reply) {
    if (request.activityHandled) return;
    request.activityHandled = true;
    const status = request.activityStatus || reply.statusCode;
    try {
      // Failed credentials do not prove that the account owner was the actor.
      if (request.loginTarget && status >= 400)
        return await recordActivity(pool, null, 'account', '登录失败', { status, targetId: request.loginTarget });
      if (!request.user) return;
      const event = describe(request, status);
      if (!event) return;
      const [category, action, detail, targetId] = event;
      await recordActivity(pool, request.user.id, category, action, { detail, targetId, status });
    } catch (error) {
      // Do not make clients retry a mutation that has already committed.
      console.error('记录操作失败', request.id, error.code || error.name);
    }
  }
  app.addHook('onSend', async (request, reply, payload) => {
    await log(request, reply);
    return payload;
  });
  // reply.hijack() streams skip onSend.
  app.addHook('onResponse', log);
}
