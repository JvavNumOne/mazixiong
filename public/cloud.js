import { formatPoints, mountRecharge, paymentNames, pointChangeLabel } from './recharge.js';
import { icon } from './icons.js';

const emptyBase = () => ({ books: [] });
const copy = value => structuredClone(value);
const encode = encodeURIComponent;
const section = (book, chapter) => `/api/v1/books/${encode(book)}/chapters/${encode(chapter)}`;
let cachePromise;

function cache() {
  return cachePromise ||= new Promise((resolve, reject) => {
    const request = indexedDB.open('leafdraft-cloud', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('workspaces');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function storage(workspace, state) {
  const db = await cache();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('workspaces', state === undefined ? 'readonly' : 'readwrite');
    const store = tx.objectStore('workspaces');
    const request = state === undefined ? store.get(workspace) : state === null ? store.delete(workspace) : store.put(state, workspace);
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

export async function request(path, { method = 'GET', body, signal } = {}) {
  const response = await fetch(path, {
    method, signal, cache: 'no-store', credentials: 'same-origin',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(result?.message || '云端请求失败。');
    error.status = response.status;
    error.details = result?.details;
    throw error;
  }
  return result;
}

function dataOf(value, book) {
  const { id, _revision, _position, incomingDraftDigests, ...data } = value;
  if (book) {
    delete data.chapters;
    delete data.active;
  }
  else delete data.body;
  return data;
}
const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const sameChapter = (a, b) => a.body === b.body && equal(dataOf(a), dataOf(b));
const sameBook = (a, b) => equal(dataOf(a, true), dataOf(b, true));
const preferences = library => ({
  active: library.active, sourceBook: library.sourceBook,
  chapterByBook: Object.fromEntries(library.books.filter(book => book.active).map(book => [book.id, book.active])),
});

function differences(base, current) {
  const books = [];
  const chapters = [];
  const priorBooks = new Map(base.books.map(book => [book.id, book]));
  for (const [index, book] of current.books.entries()) {
    const prior = priorBooks.get(book.id);
    const data = dataOf(book, true);
    if (!prior || index !== prior._position || !equal(data, dataOf(prior, true))) {
      books.push({ id: book.id, data, position: index, expectedRevision: prior?._revision || 0 });
    }
    const priorChapters = new Map((prior?.chapters || []).map(chapter => [chapter.id, chapter]));
    for (const [position, chapter] of book.chapters.entries()) {
      const before = priorChapters.get(chapter.id);
      // The editor appends chapters. A partial directory after reconnecting
      // must never be interpreted as a request to renumber existing chapters.
      if (before && sameChapter(chapter, before)) continue;
      chapters.push({ bookId: book.id, id: chapter.id, position: before?._position ?? position,
        data: dataOf(chapter), body: chapter.body, expectedRevision: before?._revision || 0 });
    }
  }
  const selected = preferences(current);
  if (!books.length && !chapters.length && equal(selected, preferences(base))) return null;
  return { operationId: crypto.randomUUID(), books, chapters, preferences: selected };
}

function assignVersions(snapshot, versions) {
  for (const changed of versions.books) {
    const book = snapshot.books.find(item => item.id === changed.id);
    if (book) {
      book._revision = changed.revision;
      book._position = snapshot.books.indexOf(book);
    }
  }
  for (const changed of versions.chapters) {
    const book = snapshot.books.find(item => item.id === changed.bookId);
    const chapter = book?.chapters.find(item => item.id === changed.id);
    if (chapter) {
      chapter._revision = changed.revision;
      chapter._position ??= book.chapters.indexOf(chapter);
    }
  }
}

// Keep the editor's object references. If the author has typed since the
// last sync, also keep the original revision for optimistic conflict checks.
function adopt(local, before, remote, book = false) {
  if (!before || remote._revision < before._revision) return;
  const same = book ? sameBook : sameChapter;
  if (!same(local, before) && !same(local, remote)) return;
  const fields = book ? { ...dataOf(remote, true), _revision: remote._revision } : remote;
  for (const key of Object.keys(dataOf(before, book))) {
    if (!Object.hasOwn(fields, key)) {
      delete before[key];
      delete local[key];
    }
  }
  Object.assign(local, fields);
  Object.assign(before, copy(fields));
}

function mergeBook(present, old, incoming) {
  adopt(present, old, incoming, true);
  const locals = new Map(present.chapters.map(c => [c.id, c]));
  const originals = new Map(old.chapters.map(c => [c.id, c]));
  const chapters = [], baseline = [];
  for (const remote of incoming.chapters) {
    const local = locals.get(remote.id), before = originals.get(remote.id);
    if (local && before && remote !== before) adopt(local, before, remote);
    chapters.push(local || remote);
    if (before || !local) baseline.push(before || copy(remote));
    locals.delete(remote.id);
    originals.delete(remote.id);
  }
  // Unpublished chapters stay in the editor, outside the saved baseline.
  present.chapters = chapters.concat([...locals.values()]);
  old.chapters = baseline.concat([...originals.values()]);
  return present;
}

export async function events(id, onPacket, signal, after = 0) {
  let cursor = after || 0;
  let retries = 0;
  while (!signal?.aborted) {
    // The server sends a heartbeat every 12s. A suspended tab may keep a
    // dead connection open forever. Resume from the last applied packet.
    const idle = new AbortController();
    const connection = signal ? AbortSignal.any([idle.signal, signal]) : idle.signal;
    let timer;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => idle.abort(), 60_000);
    };
    try {
      arm();
      const response = await fetch(`/api/v1/writing-runs/${encode(id)}/events?after=${cursor}`, {
        signal: connection, credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'text/event-stream' },
      });
      if (!response.ok) {
        const error = new Error((await response.json().catch(() => null))?.message || '无法读取创作任务。');
        error.status = response.status;
        throw error;
      }
      let buffer = '';
      for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
        arm();
        buffer += chunk;
        let end;
        while ((end = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const lines = frame.split('\n');
          const sequence = Number(lines.find(line => line.startsWith('id: '))?.slice(4) || 0);
          const data = lines.find(line => line.startsWith('data: '));
          if (!data || (sequence && sequence <= cursor)) continue;
          await onPacket(JSON.parse(data.slice(6)));
          if (sequence) cursor = sequence;
          retries = 0;
        }
      }
      const run = await request(`/api/v1/writing-runs/${encode(id)}`, { signal: connection });
      if (!['queued', 'running'].includes(run.state)) return run;
    } catch (error) {
      if (signal?.aborted || error.status >= 400 && error.status < 500 || ++retries > 3) throw error;
    } finally {
      clearTimeout(timer);
    }
    await new Promise(resolve => setTimeout(resolve, 600 + 400 * retries));
  }
}

export async function openCloud() {
  let session;
  try { session = await request('/api/v1/session'); }
  catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
  if (!session?.online) return null;
  if (!session.authenticated) {
    const dialog = document.getElementById('cloud-login');
    document.getElementById('app').inert = true;
    document.getElementById('oidc-login').hidden = !session.oidcEnabled;
    const form = document.getElementById('account-form');
    const login = document.getElementById('account-login-tab');
    const register = document.getElementById('account-register-tab');
    const submit = form.querySelector('button[type=submit]');
    const error = document.getElementById('cloud-login-error');
    const gift = document.getElementById('signup-points-note');
    gift.querySelector('strong').textContent = formatPoints(session.signupPoints ?? 100);
    const visibility = document.getElementById('password-visibility');
    const action = document.getElementById('login-action-label');
    let creating = false;
    function reveal(visible) {
      form.elements.password.type = visible ? 'text' : 'password';
      visibility.title = visible ? '隐藏密码' : '显示密码';
      visibility.setAttribute('aria-label', visibility.title);
      visibility.innerHTML = icon(visible ? 'eye-off' : 'eye');
    }
    visibility.addEventListener('click', () => reveal(form.elements.password.type === 'password'));
    function select(mode) {
      creating = mode;
      login.hidden = !mode;
      register.hidden = mode;
      document.getElementById('cloud-login-title').textContent = mode ? '创建账号' : '欢迎回来';
      document.getElementById('login-tagline').textContent = mode ? '开启你的私人创作空间' : '登录码字熊，继续你的故事';
      document.getElementById('join-hint').textContent = mode ? '已有账号？' : '还没有账号？';
      gift.hidden = !mode;
      reveal(false);
      document.getElementById('username-hint').hidden = !mode;
      form.elements.username.placeholder = mode ? '请输入 3–32 个字符' : '请输入账号';
      form.elements.password.placeholder = mode ? '至少 8 个字符' : '请输入密码';
      form.elements.password.autocomplete = mode ? 'new-password' : 'current-password';
      form.elements.password.minLength = mode ? 8 : 0;
      action.textContent = mode ? '注册并登录' : '登录书房';
      error.textContent = '';
      form.elements.username.focus();
    }
    login.addEventListener('click', () => select(false));
    register.addEventListener('click', () => select(true));
    dialog.showModal();
    dialog.addEventListener('cancel', event => event.preventDefault());
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = login.disabled = register.disabled = true;
      submit.setAttribute('aria-busy', 'true');
      action.textContent = creating ? '正在创建账号…' : '正在登录…';
      error.textContent = '';
      const unavailable = creating
        ? '未能确认注册结果，请检查网络和码字熊服务。连接恢复后，可先用此账号登录。'
        : '暂时无法登录，请检查网络和码字熊服务后重试。';
      try {
        const result = await request(creating ? '/api/v1/auth/register' : '/api/v1/auth/login', {
          method: 'POST', body: Object.fromEntries(new FormData(form)),
          signal: AbortSignal.timeout(15_000),
        });
        if (result?.accessToken) location.reload();
        else error.textContent = unavailable;
      } catch (problem) {
        if (creating && problem.status === 409) {
          error.textContent = '该账号已注册。如果是你的账号，请点下方「返回登录」，也可以换个账号注册。';
        } else {
          error.textContent = problem.status >= 400 && problem.status < 500 ? problem.message : unavailable;
        }
      } finally {
        submit.disabled = login.disabled = register.disabled = false;
        submit.removeAttribute('aria-busy');
        action.textContent = creating ? '注册并登录' : '登录书房';
      }
    });
    return new Promise(() => {});
  }

  const next = new URLSearchParams(globalThis.location?.search);
  if (next.get('open') === 'cinema') {
    const target = new URL('/cinema.html', location.origin);
    for (const key of ['book','work','reference','source','owner','classic']) if(next.has(key)) target.searchParams.set(key,next.get(key));
    target.hash = location.hash;
    location.replace(target.href);
    return new Promise(() => {});
  }
  const workspace = session.user.workspace;
  const tabKey = 'leafdraft-cloud-tab';
  const tab = sessionStorage.getItem(tabKey) || crypto.randomUUID();
  sessionStorage.setItem(tabKey, tab);
  const draftKey = `${workspace}/${tab}`;
  const [remote, pendingCache] = await Promise.all([request('/api/v1/library'), storage(draftKey).catch(() => null)]);
  let base = pendingCache?.base || remote || emptyBase();
  let pending = pendingCache?.pending || null;
  const initial = pendingCache?.local || remote;
  if (!pendingCache) {
    for (const book of initial.books) book.active = initial.chapterByBook?.[book.id] || book.active;
  } else {
    // Old tabs could queue a resave of chapter 32 at index 22 after missing
    // chapters 23–31. Rebuild that operation from the cached edits, never
    // replay its stale indexes. Keep normal idempotent retries intact.
    if (pending?.operation.chapters.some(change => {
      const before = base.books.find(b => b.id === change.bookId)?.chapters.find(c => c.id === change.id);
      return before && before._position !== change.position;
    })) pending = null;
    if (!pending) for (const incoming of remote.books) {
      const old = base.books.find(b => b.id === incoming.id);
      const present = initial.books.find(b => b.id === incoming.id);
      if (old && present) mergeBook(present, old, incoming);
    }
  }
  let serial = Promise.resolve();
  let cacheSerial = Promise.resolve();
  function separate(action) {
    const task = serial.then(action);
    serial = task.catch(() => {});
    return task;
  }
  function stage(library) {
    const record = { local: copy(library), base: copy(base), pending: pending && copy(pending) };
    cacheSerial = cacheSerial.catch(() => {}).then(() => storage(draftKey, record));
    return cacheSerial;
  }
  async function flush(library) {
    return separate(async () => {
      if (!pending) {
        const snapshot = copy(library);
        const operation = differences(base, snapshot);
        if (!operation) {
          await cacheSerial.catch(() => {});
          await storage(draftKey, null).catch(() => {});
          return;
        }
        pending = { operation, snapshot };
      }
      for (;;) {
        await stage(library).catch(() => {});
        let response;
        try { response = await request('/api/v1/library/sync', { method: 'POST', body: pending.operation }); }
        catch (error) {
          if (error.status === 409) pending = null;
          await stage(library).catch(() => {});
          throw error;
        }
        assignVersions(pending.snapshot, response);
        assignVersions(library, response);
        base = pending.snapshot;
        pending = null;
        const snapshot = copy(library);
        const next = differences(base, snapshot);
        if (!next) break;
        pending = { operation: next, snapshot };
      }
      await cacheSerial.catch(() => {});
      await storage(draftKey, null).catch(() => {});
    });
  }

  function remember(saved) {
    const book = base.books.find(book => book.id === saved.bookId);
    const chapter = book?.chapters.find(chapter => chapter.id === saved.id);
    if (chapter) Object.assign(chapter, { body: saved.body, _revision: saved.revision });
  }

  async function settle(run, visible, library, pause, adopt = false) {
    return separate(async () => {
      const info = await request(`/api/v1/writing-runs/${encode(run)}/${pause ? 'pause' : 'commit'}`, {
        method: 'POST', body: { visible, operationId: crypto.randomUUID() },
      });
      const saved = info.saved;
      if (saved) {
        remember(saved);
        const chapter = library.books.find(book => book.id === saved.bookId)?.chapters.find(chapter => chapter.id === saved.id);
        if (chapter) {
          chapter._revision = saved.revision;
          if (adopt) chapter.body = saved.body;
        }
      }
      await stage(library).catch(() => {});
      return info;
    });
  }

  function hasLocalEdits(library, id, chapterId) {
    const present = library.books.find(b => b.id === id);
    if (!present) return false;
    const old = base.books.find(b => b.id === id);
    if (!old) return true;
    if (chapterId) {
      const local = present.chapters.find(c => c.id === chapterId);
      const before = old.chapters.find(c => c.id === chapterId);
      return !!local && (!before || !sameChapter(local, before));
    }
    if (!sameBook(present, old)) return true;
    const originals = new Map(old.chapters.map(c => [c.id, c]));
    return present.chapters.some(c => !originals.has(c.id) || !sameChapter(c, originals.get(c.id)));
  }

  async function catchUp(present, old, latest) {
    // The book endpoint returns the chapter directory without bodies. Only
    // fetch missing or newer text. Commit the batch after every read succeeds.
    const incoming = await request(`/api/v1/books/${encode(old.id)}`);
    const known = new Map(old.chapters.map(c => [c.id, c]));
    if (latest) known.set(latest.id, latest);
    const missing = [];
    for (const [i, entry] of incoming.chapters.entries()) {
      const prior = known.get(entry.id);
      if (prior && prior._revision === entry._revision && prior._position === entry._position) incoming.chapters[i] = prior;
      else missing.push(i);
    }
    for (let i = 0; i < missing.length; i += 4) {
      await Promise.all(missing.slice(i, i + 4).map(async index => {
        incoming.chapters[index] = await request(section(old.id, incoming.chapters[index].id));
      }));
    }
    return mergeBook(present, old, incoming);
  }

  async function refresh(library, id, chapterId) {
    return separate(async () => {
      const old = base.books.find(book => book.id === id);
      const present = library.books.find(book => book.id === id);
      if (!present || !old) return null;
      if (pending) throw Object.assign(new Error('本机编辑待同步，请在保存后重新连接。'), { status: 409 });
      if (!chapterId) return catchUp(present, old);
      const path = `/api/v1/books/${encode(id)}/writing-update/${encode(chapterId)}?revision=${old._revision}`;
      const { book: incoming, chapter: remote } = await request(path);
      const position = remote._position;
      const local = present.chapters[position], before = old.chapters[position];
      const append = position === present.chapters.length && position === old.chapters.length &&
        !present.chapters.some(item => item.id === remote.id);
      if (!append && (local?.id !== remote.id || before?.id !== remote.id)) return catchUp(present, old, remote);
      if (incoming) adopt(present, old, incoming, true);
      if (append) {
        present.chapters.push(remote);
        old.chapters.push(copy(remote));
      } else adopt(local, before, remote);
      return present;
    });
  }

  return {
    initial, user: session.user, stage, flush, settle, refresh, hasLocalEdits,
    refreshBook: (library, id) => refresh(library, id),
    request,
    start(book, chapter, kind, input, extra = {}) {
      return request('/api/v1/writing-runs', { method: 'POST', body: {
        operationId: crypto.randomUUID(), bookId: book.id, chapterId: chapter.id, kind, input, ...extra,
        expectedRevision: chapter._revision, expectedBookRevision: book._revision,
      } });
    },
    runs: book => request(`/api/v1/books/${encode(book)}/runs`),
    sources: book => request(`/api/v1/books/${encode(book)}/sources`),
    source: (book, id) => request(`/api/v1/books/${encode(book)}/sources/${encode(id)}`),
    switchSource: (book, id, enabled) => request(`/api/v1/books/${encode(book)}/sources/${encode(id)}`, { method: 'PATCH', body: { enabled } }),
    removeSource: (book, id) => request(`/api/v1/books/${encode(book)}/sources/${encode(id)}`, { method: 'DELETE' }),
    async addSource(book, file, text) {
      const path = `/api/v1/books/${encode(book)}/sources`;
      let source;
      try { source = await request(path, { method: 'POST', body: { title: file.name, size: file.size } }); }
      catch (error) {
        if (error.status !== 503) throw error;
        return request(path, { method: 'POST', body: { title: file.name, text } });
      }
      const uploaded = await fetch(source.uploadUrl, { method: 'PUT', body: file, headers: { 'Content-Type': 'application/octet-stream' } });
      if (!uploaded.ok) throw new Error('原文件上传失败。');
      return request(`${path}/${encode(source.id)}/complete-upload`, { method: 'POST', body: {} });
    },
    versions: (book, chapter) => request(`${section(book, chapter)}/revisions`),
    version: (book, chapter, revision) => request(`${section(book, chapter)}/revisions/${revision}`),
    async restore(book, chapter, revision) {
      const result = await request(`${section(book.id, chapter.id)}/revisions/${revision}/restore`, {
        method: 'POST', body: { expectedRevision: chapter._revision, operationId: crypto.randomUUID() },
      });
      const record = base.books.find(item => item.id === book.id);
      const current = record?.chapters.find(item => item.id === chapter.id);
      if (current) Object.assign(current, copy(result.chapter));
      if (record) Object.assign(record, { _revision: result.book.revision, hooks: copy(result.book.hooks) });
      Object.assign(book, { _revision: result.book.revision, hooks: result.book.hooks });
      return result.chapter;
    },
  };
}

export function runPackets(id, signal) {
  const control = new AbortController();
  const combined = signal ? AbortSignal.any([control.signal, signal]) : control.signal;
  let closed = false;
  return new ReadableStream({
    start(stream) {
      events(id, packet => { if (!closed) stream.enqueue(packet); }, combined).then(
        () => { if (!closed) stream.close(); },
        error => { if (!closed) stream.error(error); },
      );
    },
    cancel() { closed = true; control.abort(); },
  });
}

export function mountPoints(cloud, logout) {
  const buttons = [...document.querySelectorAll('[data-points]')];
  const dialog = document.getElementById('points-dialog');
  const list = document.getElementById('points-list');
  const notice = document.getElementById('points-notice');
  const more = document.getElementById('points-more');
  const labels = {
    generate: '正文生成 / 规划', review: '小节核对', 'auto-chapter': '章节规划',
    blueprint: '新书蓝图', companion: '小书童对话', 'chapter-assessment': '完章检查', drama: '短剧创作',
  };
  const symbols = document.getElementById('wallet-symbols').content;
  const timestamp = new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
  let before;
  let pending;
  let renderedEntries;
  const node = (tag, text) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    return element;
  };
  function row(entry, expanded) {
    const item = node('li');
    const recharge = entry.kind === 'recharge';
    const name = entry.kind === 'adjustment' ? '后台调整' : recharge ? `${paymentNames[entry.channel]}充值` : entry.kind === 'signup' ? '注册赠送' : labels[entry.action] || '模型调用';
    const change = pointChangeLabel(entry);
    item.dataset.kind = entry.kind;
    const hasDetail = !['signup', 'adjustment'].includes(entry.kind);
    const summary = node(hasDetail ? 'summary' : 'div');
    summary.className = 'wallet-row';
    const badge = node('span');
    badge.className = 'wallet-badge';
    const symbol = symbols.querySelector(`[data-kind="${entry.kind === 'adjustment' ? 'signup' : entry.kind}"]`);
    if (symbol) badge.append(symbol.cloneNode(true));
    const title = node('span');
    const at = new Date(entry.createdAt);
    const time = node('time', timestamp.format(at));
    time.dateTime = entry.createdAt;
    time.title = at.toLocaleString('zh-CN');
    title.append(node('strong', name), time);
    const value = node('span');
    value.className = 'wallet-change';
    value.append(node('strong', change), node('small', '余额 ' + formatPoints(entry.balance)));
    summary.append(badge, title, value);
    if (!hasDetail) {
      item.append(summary);
      return item;
    }
    const details = node('details');
    details.dataset.key = [entry.createdAt, entry.kind, entry.balance].join('/');
    details.open = expanded.has(details.dataset.key);
    const extra = node('div');
    extra.className = 'wallet-breakdown';
    if (recharge) {
      const reference = node('span', '订单号　');
      reference.append(node('code', entry.orderId));
      extra.append(node('span', `充值金额　¥${entry.amountFen / 100}`), reference);
    } else if (entry.tokens) {
      const { cached, uncached, output } = entry.tokens;
      extra.append(node('span', `${entry.model} · ${entry.period === 'peak' ? '高峰' : '空闲'}时段`),
        node('span', `输入 ${cached + uncached}（缓存 ${cached}） · 输出 ${output} tokens`));
    } else if (entry.state === 'unreported') {
      extra.append(node('span', '供应商未返回完整用量'));
    }
    details.append(summary, extra);
    item.append(details);
    return item;
  }
  async function refresh(append = false, opened = false) {
    if (pending) return pending;
    pending = (async () => {
      try {
        const current = await cloud.request('/api/v1/points' + (append && before ? `?before=${encode(before)}` : opened ? '?view=detail' : ''));
        const available = formatPoints(current.available);
        for (const button of buttons) {
          button.querySelector('[data-points-value]').textContent = available;
          button.title = `可用 ${available} 积分，查看明细和充值`;
          button.setAttribute('aria-label', button.title);
        }
        const balance = document.getElementById('points-balance');
        const [integer, decimal] = formatPoints(current.balance).split('.');
        balance.classList.toggle('wallet-long-value', integer.length > 4);
        balance.replaceChildren(node('span', integer), node('span', '.' + decimal), node('span', ' 积分'));
        const held = document.getElementById('points-held');
        held.hidden = Number(current.held) === 0;
        held.replaceChildren(node('span', `结算预留 ${formatPoints(current.held)}`), node('span', `当前可用 ${available}`));
        const model = document.getElementById('model-state');
        notice.textContent = Number(current.available) <= 0
          ? (model?.hasAttribute('data-codex') ? '当前使用本机 Codex 额度，不扣码字熊积分。' : '平台模型可用积分不足，使用个人 API Key 不扣码字熊积分。')
          : '';
        if (dialog.open) {
          // Leave a reader's expanded receipt and scroll position intact during background refreshes.
          const fingerprint = JSON.stringify(current.entries);
          if (append || fingerprint !== renderedEntries) {
            const expanded = new Set([...list.querySelectorAll('details[open]')].map(item => item.dataset.key));
            const rows = current.entries.map(entry => row(entry, expanded));
            if (append) list.append(...rows);
            else list.replaceChildren(...(rows.length ? rows : [node('li', '暂无积分明细')]));
            renderedEntries = append ? undefined : fingerprint;
          }
          before = current.nextBefore;
          more.hidden = !before;
        }
      } catch (error) {
        if (dialog.open) notice.textContent = error.message;
      }
    })();
    try { await pending; } finally { pending = null; }
  }
  const account = document.getElementById('points-account');
  account.title = account.textContent = cloud.user.username || cloud.user.email || '';
  document.getElementById('points-logout').addEventListener('click', logout);
  mountRecharge(cloud, async () => {
    if (pending) await pending;
    await refresh();
    list.scrollTop = 0;
  });
  for (const button of buttons) {
    button.hidden = false;
    button.addEventListener('click', async () => {
      dialog.showModal();
      renderedEntries = undefined;
      list.replaceChildren(node('li', '正在读取积分明细…'));
      if (pending) await pending;
      refresh(false, true);
    });
  }
  more.addEventListener('click', () => refresh(true));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  setInterval(() => {
    if (!document.hidden && (more.hidden || !dialog.open)) refresh();
  }, 6000);
  refresh();
  return refresh;
}
