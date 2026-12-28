// A separate database avoids competing with manuscript localStorage quota or
// writing the cloud editor's pending changes. Save text snapshots only on import.
function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('mazixiong-experience-v1-drama', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('projects');
      request.result.createObjectStore('sources');
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('请关闭其他短剧工作台后重试。'));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

// Movie projects use frozen source snapshots without creating fictitious
// novels on the author's bookshelf. Only enumerate this workspace's snapshots.
export async function localSnapshots(workspace) {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('sources');
      const result = [];
      const prefix = 'book:snapshot.';
      const range = IDBKeyRange.bound([workspace, prefix], [workspace, prefix + '\uffff']);
      const request = tx.objectStore('sources').openCursor(range);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        result.push({ id: cursor.key[1].slice(5), metadata: cursor.value.originBook });
        cursor.continue();
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function openProject(workspace, bookId) {
  const key = [workspace, bookId];
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const read = db.transaction(['projects', 'sources']);
    const project = read.objectStore('projects').get(key);
    const source = read.objectStore('sources').get(key);
    read.onabort = () => reject(read.error);
    read.oncomplete = () => {
      let revision = project.result?.revision || 0;
      resolve({
        close: () => db.close(),
        state: project.result?.state,
        snapshot: source.result,
        save(state, snapshot) {
          return new Promise((done, fail) => {
            const tx = db.transaction(['projects', 'sources'], 'readwrite');
            const table = tx.objectStore('projects');
            const prior = table.get(key);
            const expected = revision++;
            let conflict = false;
            prior.onsuccess = () => {
              if ((prior.result?.revision || 0) !== expected) {
                conflict = true;
                tx.abort();
                return;
              }
              if (snapshot === null) tx.objectStore('sources').delete(key);
              else if (snapshot) tx.objectStore('sources').put(snapshot, key);
              table.put({ revision: expected + 1, state }, key);
            };
            tx.oncomplete = () => done();
            tx.onabort = () =>
              fail(
                new Error(
                  conflict
                    ? '该短剧已在其他标签页更新。为避免覆盖，已停止保存。请刷新查看最新进度。'
                    : '本机短剧存储不足或不可用，本次修改未保存。',
                ),
              );
          });
        },
      });
    };
  });
}

// The account database is authoritative. IndexedDB is a per-account recovery
// copy, never a source for overwriting a different database revision.
export async function openAccountProject(
  workspace,
  book,
  { fetcher = fetch, local = openProject, warn = () => {}, status = () => {} } = {},
) {
  const path = '/api/drama/projects/' + encodeURIComponent(book);
  const cache = await local(workspace, 'book:' + book).catch(() => null);
  const request = async (payload) => {
    const r = await fetcher(path + (payload ? '' : '?workspace=' + encodeURIComponent(workspace)), {
      method: payload ? 'PUT' : 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(45000),
      ...(payload
        ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspace, ...payload }) }
        : {}),
    });
    const packet = await r.json().catch(() => null);
    if (!r.ok || !Number.isSafeInteger(packet?.revision))
      throw new Error(packet?.message || '短剧数据库未连接。请刷新后重试。');
    return packet;
  };
  const remote = await request();
  let version = remote.revision,
    mirror = cache;
  const backup = cache?.state;
  const old = backup?.schema === 2 && !version && backup.imported && cache.snapshot;
  const retry = backup?.unsynced && backup.base === version;
  const state = retry ? backup.project : old ? backup : !version && backup?.schema === 1 ? backup : remote.state;
  let source = retry || old || (!version && backup?.schema === 1) ? cache.snapshot : remote.snapshot;
  let queue = Promise.resolve(),
    waiting = 0,
    mirroredSource;
  async function mirrorWrite(project, unsynced) {
    if (!mirror) return;
    try {
      await mirror.save({ base: version, project, unsynced }, mirroredSource === source ? undefined : source);
      mirroredSource = source;
    } catch {
      mirror = null;
      warn('本机备用副本无法写入，请以数据库同步状态为准。');
    }
  }
  async function write(state, snapshot) {
    if (snapshot !== undefined) source = snapshot;
    if (!version && snapshot === undefined) snapshot = source;
    await mirrorWrite(state, true);
    let reply;
    try {
      reply = await request({ revision: version, state, snapshot });
    } catch (error) {
      status('数据库未同步');
      throw new Error('短剧未同步至数据库。' + (mirror ? '已保留浏览器副本。' : '') + error.message);
    }
    version = reply.revision;
    await mirrorWrite(state, false);
    if (--waiting === 0) status('已同步至数据库');
  }
  const result = {
    state,
    snapshot: source,
    account: true,
    close: () => cache?.close?.(),
    get revision() {
      return version;
    },
    save(state, snapshot) {
      status('正在同步…');
      waiting++;
      queue = queue.then(() => write(state, snapshot));
      return queue;
    },
  };
  if (old || retry) await result.save(state, source);
  if (backup?.unsynced && !retry && version > backup.base && JSON.stringify(backup.project) !== JSON.stringify(remote.state))
    warn('账号已有更新版本。本机未同步的副本没有覆盖数据库，请核对进度。');
  return result;
}

export const statusLabels = {
  queued: '已排队',
  running: '后台生成中',
  pausing: '正在暂停',
  paused: '已暂停',
  failed: '生成失败',
  completed: '已完成',
  cancelled: '已结束',
};
export const activeJob = (job) => job && !['completed', 'cancelled'].includes(job.status);

export async function serverJobs(workspace, book, payload, fetcher = fetch) {
  const url = '/api/drama/jobs' + (payload ? '/' + encodeURIComponent(book) : '?workspace=' + encodeURIComponent(workspace));
  let response;
  try {
    response = await fetcher(url, {
      method: payload ? 'POST' : 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
      ...(payload
        ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspace, ...payload }) }
        : {}),
    });
  } catch {
    // A lost POST response does not tell us whether the job was accepted.
    // Reconcile with a read, never replay the command.
  }
  const data = await response?.json().catch(() => null);
  if (response?.ok && (payload ? data?.id : Array.isArray(data?.jobs))) return data;
  const status = response?.status;
  if (status === 401)
    throw Object.assign(new Error('登录已失效，请用原账号重新登录后回来查看进度。'), { connection: 'login' });
  if (!payload && status === 409)
    throw Object.assign(new Error('当前登录的书房已切换，请切回原账号后刷新进度。'), { connection: 'login' });
  if (payload && status >= 400 && status < 500 && status !== 408)
    throw new Error(data?.message || '后台未接受操作，请刷新任务状态。');
  const message = payload ? '未收到后台确认，正在核对任务状态。' : '暂时无法读取短剧后台，正在自动重连。';
  throw Object.assign(new Error(message), { connection: 'offline' });
}

// Clock skew between the server and this browser must not change the ETA.
// Only the server can advance confirmed steps.
export function jobClock(job, seconds = 0) {
  const p = job.progress;
  const live = ['running', 'pausing'].includes(job.status);
  const delta = live ? Math.max(0, (Date.parse(job.serverTime) - Date.parse(job.updatedAt)) / 1000 + seconds) : 0;
  const over = p.active && delta >= p.currentLeft;
  const eta =
    p.eta -
    (p.active ? p.currentLeft : 0) +
    (p.active ? Math.max(p.currentLeft - delta, over ? Math.max(10, delta * 0.2) : 0) : 0);
  return { elapsed: p.elapsed + delta, eta: Math.max(0, eta), over, live };
}

// A worker lease, streamed answer and committed checkpoint are distinct
// signals. Use the server clock for all of them, including after a reload.
export function jobActivity(job, seconds = 0) {
  const p = job.progress;
  const now = Date.parse(job.serverTime) + seconds * 1000;
  const age = (t) => Math.max(0, Math.floor((now - t) / 1000));
  const since = (n) => n < 2 ? '刚刚' : n + ' 秒前';
  const beats = job.workerAt ? age(Date.parse(job.workerAt)) : null;
  const stale = beats !== null && beats >= 45;
  const slow = seconds >= 12;
  const health = slow ? '正在重新核对后台状态' : stale ? '后台心跳延迟 · ' + beats + ' 秒'
    : beats == null ? '正在确认后台状态' : '后台在线 · 心跳 ' + since(beats);
  const list = job.activity || [];
  const chars = list.reduce((n, v) => n + v.chars, 0);
  const last = Math.max(0, ...list.map((v) => v.lastOutputAt || 0));
  const wait = last ? age(last) : list.length ? age(Math.min(...list.map((v) => v.startedAt))) : 0;
  const script = list.find((v) => v.kind === 'script');
  const prompts = list.length > 0 && list.every((v) => v.kind === 'prompts');
  const checking = list.length > 0 && list.every((v) => v.stage === 'checking');
  const quiet = !checking && wait >= 60;
  const lag = slow || stale;
  let title = '正在处理', detail = '', marker = '', fraction = null;
  if (list.length) {
    title = checking ? '正在校验模型结果' : chars ? '正在接收模型输出'
      : list.some((v) => v.stage === 'accepted') ? '模型已接收请求，等待首批输出' : '已发起模型调用';
    if (chars && !checking && script) title = '正在接收分镜草稿';
    if (chars && !checking && prompts) title = '正在接收视频提示词';
    if (script?.units) {
      marker = '草稿 ' + script.seconds + ' / ' + script.target + ' 秒';
      fraction = script.seconds / script.target;
      detail = '已收到 ' + script.units + ' 个剧情单元 · ' + script.cuts + ' 个镜头';
      if (script.through) detail += ' · 原文片段 ' + script.through + ' / ' + script.sources;
    } else if (prompts && chars) {
      const units = list.reduce((n, v) => n + v.units, 0);
      const target = list.reduce((n, v) => n + v.target, 0);
      marker = '本批 ' + units + ' / ' + target + ' 条';
      if (units) fraction = units / target;
      detail = '当前请求已返回 ' + units + ' 条完整提示词';
    }
    if (chars) detail += (detail ? ' · ' : '') + '已接收 ' + chars.toLocaleString('zh-CN') + ' 字符';
    else detail = '模型可能一次性返回全部结果。收到内容后会自动更新。';
  } else if (p.mediaId || Object.keys(p.mediaIds || {}).length) {
    title = '已提交远程任务';
    detail = '等待生成服务返回结果，完成后自动保存。';
  } else if (!p.remaining) {
    title = '正在保存结果';
  } else {
    detail = '完成当前步骤后自动保存。';
  }
  if (quiet) title = last ? '模型已有 ' + wait + ' 秒没有新输出' : '已等待首批输出至少 1 分钟';
  if (lag) title = slow ? '状态更新延迟' : '后台未按时报告心跳';
  const note = lag ? '暂时无法确认任务是否仍在运行，正在自动核对。请勿重复提交。'
    : quiet ? '暂时没有新的模型内容，仍在等待返回。请勿重复提交。'
      : script ? '草稿时长按收到的剧情单元统计，整集校验通过后保存。' : '';
  const signal = list.length ? (last ? '最近输出 · ' + since(wait) : '等待输出 · ' + wait + ' 秒') : '';
  return { title, detail, marker, fraction, health, signal, note, lag, quiet };
}
