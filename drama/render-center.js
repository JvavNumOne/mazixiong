import { icon } from './icons.js';
import { askAction } from './action-dialog.js';
import { timeText } from './mix-timeline.js';
import { musicNames } from './mix-library.js';
const active = (j) => ['queued', 'running', 'cancelling'].includes(j.status);
const labels = {
  queued: '排队中',
  running: '渲染中',
  completed: '已完成',
  failed: '导出失败',
  cancelled: '已取消',
  cancelling: '正在取消',
};
function el(tag, cls, ...content) {
  const n = document.createElement(tag);
  n.className = cls;
  n.append(...content.filter((x) => x != null));
  return n;
}
const action = (text, url, cls = 'secondary') => {
  const a = el('a', cls + ' filmLink', text);
  a.href = url;
  return a;
};
const endpoint = (book) => '/api/drama/projects/' + encodeURIComponent(book) + '/exports';
const timed = (seconds) =>
  seconds >= 60 ? Math.floor(seconds / 60) + ' 分 ' + Math.floor(seconds % 60) + ' 秒' : Math.ceil(seconds) + ' 秒';
// The preflight API returns increasing, one-based clip numbers.
export function segmentRanges(numbers) {
  const ranges = [];
  for (let i = 0; i < numbers.length; i++) {
    const start = numbers[i];
    while (numbers[i + 1] === numbers[i] + 1) i++;
    ranges.push(start === numbers[i] ? String(start) : start + '–' + numbers[i]);
  }
  return ranges.join('、');
}
export function renderCenter(shelf, changed = () => {}) {
  const query = '?workspace=' + encodeURIComponent(shelf.workspace);
  let jobs = [],
    message = '',
    lastRead = 0,
    preparing = '',
    submitting = false,
    interval;
  let error = '',
    counter = 0;
  const checked = new Map();
  async function request(url, body) {
    const r = await fetch(url, {
      method: body ? 'POST' : 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      signal: AbortSignal.timeout(60000),
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    const data = await r.json().catch(() => null);
    if (!r.ok || !data) throw Error(data?.message || '本机渲染服务未连接，请检查登录状态。');
    return data;
  }
  const link = (job) => 'drama.html?book=' + encodeURIComponent(job.book) +
    (job.movie ? '#cinema-export' : '&view=export&episode=' + (job.episode + 1));
  function item(j, detail) {
    const date = new Date(j.created).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    const title = shelf.books.find((b) => b.id === j.book)?.title || (j.movie ? '电影' : '短剧');
    const part = j.movie ? '整片 · ' + j.units + ' 个单元' : '第 ' + (j.episode + 1) + ' 集';
    const titleLine = (detail ? '' : title + ' · ') + part + ' · ' + date;
    const head = el(
      'div',
      'filmHead',
      el('strong', '', titleLine),
      el(
        'span',
        'tag ' + (j.status === 'completed' ? 'green' : j.status === 'failed' ? 'gold' : 'violet'),
        labels[j.status] + (active(j) ? ' ' + j.percent + '%' : ''),
      ),
    );
    const row = el('article', 'filmJob', head);
    const actions = el('div', 'inline');
    const base = endpoint(j.book) + '/' + j.id;
    if (active(j)) {
      const p = el('progress', 'filmProgress');
      p.max = 100;
      p.value = j.percent;
      p.setAttribute('aria-label', '本机渲染进度');
      const elapsed = (Date.now() - j.started) / 1000;
      const eta =
        j.status === 'running' && j.position > 1 && j.position < j.total && elapsed > 0
          ? ' · 预计剩余 ' + timed((elapsed * (j.total - j.position)) / j.position)
          : '';
      row.append(p, el('small', '', j.message + ' · ' + timeText(j.position) + ' / ' + timeText(j.total) + eta));
      const stop = el('button', 'secondary', '取消渲染');
      stop.type = 'button';
      stop.disabled = j.status === 'cancelling';
      stop.onclick = async () => {
        const accepted = await askAction({
          title: '取消本次渲染',
          subject: title + ' · ' + part,
          symbol: 'film',
          facts: [['提交时间', date], [j.movie ? '全片时长' : '整集时长', timeText(j.total)]],
          change: '取消后，本次渲染进度无法恢复。',
          keep: '原片、时间轴和之前导出的成片都会保留。',
          cancel: '继续渲染',
          accept: '取消渲染',
          destructive: true,
        });
        if (!accepted || !jobs.some((job) => job.id === j.id && ['queued', 'running'].includes(job.status))) return;
        stop.disabled = true;
        try {
          await request(base + '/cancel' + query, {});
          await refresh();
        } catch (e) {
          message = e.message;
          draw();
        }
      };
      actions.append(stop);
    } else if (j.status === 'completed') {
      row.append(
        el(
          'small',
          '',
          j.format.width +
            ' × ' +
            j.format.height +
            ' · ' +
            timeText(j.total) +
            ' · ' +
            (j.bytes / 1048576).toFixed(1) +
            ' MB · ' +
            ['内嵌字幕', '独立 SRT', '无字幕'][j.delivery] +
            (j.movie ? ' · ' + (j.score === 'none' ? '无配乐' : musicNames[j.score] || '分场配乐') : '') +
            (j.movie && j.reused ? ' · 复用 ' + j.reused + ' 个单元' : ''),
        ),
      );
      const preview = el('button', 'secondary', icon('play'), '播放成片');
      preview.type = 'button';
      preview.onclick = () => {
        const player = document.querySelector('#playerBtn');
        if (player?.dataset.play === 'true') player.click();
        const film = el('video', '');
        film.playsInline = true;
        film.controls = true;
        film.src = base + '/mp4' + query;
        const close = el('button', 'secondary', '关闭');
        const dialog = el('dialog', 'filmViewer', el('div', 'filmHead', el('strong', '', titleLine), close), film);
        dialog.setAttribute('aria-label', '播放成片');
        close.onclick = () => dialog.close();
        dialog.onclose = () => {
          film.pause();
          film.removeAttribute('src');
          film.load();
          dialog.remove();
        };
        film.onerror = () => {
          if (dialog.open) dialog.append(el('small', 'filmAlert', '无法读取成片，请检查登录状态和本机文件。'));
        };
        document.getElementById('inkbear').append(dialog);
        dialog.showModal();
        film.play().catch(() => {});
      };
      const download = action('下载 MP4', base + '/mp4' + query + '&download=1', 'primary');
      download.prepend(icon('download'));
      actions.append(preview, download);
      if (j.delivery === 1) actions.append(action('下载 SRT', base + '/srt' + query + '&download=1'));
    } else row.append(el('small', '', j.message));
    if (!detail) actions.prepend(action(j.movie ? '打开电影' : '打开本集', link(j)));
    if (actions.childElementCount) row.append(actions);
    return row;
  }
  function draw() {
    for (const mount of document.querySelectorAll('[data-film-list]')) {
      const detail = mount.dataset.filmList === 'episode';
      const list = jobs.filter(
        (j) => !detail || (j.book === mount.dataset.book && j.episode === Number(mount.dataset.episode)),
      );
      const working = list.filter(active),
        past = list.filter((j) => !active(j));
      const signature = JSON.stringify([error, lastRead > 0, list]);
      if (mount.filmSignature === signature && !working.length) continue;
      mount.filmSignature = signature;
      const expanded = mount.querySelector('details')?.open;
      mount.hidden = !detail && !list.length && !error;
      const nodes = [];
      if (error) nodes.push(el('small', 'filmAlert', error));
      if (!mount.hidden) {
        nodes.push(
          el(
            'div',
            'filmHead',
            el('h3', '', detail ? (mount.dataset.episode === '-1' ? '整片导出记录' : '导出记录') : '本机 MP4 导出'),
            el('small', '', working.length ? working.length + ' 个任务进行中' : list.length + ' 条记录'),
          ),
        );
        if (!list.length && detail && !error)
          nodes.push(el('small', '', lastRead ? '导出完成后，可在这里播放和下载成片。' : '读取导出记录…'));
        for (const job of [...working, ...past.slice(0, 2)]) nodes.push(item(job, detail));
        if (past.length > 2) {
          const history = el(
            'details',
            'filmHistory',
            el('summary', '', '更早的记录 · ' + (past.length - 2)),
            ...past.slice(2).map((j) => item(j, detail)),
          );
          history.open = !!expanded;
          nodes.push(history);
        }
      }
      mount.replaceChildren(...nodes);
    }
    for (const button of document.querySelectorAll('#startFilm,#startCinema')) {
      const movie = button.id === 'startCinema';
      const busy = jobs.some(
        (j) => active(j) && j.book === button.dataset.book && j.episode === Number(button.dataset.episode),
      );
      const note = document.querySelector(movie ? '#cinemaNote' : '#filmNote');
      note.textContent =
        preparing ||
        message ||
        error ||
        (busy ? '已在本机后台渲染，可以关闭页面。' :
          movie && button.dataset.block ? '补齐全部单元的视频后即可整片导出。' :
          movie ? '后台逐单元渲染并复用未变更的画面和混音。请保持本机服务运行。' :
          '按点击时的时间轴导出，后续编辑不会改变这次成片。');
      note.classList.toggle('filmAlert', !!(message || error));
      button.disabled = !!(busy || submitting || !lastRead || error || button.dataset.block);
      button.lastElementChild.textContent = busy ? '后台渲染中' : submitting ? '正在准备…' :
        movie ? '导出整片 MP4' : '导出整集 MP4';
    }
    changed();
  }
  async function refresh() {
    const id = ++counter;
    try {
      const data = await request('/api/drama/exports' + query);
      if (id !== counter) return;
      jobs = data.jobs;
      lastRead = Date.now();
      error = '';
    } catch {
      if (id !== counter) return;
      error = '渲染进度连接中断，正在重连。请勿重复提交。';
    }
    draw();
  }
  function start() {
    if (interval) return;
    refresh();
    interval = setInterval(() => {
      if (
        !document.hidden &&
        (jobs.some(active) ||
          error ||
          Date.now() - lastRead > 12000 ||
          document.querySelector('#startFilm,#startCinema,[data-film-list="all"]'))
      )
        refresh();
    }, 1800);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refresh();
    });
  }
  function list(book, episode) {
    const view = el('section', 'plate stack filmJobs');
    view.dataset.filmList = book ? 'episode' : 'all';
    if (book) {
      view.dataset.book = book;
      view.dataset.episode = episode;
    }
    queueMicrotask(draw);
    return view;
  }
  // Metadata only. No output files are created or model requests submitted.
  async function preflight(book, episode, revision, node, button) {
    const key = [book, episode, revision].join('/');
    const run = async () => {
      const check = await request(endpoint(book) + '/check' + query + '&episode=' + episode);
      if (check.missing.length)
        throw Error('无法读取第 ' + segmentRanges(check.missing) + ' 段，请检查本机视频和 FFmpeg。');
      return check;
    };
    button.dataset.block = 'checking';
    button.disabled = true;
    try {
      if (!checked.has(key)) checked.set(key, run());
      const check = await checked.get(key);
      const notes = [];
      if (check.silent.length) notes.push('第 ' + segmentRanges(check.silent) + ' 段没有原声音轨，仍保留配乐和音效。');
      if (check.mismatch.length) notes.push('第 ' + segmentRanges(check.mismatch) + ' 段将按时间轴截短或停在末帧。');
      node.classList.toggle('filmWarn', notes.length > 0);
      node.textContent = notes.join(' ') || '全部原片可用，已检查画面和原声音轨。';
      delete button.dataset.block;
    } catch (e) {
      checked.delete(key);
      node.classList.add('filmAlert');
      node.textContent = e.message + ' ';
      const retry = el('button', 'textBtn', '重新检查');
      retry.onclick = () => {
        node.textContent = '正在检查原片…';
        node.classList.remove('filmAlert');
        preflight(book, episode, revision, node, button);
      };
      node.append(retry);
    }
    draw();
  }
  async function submit(book, episode, build) {
    if (submitting || jobs.some((j) => active(j) && j.book === book && j.episode === episode)) return;
    submitting = true;

    message = '';
    preparing = '正在锁定当前时间轴，提交完成前请保持页面打开。';
    draw();
    try {
      const body = await build((i, total) => {
        preparing = '准备字幕图层 ' + i + ' / ' + total + ' · 请保持页面打开';
        draw();
      });
      preparing = '正在提交本机后台，请保持页面打开。';
      draw();
      const result = await request(endpoint(book) + query, { ...body, episode, requestId: crypto.randomUUID() });
      jobs = [result, ...jobs.filter((j) => j.id !== result.id)];
    } catch (e) {
      message = e.name === 'TimeoutError' || e.name === 'TypeError' ? '提交结果未确认，请先查看任务记录。' : e.message;
    } finally {
      submitting = false;
      preparing = '';
      draw();
      await refresh();
    }
  }
  return {
    workspace: shelf.workspace,
    start,
    submit,
    list,
    preflight,
    draw,
    count: () => jobs.filter(active).length,
    has: (book, ep) => jobs.some((j) => j.book === book && j.episode === ep && j.status === 'completed'),
  };
}
