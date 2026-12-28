import { projectDefaults } from './project-defaults.js';
import { localMovieBooks, unitName } from './cinema-bridge.js';
import { cinemaExport } from './cinema-export.js';
import {
  requestDrama,
  appearsIn,
  referenceBatch,
  referenceFile,
  referenceVersion,
  pendingReferences,
  referencePlan,
  maxImageConcurrency,
  taskPlan,
  segmentOptions,
  sectionLabels, endingScene,
  feasibleCounts,
  scriptLock,
  tracker,
  analysisProgress,
  promptCalls,
  duration,
  maxTextConcurrency,
} from './adaptation.js';
import {
  adaptation,
  signatureFor,
  exportAnalysis,
  restoreAnalysis,
  undoOrganization,
  assetIds,
  episodeAssets,
  mediaKind,
  referenceInput,
  drawingStyle, portraitOptions, portraitLinks, imageGroups,
  runReferenceBatch,
  shotAssets,
  bindImage, imageTarget,
  assetsInUse,
  selectedFile,
  currentPrompt,
  markStale,
  scriptSettings, scriptNumber, nextScriptNumber, scriptVersions, switchScript,
  mergeInfo, mergeScript,
  mediaDefaults,
  validateProfile,
} from './production.js';
import { episodeLibrary, reuseEpisodePictures } from './episode-library.js';
import {
  roleName, voiceFor, voiceSupport, voicePlan, voiceNote, bindVoice, voiceCost,
  voiceSelection, selectVoice, validVoicePeriod, speakerLook,
} from './voices.js';
import { existingRecordings, decodeSample, sampleWindow, uploadSample } from './voice-editor.js';
import { samplePlayer } from './voice-player.js';
import { mediaUrl, checkLocal, generateLocal, localModels, chooseModel, readWorkflow } from './comfy.js';
import {
  projectFormat,
  formatLabel,
  imageSize,
  resolutions,
  videoBatch,
  movieVideoBatch,
  previousShot,
  videoPrompt,
  previewVodShot,
  shotReferences,
  continuousShot,
  needsPrevious,
} from './output.js';
import {
  vodPresets,
  vodRule,
  applyVideoPreset,
  videoBounds,
  videoError,
  feeEstimate, portraitSupport, portraitRate,
  projectVideo,
  usesVideo,
  continuationFee,
} from './vod.js';
import { uploadReference } from './uploads.js';
import { icon } from './icons.js';
import { timelinePanel, timeText, lanesFor, poster as posterFrame } from './mix-timeline.js';
import {
  mixLibrary,
  musicNames,
  musicOf,
  musicName,
  effectsOf,
  audioClips,
  placeEffect,
  scheduleClips,
} from './mix-library.js';
import { musicBed, seamAt, renderFps } from './render-plan.js';
import { realCues, trackOf, editCaption } from './caption-sync.js';
import { captionTools } from './caption-review.js';
import { captionLayers } from './film-caption.js';
import { chapterDesk, chapterUrl, switchNovel, coverTone } from './chapter-desk.js';
import { renderCenter } from './render-center.js';
import { askAction } from './action-dialog.js';
import { captionBox, captionPresets, captionConfig } from './caption-box.js';
import { demo } from './demo.js';
import { readShelf, fromBook } from './source.js';
import { openProject, openAccountProject, statusLabels, activeJob, serverJobs, jobClock, jobActivity } from './store.js';
import { suggested, subtitles, sourceRange, splitClip, mergeClips } from './timeline.js';
import { sr, audioSecond, newTrack, score, wind, sfx, panIn } from './sound.js';

const root = document.getElementById('inkbear');
const $ = (id) => root.querySelector('#' + id);
const query = new URLSearchParams('demo=ready');
const isDemo = true;

function showWarning(text) {
  const alert = $('storage-warning');
  alert.hidden = false;
  alert.textContent = text;
}

const desktopOrigin = 'http://127.0.0.1:4174';
const accountOrigin = 'http://127.0.0.1:4187';
const canTransfer = location.origin === desktopOrigin && !isDemo;
function sourceBook(id, metadata) {
  return {
    id,
    chapters: [],
    frozen: true,
    title: metadata.title,
    genre: metadata.genre,
    premise: metadata.premise,
    world: metadata.world,
    movieBookId: metadata.movieBookId,
  };
}

// Only opened by the explicit transfer control. No manuscripts in URLs,
// cookies, cross-origin requests, general-purpose file pickers or messages to '*'.
function offerTransfer(book) {
  const target = window.open(accountOrigin + '/mazixiong/drama.html?receive=local', '_blank');
  if (!target) {
    showWarning('请允许此站点弹出账号版工作台。');
    return;
  }
  const receive = async (event) => {
    if (event.origin !== accountOrigin || event.source !== target || event.data !== 'drama:read') return;
    let saved;
    try {
      saved = await openProject('local', 'book:' + book.id);
      const state = saved.state;
      if (!saved.snapshot || (!state?.pending && !state?.bible)) throw new Error();
      const source = fromBook(book, saved.snapshot, { manuscriptOnly: true });
      const analysis = await exportAnalysis(state, source);
      const metadata = { title: source.title, genre: source.genre, premise: source.premise, world: source.world };
      target.postMessage(
        { type: 'drama:transfer', analysis, snapshot: { ...saved.snapshot, originBook: metadata } },
        accountOrigin,
      );
    } catch {
      target.postMessage({ type: 'drama:missing' }, accountOrigin);
    } finally {
      saved?.close();
    }
  };
  window.addEventListener('message', receive);
  const watch = setInterval(() => {
    if (target.closed) {
      clearInterval(watch);
      window.removeEventListener('message', receive);
    }
  }, 30000);
}

function receiveTransfer(shelf) {
  const sender = window.opener;
  if (!sender || location.origin !== accountOrigin || shelf.workspace === 'local')
    throw new Error('请在本机版全剧设定中点击「同步至账号版」。');
  $('jobs').hidden = true;
  $('page').replaceChildren(pageTitle('从本机版接续分析'), txt('正在读取本机版已保存的进度…'));
  let owner,
    store,
    project,
    state,
    key,
    source,
    receiving = false,
    saving = false,
    timer,
    stamp = 0;
  const count = (a) => (a.bible ? Number.MAX_SAFE_INTEGER : Object.keys(a.cache || {}).length);
  const countState = () => (state?.bible ? Number.MAX_SAFE_INTEGER : Object.keys(state?.pending?.cache || {}).length);
  const ask = () => {
    if (sender.closed) {
      clearInterval(timer);
      showWarning('本机接收窗口已关闭，已同步的结果仍保存在数据库。');
      return;
    }
    sender.postMessage('drama:read', desktopOrigin);
  };
  const present = () => {
    const has = !!state?.imported;
    const view = has ? state : { ids: project.available, pending: { cache: source.analysis.cache } };
    const p = analysisProgress(view, project);
    const completed = has ? !!state.bible : !!source.analysis.bible;
    const label = completed
      ? '全剧分析已完成'
      : '原文 ' + p.reads + ' / ' + p.groups + ' 批 · 汇总 ' + p.unified + ' / ' + p.merges + ' 次';
    const open = primary('打开已保存的项目', 'viewStored');
    open.onclick = () => location.replace('/mazixiong/drama.html?book=' + encodeURIComponent(key));
    const sync = primary('保存并接收后续批次', 'storeIncoming', 'check');
    sync.onclick = () => {
      receiving = true;
      sync.disabled = true;
      copy();
    };
    $('page').replaceChildren(
      pageTitle('从本机版接续分析', '当前账号 · ' + shelf.user),
      plate(
        bar(h2(project.title), tag(project.available.length + ' 章', 'violet')),
        h(label),
        meter(completed ? 1 : (p.reads + p.unified) / (p.groups + p.merges)),
        hint(
          has
            ? '已同步至账号数据库。原文快照、改编要求和分析结果仅用于本短剧项目。'
            : '将已选正文、改编要求和分析结果存为本账号的独立短剧项目。不会更改小说书架。',
          'green',
          'shield-check',
        ),
        receiving && !completed
          ? sm('每 30 秒接收一次本机新增结果。请保留两个同步窗口。打开项目或关闭此页将停止接收，原任务不受影响。')
          : null,
        sm('此页不会调用模型。原任务仍在运行时，请勿在账号版重复启动分析。'),
        foot(has ? open : null, receiving || (completed && has) ? null : sync),
      ),
    );
  };
  const copy = async () => {
    if (saving) return;
    saving = true;
    try {
      if (count(source.analysis) > countState()) {
        const next = state ? structuredClone(state) : null;
        if (next?.pending && next.pending.signature !== signatureFor(next, project))
          throw new Error('账号版的改编要求已经修改，请先核对。');
        const target = next || makeInitial();
        await restoreAnalysis(source.analysis, target, project);
        if (next?.pending && next.pending.signature !== signatureFor(target, project))
          throw new Error('改编要求不一致，未覆盖账号版设置。');
        await store.save(target, state ? undefined : source.snapshot);
        state = target;
      }
      if (!timer && !state.bible) timer = setInterval(ask, 30000);
      if (state.bible) clearInterval(timer);
      present();
    } catch (err) {
      clearInterval(timer);
      showWarning(err.message);
    } finally {
      saving = false;
    }
  };
  function makeInitial() {
    // Reuse the regular project defaults, including editing and voice settings.
    return { ...initialProject(project), imported: true, page: 'global' };
  }
  window.addEventListener('message', async (event) => {
    if (event.source !== sender || event.origin !== desktopOrigin || saving) return;
    if (event.data?.type === 'drama:missing') {
      showWarning('当前书籍没有可读取的分析结果。');
      return;
    }
    if (event.data?.type !== 'drama:transfer') return;
    try {
      const { analysis, snapshot } = event.data;
      const id = 'snapshot.' + analysis.source;
      if (key && key !== id) throw new Error('本机已切换项目，停止接收。');
      if (!key) {
        key = id;
        owner = sourceBook(id, snapshot.originBook);
        store = await openAccountProject(shelf.workspace, key, { warn: showWarning });
        project = fromBook(owner, snapshot, { manuscriptOnly: true });
        state = store.state;
      }
      source = { analysis, snapshot };
      stamp = Date.now();
      if (receiving) await copy();
      else present();
    } catch (error) {
      clearInterval(timer);
      showWarning(error.message);
    }
  });
  ask();
  setTimeout(() => {
    if (!stamp) showWarning('未收到本机进度，请返回本机版重新点击同步。');
  }, 12000);
}

const initialProject = (project) => projectDefaults(project, isDemo);

function taskSummary(job) {
  const p = job.progress;
  if (['running', 'pausing'].includes(job.status)) {
    const live = jobActivity(job);
    if (live.quiet || live.lag || (!p.completed && !live.marker)) return live.title;
    if (live.marker && p.total === 1 && !p.completed) return live.marker;
  }
  if (job.status === 'queued') return '排队中';
  return p.completed + ' / ' + p.total + ' 步已保存';
}
async function readProjects(shelf) {
  const response = await fetch('/api/drama/projects?workspace=' + encodeURIComponent(shelf.workspace), {
    cache: 'no-store',
  });
  if (response.status === 401)
    throw Object.assign(new Error('登录已失效，请用原账号重新登录后回来查看进度。'), { connection: 'login' });
  if (!response.ok) throw new Error('短剧后台暂时无法连接，请稍后重新加载。');
  const { books, projects = [] } = await response.json();
  for (const { id, metadata } of books)
    if (!shelf.books.some((item) => item.id === id)) shelf.books.push(sourceBook(id, metadata));
  shelf.projects = projects.filter((p) => shelf.books.some((b) => b.id === p.id));
}

// A book is only opened on a deliberate selection. Browsing the library
// cannot change a project cursor, create a snapshot or start generation.
async function library(shelf) {
  root.classList.add('studioLibrary');
  const view = query.get('view');
  const importing = view === 'import',
    queue = view === 'queue';
  root.dataset.screen = importing ? 'books' : queue ? 'queue' : 'library';
  const page = $('page');
  const href = (text, url, css, sym) => {
    const a = node('a', 'libraryLink ' + css, sym ? icon(sym) : null, span(text));
    a.href = url;
    a.setAttribute('aria-label', text);
    return a;
  };
  const bookUrl = (id) => (importing ? chapterUrl(id) : '?book=' + encodeURIComponent(id));
  const preferred = query.get('from') || shelf.active;
  if (preferred && shelf.books.some(b => b.id === preferred && !b.movieBookId))
    $('cinemaLink').href = '/mazixiong/cinema.html?book=' + encodeURIComponent(preferred);
  const start = '?view=import' + (preferred ? '&from=' + encodeURIComponent(preferred) : '');
  const home = () => href('工作台首页', 'drama.html', 'ghost', 'layout-grid');
  const create = () => href('导入小说', start, 'primary', 'book-open');
  const active = () => shelf.background?.jobs.filter(activeJob) || [];
  if (view === 'media') {
    $('jobs').hidden = true;
    $('jobs').before(home());
    const mediaStore = await openProject(shelf.workspace, 'media').catch(() => null);
    return mount(shelf, null, fromBook({ chapters: [] }, null, { manuscriptOnly: true }), null, mediaStore, () => '');
  }
  if (shelf.workspace === 'local') {
    shelf.projects = [];
    for (const book of shelf.books) {
      const cache = await openProject(shelf.workspace, 'book:' + book.id).catch(() => null);
      const s = cache?.state;
      cache?.close();
      if (s?.imported)
        shelf.projects.push({
          id: book.id,
          episodes: s.ids.length,
          analyzed: !!s.bible,
          pending: !!s.pending,
          planned: s.ids.filter((i) => s.episodes[i]?.plan?.length).length,
        });
    }
  }
  const settings = href('媒体模型', '?view=media', 'ghost', 'settings-2');
  settings.id = 'mediaConfig';
  settings.setAttribute('aria-label', '媒体模型');
  $('jobs').before(settings);
  $('jobs').hidden = !shelf.background;
  $('jobs').onclick = () => {
    location.href = queue ? 'drama.html' : '?view=queue';
  };
  if (queue) $('jobs').replaceChildren(icon('layout-grid'), '工作台首页');
  if (importing) $('crumb').textContent = '导入小说';
  const search = mk('input', 'librarySearch');
  search.type = 'search';
  search.placeholder = importing ? '搜索小说或原文快照' : '搜索短剧项目';
  search.autocomplete = 'off';
  const shelfKey = 'inkbear.books.v1:' + JSON.stringify([shelf.workspace, view]);
  if (importing)
    try {
      search.value = sessionStorage.getItem(shelfKey) || '';
    } catch {}
  search.setAttribute('aria-label', search.placeholder);
  const cards = div('libraryGrid');
  const title = h2('');
  const top = div('libraryTop');
  const find = (id) => shelf.books.find((b) => b.id === id);
  const track = (n, m, job) => {
    const a = mk('progress', 'libraryProgress');
    a.max = m || 1;
    a.value = n || 0;
    a.setAttribute('aria-label', '制作进度');
    if (job && !n && ['running', 'pausing'].includes(job.status)) {
      const live = jobActivity(job);
      if (m === 1 && live.fraction != null) a.value = live.fraction;
      else a.removeAttribute('value');
      a.setAttribute('aria-label', taskSummary(job));
    }
    return a;
  };
  function draw() {
    const projects = shelf.projects.filter((p) => !find(p.id)?.movieBookId);
    const jobs = shelf.background?.jobs || [];
    const open = active();
    if ($('counter')) $('counter').textContent = open.length || '';
    const latest = projects.find((p) => open.some((j) => j.book === p.id)) || projects[0];
    const task = open.find((j) => j.book === latest?.id);
    const book = latest && find(latest.id);
    const matching = (b) => (b?.title || '未命名小说').toLowerCase().includes(search.value.trim().toLowerCase());
    const books = shelf.books
      .filter((b) => !b.movieBookId && matching(b) && (!b.frozen || projects.some((p) => p.id === b.id)))
      .sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred));
    const intro = importing ? '从码字熊导入小说' : queue ? '任务队列' : '我的短剧';
    const count = importing ? shelf.books.filter((b) => !b.movieBookId).length : queue ? jobs.length : projects.length;
    const lead = importing
      ? '选书后查看章节目录。已导入的原文快照也可以在这里打开。'
      : queue
        ? '打开项目可查看任务详情、暂停或继续。'
        : count + ' 个项目 · ' + (shelf.workspace === 'local' ? '保存在此浏览器' : '已连接账号数据库');
    top.replaceChildren(bar(grow(mk('h1', '', intro), sm(lead)), importing ? home() : queue ? null : create()));
    if (!importing && !queue) {
      const hero = div(
        'poster studioSpotlight',
        div('lighting'),
        div(
          'titleBlock',
          div('kicker', icon('clapperboard'), task ? statusLabels[task.status] : book ? '最近制作' : '从第一集开始'),
          h2(book?.title || (book ? '未命名小说' : '把小说拍成短剧')),
          txt(
            task
              ? task.title + ' · ' + taskSummary(task)
              : book
                ? latest.episodes +
                  ' 集 · ' +
                  (latest.analyzed
                    ? '全剧已分析 · 已分段 ' + (latest.planned || 0) + ' 集'
                    : latest.pending
                      ? '全文分析待继续'
                      : '待确认全剧设定')
                : '从码字熊书架选择作品，保留原文，独立制作每一集。',
          ),
          book
            ? inline(
                href(task ? '查看任务' : '继续制作', bookUrl(book.id), 'primary', 'play'),
                latest.analyzed && !task
                  ? href('角色与场景', bookUrl(book.id) + '&view=assets', 'secondary', 'images')
                  : null,
              )
            : href('选择书架作品', start, 'primary', 'book-open'),
        ),
      );
      top.append(hero);
    }
    const items = importing
      ? books
      : queue
        ? jobs.filter((j) => matching(find(j.book)))
        : projects.filter((v) => matching(find(v.id)));
    title.textContent = (importing ? '可查看的小说' : queue ? '最近任务' : '全部项目') + ' · ' + items.length;
    cards.replaceChildren();
    for (const item of items) {
      const id = queue ? item.book : item.id;
      const b = find(id);
      if (!b) continue;
      const p = projects.find((v) => v.id === id);
      const j = queue ? item : open.find((j) => j.book === id);
      const state = j
        ? statusLabels[j.status]
        : p?.pending
          ? '分析未完成'
          : p?.analyzed
            ? '已分析'
            : p
              ? '已导入'
              : id === preferred
                ? '当前小说'
                : '可导入';
      const action = j && activeJob(j) ? '查看任务' : importing ? (p ? '查看章节' : '选择章节') : '打开项目';
      const detail = j
        ? j.title + ' · ' + taskSummary(j)
        : importing
          ? b.frozen
            ? '原文快照 · 已导入 ' + p.episodes + ' 章'
            : b.chapters.length + ' 章 · ' + (p ? '已导入 ' + p.episodes + ' 章' : b.genre || '小说')
          : p.episodes + ' 集 · 已分段 ' + (p.planned || 0) + ' 集';
      const stamp = j?.updatedAt || p?.updatedAt;
      const when = stamp ? new Date(stamp).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' }) : '';
      const a = node(
        'a',
        'libraryCard',
        bar(div('projectGlyph'), tag(state, j?.status === 'failed' ? 'gold' : p?.analyzed ? 'green' : 'violet')),
        h(b.title || '未命名小说'),
        sm(detail),
        !importing ? track(j ? j.progress.completed : p.planned, j ? j.progress.total : p.episodes, j) : null,
        bar(sm(when ? when + ' 更新' : b.frozen ? '原文快照' : ''), inline(span(action), icon('arrow-right'))),
      );
      a.href = bookUrl(id);
      a.style.setProperty('--tint', coverTone(b.title));
      cards.append(a);
    }
    if (!cards.childElementCount)
      cards.append(
        div(
          'libraryEmpty',
          icon('folder-open'),
          sub(
            search.value
              ? '没有匹配的作品'
              : queue
                ? '暂无后台任务'
                : importing
                  ? '小说书架为空'
                  : '导入一本小说，开始第一个项目',
          ),
          importing && !search.value ? href('前往小说书架', '/', 'ghost', 'library') : null,
        ),
      );
  }
  const films = queue && shelf.background ? renderCenter(shelf) : null;
  page.replaceChildren(top, ...(films ? [films.list()] : []), bar(title, div('workSearch', search)), cards);
  films?.start();
  search.oninput = () => {
    if (importing)
      try {
        sessionStorage.setItem(shelfKey, search.value);
      } catch {}
    draw();
  };
  draw();
  let refreshing = false;
  async function refresh() {
    if (refreshing || document.hidden || !shelf.background) return;
    refreshing = true;
    try {
      const data = await serverJobs(shelf.workspace);
      if (
        !active().length ||
        data.jobs.length !== shelf.background.jobs.length ||
        active().some((prev) => !data.jobs.some((j) => j.id === prev.id && activeJob(j)))
      )
        await readProjects(shelf);
      shelf.background = data;
      draw();
      $('storage-warning').hidden = true;
    } catch {
      showWarning('暂时无法刷新，请检查登录和网络。当前显示上次读取的进度。');
    } finally {
      refreshing = false;
    }
  }
  if (shelf.background) {
    setInterval(() => {
      if (active().length || !$('storage-warning').hidden) refresh();
    }, 5000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('pageshow', (e) => {
      if (e.persisted) location.reload();
    });
  }
}

function installRailToggle() {
  const toggle = mk('button', 'railToggle');
  toggle.type = 'button';
  toggle.append(icon('panels-top-left'));
  toggle.setAttribute('aria-controls', 'rail');
  const key = 'inkbear.railCompact';
  function apply(collapsed) {
    root.classList.toggle('compactRail', collapsed);
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.title = collapsed ? '展开侧栏' : '收起侧栏';
    toggle.setAttribute('aria-label', toggle.title);
  }
  apply(false);
  try {
    apply(sessionStorage.getItem(key) === '1');
  } catch {}
  toggle.onclick = () => {
    apply(!root.classList.contains('compactRail'));
    try {
      sessionStorage.setItem(key, root.classList.contains('compactRail') ? '1' : '0');
    } catch {}
    const active = $('page').querySelector('.seg[aria-pressed=true], .takeFrame[aria-current=true]');
    if (active)
      active.parentElement.scrollLeft = active.offsetLeft - (active.parentElement.clientWidth - active.offsetWidth) / 2;
  };
  root.querySelector('.brandline').before(toggle);
}
async function boot() {
  for (const item of root.querySelectorAll('[data-lucide]')) item.replaceWith(icon(item.dataset.lucide));
  const shelf = await readShelf();
  if (shelf.user) $('avatar').textContent = shelf.user.slice(0, 1);
  if (query.get('receive') === 'local') return receiveTransfer(shelf);
  if (!isDemo && shelf.workspace !== 'local') {
    await readProjects(shelf);
    shelf.background = await serverJobs(shelf.workspace);
  }
  if (!isDemo && shelf.workspace === 'local' && query.get('book')?.startsWith('snapshot.')) {
    const local = (await localMovieBooks()).find((b) => b.id === query.get('book'));
    if (local) shelf.books.push(sourceBook(local.id, local.metadata));
  }
  const requested = shelf.books.find((b) => b.id === query.get('book'));
  if (!isDemo && !requested) {
    if (query.has('book')) showWarning('这个项目不在当前书架中，请核对登录账号。');
    return library(shelf);
  }
  const book = requested || shelf.books[0];
  if (!isDemo) installRailToggle();
  let syncStatus = '已连接账号数据库';
  const updateSync = (text) => {
    syncStatus = text;
    const el = root.querySelector('.storageStatus');
    if (el) el.textContent = text;
  };
  const store =
    !isDemo && shelf.workspace !== 'local'
      ? await openAccountProject(shelf.workspace, book.id, { warn: showWarning, status: updateSync })
      : await openProject(shelf.workspace, isDemo ? 'demo' : 'book:' + book.id).catch(() => {
          showWarning('当前无法使用浏览器存储，短剧进度只能保留到此页面关闭。');
          return null;
        });
  const project = isDemo ? demo : fromBook(book, store?.snapshot, { manuscriptOnly: true });
  const mediaStore = isDemo ? null : await openProject(shelf.workspace, 'media').catch(() => null);
  const movie = store?.state?.movie;
  document.title = project.title + (movie ? ' · 码字熊电影制作' : ' · 码字熊短剧工作台');
  if (movie) {
    root.classList.add('movieStudio');
    root.setAttribute('aria-label', '码字熊电影制作');
    root.querySelector('.product').textContent = '电影制作';
    root.querySelector('a.logo').href = '/mazixiong/cinema.html';
    $('cinemaLink').href = movieSource(movie.bookId);
    $('cinemaLink').querySelector('span').textContent = '返回分场表';
    $('cinemaLink').title = '返回电影分场表';
    $('cinemaLink').setAttribute('aria-label', '返回电影分场表');
  } else if (!isDemo && !book.frozen) {
    $('cinemaLink').href = '/mazixiong/cinema.html?book=' + encodeURIComponent(book.id);
  }
  mount(shelf, book, project, store, mediaStore, () => syncStatus);
}
const movieSource = id => '/mazixiong/cinema.html?book=' + encodeURIComponent(id) + '#scenes';
const pad = (n) => String(n).padStart(2, '0'),
  clock = (t) => pad(Math.floor(t / 60)) + ':' + pad(Math.floor(t % 60));
let audioCtx = null,
  src = null,
  playToken = 0,
  raf = 0,
  running = null;
const mk = (tag, cls = '', text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};
const node = (tag, cls, ...kids) => {
  const n = mk(tag, cls);
  n.append(...kids.filter((k) => k != null && k !== false));
  return n;
};
const div = (cls, ...kids) => node('div', cls, ...kids),
  row = (...a) => div('row', ...a),
  bar = (...a) => div('bar', ...a),
  inline = (...a) => div('inline', ...a),
  stack = (...a) => div('stack', ...a),
  two = (...a) => div('grid2', ...a),
  plate = (...a) => div('plate stack', ...a),
  foot = (...a) => div('foot', ...a);
const span = (x) => mk('span', '', x),
  txt = (x) => mk('p', '', x),
  sm = (x) => mk('small', '', x),
  mono = (x) => mk('span', 'mono', x),
  h = (x) => mk('h3', '', x),
  h2 = (x) => mk('h2', '', x),
  sub = (x) => mk('h4', '', x),
  grow = (...a) => div('grow', ...a);
const tag = (x, c = '', ico) => node('span', 'tag ' + c, ico ? icon(ico) : null, x);
const button = (text, a, cls = '', sym) => {
  const n = mk('button', cls, text);
  n.type = 'button';
  n.dataset.a = a;
  if (sym) n.prepend(icon(sym));
  return n;
};
const primary = (text, a, sym = 'arrow-right') => {
  const b = button(text, a, 'primary');
  if (sym) b.append(icon(sym));
  return b;
};
const secondary = (text, a, sym) => button(text, a, 'secondary', sym),
  link = (text, a, sym) => button(text, a, 'textBtn', sym),
  back = (text, a) => button(text, a, 'back', 'chevron-left');
const sq = (label, action, sym) => {
  const b = button('', action, 'sq', sym);
  b.setAttribute('aria-label', label);
  return b;
};
const pressed = (b, yes) => {
  b.setAttribute('aria-pressed', String(!!yes));
  return b;
};
const disable = (b, yes) => {
  b.disabled = !!yes;
  return b;
};
const id = (n, str) => {
  n.id = str;
  return n;
};
const hint = (text, cls = 'violet', sym = 'info', action = null) => div('hint ' + cls, icon(sym), grow(text), action);
function openPanel(title, subtitle, ...content) {
  root.querySelector('.roleVoice audio')?.pause();
  const close = mk('button', 'sq');
  close.setAttribute('aria-label', '关闭');
  close.append(icon('x'));
  const dialog = node('dialog', 'catalogDialog', bar(grow(h2(title), sm(subtitle)), close), ...content);
  dialog.setAttribute('aria-label', title);
  close.onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  root.append(dialog);
  dialog.showModal();
  return dialog;
}
const entry = (visual, label, desc, extra) => div('entry', visual, grow(sub(label), desc ? sm(desc) : null), extra);
const pair = (key, value) => div('key', span(key), typeof value === 'string' ? span(value) : value);
const tc = (t) => clock(Math.max(0, t)) + '.' + Math.floor(((t + 0.0001) % 1) * 10);
const clamp = (t, a, b) => Math.max(a, Math.min(t, b)),
  round = (n) => Math.round(n * 100) / 100;
const nl = String.fromCharCode(10);
function pic(n, cls = '') {
  if (!isDemo) {
    const empty = () => node('span', 'art localArt ' + cls, icon('aperture'));
    if (!n) return empty();
    const img = mk('img', 'art localArt ' + cls);
    img.alt = n.origin === 'upload' ? '已上传的参考图' : '已生成的参考图';
    img.loading = 'lazy';
    img.crossOrigin = 'anonymous';
    img.src = mediaUrl(n);
    img.onerror = () => img.replaceWith(empty());
    return img;
  }
  const p = mk('span', 'art ' + cls);
  p.setAttribute('aria-hidden', 'true');
  for (const [key, x] of Object.entries({
    x: (n % 3) * 50,
    y: Math.floor(n / 3) * 50,
    cx: [9, 50, 91][n % 3],
    cy: [9, 8, 9, 51, 45, 50, 85, 88, 88][n],
  }))
    p.style.setProperty('--' + key, x + '%');
  return p;
}
function tabs(labels, action, selected, loose = false) {
  return div(
    'tabs' + (loose ? ' loose' : ''),
    ...labels.map((t, j) => pressed(button(t, action + ':' + j), j === selected)),
  );
}
function select(label, key, opts, val, compact = false) {
  const a = mk('select', compact ? 'compactSelect' : '');
  a.dataset.key = key;
  a.setAttribute('aria-label', label);
  opts.forEach((o, i) => {
    const [n, t] = Array.isArray(o) ? o : [i, o];
    a.add(new Option(t, n, false, n === val));
  });
  return compact ? a : node('label', 'field', span(label), a);
}
function input(label, key, val, rows = 0, max = 200) {
  const a = mk(rows ? 'textarea' : 'input');
  if (rows) a.rows = rows;
  a.dataset.key = key;
  a.value = val;
  a.maxLength = max;
  a.setAttribute('aria-label', label);
  return node('label', 'field', span(label), a);
}
function range(label, key, val, min, max, step = 1, unit = '') {
  const a = mk('input');
  Object.assign(a, { type: 'range', min, max, step, value: val });
  a.dataset.key = key;
  a.dataset.unit = unit;
  a.setAttribute('aria-label', label);
  return node('label', 'field', bar(span(label), mk('output', '', val + unit)), a);
}
function tick(label, key, checked) {
  const a = mk('input');
  a.type = 'checkbox';
  a.checked = !!checked;
  a.dataset.key = key;
  a.setAttribute('aria-label', label);
  return a;
}
const check = (label, key, value) => node('label', 'check', tick(label, key, value), span(label));
const pageTitle = (title, subtitle, end) =>
  div('pageTitle', div('stepTitle', mk('h1', '', title), subtitle ? sm(subtitle) : null), end);
const meter = (p) => {
  const a = div('meter', div(''));
  a.firstChild.style.width = clamp(p, 0, 1) * 100 + '%';
  return a;
};
const navs = [
  ['source', '导入小说', 'book-open'],
  ['home', '项目总览', 'layout-grid'],
  ['global', '全剧设定', 'sliders-horizontal'],
  ['assets', '角色与场景', 'images'],
  ['setup', '生成设置', 'settings-2'],
  ['script', '剧本分段', 'scroll-text'],
  ['prompt', '视频提示词', 'wand-sparkles'],
  ['video', '视频生成', 'clapperboard'],
  ['audio', '配音与混音', 'audio-lines'],
  ['edit', '整集拼接', 'panels-top-left'],
  ['export', '成片导出', 'download'],
];
const movieNav = navs.map(([key, label, sym]) => [
  key, ({ source: '原著分场表', home: '电影总览', global: '全片设定', edit: '单元拼接', export: '单元导出' })[key] || label, sym,
]).concat([['movieExport', '整片导出', 'film']]);
const screens = navs.slice(4).map((n) => n[0]);
const models = ['光影 A · 15 秒', '光影 B · 30 秒'],
  ratios = ['9∶16 竖屏', '16∶9 横屏'];
const styles = ['直接切换', '交叉叠化', '淡入黑场'];
// Stage k is the next actionable step in screens. A value of 7 denotes an
// exported version. Only the demo seeds completed stages or injects failures.
function mount(shelf, book, project, store, mediaStore, syncStatus) {
  const steps = (store?.state?.movie ? movieNav : navs).slice(4, 4 + screens.length).map((n) => n[1]);
  const lastJob = shelf.background?.jobs.find((j) => j.book === book?.id);
  let remote = activeJob(lastJob) ? lastJob : null,
    receivedAt = Date.now(),
    sending = false,
    connection = '',
    serverError = '',
    commandNumber = 0;
  let media = mediaStore?.state || mediaDefaults(),
    mediaDraft,
    providerDraft,
    slots = [],
    profileKind = 'image',
    busy = null,
    modelLabel = '读取写作模型…';
  let {
    episodes,
    available,
    chapterText,
    actorCount,
    sceneCount,
    looks,
    artIds,
    material,
    words,
    speakPlan,
    beatsUI,
    evidence,
  } = project;
  const ready = () => s.locked || (!isDemo && s.configured && !!s.bible);
  const configuredProvider = (kind) => shelf.background?.providers?.[kind];
  const provider = (kind) =>
    kind === 'video' ? projectVideo(configuredProvider(kind), s.videoContinuation) : configuredProvider(kind);
  const videoRange = () => videoBounds(provider('video') || media.video, s.outputResolution);
  const videoLimit = () => videoRange().max;
  const hasBook = episodes.length > 0;
  const newProject = () => {
    const state = initialProject(project);
    const video = configuredProvider('video');
    const choices = resolutions(video);
    if (!isDemo) state.outputResolution = choices.includes(video?.resolution) ? video.resolution : choices[0];
    return state;
  };
  let s = newProject(),
    message = '',
    modal = '',
    lastScreen = '',
    timer = 0,
    form = null,
    tempPrompt = '',
    tempAsset = '';
  const ep = (i = s.ep) => s.episodes[i],
    data = (i = s.ep) => episodes[i],
    en = (i = s.ep) => s.movie ? unitName(s.movie.units[i]) : '第 ' + pad(i + 1) + ' 集',
    name = (i = s.ep) => en(i) + ' · ' + data(i).title;
  // Applied only to fixed editor copy. Titles, manuscript and model text pass through unchanged.
  const unitLabel = (text) => !s.movie ? text : text
    .replaceAll('全剧', '全片').replaceAll('整集', '本单元').replaceAll('本集', '本单元')
    .replaceAll('剧集', '制作单元').replaceAll('其他集', '其他单元')
    .replaceAll('项目总览', '电影总览').replaceAll('出场集数', '出场单元');
  const model = (e) => {
      const choice = e.saved && e.plan.length && !(e === ep() && s.page === 'setup') ? e.saved[0] : e.limit;
      return choice === -1 ? s.base : choice;
    },
    limit = (e) => (isDemo ? (model(e) ? 30 : 15) : maxFor(e));
  const propose = (e = ep(), d = data()) => suggested(d, e.custom ? e.goal : d.total, limit(e));
  const plan = () => ep().plan;
  const shot = (j = s.index) => plan()[j];
  const mod = (j = s.index) => ep().mod[j] || {};
  const patchShot = (j, attrs) => (ep().mod[j] = { ...mod(j), ...attrs });
  const baseDuration = (e, j) => e.plan[j][1];
  const length = (e, j) =>
    baseDuration(e, j) + (isDemo && e.use[j] === 2 ? Math.min(2, limit(e) - baseDuration(e, j)) : 0);
  const dur = (j = s.index) => length(ep(), j);
  const starts = (j = s.index, e = ep()) => e.plan.slice(0, j).reduce((t, _, i) => t + length(e, i), 0);
  const total = (e = ep()) => starts(e.plan.length, e);
  const end = (j) => starts(j) + dur(j);
  const atTime = (t) =>
    Math.max(
      0,
      plan().findLastIndex((_, j) => starts(j) <= t),
    );
  const beat = (j = s.index) => shot(j)[0],
    clipName = (j = s.index) => '第 ' + pad(j + 1) + ' 段';
  const shotPic = (j = s.index) =>
    isDemo
      ? data().pics[beat(j)]
      : assetIds(mod(j))
          .map((i) => artIds[i])
          .find(Boolean);
  const continuous = (j) =>
    isDemo ? j > 0 && !mod(j).feed && mod(j).scene === mod(j - 1).scene : needsPrevious(ep(), j, provider('video'), s);
  const priorMod = (j = s.index) => previousShot(s, j)?.shot;
  const brief = (j = s.index) => {
    if (mod(j).action) return mod(j).action;
    if (!isDemo) {
      const text = sourceRange(chapterText[s.ep], plan(), j).trim().replace(/\s+/gu, ' ');
      if (text) return text.length > 96 ? text.slice(0, 95) + '…' : text;
    }
    return data().shots[beat(j)] + (shot(j)[2] ? ' · 续' : '');
  };
  function references(d, b, override) {
    if (!isDemo) {
      return [override.look, override.scene, ...override.others];
    }
    const f = d.pics[b];
    const flash = d.id > 2 || (d.id === 2 && b >= 2);
    return [
      [0, 2, 3].includes(f) ? -1 : (override.look ?? (flash ? 1 : 0)),
      override.scene ?? ([0, 8].includes(f) ? 2 : 3),
      [3, 4, 5].includes(f) ? 4 : -1,
    ];
  }
  const shotLook = (j = s.index) => Math.max(0, references(data(), beat(j), mod(j))[0]);
  const locationOf = (j = s.index) => references(data(), beat(j), mod(j))[1];
  const refsFor = (j = s.index) =>
    !isDemo ? shotAssets(mod(j), project.actors) : references(data(), beat(j), mod(j)).filter((id) => id >= 0);
  const firstPic = (j) => (j === 0 ? shotPic(j) : isDemo && !s.ep ? [0, 1, 2, 3, 5, 4][beat(j)] : shotPic(j));
  const lastPic = (j, version = ep().use[j]) =>
    version === 2 ? ([0, 2, 3, 5, 4, 6][beat(j)] ?? shotPic(j)) : shotPic(j);
  const handoff = (j = s.index) =>
    j === 0
      ? s.movie ? continuous(j) ? '承接同场上一单元' : '独立起镜' : '本集开场'
      : !continuous(j)
        ? '独立起镜'
        : !isDemo
          ? provider('video')
            ? usesVideo(provider('video'))
              ? '上段视频续拍'
              : { text: '文字接续', first: '尾帧接续', reference: '多图接续' }[provider('video').mode]
            : media.video.workflow.includes('{{first_frame}}')
              ? '尾帧接续'
              : '文字接续'
          : model(ep())
            ? '文字接续'
            : '尾帧接续';
  const sampleOpening = () => isDemo && s.ep === 0;
  const assetVoice = (a) => (isDemo ? s.voice : (s.voices[project.actors[a]?.person] ?? 0));
  const voiceLabels = isDemo ? ['清禾', '知夏', '群猴远声'] : ['清禾', '知夏'];
  const hasVideo = (e, j) => (isDemo ? e.use[j] : selectedFile(e.mod[j]));
  const unmade = (e = ep()) => e.plan.findIndex((_, j) => !hasVideo(e, j));
  const progress = (e = ep()) => e.plan.filter((_, j) => hasVideo(e, j)).length;
  const flag = (text, e = ep()) => {
    if (!e.flags.includes(text)) e.flags.push(text);
  };
  const clearFlag = (k, e = ep()) => {
    e.flags = e.flags.filter((v) => v !== k);
  };
  const addEvent = (text) => {
    s.events.unshift(text);
    s.events = s.events.slice(0, 6);
  };
  function initPlan(i = s.ep) {
    const e = ep(i);
    e.saved = [e.limit, e.custom, e.goal, e.direction];
    e.applied = [model(e), e.custom, e.goal, e.direction].join('|');
    e.gateHold = false;
    e.plan = propose(e, data(i));
    e.k = 1;
    e.mod = {};
    e.use = [];
    e.joins = {};
    e.flags = [];
    e.edits = {};
    e.fail = -1;
    e.review = isDemo && i === 4;
    e.task = 0;
    e.pause = false;
  }
  function resetIndex() {
    s.index = 0;
    s.cut = 0;
    s.activeLine = 0;
    s.activeFx = 0;
    s.cursor = 0;
    s.detail = 0;
    s.mix = 0;
    s.edit = 0;
    s.videoTab = 0;
    s.candidate = 0;
    s.promptTab = 0;
  }
  const resume = (e = ep()) => (e.k === 7 ? 'done' : screens[e.k]);
  function home() {
    s.page = 'home';
    s.filter = 0;
  }
  function openEp(i, target) {
    s.ep = i;
    if (!isDemo) catalogQuery = '';
    resetIndex();
    const e = ep();
    s.page = target || resume();
    if (e.fail >= 0) shotSelect(e.fail);
    if (s.page === 'script' && sampleOpening())
      s.index = Math.max(
        0,
        e.plan.findIndex((q) => q[0] === 3),
      );
    if (s.page === 'audio' || s.page === 'edit') selectCue(s.page === 'audio' && sampleOpening() ? 1 : 0);
  }
  const flow = () => screens.indexOf(s.page);
  function goto(page) {
    if (s.movie && page === 'source') return leaveDesk(movieSource(s.movie.bookId));
    if (s.movie && page === 'movieExport') {
      s.page = page;
      return;
    }
    if (page === 'source') {
      if (isDemo) s.picked = [...s.ids];
      s.page = page;
      return;
    }
    if (!s.imported && page !== 'guide') {
      message = '先从码字熊书架选择要改编的章节。';
      s.page = 'source';
      return;
    }
    if (['source', 'global', 'home', 'queue', 'guide', 'batch', 'rules', 'history'].includes(page)) {
      s.page = page;
      return;
    }
    if (!s.configured) {
      s.page = 'global';
      message = '先确认画幅、模型上限和全剧改编要求。';
      return;
    }
    if (page === 'assets') {
      if (!isDemo) {
        if (s.page !== 'assets') s.catalogScope = flow() >= 0 ? (plan().length ? 'used' : 'episode') : 'global';
        catalogQuery = '';
      }
      s.page = 'assets';
      return;
    }
    if (!ready()) {
      s.page = 'assets';
      message = '先确认角色造型与场景，后续分段将自动引用。';
      return;
    }
    const n = screens.indexOf(page),
      e = ep();
    const canFinish = !isDemo && ['audio', 'edit', 'export'].includes(page) && e.plan.length && unmade(e) < 0;
    if (n > e.k && !canFinish) {
      message = '先完成「' + steps[e.k] + '」，再进入「' + steps[n] + '」。';
      page = resume();
    }
    s.page = page;
    s.index = clamp(s.index, 0, Math.max(0, plan().length - 1));
    if (page === 'audio') {
      s.mix = 0;
      selectCue(
        Math.max(
          0,
          cues().findIndex((c) => c.j === s.index),
        ),
      );
    }
    if (page === 'edit') {
      s.edit = 0;
      s.cut = Math.max(0, Math.min(s.index, plan().length - 2));
      s.cursor = starts(s.index) + 0.2;
    }
    if (page === 'export') {
      s.cursor = 0;
    }
    if (page === 'video') {
      s.videoTab = 0;
      s.cursor = starts(s.index) + 0.2;
    }
  }
  function rail() {
    const links = s.movie ? movieNav : navs;
    const r = $('rail'),
      active =
        s.page === 'done' || s.page === 'history'
          ? 'export'
          : ['rules', 'queue', 'batch'].includes(s.page)
            ? 'home'
            : s.page;
    r.replaceChildren(
      select(
        '导航',
        'nav',
        links.map((t) => [t[0], t[1]]),
        active,
        true,
      ),
    );
    r.firstChild.classList.add('mobileNav');
    links.forEach(([key, label, sym], i) => {
      if (i === 0 || i === 4)
        r.append(mk('div', 'navheading', s.movie ? (i ? '分场制作' : '电影项目') : (i ? '分集制作' : '项目管理')));
      const b = pressed(button('', 'nav:' + key, 'navitem', sym), key === active);
      b.append(span(label));
      b.setAttribute('aria-label', label);
      b.title = label;
      if ((i === 0 && s.imported && !s.movie) || (i === 2 && s.configured) || (i === 3 && s.locked) || (i >= 4 && ep()?.k > i - 4))
        b.append(icon('check', 'ok'));
      r.append(b);
    });
    const aux = div('railfoot');
    for (const [key, label, sym] of s.movie ? [
      ['queue', '制作记录', 'list-video'],
      ['projects', '电影工作台', 'folder-open'],
    ] : [
      ['guide', '使用指南', 'circle-help'],
      !isDemo && (book?.frozen || s.page === 'source')
        ? ['switchNovel', '切换小说', 'book-open']
        : ['reset', isDemo ? '重新体验' : '重新导入', 'rotate-ccw'],
    ]) {
      const b = button('', key, 'navitem', sym);
      b.append(span(label));
      b.setAttribute('aria-label', label);
      b.title = label;
      aux.append(b);
    }
    aux.append(
      div('storageStatus', isDemo ? '示例项目' : store?.account ? syncStatus() : store ? '进度保存在本机' : '临时项目'),
    );
    r.append(aux);
    $('crumb').textContent =
      !book && !isDemo ? '媒体模型' : s.imported || (!isDemo && s.page === 'source') ? project.title : '';
    $('counter').textContent =
      (shelf.background?.jobs.filter(activeJob).length || 0) + (films?.count() || 0) || s.queue.length || '';
  }
  function poster(compact = false) {
    const n = div('poster' + (compact ? ' compact' : ''), div('lighting'));
    const title = div(
      'titleBlock',
      div(
        'kicker',
        icon('book-open'),
        compact ? '码字熊小说　/　' + s.ids.length + ' 集' : '我的书架　 /　 ' + project.genre,
      ),
      h2(project.title),
    );
    if (compact) {
      const exported = s.ids.filter((i) => ep(i).editions.length || hasEdition(ep(i))).length,
        passed = s.ids.reduce((a, i) => a + ep(i).k, 0);
      title.append(
        inline(tag(ratios[s.ratio]), tag('已导出 ' + exported + ' 集')),
        div('screenbar', meter(passed / s.ids.length / 7), sm('制作进度 ' + passed + ' / ' + s.ids.length * 7 + ' 步')),
      );
    } else
      title.append(
        txt(project.premise),
        inline(
          hasBook ? button('预览原文', 'read:' + (s.picked[0] ?? available[0] ?? 0), 'read', 'book-open-text') : null,
          tag('全 ' + episodes.length + ' 章'),
        ),
      );
    n.append(title);
    return n;
  }
  const readButton = () => link(s.movie ? '分场与原文' : '对照原文', 'read:' + s.ep, 'book-open-text');
  async function leaveDesk(url) {
    $('page').querySelector('.chapterDesk')?.capture();
    await pendingSave;
    if (store && !writable) {
      showWarning('当前修改未同步，暂时无法切换。请先检查连接。');
      return;
    }
    location.assign(url);
  }
  function chooseNovel() {
    switchNovel({ ...shelf, books: shelf.books.filter((b) => !b.movieBookId) }, book, openPanel, leaveDesk);
  }
  function source() {
    if (!isDemo)
      return [
        chapterDesk({
          shelf,
          book,
          project,
          state: s,
          onHome: () => (s.imported ? go('nav:home') : leaveDesk('?view=import&from=' + encodeURIComponent(book.id))),
          onSwitch: chooseNovel,
          onRefresh: () => leaveDesk(chapterUrl(book.id)),
          onImport: async (ids) => {
            if (s.imported && (s.bible || s.pending)) {
              const added = ids.length - s.ids.length;
              if (!(await reviewAction({
                title: '追加 ' + added + ' 章',
                symbol: 'list-plus',
                subject: project.title,
                facts: [['当前章节', s.ids.length + ' 章'], ['追加后', ids.length + ' 章']],
                change: '追加后需要重新确认全剧设定。' + (s.pending ? '未完成的分析进度将被清除。' : ''),
                keep: '已制作的分集和视频都会保留。',
                accept: '确认追加',
              }))) return;
            }
            s.picked = ids;
            go('import');
          },
          onEpisode: (i) => {
            if (!ready() || s.pending) {
              s.ep = i;
              go('nav:global');
            } else go('open:' + i);
          },
        }),
      ];
    const b = div(
      'chapterPanel',
      bar(
        row(h2('选择章节'), tag('一章一集', 'violet')),
        inline(link('全选', 'selectAll'), link('清空', 'selectNone')),
      ),
    );
    const chapters = div('chapters');
    episodes.forEach((d, i) => {
      const t = tick('导入' + d.title, 'chapter:' + i, s.picked.includes(i));
      const imported = s.imported && s.ids.includes(i);
      t.disabled = imported || !d.count;
      const item = node(
        'label',
        'chapter',
        t,
        mk('span', 'num', pad(i + 1)),
        mk('strong', '', d.title),
        div('push'),
        icon('arrow-right'),
        sm(imported ? '已导入' : d.count ? en(i) : '暂无正文'),
      );
      chapters.append(item);
    });
    b.append(chapters);
    const next = primary(s.imported ? '同步并返回项目' : '导入 ' + s.picked.length + ' 章，继续', 'import');
    const options = bookOptions();
    if (isDemo) options.push([-1, '示例 · 西游记·石猴出世']);
    const picker = select('切换小说', 'book', options, isDemo ? -1 : shelf.books.indexOf(book), true);
    picker.classList.add('bookPicker');
    const actions = inline(
      picker,
      s.imported ? back('项目总览', 'nav:home') : isDemo ? link('体验已有项目', 'demo', 'folder-open') : null,
    );
    const empty = !available.length;
    return [
      pageTitle('从码字熊导入小说', null, actions),
      poster(),
      book?.frozen
        ? hint('当前使用来自本机版的原文快照，仅保存在账号短剧项目中。')
        : project.changed
          ? hint(
              '有 ' + project.changed + ' 个原章节已更新或移除。已导入的集数沿用原快照，重新导入可获取新版。',
              'gold',
              'info',
            )
          : null,
      hasBook ? b : null,
      empty ? hint('这本小说还没有可用的正文。请先在码字熊写入章节并保存，再刷新书架。', 'gold', 'book-open') : null,
      foot(
        sm(
          s.imported
            ? '已导入章节与制作版本会保留。'
            : isDemo
              ? '示例项目独立保存。'
              : '只读导入正文快照。下一步确认改编要求，再调用码字熊写作模型。',
        ),
        link('刷新书架', 'reload', 'refresh-cw'),
        disable(next, !s.picked.length),
      ),
    ];
  }
  function reader() {
    const i = s.doc;
    if (s.movie) {
      const unit = s.movie.units[i];
      return [
        pageTitle('分场与原文', name(i), back('返回制作', 'return')),
        plate(
          bar(h2(unit.title), tag('第 ' + unit.act + ' 幕 · ' + clock(unit.offset) + ' · ' + unit.seconds + ' 秒', 'violet')),
          sub(unit.location),
          div('guide', chapterText[i]),
          unit.parts > 1 ? hint('全场梗概 · ' + unit.summary) : null,
          unit.transition && unit.part === unit.parts ? sm('转场 · ' + unit.transition) : null,
        ),
        plate(
          bar(h2('原著节选'), link('查看分场表', 'nav:source', 'book-open')),
          ...unit.references.map((r) => div('inset stack',
            sub('第 ' + r.number + ' 章　' + r.title),
            div('guide', r.text),
            sm('原章位置 ' + (r.start + 1) + ' – ' + r.end),
          )),
        ),
        foot(disable(back('上一单元', 'doc:' + (i - 1)), !i), sm(i + 1 + ' / ' + s.ids.length),
          disable(secondary('下一单元', 'doc:' + (i + 1), 'chevron-right'), i === s.ids.length - 1)),
      ];
    }
    return [
      pageTitle('原著预览', project.title + ' · 码字熊书架', back('返回', 'return')),
      plate(
        bar(h2('第 ' + (i + 1) + ' 章　' + data(i).title), tag('原著正文', 'violet')),
        div('guide', chapterText[i] || '本章暂无正文。'),
        bar(
          disable(secondary('上一章', 'doc:' + (i - 1), 'chevron-left'), i === 0),
          sm(i + 1 + ' / ' + episodes.length),
          disable(secondary('下一章', 'doc:' + (i + 1), 'chevron-right'), i === episodes.length - 1),
        ),
      ),
      foot(sm('正文只读，改编要求在全剧设定中修改。'), primary('返回制作', 'return')),
    ];
  }
  function globalPanel() {
    return [
      pageTitle(
        '全剧设定',
        '所选 ' + s.ids.length + ' 章将分别改编为 ' + s.ids.length + ' 集',
        link('查看原著', 'read:' + s.ep, 'book-open'),
      ),
      plate(
        row(icon('aperture'), h2('画面与模型')),
        two(select('画幅', 'g:ratio', ratios, s.ratio), select('默认视频模型', 'g:base', models, s.base)),
        hint(
          '演示模型' +
            (s.base ? ' B 支持最长 30 秒，以文字描述续接动作。' : ' A 支持最长 15 秒，可用上一段尾帧作为首帧。'),
          'violet',
          'video',
        ),
        input('全剧视觉风格', 'g:style', s.style, 2, 110),
        input('改编要求', 'g:rules', s.rules, 3, 250),
        input('避免出现', 'g:avoid', s.avoid, 0, 110),
      ),
      foot(
        back('章节选择', 'nav:source'),
        primary(s.configured ? '保存并查看全剧资料' : '提取角色与场景', 'extract', 'sparkles'),
      ),
    ];
  }
  function assets() {
    const a = s.asset,
      isActor = a < actorCount,
      d = s.descriptions[a];
    const list = div('assetList');
    looks.forEach((v, i) => {
      if (i === 0 || i === actorCount || i === actorCount + sceneCount)
        list.append(
          mk('div', 'navheading', i === 0 ? (isDemo ? '角色 · 石猴' : '角色造型') : i === actorCount ? '场景' : '道具'),
        );
      const b = pressed(button('', 'asset:' + i, 'asset'), a === i);
      b.append(
        pic(artIds[i]),
        grow(
          sub(v),
          sm(
            (i >= actorCount
              ? '全剧'
              : isDemo
                ? i === 0
                  ? '当下'
                  : '穿瀑后'
                : project.actors[i].past
                  ? '回忆'
                  : '当下') +
              ' · V' +
              s.refs[i],
          ),
        ),
      );
      list.append(b);
    });
    const big = pic(artIds[a], !isActor ? 'wide' : '');
    if (s.refs[a] % 2 === 0) big.style.filter = 'contrast(1.1) saturate(.77) brightness(1.07)';
    const ui = plate(
      bar(
        h2(isActor && isDemo ? '石猴 · ' + looks[a] : looks[a]),
        tag(s.locked ? '已锁定' : '待确认', s.locked ? 'green' : 'gold', s.locked ? 'lock-keyhole' : 'scan-eye'),
      ),
      div(
        'refHero',
        big,
        stack(
          sub(
            isActor
              ? isDemo
                ? '角色参考 · ' + (a ? '穿瀑后' : '穿瀑前')
                : '角色参考'
              : a >= actorCount + sceneCount
                ? '可移动道具'
                : '固定空间参考',
          ),
          txt(d),
          inline(secondary('生成新版', 'assetRedo', 'refresh-cw'), link('修改描述', 'assetText', 'pencil-line')),
        ),
      ),
    );
    if (isActor)
      ui.append(
        bar(
          grow(
            h('全剧声线'),
            sm(isDemo ? '演示仅预览字幕和时长，不含人声录音。' : '同一角色跨集、跨造型共用。'),
          ),
          select('角色音色', 'actorVoice', ['清禾 · 温柔', '知夏 · 清亮'], assetVoice(a), true),
        ),
      );
    const mapping = [];
    for (const i of s.ids) {
      const e = ep(i),
        D = data(i),
        ids = e.plan.length ? e.plan : D.sec.map((_, j) => [j]);
      const nums = ids
        .map(([b], j) => {
          const refs = references(D, b, e.mod[j] || {});
          return refs.includes(a) ? pad(j + 1) : '';
        })
        .filter(Boolean);
      if (nums.length) mapping.push(pair(en(i), nums.join('、') + ' 段' + (e.plan.length ? '' : ' · 预估')));
    }
    ui.append(
      div(
        'inset stack',
        bar(h('自动关联'), tag(isActor ? '按时期' : '按场景', 'violet')),
        mapping.length ? div('association', ...mapping) : sm('所选章节暂无引用。'),
      ),
    );
    if (s.refs[a] > 1) ui.append(link('恢复上一版参考', 'assetUndo', 'undo-2'));
    return [
      pageTitle(
        '角色与场景',
        isDemo
          ? '通读全书提取共用资料，按剧情时期匹配每段。'
          : '沿用小说设定，按正文线索试配。参考图和音色为示例，可逐段调整。',
        tag('参考图样例', 'pink', 'images'),
      ),
      div('assetLayout', list, ui),
      foot(
        back('全剧设定', 'nav:global'),
        s.locked ? secondary('项目总览', 'nav:home') : null,
        primary(s.locked ? '继续' + en() : '确认资料，制作' + en(), 'lockAssets', 'arrow-right'),
      ),
    ];
  }
  function topStage(label, endNode) {
    return pageTitle(
      label,
      s.movie ? '第 ' + s.movie.units[s.ep].act + ' 幕 · 分场时间 ' + clock(s.movie.units[s.ep].offset) : null,
      row(
        select(
          s.movie ? '选择制作单元' : '选择剧集',
          'episode',
          s.ids.map((i) => [i, name(i)]),
          s.ep,
          true,
        ),
        endNode,
      ),
    );
  }
  function setup() {
    const e = ep(),
      p = propose(),
      cap = limit(e),
      totalT = e.custom ? e.goal : data().total;
    const box = plate(
      bar(h2('本集制作参数'), readButton()),
      two(
        select(
          '视频模型',
          'e:limit',
          [
            [-1, '跟随全剧 · ' + models[s.base]],
            [0, models[0]],
            [1, models[1]],
          ],
          e.limit,
        ),
        node(
          'div',
          'field',
          bar(span('目标时长'), tag(totalT + ' 秒', 'violet')),
          tabs([isDemo ? 'AI 推荐' : '推荐时长', '自定义'], 'custom', e.custom ? 1 : 0),
        ),
      ),
      e.custom ? range('自定义时长', 'goal', e.goal, 30, 120, 1, ' 秒') : null,
      input('本集补充要求（选填）', 'e:direction', e.direction, 2, 120),
    );
    const trial = plate(
      bar(h2('分段试排'), tag('单段 ≤ ' + cap + ' 秒', 'violet', 'lock-keyhole')),
      div('rack', ...p.map(([b, d], j) => tag(pad(j + 1) + '　' + d + 's', j % 2 ? 'pink' : 'violet'))),
      sm(
        (isDemo ? '按章节情节和动作分界试排，共 ' : '按原文章节长度和句段试排，共 ') +
          p.length +
          ' 段 / ' +
          clock(totalT) +
          '。超出模型上限的镜头自动拆分。',
      ),
    );
    return [
      topStage('生成设置'),
      box,
      trial,
      foot(
        back('角色与场景', 'nav:assets'),
        primary(e.plan.length ? '查看剧本分段' : '分析全文，生成分段', 'analyze', 'sparkles'),
      ),
    ];
  }
  function enableMerge(host, items, start, e) {
    const cards = Array.from(items.children);
    const profile = provider('video');
    const bounds = { ...videoRange(), max: maxFor(e) };
    const assets = assetsInUse(s, s.ep + 1);
    const range = sub(''), durationText = mono(''), note = sm('');
    const fill = div('mergeFill'), track = div('mergeMeter', fill);
    const clear = link('清空', ''), cancel = secondary('取消', ''), apply = primary('合为一段', '', 'combine');
    const status = grow(inline(range, durationText), track, note);
    status.setAttribute('aria-live', 'polite');
    const panel = div('mergePicker', status, inline(clear, cancel, apply));
    panel.hidden = true;
    host.firstChild.after(panel);
    const marks = cards.map((card) => {
      const mark = div('mergeMark');
      mark.setAttribute('aria-hidden', 'true');
      card.append(mark);
      return mark;
    });
    let anchor = -1, cursor = -1;
    const available = () => writable && e === ep() && host.isConnected && !busy && !remote && !sending && !connection;
    function update() {
      const from = Math.min(anchor, cursor), to = Math.max(anchor, cursor);
      const count = from < 0 ? 0 : to - from + 1;
      const { seconds, problem, shot } = mergeInfo(e, from, to, bounds);
      const ids = shot ? shotAssets(shot, assets) : [];
      let issue = problem;
      let detail = '';
      if (shot) {
        const voices = voicePlan(s, shot, profile);
        const missing = ids.filter((id) => !referenceFile(s.images[id], s.ep, s)).length;
        const mod = { ...e.mod, [from]: shot };
        const prev = needsPrevious({ ...e, mod }, from, profile, s);
        const total = ids.length + Number(prev && !usesVideo(profile));
        const cap = usesVideo(profile) ? Math.min(9, 12 - voices.refs.length - Number(prev)) : vodRule(profile)?.refs;
        if (voices.error) issue = voices.error;
        else if (profile?.mode === 'reference' && cap && total > cap)
          issue = '含衔接共需 ' + total + ' 张参考图，模型最多支持 ' + cap + ' 张。请缩小范围。';
        detail = shot.cuts.length + ' 个镜头 · ' + shot.dialogue.length + ' 句对白 · ' +
          ids.length + ' 项素材' + (missing ? '（缺 ' + missing + ' 张图）' : '') +
          (voices.refs.length ? ' · ' + voices.refs.length + ' 条样音' : '') +
          (profile?.mode === 'first' || profile?.mode === 'text' ? ' · 当前模式无法同时传入多张参考图' : '');
      }
      if (store?.account && !shelf.background?.scriptMerge) issue = '短剧服务尚未支持合并，请更新服务后刷新。';
      range.textContent = count ? '第 ' + pad(from + 1) + (count > 1 ? '–' + pad(to + 1) : '') + ' 段 · 已选 ' + count + ' 段' : '选择连续分段';
      durationText.textContent = seconds + ' / ' + bounds.max + ' 秒';
      note.textContent = issue || detail;
      if (!count) note.textContent = '点选首段和末段，中间自动选中。也可以从当前段按住 Shift 点选末段。';
      fill.style.width = Math.min(100, seconds / bounds.max * 100) + '%';
      panel.classList.toggle('mergeProblem', !!issue && (count > 1 || (count === 1 && e.mod[from]?.locked)));
      disable(clear, !count);
      disable(apply, !!issue || !available());
      apply.replaceChildren(count > 1 ? '合并 ' + count + ' 段' : '合为一段', icon('combine'));
      cards.forEach((card, j) => {
        const selected = j >= from && j <= to;
        pressed(card, selected);
        marks[j].textContent = selected ? j - from + 1 : '';
      });
      apply.onclick = async () => {
        if (issue || !available()) return;
        const number = nextScriptNumber(e);
        const accepted = await reviewAction({
          title: '将选中的 ' + count + ' 段合为一段？', subject: name(), symbol: 'combine',
          facts: [['合并范围', '第 ' + pad(from + 1) + '–' + pad(to + 1) + ' 段 · ' + seconds + ' 秒'],
            [unitLabel('整集'), plan().length + ' → ' + (plan().length - count + 1) + ' 段 · ' + clock(total())],
            ['新版本', 'V' + number + ' · 手动合并']],
          description: detail + '。按原顺序保留，场景和造型按时间切换。',
          change: '新段需要重新生成提示词和视频。段内原有剪辑转场仅保留在旧版。本次不调用模型。',
          keep: 'V' + scriptNumber(e) + ' 的原剧本和视频可随时切回。其他段的视频继续使用，不更换素材。',
          accept: '合并并保存 V' + number,
        });
        if (!accepted || !available()) return;
        if (JSON.stringify(profile) !== JSON.stringify(provider('video')) || bounds.max !== maxFor(e)) {
          message = '视频模型或时长上限已变化，请重新选择要合并的分段。';
          return render();
        }
        s.episodes[s.ep] = mergeScript(e, from, to, bounds);
        resetIndex();
        historyTarget = null;
        refreshCatalog();
        shotSelect(from);
        message = '已合并为第 ' + pad(from + 1) + ' 段 · ' + seconds + ' 秒。请确认分镜后生成提示词，旧版可在「剧本版本」切回。';
        render();
        save();
      };
    }
    function begin(first = -1) {
      anchor = cursor = first;
      panel.hidden = false;
      host.classList.add('mergeArmed');
      update();
      cards[first < 0 ? s.index : first].focus({ preventScroll: true });
    }
    start.classList.add('mergeStart');
    start.title = '连续选择多段，也可按住 Shift 点击另一段';
    start.onclick = () => begin();
    clear.onclick = () => begin();
    cancel.onclick = () => {
      host.classList.remove('mergeArmed');
      panel.hidden = true;
      cards.forEach((card, i) => pressed(card, i === s.index));
      start.focus({ preventScroll: true });
    };
    host.onkeydown = (event) => {
      if (event.key === 'Escape' && !panel.hidden) cancel.click();
    };
    items.onclick = (event) => {
      const j = cards.indexOf(event.target.closest('.seg'));
      if (j < 0 || (panel.hidden && !event.shiftKey)) return;
      event.stopPropagation();
      if (panel.hidden) begin(s.index);
      if (event.shiftKey && anchor < 0) anchor = s.index;
      if (anchor < 0) anchor = j;
      if (j === cursor && j === anchor && !event.shiftKey) anchor = cursor = -1;
      else cursor = j;
      update();
    };
  }
  function segmentBar(video = false) {
    const e = ep(),
      items = div('segStrip');
    const onScript = !isDemo && s.page === 'script';
    const merge = onScript && plan().length > 1 ? secondary('手动合并', '', 'combine') : null;
    const preview = !isDemo && !onScript && !plan().some((_, j) => e.use[j] || selectedFile(mod(j))) ? episodeSchedule(e) : null;
    plan().forEach((q, j) => {
      const b = pressed(button('', 'shot:' + j, 'seg'), j === s.index);
      b.setAttribute('aria-label', clipName(j) + ' ' + brief(j));
      const frame = shotPic(j);
      const visual =
        !isDemo && !frame
          ? div(
              'art wide localArt beatCard',
              span(looks[locationOf(j)]),
              sm(
                refsFor(j)
                  .filter((a) => a < actorCount)
                  .map((a) => looks[a])
                  .join(' / ') || '空镜',
              ),
            )
          : pic(frame, 'wide');
      const file = !isDemo && selectedFile(mod(j));
      if (file) {
        const cover = div('takePoster');
        posterFrame({ url: mediaUrl(file) }, cover);
        b.append(cover);
      }
      b.title = clipName(j) + ' · ' + brief(j);
      b.append(visual, div('label', mk('b', '', pad(j + 1)), sm(dur(j) + 's')));
      if (video)
        b.append(
          tag(
            e.fail === j ? '失败' : e.use[j] ? 'V' + e.use[j] : unmade() === j ? '待生成' : '等待',
            e.fail === j ? 'red' : e.use[j] ? 'green' : '',
          ),
        );
      else if (mod(j).locked) b.append(tag('锁定', 'violet'));
      else if (onScript && mod(j).sections) b.append(tag(mod(j).cuts.length + ' 镜头', 'violet'));
      items.append(b);
    });
    const host = stack(
      div(
        'stripTitle',
        inline(
          h(plan().length + ' 段 · ' + clock(total())),
          tag(isDemo ? models[model(e)] : capText(e), 'violet'),
          !isDemo && (onScript || e.scriptHistory?.length)
            ? secondary('剧本版本 · V' + scriptNumber(e), 'scriptVersions', 'history')
            : null,
          preview?.minimum < plan().length
            ? link('按剧情重新分段', 'analyze', 'sliders-horizontal')
            : null,
        ),
        inline(
          merge,
          onScript ? primary('重新生成分段', 'analyze', 'refresh-cw') : null,
          disable(sq('上一段', 'shot:' + (s.index - 1), 'chevron-left'), !s.index),
          mono(pad(s.index + 1) + ' / ' + pad(plan().length)),
          disable(sq('下一段', 'shot:' + (s.index + 1), 'chevron-right'), s.index === plan().length - 1),
        ),
      ),
      items,
    );
    if (merge) enableMerge(host, items, merge, e);
    return host;
  }
  function cueNames(j) {
    return cues()
      .filter((c) => c.j === j)
      .map((c) => c.person + '「' + c.word + '」')
      .join('　');
  }
  const camera = (j) =>
    mod(j).camera ||
    (sampleOpening()
      ? beatsUI[beat(j)].camera
      : ['远景 · 缓推', '越肩中景 · 跟拍', '近景 · 定机', '手部特写 · 微推', '85mm 浅景深 · 拉焦', '特写 · 定格'][
          beat(j) % 6
        ]);
  const tail = (j) => mod(j).tail || (sampleOpening() ? beatsUI[beat(j)].end : brief(j) + '，保持最后动作与视线方向。');
  function cuts(j) {
    if (!isDemo)
      return mod(j).cuts.map((c, i) => ({ t: '镜头 ' + (i + 1), cam: c.camera, body: c.action, sound: c.sound }));
    const n = beat(j);
    let a = sampleOpening()
      ? beatsUI[n].cuts
      : [
          [camera(j), '建立' + looks[locationOf(j)] + '空间和视线。', '环境底声进入'],
          ['中近景 · 跟随', brief(j), '保留动作声音'],
          ['近景 · 停住', tail(j), '底声延续'],
        ];
    if (mod(j).action) a = a.map((row, r) => (r === 1 ? [row[0], mod(j).action, row[2]] : row));
    if (shot(j)[2]) a = a.slice(-2);
    else if (shot(j + 1)?.[0] === n) a = a.slice(0, 2);
    return a.map(([cam, body, sound], i) => ({
      cam,
      body,
      sound,
      t: Math.floor((dur(j) * i) / a.length) + '–' + Math.floor((dur(j) * (i + 1)) / a.length) + 's',
    }));
  }
  function refList(j, preview) {
    const textOnly = new Set(preview?.textOnly.map((v) => v.id));
    return div(
      'streets',
      ...refsFor(j).map((a) =>
        row(
          pic(artIds[a]),
          grow(
            sub((isDemo && a < actorCount ? '石猴 · ' : '') + looks[a]),
            sm(
              (textOnly.has(a) ? '本段仅用文字 · 原图保留' : artIds[a] ? '参考 V' + (isDemo ? s.refs[a] : referenceVersion(s.images[a], s.ep, s)) : '文字设定') +
                ' · ' +
                (a < actorCount ? '角色' : a >= actorCount + sceneCount ? '道具' : '场景'),
            ),
          ),
          !isDemo ? link(artIds[a] ? '查看' : '补图', 'showAsset:' + a) : null,
        ),
      ),
    );
  }
  function transition(j) {
    if (!isDemo) return div('inset stack', pair('下段衔接', handoff(j + 1)), txt(mod(j + 1).opening));
    return div(
      'pair',
      div('', pic(lastPic(j), 'wide'), sm(pad(j + 1) + ' 尾帧 · V' + (ep().use[j] || 1))),
      icon('arrow-right'),
      div('', pic(firstPic(j + 1), 'wide'), sm(pad(j + 2) + ' 首帧 · V' + (ep().use[j + 1] || 1))),
    );
  }
  function script() {
    const j = s.index,
      e = ep(),
      x = mod(j);
    const board = plate(
      bar(h2(clipName() + ' · ' + brief()), mono(clock(starts()) + ' – ' + clock(end(j)))),
      tabs(['分镜脚本', '造型与衔接', s.movie ? '分场依据' : '原文依据'], 'detail', s.detail, true),
    );
    if (x.sections && s.detail < 2) {
      const timeline = div('sectionTimeline', inline(tag('段内时间轴', 'pink'), sm('按时间切换造型和场景 · 一次生成')));
      for (const label of sectionLabels(x, assetsInUse(s, s.ep + 1))) {
        const [seconds, ...detail] = label.split(' · ');
        timeline.append(div('sectionRow', mono(seconds), span(detail.join(' · '))));
      }
      board.append(timeline);
    }
    if (!s.detail) {
      const panel = div('');
      cuts(j).forEach((c) =>
        panel.append(div('scriptEntry', mono(c.t), div('', sub(c.cam), txt(c.body), sm('声音　' + c.sound)))),
      );
      board.append(
        panel,
        div(
          'inset',
          pair('对白', cueNames(j) || '无对白'),
          pair('运镜', camera(j)),
          isDemo ? null : pair('声音', mod(j).sound),
        ),
      );
      if (e.direction) board.append(hint(e.direction, 'violet', 'pen-line'));
    } else if (s.detail === 1) {
      board.append(
        refList(j),
        !isDemo && (j || continuous(j)) ? pair('上段尾帧', priorMod(j)?.tail || '') : null,
        pair('起镜', !isDemo ? handoff(j) + ' · ' + x.opening : j ? handoff(j) + ' · ' + tail(j - 1) : '首段独立起镜'),
        pair('结束', tail(j)),
        j < plan().length - 1 ? transition(j)
          : s.movie ? hint(s.movie.units[s.ep].part < s.movie.units[s.ep].parts
            ? '同场延续，下一单元从此处接拍。' : s.movie.units[s.ep].transition || '本场结束。')
          : hint('本集结束，保留收尾停顿。'),
      );
    } else
      board.append(
        div(
          'guide',
          sampleOpening()
            ? evidence[beat()][0]
            : isDemo
              ? chapterText[s.ep]
              : sourceRange(chapterText[s.ep], plan(), j),
        ),
        txt(s.movie ? '上方为当前分镜对应的分场内容，可对照原著节选。'
          : sampleOpening() ? evidence[beat()][1] : '依据本章事件顺序，自动关联对应人物与场景。'),
        readButton(),
      );
    board.append(
      bar(
        inline(
          disable(secondary('编辑本段', 'editShot', 'pencil-line'), x.locked),
          link(x.locked ? '解除锁定' : '锁定', 'lock', x.locked ? 'unlock' : 'lock-keyhole'),
        ),
        inline(
          x.sections ? link('剧本版本', 'scriptVersions', 'history') :
            disable(link('拆分', 'split', 'scissors'), x.locked || dur() < 6),
          isDemo && disable(
            link('合并下段', 'merge', 'combine'),
            !shot(j + 1) || x.locked || mod(j + 1).locked || dur() + dur(j + 1) > limit(e),
          ),
        ),
      ),
    );
    return [
      topStage('剧本分段', isDemo ? null : tag(ep().scriptModel, 'violet')),
      segmentBar(),
      isDemo ? null : scriptImageNotice(),
      board,
      foot(
        back('生成设置', 'nav:setup'),
        primary(e.k >= 2 ? '查看视频提示词' : '确认分段，生成提示词', 'prompts', 'wand-sparkles'),
      ),
    ];
  }
  function promptText(j) {
    if (!isDemo) return currentPrompt(mod(j));
    if (mod(j).prompt) return mod(j).prompt;
    const d = dur(j);
    return [
      ratios[s.ratio] + ' / ' + d + ' 秒 / ' + s.style,
      ...(project.world ? ['世界观　' + project.world] : []),
      '参考　' +
        refsFor(j)
          .map((a) => looks[a] + ' V' + s.refs[a] + '，' + s.descriptions[a])
          .join(' '),
      '起镜　' + (j ? handoff(j) + '。' + tail(j - 1) : unitLabel('独立建立本集场景。')),
      '摄影　' + camera(j),
      ...cuts(j).map((c) => c.t + '　' + c.cam + '，' + c.body + ' ' + c.sound + '。'),
      '尾帧　' + tail(j),
      '声音　' + (cueNames(j) || '只保留环境声，无台词。'),
      '要求　' + s.rules + ep().direction,
      '避免　' + s.avoid,
    ].join(nl);
  }
  function promptPanel() {
    const j = s.index,
      e = ep();
    const panel = plate(
      bar(h2(clipName() + ' · ' + brief()), link('编辑提示词', 'editPrompt', 'pencil-line')),
      tabs(['完整提示词', '模型输入'], 'pt', s.promptTab, true),
    );
    if (!s.promptTab)
      panel.append(
        div('prompt copytext', promptText(j)),
        bar(
          inline(
            link('选中全文', 'selectText', 'text-select'),
            isDemo ? null : link('重新生成本段', 'regen', 'refresh-cw'),
          ),
          mod().prompt
            ? link('恢复自动提示词', 'autoPrompt', 'rotate-ccw')
            : tag(isDemo ? 'AI 提示词样稿' : mod().promptModel, 'violet', 'sparkles'),
        ),
      );
    else
      panel.append(
        refList(j),
        pair('画面', (isDemo ? models[model(e)] : capText(e)) + ' · ' + ratios[s.ratio] + ' · ' + dur() + ' 秒'),
        pair('衔接', handoff()),
        hint(
          !isDemo
            ? mediaSummary()
            : model(e)
              ? '模型 B 按文字描述接续，参考图说明已合并到提示词。'
              : '模型 A 支持参考图，连续动作自动引用前一段尾帧。',
        ),
      );
    return [
      topStage('视频提示词'),
      segmentBar(),
      panel,
      foot(back('剧本分段', 'nav:script'), primary('确认提示词，进入视频生成', 'toVideo', 'video')),
    ];
  }
  const findShot = (b, e = ep()) =>
    Math.max(
      0,
      e.plan.findIndex((q) => q[0] === b || (q[3] || []).includes(b)),
    );
  const audioEdit = (k, e = ep()) => e.edits[k] || {};
  const mute = (k) => ep().mutes.includes(k);
  const usesNative = (j) => (isDemo ? !!mod(j).native : mod(j).native !== 0);
  function cues() {
    const e = ep();
    if (!e.plan.length) return [];
    if (!isDemo) return realCues(e);
    const lines = speakPlan[s.ep].map(([b, f, v]) => ({ j: findShot(b), f, v }));
    return lines.map(({ j, f, v }, i) => {
      const x = audioEdit('d' + i),
        fixed = v === 7,
        raw = usesNative(j) && !fixed;
      const original = { person: fixed ? '群猴' : '石猴', word: words[v] };
      const baseVoice = assetVoice(shotLook(j));
      const voice = fixed ? 2 : raw ? 1 - baseVoice : (x.voice ?? baseVoice);
      const lo = starts(j), hi = end(j), local = lines.filter((line) => line.j === j);
      // Keep the demo subtitle timings independent of recorded speech.
      const len = [1.68, 0.82, 1.06, 1.36, 2.28, 1.44, 1.08, 1.47][v];
      const fraction = local.every((l) => l.v === v || l.f !== f) ? f : (local.indexOf(lines[i]) + 0.12) / local.length;
      const at = clamp(
        lo + baseDuration(e, j) * fraction + (e.use[j] === 2 ? 0.5 : 0) + (x.delay || 0),
        lo + 0.05,
        hi - len - 0.08,
      );
      const subAt = clamp(at - 0.1 + (x.shift || 0), lo, hi - 0.25);
      const defaultLength = Math.max(2.1, len + 0.8);
      return {
        i,
        j,
        at,
        v,
        voice,
        baseVoice,
        fixed,
        len,
        raw,
        person: original.person,
        word: original.word,
        subtitle: x.word || original.word,
        subAt,
        subEnd: Math.min(hi, subAt + Math.max(0.25, x.length || defaultLength)),
        vol: x.vol ?? 90,
      };
    });
  }
  const fxNames = ['山风', '碎石', '脚步', '石声', '水花'];
  function effects() {
    return plan().map((q, j) => {
      if (!isDemo) return { j, at: starts(j), base: starts(j), name: mod(j).sound, delta: 0 };
      const type = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => [0, 1, 2, 3, 4, 4, 0, 2, 2][i])[shotPic(j)];
      const base = round(
        starts(j) +
          (j === 3 && sampleOpening() ? Math.min(4.35, dur(j) * 0.53) : baseDuration(ep(), j) * 0.39) +
          (ep().use[j] === 2 ? 0.6 : 0),
      );
      const delta = audioEdit('f' + j).delta || 0;
      return { j, base, at: clamp(base + delta, starts(j), end(j) - 0.2), type, name: fxNames[type], delta };
    });
  }
  function selectCue(i) {
    const c = cues()[i] || cues()[0];
    if (!c) return;
    s.activeLine = c.i;
    s.index = c.j;
    s.activeFx = c.j;
    s.cursor = s.mix === 1 ? c.subAt + Math.min(0.1, (c.subEnd - c.subAt) / 2) : c.at + 0.12;
  }
  function shotSelect(j) {
    s.index = clamp(j, 0, plan().length - 1);
    s.activeFx = s.index;
    s.cursor = starts() + 0.16;
    s.cut = Math.max(0, Math.min(s.index, plan().length - 2));
    s.candidate = 0;
    const l = cues().find((x) => x.j === s.index);
    if (l) {
      s.activeLine = l.i;
      s.cursor = l.at + 0.1;
    }
  }
  function mixAudio(from, to, solo = '') {
    const e = ep(),
      v = cues(),
      sounds = effects(),
      pcm = newTrack(to - from),
      offset = audioSecond(from);
    const music = !solo || solo === 'music',
      ambient = !solo || solo === 'fx';
    if (!isDemo)
      return musicBed(
        {
          total: total(),
          music: music && !mute(2) && !musicOf(e) ? e.music : null,
          level: e.level,
          duck: e.duck,
          lines: mute(0) ? [] : v.filter((c) => c.raw),
        },
        from,
        to,
      );
    const piano = musicOf(e) ? null : score(e.music),
      sea = isDemo ? wind() : null,
      len = total(),
      env = new Float32Array(pcm.length);
    if (!mute(0))
      for (const c of v) {
        const a = c.at - from,
          b = a + c.len;
        for (let i = Math.max(0, audioSecond(a - 0.22)); i < Math.min(pcm.length, audioSecond(b + 0.45)); i++)
          env[i] = Math.max(env[i], Math.min(1, (i / sr - a + 0.22) / 0.22, (b + 0.45 - i / sr) / 0.45));
      }
    for (let i = 0; i < pcm.length; i++) {
      const t = i / sr + from,
        f = Math.max(0, Math.min(1, t / 1.4, (len - t) / 2));
      if (piano && !mute(2) && music)
        pcm[i] +=
          (((piano[(offset + i) % piano.length] || 0) * e.level) / 100) * f * Math.pow(10, (-e.duck * env[i]) / 20);
      if (isDemo && !mute(3) && ambient) pcm[i] += ((sea[(offset + i) % sea.length] * e.amb) / 150) * f;
    }
    if (isDemo && !mute(4) && ambient) for (const f of sounds) panIn(pcm, f.at - from, sfx(f.type, 1.45), e.fx / 100);
    for (let i = 0; i < pcm.length; i++)
      pcm[i] = 0.9 * Math.tanh(pcm[i]) * Math.min(1, i / 180, (pcm.length - i) / 260);
    return pcm;
  }
  function halt() {
    if (!isDemo) $('picture')?.querySelector('video:not(.seamStill)')?.pause();
    playToken++;
    for (const source of extraSources) {
      source.stop();
      source.disconnect();
    }
    extraSources = [];
    cancelAnimationFrame(raf);
    if (src) {
      src.onended = null;
      try {
        src.stop();
      } catch {}
      src.disconnect();
      src = null;
    }
    running = null;
  }
  async function play(from, to, solo = '', pcm = null) {
    if (running) {
      halt();
      if (root.querySelector('.cutPanel')) commitTime(s.cursor);
      else syncPlayer();
      return;
    }
    halt();
    const token = playToken;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      audioCtx = audioCtx || new AC();
      const [clips] = await Promise.all([pcm ? [] : library.prepare(ep(), total(), from, to, solo), audioCtx.resume()]);
      if (token !== playToken) return;
      const samplesNow = pcm || mixAudio(from, to, solo);
      if (token !== playToken) return;
      const buffer = audioCtx.createBuffer(1, samplesNow.length, sr);
      buffer.getChannelData(0).set(samplesNow);
      src = audioCtx.createBufferSource();
      src.buffer = buffer;
      src.connect(audioCtx.destination);
      const time = audioCtx.currentTime + 0.015;
      const lines = cues();
      extraSources = scheduleClips(
        audioCtx,
        clips,
        time,
        from,
        to,
        ep().duck,
        mute(0) ? [] : lines.filter((c) => isDemo || c.raw),
      );
      src.start(time);
      running = { time, solo, lines };
      const move = () => {
        if (!running || token !== playToken) return;
        if (!pcm) s.cursor = clamp(from + audioCtx.currentTime - running.time, from, to);
        syncPlayer();
        raf = requestAnimationFrame(move);
      };
      src.onended = () => {
        if (token !== playToken) return;
        halt();
        if (!pcm) s.cursor = from;
        syncPlayer();
      };
      move();
    } catch (error) {
      if (token !== playToken) return;
      halt();
      message = error.message || '当前环境不能播放声音，仍可逐段查看分镜与字幕。';
      render();
    }
  }
  function getJoin(j) {
    const endScene = isDemo ? locationOf(j) : endingScene(mod(j));
    return ep().joins[j] || [endScene === locationOf(j + 1) ? 0 : 2, 0.4];
  }
  function imageAt(j, t, v = ep().use[j]) {
    if (t < 0.16) return firstPic(j);
    if (t > dur(j) - 1.6) return lastPic(j, v);
    if (sampleOpening() && beat(j) === 3) {
      if (t < 1.5) return 3;
      if (Math.abs(t - effects()[j].at + starts(j) - 0.4) < 0.73) return 5;
    }
    return shotPic(j);
  }
  function player() {
    const screen = id(div('screen', id(tag('分镜样片'), 'frameMark')), 'picture');
    captionBox(
      screen,
      id(div('subtitle'), 'subtitle'),
      (key, value, first) => {
        if (first) {
          halt();
          rememberMix();
        }
        ep()[key] = value;
        const slider = root.querySelector('[data-key="e:' + key + '"]');
        if (slider) {
          slider.value = value;
          slider.closest('label').querySelector('output').textContent = value + '%';
        }
        syncPlayer();
      },
      () => {
        render();
        save();
      },
      isDemo ? null : projectFormat(s),
    );
    const seek = id(mk('input'), 'scrub');
    Object.assign(seek, { type: 'range', min: 0, max: total(), step: 0.01, value: s.cursor });
    seek.setAttribute('aria-label', '播放进度');
    return div(
      s.ratio ? 'landscape' : '',
      div(
        'studioPlayer',
        screen,
        div(
          'playbar',
          id(sq('播放预览', 'play', 'play'), 'playerBtn'),
          seek,
          id(mono(''), 'timer'),
          sq('从头播放', 'beginPlay', 'rotate-ccw'),
        ),
      ),
    );
  }
  function syncPlayer(dragClip) {
    const screen = $('picture');
    if (!screen || !plan().length) return;
    const e = ep(),
      video = s.page === 'video',
      t = s.cursor,
      j = atTime(t),
      spanTime = dur(j);
    let pic1 = imageAt(j, t - starts(j), video && s.candidate ? s.candidate : e.use[j]),
      pic2 = -1,
      opacity = 1;
    if (isDemo && !video && ['edit', 'export', 'done'].includes(s.page)) {
      const k = plan().findIndex(
        (q, i) => i < plan().length - 1 && getJoin(i)[0] && Math.abs(end(i) - t) < getJoin(i)[1] / 2,
      );
      if (k !== -1) {
        const [type, d] = getJoin(k),
          u = clamp(0.5 + (t - end(k)) / d, 0, 1);
        if (type === 1) {
          pic1 = lastPic(k);
          pic2 = firstPic(k + 1);
          opacity = u;
        } else opacity = Math.abs(2 * u - 1);
      }
    }
    if (!isDemo) {
      const file = selectedFile(mod(j));
      if (file) {
        let v = screen.querySelector('video:not(.seamStill)');
        const key = mediaUrl(file);
        let still = screen.querySelector('.seamStill');
        if (!v || v.dataset.key !== key) {
          const previous = v;
          previous?.pause();
          // Reuse the preloaded next take. Keep the outgoing take available
          // for the second half of the dissolve without opening a third player.
          if (still?.dataset.key === key && still.dataset.head === '1') {
            v = still;
            v.classList.remove('seamStill');
            delete v.dataset.layer;
          } else {
            still?.remove();
            v = mediaPlayer(file);
            screen.append(v);
          }
          v.controls = false;
          v.muted = true;
          v.dataset.key = key;
          still = previous;
          if (still) {
            still.muted = true;
            still.classList.add('seamStill');
          }
        }
        v.muted = !usesNative(j) || mute(0) || !running || !!(running.solo && running.solo !== 'voice');
        const local = Math.max(0, Math.min(t - starts(j), Number.isFinite(v.duration) ? v.duration - 0.001 : spanTime));
        if (Math.abs(v.currentTime - local) > (running ? 0.18 : 0.002)) v.currentTime = local;
        if (running && v.paused && !v.ended) v.play().catch(() => {});
        if (!running) v.pause();
        const right = t >= end(j) - 0.5;
        const cut = right ? j : j - 1;
        const join = !video && cut >= 0 && cut < plan().length - 1 ? getJoin(cut) : [0, 0];
        const phase = seamAt(join, t - (cut >= 0 ? end(cut) : 0));
        v.style.opacity = phase && !phase.dissolve ? phase.visibility : 1;
        const adjacent =
          !video && ((right && j + 1 < plan().length && (running || join[0] === 1)) || phase?.dissolve)
            ? selectedFile(mod(right ? j + 1 : j - 1))
            : null;
        if (adjacent) {
          const pos = right ? 0 : Math.max(0, dur(j - 1) - 1 / renderFps);
          const id = mediaUrl(adjacent) + '@' + pos;
          if (still?.dataset.layer !== id) {
            if (still?.dataset.key !== mediaUrl(adjacent)) {
              still?.remove();
              still = mediaPlayer(adjacent);
              screen.append(still);
            }
            still.classList.add('seamStill');
            still.dataset.key = mediaUrl(adjacent);
            still.dataset.head = right ? '1' : '0';
            still.dataset.layer = id;
            still.controls = false;
            still.muted = true;
            still.preload = 'auto';
            const position = () => {
              if (still.dataset.layer === id) still.currentTime = Math.max(0, Math.min(pos, still.duration - 0.001));
            };
            if (still.readyState) position();
            else still.addEventListener('loadedmetadata', position, { once: true });
          }
          still.style.opacity = phase?.dissolve ? (right ? phase.mix : 1 - phase.mix) : 0;
        } else still?.remove();
      } else {
        screen.querySelector('.seamStill')?.remove();
        const old = screen.querySelector('video');
        old?.pause();
        old?.remove();
      }
      $('frameMark').textContent = pad(j + 1) + ' · 本机视频 V' + ep().use[j];
    } else {
      const stamp = pic1 + '-' + pic2 + '-' + s.ratio;
      if (screen.dataset.stamp !== stamp) {
        screen.querySelectorAll('.art').forEach((n) => n.remove());
        screen.append(pic(pic1, s.ratio ? 'wide' : 'portrait'));
        if (pic2 >= 0) screen.append(pic(pic2, s.ratio ? 'wide' : 'portrait'));
        screen.dataset.stamp = stamp;
      }
      screen.lastElementChild.style.opacity = opacity;
      $('frameMark').textContent =
        pad(j + 1) +
        ' · ' +
        (video && !ep().use[j] ? '参考分镜' : s.candidate && video ? '候选 V' + s.candidate : '分镜样片');
    }
    const lines = running?.lines || cues();
    const editing = s.page === 'audio' && s.mix === 1 && !running;
    const selected = lines[s.activeLine];
    const c =
      dragClip?.kind === 'caption'
        ? lines[dragClip.cue]
        : editing && selected && t >= selected.subAt && t < selected.subEnd
          ? selected
          : lines.find((c) => t >= c.subAt && t < c.subEnd);
    const show = e.sub !== 2 && !mute(1) && !video && !(e.sub === 1 && ['export', 'done'].includes(s.page));
    screen.paintCaption(e, show ? c?.subtitle || '' : '', s.ratio, editing && show && !!lines.length);
    const lo = video ? starts() : 0,
      hi = video ? end(s.index) : total();
    const thumb = $('scrub');
    thumb.min = lo;
    thumb.max = hi;
    if (Math.abs(thumb.valueAsNumber - t) > 0.01) thumb.value = t;
    $('timer').textContent = clock(Math.max(0, t - lo)) + ' / ' + clock(hi - lo);
    thumb.style.setProperty('--fraction', (hi > lo ? (100 * (t - lo)) / (hi - lo) : 0) + '%');
    screen.syncTakes?.(j);
    root.querySelector('.cutPanel')?.sync(t, !!running, !dragClip);
    const b = $('playerBtn');
    if (b.dataset.play !== String(!!running)) {
      b.dataset.play = String(!!running);
      b.setAttribute('aria-label', running ? '暂停预览' : '播放预览');
      b.replaceChildren(icon(running ? 'pause' : 'play'));
    }
  }
  function wave(n, pcm = null) {
    const w = div('audioWave');
    w.setAttribute('aria-hidden', 'true');
    for (let j = 0; j < n; j++) {
      let v = 0.12 + Math.abs(0.4 * Math.sin(j * 1.37) + 0.28 * Math.sin(j * 0.61) + 0.15 * Math.cos(j * 4.7));
      if (pcm) {
        const lo = Math.floor((pcm.length * j) / n),
          hi = Math.floor((pcm.length * (j + 1)) / n);
        let a = 0;
        for (let l = lo; l < hi; l += 4) a = Math.max(a, Math.abs(pcm[l]));
        v = Math.min(0.96, 0.1 + Math.sqrt(a));
      }
      const line = mk('i');
      line.style.height = v * 100 + '%';
      w.append(line);
    }
    return w;
  }
  const library = mixLibrary(book?.id, shelf.workspace, !!store?.account);
  let completedFilms = '';
  const films =
    store?.account && !isDemo
      ? renderCenter(shelf, () => {
          const count = films.count();
          if ($('counter'))
            $('counter').textContent = (shelf.background?.jobs?.filter(activeJob).length || 0) + count || '';
          const completed = s.ids.filter((i) => films.has(book.id, i)).join(',');
          if (completed !== completedFilms) {
            completedFilms = completed;
            if (['home', 'movieExport'].includes(s.page) && !busy && !modal && !remote) render();
          }
        })
      : null;
  const hasEdition = (e) => e.k === 7 || !!films?.has(book.id, s.episodes.indexOf(e));
  const sessions = new WeakMap();
  const mixKeys = [
    'edits',
    'autoCaptions',
    'music',
    'level',
    'duck',
    'mutes',
    'sub',
    'pos',
    'captionStyle',
    'captionSize',
    'captionWidth',
    'captionBottom',
    'soundLibrary',
    'fxClips',
    'selectedFx',
    'fx',
    'amb',
    'voiceLevel',
    'joins',
  ];
  let stopWatching,
    extraSources = [],
    historyTarget = null;
  function session() {
    const e = ep();
    if (!sessions.has(e)) sessions.set(e, { zoom: total() > 70 ? 2 : 1, snap: true, left: 0, undo: [], redo: [] });
    return sessions.get(e);
  }
  function snapshotMix() {
    const e = ep();
    return structuredClone({
      values: Object.fromEntries(mixKeys.map((k) => [k, e[k]])),
      native: plan().map((_, i) => mod(i).native),
      cursor: s.cursor,
      mix: s.mix,
      index: s.index,
      line: s.activeLine,
    });
  }
  function rememberMix(target = null) {
    if (target && historyTarget === target) return;
    historyTarget = target;
    const state = session();
    state.undo.push(snapshotMix());
    if (state.undo.length > 32) state.undo.shift();
    state.redo = [];
    ep().k = Math.min(ep().k, 5);
  }
  function rewindMix(dir) {
    const { undo, redo } = session(),
      from = dir < 0 ? undo : redo;
    if (!from.length) return;
    halt();
    (dir < 0 ? redo : undo).push(snapshotMix());
    const record = from.pop();
    Object.assign(ep(), record.values);
    record.native.forEach((native, i) => patchShot(i, { native }));
    Object.assign(s, {
      mix: record.mix,
      index: record.index,
      activeFx: record.index,
      cursor: record.cursor,
      activeLine: record.line,
    });
    ep().k = Math.min(ep().k, 5);
    render();
    save();
  }
  function closestCue(t) {
    const list = cues();
    const d = (c) => Math.max(c.subAt - t, t - c.subEnd, 0);
    return list.find((c) => t >= c.subAt && t < c.subEnd) || list.reduce((v, c) => (!v || d(c) < d(v) ? c : v), null);
  }
  function seek(t, clip) {
    halt();
    s.cursor = clamp(t, 0, total());
    syncPlayer(clip);
  }
  function commitTime(t, clip, patch) {
    halt();
    const e = ep();
    if (patch) {
      rememberMix();
      if (clip.kind === 'caption') {
        const c = cues()[clip.cue];
        const fields = { shift: patch.start - (c.at - 0.1), length: patch.length };
        if (isDemo) Object.assign((e.edits['d' + c.i] ??= {}), fields);
        else editCaption(e, c, fields);
      } else Object.assign(clip.edit, patch);
    }
    s.cursor = clamp(t, 0, total());
    s.index = atTime(s.cursor);
    s.activeFx = s.index;
    s.cut = Math.max(0, Math.min(s.index, plan().length - 2));
    const cue = clip?.kind === 'caption' || clip?.cue != null ? cues()[clip.cue] : closestCue(s.cursor);
    if (cue) s.activeLine = cue.i;
    if (s.page === 'audio' && clip) {
      if (clip.kind === 'picture' || clip.kind === 'voice') s.mix = 0;
      if (clip.kind === 'caption') s.mix = 1;
      if (clip.kind === 'music') s.mix = 2;
      if (clip.kind === 'fx' || clip.kind === 'amb') {
        s.mix = 3;
        if (clip.edit) e.selectedFx = clip.id;
      }
    }
    if (s.page === 'edit' && clip?.kind === 'picture') s.edit = 0;
    render();
    if (patch) save();
  }
  function timeline() {
    const e = ep(),
      len = total(),
      lines = cues(),
      tracks = audioClips(e, len),
      rows = [];
    const marks = plan().map((_, j) => starts(j));
    function add(name, kind, muteIndex, clips, empty) {
      rows.push({
        name,
        kind,
        mute: muteIndex,
        muted: muteIndex != null && mute(muteIndex),
        clips: clips.map((c) => ({ ...c, kind })),
        empty,
      });
    }
    const shots = plan().map((q, j) => ({
      id: 'v' + j,
      start: marks[j],
      length: dur(j),
      selected: s.index === j,
      name: pad(j + 1) + ' · ' + dur(j) + 's',
      url: selectedFile(mod(j))?.type === 'drama' ? mediaUrl(selectedFile(mod(j))) : null,
    }));
    add('画面', 'picture', null, shots);
    add(
      isDemo ? '配音' : '原声',
      'voice',
      0,
      isDemo
        ? lines.map((c) => ({
            cue: c.i,
            id: 'voice' + c.i,
            start: c.at,
            length: c.len,
            name: c.person,
            selected: c.i === s.activeLine,
          }))
        : shots.map((c, j) => ({
            ...c,
            id: 'voice' + j,
            peaks: trackOf(e, j)?.peaks,
            seconds: trackOf(e, j)?.seconds,
            name: (usesNative(j) ? '原声 ' : '静音 ') + pad(j + 1),
            url: null,
          })),
    );
    const captions = lines.map((c) => ({
      id: 'cue' + c.i,
      cue: c.i,
      start: c.subAt,
      length: c.subEnd - c.subAt,
      name: c.subtitle,
      warning: !!c.reason,
      locked: !!c.locked,
      selected: s.activeLine === c.i,
      editable: true,
      minLength: 0.25,
      min: starts(c.j),
      max: end(c.j),
    }));
    lanesFor(captions).forEach((lane, i) => add(i ? '字幕 ' + (i + 1) : '字幕', 'caption', 1, lane, unitLabel('本集暂无字幕')));
    function item(c) {
      return {
        ...c,
        name: c.item.name,
        peaks: c.item.peaks,
        seconds: c.item.seconds,
        editable: true,
        trimSource: !c.loop,
        max: len,
        sourceLength: c.loop ? Infinity : c.item.seconds,
        selected: c.kind === 'music' ? s.mix === 2 : c.id === e.selectedFx,
      };
    }
    const song = tracks.find((c) => c.kind === 'music');
    add(
      '配乐',
      'music',
      2,
      song
        ? [item(song)]
        : musicOf(e)
          ? []
          : [
              {
                start: 0,
                length: len,
                name: musicName(e) + ' · 避让 ' + e.duck + ' dB',
                id: 'music',
                selected: s.mix === 2,
              },
            ],
    );
    const fx = tracks.filter((c) => c.kind === 'fx').map(item);
    if (isDemo) {
      add('环境', 'amb', 3, [{ start: 0, length: len, name: '山间水声', id: 'ambient' }]);
      fx.push(
        ...effects().map((f) => ({ id: 'f' + f.j, name: f.name, start: f.at, length: Math.min(1.45, len - f.at) })),
      );
    }
    lanesFor(fx).forEach((clips, i) =>
      add(i ? '音效 ' + (i + 1) : '音效', 'fx', 4, clips, '上传音效后，在播放头位置添加'),
    );
    return timelinePanel({
      rows,
      session: session(),
      total: len,
      time: () => s.cursor,
      halt,
      seek,
      commit: commitTime,
      marks: [...marks, len],
      history: rewindMix,
      toggle: (i) => go('mute:' + i),
      play: (restart) => {
        if (restart === true) {
          halt();
          go('beginPlay');
        } else go('play');
      },
    });
  }
  document.addEventListener('keydown', (evt) => {
    if (
      !root.querySelector('.cutPanel') ||
      evt.defaultPrevented ||
      evt.isComposing ||
      evt.target.closest('input,select,textarea,dialog,[contenteditable=true]') ||
      document.querySelector('dialog[open]')
    )
      return;
    if ((evt.ctrlKey || evt.metaKey) && evt.key.toLowerCase() === 'z') {
      evt.preventDefault();
      rewindMix(evt.shiftKey ? 1 : -1);
      return;
    }
    if (evt.ctrlKey || evt.metaKey || evt.altKey) return;
    if (evt.code === 'Space') {
      if (evt.target.closest('button') && evt.target.matches(':focus-visible')) return;
      evt.preventDefault();
      if (!evt.repeat) go('play');
    } else if (evt.key === 'ArrowLeft' || evt.key === 'ArrowRight') {
      evt.preventDefault();
      commitTime(s.cursor + (evt.key === 'ArrowLeft' ? -1 : 1) * (evt.shiftKey ? 1 : 1 / 24));
    }
  });
  function video() {
    const e = ep(),
      j = s.index,
      v = e.use[j],
      prev = j > 0 && e.use[j - 1],
      bad = e.fail === j,
      which = unmade();
    const tools = plate(
      bar(
        h2(clipName() + ' · ' + dur() + ' 秒'),
        tag(
          bad ? '生成失败' : v ? '采用 V' + v : !j || prev ? '准备就绪' : '等待上一段',
          bad ? 'red' : v ? 'green' : 'gold',
        ),
      ),
      tabs(['生成输入', '版本管理', '检查衔接'], 'vt', s.videoTab, true),
    );
    if (!s.videoTab) {
      tools.append(
        row(
          ...refsFor().map((a) => pic(artIds[a])),
          grow(
            sub(
              refsFor()
                .map((a) => looks[a])
                .join(' / '),
            ),
            sm(model(e) ? '参考描述已合并进提示词' : '已带入参考图与提示词'),
          ),
        ),
        pair('生成模型', models[model(e)]),
        pair('首帧', handoff() + (prev && handoff() !== '独立起镜' ? ' · 第 ' + pad(j) + ' 段 V' + prev : '')),
        txt(brief()),
        bar(
          link('查看完整输入', 'showInput', 'scan-text'),
          v
            ? secondary('单段重生成', 'redo', 'refresh-cw')
            : disable(secondary('生成本段', 'makeOne', 'play'), e.task > 0 || (j > 0 && !prev)),
        ),
      );
    } else if (s.videoTab === 1) {
      const alt = v === 1 ? 2 : 1,
        newLen = baseDuration(e, j) + (alt === 2 ? Math.min(2, limit(e) - baseDuration(e, j)) : 0);
      if (!v) tools.append(hint('生成本段后可对比候选版本。'));
      else if (!s.candidate)
        tools.append(
          entry(pic(shotPic(), 'wide'), 'V' + v + ' · 当前采用', dur() + ' 秒 · 其他段独立保留'),
          secondary(v === 1 ? '生成 V2 候选' : '对比原版 V1', 'redo', 'refresh-cw'),
        );
      else
        tools.append(
          two(
            div('', pic(lastPic(j, v), 'wide'), sm('当前 V' + v + ' · ' + dur() + 's')),
            div('', pic(lastPic(j, alt), 'wide'), sm('候选 V' + alt + ' · ' + newLen + 's')),
          ),
          hint(
            unitLabel('整集 ') +
              clock(total()) +
              ' → ' +
              clock(total() - dur() + newLen) +
              '。保留配音、字幕和手动偏移，重算时间并复核接点及动作音。',
            'gold',
            'replace',
          ),
          bar(link('保留当前版', 'keep'), primary('采用 V' + alt, 'adopt', 'check')),
        );
    } else {
      if (plan().length > 1) {
        const k = Math.min(j, plan().length - 2);
        tools.append(
          transition(k),
          pair('衔接', handoff(k + 1)),
          txt(tail(k)),
          link('去拼接页核对转场', 'nav:edit', 'blend'),
        );
      } else tools.append(hint(unitLabel('本集只有一段，无需检查段间衔接。')));
    }
    if (bad)
      tools.append(
        hint('服务超时，未返回成品。已保留前 ' + j + ' 段。', 'red', 'circle-alert', link('仅重试本段', 'retry')),
      );
    const run = e.task > 0;
    if (run) tools.append(taskHint(e));
    const action = run
      ? secondary('查看任务', 'queue', 'list-video')
      : e.fail >= 0
        ? primary('仅重试第 ' + pad(e.fail + 1) + ' 段', 'retry', 'refresh-cw')
        : which >= 0
          ? primary('按顺序生成剩余 ' + (plan().length - progress()) + ' 段', 'makeAll', 'sparkles')
          : primary('确认视频，进入混音', 'toAudio', 'audio-lines');
    return [
      topStage('视频生成'),
      segmentBar(true),
      div('filmboard' + (s.ratio ? ' landscape' : ''), player(), tools),
      bar(sm('分镜样片 · 已生成 ' + progress() + ' / ' + plan().length + ' 段'), link('生成说明', 'showInput', 'info')),
      foot(back('视频提示词', 'nav:prompt'), action),
    ];
  }
  function mixButton(label, iconName, fn, main = false) {
    const b = main ? primary(label, '', iconName) : secondary(label, '', iconName);
    b.onclick = fn;
    return b;
  }
  function updateMix(fn) {
    halt();
    rememberMix();
    fn();
    render();
    save();
  }
  function selectEffect(clip) {
    ep().selectedFx = clip.id;
    s.cursor = clip.start;
    s.activeFx = s.index = atTime(s.cursor);
  }
  function importAudio(kind) {
    const music = kind === 'music',
      title = music ? '配乐' : '音效';
    const file = mk('input');
    file.hidden = true;
    file.type = 'file';
    file.accept = 'audio/*,.wav,.mp3,.aac,.m4a,.flac,.ogg';
    file.setAttribute('aria-label', '上传' + title);
    const pick = mixButton('上传' + title, 'folder-open', () => file.click());
    const box = div(
      'mixDrop',
      file,
      icon(music ? 'music' : 'audio-lines'),
      grow(sub('拖入' + title + '文件'), sm('MP3、WAV、M4A 等 · 最长 5 分钟 · 64 MB 以内')),
      pick,
    );
    async function receive(blob) {
      if (!blob || !writable) {
        message = '当前项目无法保存，请检查连接。';
        render();
        return;
      }
      halt();
      syncPlayer();
      const e = ep(),
        start = s.cursor;
      const controller = new AbortController();
      const status = sm('正在解码并保存音频…');
      const dialog = openPanel('上传' + title, blob.name, status);
      dialog.addEventListener('close', () => controller.abort());
      try {
        const item = await library.upload(blob, kind, controller.signal);
        if (!dialog.open || e !== ep() || remote || !writable) return;
        rememberMix();
        (e.soundLibrary ??= []).push(item);
        if (music) {
          e.music = item.id;
          e.mutes = e.mutes.filter((i) => i !== 2);
        } else {
          selectEffect(placeEffect(e, item, start, total()));
          e.mutes = e.mutes.filter((i) => i !== 4);
        }
        dialog.close();
        message = '';
        render();
        await save();
      } catch (error) {
        status.textContent = error.message || '音频上传失败，请重试。';
        status.setAttribute('role', 'alert');
      }
    }
    file.onchange = () => {
      const f = file.files[0];
      file.value = '';
      if (f) receive(f);
    };
    box.ondragover = (evt) => {
      evt.preventDefault();
      box.classList.add('over');
    };
    box.ondragleave = () => box.classList.remove('over');
    box.ondrop = (evt) => {
      evt.preventDefault();
      box.classList.remove('over');
      receive(evt.dataTransfer.files[0]);
    };
    return box;
  }
  function subtitleTools(c) {
    const e = ep(),
      config = captionConfig(e);
    const chips = div(
      'captionPresets',
      ...captionPresets.map(([key, title]) => {
        const b = pressed(button('', ''), key === config.style);
        b.setAttribute('aria-label', '字幕样式 · ' + title);
        b.append(mk('span', 'capSample cap-' + key, '听雨'), sm(title));
        b.onclick = () =>
          updateMix(() => {
            e.captionStyle = key;
            s.cursor = c.subAt + 0.08;
          });
        return b;
      }),
    );
    const start = starts(c.j),
      finish = end(c.j);
    const locate = mixButton('定位本句', 'scan-eye', () => {
      halt();
      selectCue(c.i);
      render();
    });
    locate.title = '定位当前编辑的字幕';
    return [
      bar(grow(input('字幕内容', 'd:word', c.subtitle, 2, 180)), isDemo ? locate :
        div('ccCueButtons', locate, mixButton(c.locked ? '解锁本句' : '锁定本句', c.locked ? 'unlock' : 'lock',
          () => updateMix(() => editCaption(e,c,{locked: !c.locked}))))),
      ...(!isDemo ? [bar(inline(tag(c.locked ? '整句已锁定' : c.manual ? '保留手调' : c.synced ? '原声已对齐' : '剧本估时',
          c.locked || c.synced ? 'green' : 'violet'), sm(timeText(c.subAt) + ' — ' + timeText(c.subEnd))),
        mixButton('试听本句', 'play', () => play(Math.max(start,c.subAt-0.25), Math.min(finish,c.subEnd+0.25),'voice'))),
        ...(c.reason ? [hint(c.reason + (c.heard ? ' · 听到「' + c.heard + '」' : ''), 'gold', 'scan-eye',
          mixButton('确认无误', 'check', () => updateMix(() => { trackOf(e,c.j).lines[c.index].reason = ''; })))] : [])] : []),
      bar(h(unitLabel('整集样式')), inline(tag('安全框内自动换行', 'violet'), link(unitLabel('整集字幕'), 'srt', 'captions'))),
      chips,
      div(
        'grid3',
        range('字号', 'e:captionSize', config.size, 60, 160, 1, '%'),
        range('框宽', 'e:captionWidth', config.width, 45, 96, 1, '%'),
        range('距底', 'e:captionBottom', config.bottom, 3, 80, 1, '%'),
      ),
      two(
        range(
          '相对对白',
          'd:shift',
          round(c.subAt - c.at + 0.1),
          round(start - c.at + 0.1),
          round(finish - 0.25 - c.at + 0.1),
          0.01,
          's',
        ),
        range('显示时长', 'd:length', round(c.subEnd - c.subAt), 0.25, round(finish - c.subAt), 0.01, 's'),
      ),
      bar(
        grow(sub(timeText(c.subAt) + ' — ' + timeText(c.subEnd)), sm('拖动预览框调整位置，两侧手柄改宽度。')),
        select('字幕交付', 'e:sub', ['内嵌画面', '独立 SRT', '无字幕'], e.sub),
      ),
      e.mutes.includes(1) || e.sub === 2
        ? hint(
            '字幕已隐藏。',
            'gold',
            'eye',
            mixButton('显示字幕', 'eye', () =>
              updateMix(() => {
                e.mutes = e.mutes.filter((i) => i !== 1);
                if (e.sub === 2) e.sub = 0;
              }),
            ),
          )
        : null,
    ].filter(Boolean);
  }
  function audioFileLink(item) {
    const b = link('下载音频', '', 'download');
    b.onclick = async () => {
      try {
        await library.download(item);
      } catch (err) {
        message = err.message;
        render();
      }
    };
    return b;
  }
  function soundTools() {
    const e = ep(),
      music = s.mix === 2;
    const clips = audioClips(e, total()),
      arr = clips.filter((c) => c.kind === 'fx');
    const active = music ? clips.find((c) => c.kind === 'music') : arr.find((c) => c.id === e.selectedFx) || arr[0];
    const out = [importAudio(music ? 'music' : 'fx')];
    if (music) {
      const options = musicNames.map((label, n) => [n, label + ' · 内置']);
      for (const i of e.soundLibrary || []) if (i.kind === 'music') options.push([i.id, i.name]);
      out.push(select(unitLabel('整集配乐'), 'e:music', options, e.music));
    } else {
      const sounds = effectsOf(e);
      if (sounds.length) {
        const picker = select(
          '音效素材',
          '',
          sounds.map((item) => [item.id, item.name]),
          active?.item.id || sounds.at(-1).id,
          true,
        );
        const add = mixButton('添加到播放头', 'list-plus', () =>
          updateMix(() => {
            const sound = sounds.find((i) => i.id === picker.value);
            selectEffect(placeEffect(e, sound, s.cursor, total()));
          }),
        );
        out.push(bar(grow(picker), add));
      }
      if (arr.length)
        out.push(
          select(
            '已添加音效 · ' + arr.length + ' 处',
            'effectChoice',
            arr.map((c) => [c.id, timeText(c.start) + '  ' + c.item.name]),
            active.id,
          ),
        );
      else out.push(hint('先在时间线上定位，再上传音效。上传后自动放在播放头处，同一素材可多次添加。'));
    }
    if (active) {
      const a = active,
        item = a.item;
      out.push(
        bar(
          grow(
            sub(item.name),
            sm(timeText(a.start) + ' — ' + timeText(a.start + a.length) + '  ·  素材 ' + round(item.seconds) + ' 秒'),
          ),
          audioFileLink(item),
        ),
      );
      out.push(
        two(
          range('起始时间', 'sound:start', round(a.start), 0, round(total() - 0.05), 0.01, 's'),
          range('素材入点', 'sound:offset', round(a.offset), 0, round(item.seconds - 0.05), 0.01, 's'),
        ),
      );
      const length = range(
        '播放时长',
        'sound:length',
        round(a.length),
        0.05,
        round(Math.min(total() - a.start, a.loop ? total() : item.seconds - a.offset)),
        0.01,
        's',
      );
      out.push(
        two(
          length,
          music ? check('循环填充', 'sound:loop', a.loop) : range('本处音量', 'sound:volume', a.volume, 0, 150, 1, '%'),
        ),
      );
      if (!music)
        out.push(
          bar(
            mixButton('单独试听', 'play', () => play(a.start, a.start + a.length, a.id)),
            mixButton('带画面试听', 'circle-play', () =>
              play(Math.max(0, a.start - 1), Math.min(total(), a.start + a.length + 1)),
            ),
            mixButton('移除此处', 'x', () =>
              updateMix(() => {
                e.fxClips = e.fxClips.filter((i) => i.id !== a.id);
                delete e.selectedFx;
              }),
            ),
          ),
        );
    }
    if (music)
      out.push(
        two(
          range('音乐音量', 'e:level', e.level, 0, 100, 1, '%'),
          range('对白自动压低', 'e:duck', e.duck, 0, 22, 1, ' dB'),
        ),
        bar(sm('对白时自动降低音量，首尾淡入淡出。'), secondary('试听配乐', 'listenMusic', 'play')),
      );
    if (!music && !isDemo)
      out.push(
        node(
          'details',
          'mixDesign',
          mk('summary', '', '本段声音设计 · ' + clipName(s.activeFx)),
          txt(mod(s.activeFx).sound || '暂无声音设计'),
          select('本段视频原声', 'clipNative', ['静音', '播放视频自带的声音'], Number(usesNative(s.activeFx))),
        ),
      );
    const track = music ? 2 : 4;
    if (mute(track)) out.unshift(hint('该轨已静音。', 'gold', 'volume-x', secondary('恢复声音', 'mute:' + track)));
    return out;
  }
  function audio() {
    const e = ep(),
      c = cues()[s.activeLine] || cues()[0],
      f = effects()[s.activeFx] || effects()[0];
    const tools = plate(tabs([isDemo ? '配音' : '视频原声', '字幕', '配乐', '音效'], 'mixTab', s.mix));
    if (!isDemo && s.mix === 1) {
      const current = () => e === ep() && s.page === 'audio' && !remote;
      tools.append(captionTools({
        e, episode: s.ep, index: s.index, workspace: shelf.workspace, book: book.id,
        online: !!store?.account && writable, current,
        openPanel(...args) { halt(); return openPanel(...args); },
        async flush() {
          await pendingSave;
          if (!writable || !current()) throw Error('项目仍在同步，请刷新后核对。');
        },
        commit(fn, jump = false) {
          if (!current() || !writable) return;
          updateMix(() => {
            fn();
            s.activeLine = closestCue(s.cursor)?.i ?? 0;
            if (jump) selectCue(s.activeLine);
          });
        },
        locate(j,k) {
          const line = cues().find((l) => l.j === j && l.index === k);
          if (line) { selectCue(line.i); render(); }
        },
      }));
    }
    if (!isDemo && !s.mix) {
      const q = mod();
      const audition = link('试听本段原声', '', 'play');
      audition.onclick = () => play(starts(), end(s.index), 'voice');
      tools.append(
        select(
          '选择视频分段',
          'voiceShot',
          plan().map((_, j) => [j, clipName(j) + ' · ' + dur(j) + ' 秒']),
          s.index,
        ),
        select('本段视频原声', 'segmentSound', ['静音', '保留视频原声'], Number(usesNative(s.index))),
        bar(sub('剧本对白'), disable(audition, mute(0) || !usesNative(s.index) || !selectedFile(q))),
        ...(q.dialogue || []).map((d) => pair(d.speaker, d.line)),
        hint(mute(0) ? unitLabel('整集原声已静音，请在时间线恢复。') : unitLabel('使用视频自带音轨。打开「字幕」可按本段或整集原声对齐。')),
        shotVoices(q),
      );
    } else if (s.mix < 2 && !c) tools.append(hint(unitLabel('本集没有对白，可直接制作配乐或检查视频原声。')));
    else if (s.mix < 2) {
      tools.append(
        select(
          '定位台词',
          'cue',
          cues().map((v) => [
            v.i,
            tc(s.mix === 1 ? v.subAt : v.at) + ' · ' + v.person + '　' + (s.mix === 1 ? v.subtitle : v.word),
          ]),
          c.i,
        ),
      );
      if (!s.mix) {
        tools.append(
          bar(
            div(
              'audioInfo',
              pic(c.fixed ? 5 : artIds[shotLook(c.j)]),
              div(
                '',
                h(c.person + ' · ' + voiceLabels[c.voice]),
                sm(c.raw ? '使用模型原声' : !c.fixed && c.voice !== c.baseVoice ? '本句独立声线' : unitLabel('沿用全剧声线')),
              ),
            ),
            link('预览本句', 'linePlay', 'play'),
          ),
          sm('示例对白仅展示时间位置，未附人声录音。'),
          two(
            select(
              '视频原声策略',
              'native',
              ['原声静音 · 统一配音', isDemo ? '使用独立原声轨' : '本段播放视频原声'],
              c.raw ? 1 : 0,
            ),
            select(
              '本句音色',
              'cueVoice',
              c.fixed
                ? [[2, '群猴远声']]
                : [
                    [-1, unitLabel('跟随全剧')],
                    [0, '清禾'],
                    [1, '知夏'],
                  ],
              c.fixed ? 2 : (audioEdit('d' + c.i).voice ?? -1),
            ),
          ),
          two(
            range('对白起点', 'd:delay', audioEdit('d' + c.i).delay || 0, -0.8, 0.8, 0.05, 's'),
            range('本句音量', 'd:vol', c.vol, 0, 110, 1, '%'),
          ),
        );
        if (c.raw || (!c.fixed && c.voice !== c.baseVoice))
          tools.append(hint(unitLabel('当前声线与全剧不同。'), 'gold', 'ear', link('恢复统一声线', 'voiceReset')));
      } else {
        tools.append(...subtitleTools(c));
      }
    } else {
      tools.append(...soundTools());
    }
    if (s.mix === 3 && isDemo)
      tools.append(
        select(
          '动作位置',
          'fx',
          effects().map((a) => [a.j, pad(a.j + 1) + ' · ' + a.name + '　' + tc(a.at)]),
          f.j,
        ),
        range('相对动作偏移', 'f:delta', f.delta, -0.8, 0.8, 0.05, 's'),
        two(range('环境声', 'e:amb', e.amb, 0, 100, 1, '%'), range('动作音效', 'e:fx', e.fx, 0, 110, 1, '%')),
        bar(sm('落点 ' + tc(f.at)), link('试听前后 2 秒', 'fxPlay', 'play')),
      );
    return [
      topStage('配音与混音'),
      div('filmboard mixBoard' + (s.ratio ? ' landscape' : ''), player(), tools),
      timeline(),
      foot(back('视频生成', 'nav:video'), primary('保存混音，进入拼接', 'toEdit', 'panels-top-left')),
    ];
  }
  function checks() {
    const e = ep(),
      list = e.flags.slice(),
      lines = cues();
    if (e.mutes.includes(0)) list.push('silence');
    if (e.mutes.includes(1) && e.sub !== 2) list.push('hidden');
    for (const c of lines) {
      const prev = lines[c.i - 1];
      if (
        e.sub !== 2 &&
        ((prev && prev.subEnd > c.subAt) || c.subtitle.length > Math.max(12, (c.subEnd - c.subAt) * 12))
      )
        list.push('s' + c.i);
      if (prev && c.at < prev.at + prev.len) list.push('l' + c.i);
    }
    return list;
  }
  function issueText(k) {
    if (k[0] === 'r') return clipName(+k.slice(1)) + ' · 核对原视频与新输入';
    if (k === 'silence') return '配音轨已静音';
    if (k === 'hidden') return '字幕轨隐藏，与导出设置不符';
    const j = +k.slice(1);
    return {
      j: pad(j + 1) + ' → ' + pad(j + 2) + '　复核转场',
      f: clipName(j) + ' · ' + effects()[j]?.name + '落点',
      s: '第 ' + (j + 1) + ' 句字幕过长或重叠',
      l: '第 ' + (j + 1) + ' 句对白重叠',
    }[k];
  }
  function reviewList() {
    const tags = checks();
    if (!tags.length) return hint('所有接点和声音轨道均已复核。', 'green', 'circle-check');
    return div(
      '',
      ...tags.map((k) =>
        entry(
          icon('circle-alert'),
          issueText(k),
          null,
          link(k === 'silence' || k === 'hidden' ? '恢复' : '去复核', 'resolve:' + k, 'arrow-up-right'),
        ),
      ),
    );
  }
  function edit() {
    const e = ep(),
      j = clamp(s.cut, 0, Math.max(0, plan().length - 2)),
      [mode, d] = plan().length > 1 ? getJoin(j) : [0, 0.4],
      n = checks().length;
    s.cut = j;
    const tools = plate(tabs(['转场衔接', '音画对齐', '成片检查' + (n ? ' ' + n : '')], 'editTab', s.edit));
    if (s.edit === 0 && plan().length === 1) {
      tools.append(hint(unitLabel('本集只有一段，无需设置转场。')), secondary('检查音画对齐', 'editTab:1'));
    } else if (s.edit === 0) {
      tools.append(
        bar(
          select(
            '选择接点',
            'cut',
            plan()
              .slice(1)
              .map((_, i) => [i, pad(i + 1) + ' → ' + pad(i + 2) + '　' + clock(end(i))]),
            j,
            true,
          ),
          tag(locationOf(j) === locationOf(j + 1) ? '同场景 · 动作连续' : '场景切换', 'violet'),
        ),
        transition(j),
        tabs(styles, 'join', mode),
        mode
          ? select(
              '转场时长',
              'transition',
              [
                [0.2, '0.2 秒'],
                [0.4, '0.4 秒'],
                [0.6, '0.6 秒'],
              ],
              d,
            )
          : txt(unitLabel('保留两侧片长，原声在切点切换，配乐和音效按整集时间轴播放。')),
        bar(
          link('预览前后 2 秒', 'seam', 'play'),
          e.flags.includes('j' + j)
            ? primary('确认接点', 'checked:j' + j, 'check')
            : link('换版与重生成', 'revisit:' + j, 'replace'),
        ),
      );
    } else if (s.edit === 1 && !isDemo) {
      tools.append(
        sub('原声与对白'),
        txt('按时间轴确定每段长度。长片截到切点，短片停在末帧，原声不足的部分补静音。'),
        ...plan().map((_, i) => entry(mono(clock(starts(i))), clipName(i), mod(i).sound, link('调整', 'fx:' + i))),
      );
    } else if (s.edit === 1) {
      const f = effects()[s.activeFx] || effects()[0];
      tools.append(
        select(
          '动作音效',
          'fx',
          effects().map((a) => [a.j, pad(a.j + 1) + ' · ' + a.name + '　' + tc(a.at)]),
          f.j,
        ),
        range('微调音效', 'f:delta', f.delta, -0.8, 0.8, 0.05, 's'),
        hint(
          '动作 ' + tc(f.base) + '，实际音效 ' + tc(f.at) + '。换版时保留配音与字幕，后续片段整体平移。',
          'violet',
          'audio-lines',
        ),
        bar(
          link('预览动作', 'fxPlay', 'play'),
          e.flags.includes('f' + f.j)
            ? primary('确认落点', 'checked:f' + f.j, 'check')
            : link('精调混音', 'nav:audio', 'sliders-horizontal'),
        ),
      );
    } else
      tools.append(
        reviewList(),
        pair('成片', clock(total()) + ' · ' + plan().length + ' 段'),
        isDemo
          ? pair('配音', cues().length + ' 句 · ' + voiceLabels[assetVoice(0)] + ' 为主声线')
          : pair('视频原声', mute(0) ? '已静音' : '按分段设置播放'),
        pair('字幕', ['画面内嵌', '独立 SRT', '关闭'][e.sub]),
        pair('配乐', musicName(e) + ' · 自动避让 ' + e.duck + ' dB'),
        pair('外加音效', (e.fxClips || []).length + ' 处'),
      );
    return [
      topStage(unitLabel('整集拼接')),
      div('filmboard mixBoard' + (s.ratio ? ' landscape' : ''), player(), tools),
      timeline(),
      foot(
        back('配音与混音', 'nav:audio'),
        n
          ? inline(
              secondary('复核 ' + n + ' 项', 'editTab:2', 'list-checks'),
              !isDemo ? primary('设置导出', 'toExport', 'download') : null,
            )
          : primary('确认拼接，设置导出', 'toExport', 'download'),
      ),
    ];
  }
  const res = (e) =>
    [
      [
        ['1080 × 1920', '720 × 1280'],
        ['1920 × 1080', '1280 × 720'],
      ][s.ratio][e.res],
      [24, 25, 30][e.fps] + ' fps',
      [8, 14, 4][e.quality] + ' Mbps',
    ].join(' · ');
  const subNames = ['内嵌字幕', '独立 SRT', '无字幕'];
  const fileName = (e = ep(), i = s.ep) => project.title + '_E' + pad(i + 1) + '_v' + pad((e.serial || 0) + 1);
  function publishTitle(mode) {
    const header = topStage('成片导出');
    header.classList.add('publishTitle');
    header.firstChild.append(span(mode));
    return header;
  }
  function publishViewer() {
    const shell = player();
    shell.classList.add('publishViewer');
    const studio = shell.querySelector('.studioPlayer');
    const screen = studio.querySelector('.screen');
    const mark = screen.querySelector('#frameMark');
    const rail = div('takeStrip');
    rail.setAttribute('role', 'group');
    rail.setAttribute('aria-label', '按视频段定位');
    const buttons = plan().map((_, i) => {
      const b = mk('button', 'takeFrame');
      b.type = 'button';
      const label = clipName(i) + '，' + clock(starts(i)) + '，时长 ' + dur(i) + ' 秒';
      b.title = label;
      b.setAttribute('aria-label', label);
      if (isDemo) b.append(pic(shotPic(i)));
      else {
        const file = selectedFile(mod(i));
        if (file) posterFrame({ url: mediaUrl(file) }, b);
      }
      b.append(mono(pad(i + 1)));
      b.onclick = () => {
        halt();
        s.cursor = starts(i);
        syncPlayer();
      };
      rail.append(b);
      return b;
    });
    const previous = sq('上一段', '', 'chevron-left');
    const next = sq('下一段', '', 'chevron-right');
    previous.onclick = () => buttons[atTime(s.cursor) - 1]?.click();
    next.onclick = () => buttons[atTime(s.cursor) + 1]?.click();
    const bar = studio.querySelector('.playbar');
    bar.insertBefore(previous, bar.firstChild);
    bar.insertBefore(next, bar.querySelector('input'));
    const heading = div('viewerHead', inline(icon('clapperboard'), h2(unitLabel('整集预览'))), mark);
    const track = div('takeTrack', div('takeLabel', span('分段定位'), mono(plan().length + ' 段')), rail);
    studio.prepend(heading);
    studio.append(track);
    let last = -1;
    screen.syncTakes = (j) => {
      if (j === last) return;
      buttons[last]?.removeAttribute('aria-current');
      last = j;
      previous.disabled = j === 0;
      next.disabled = j >= buttons.length - 1;
      const b = buttons[j];
      if (!b) return;
      b.setAttribute('aria-current', 'true');
      const left = b.offsetLeft - rail.scrollLeft;
      if (left < 0 || left + b.offsetWidth > rail.clientWidth) {
        rail.scrollLeft = b.offsetLeft - (rail.clientWidth - b.offsetWidth) / 2;
      }
    };
    return shell;
  }
  function output() {
    const e = ep(),
      n = checks().length;
    const format = s.ratio ? ['1920 × 1080', '1280 × 720'] : ['1080 × 1920', '720 × 1280'];
    const report = div(
      'publishReport sampleReport',
      div('reportHead', inline(icon('sliders-horizontal'), h2('导出设置')), tag('MP4', 'violet')),
      div(
        'reportFields',
        select('分辨率', 'e:res', format, e.res),
        select('帧率', 'e:fps', ['24 fps', '25 fps', '30 fps'], e.fps),
        select('码率', 'e:quality', ['标准 · 8 Mbps', '高画质 · 14 Mbps', '轻量 · 4 Mbps'], e.quality),
        select('字幕交付', 'e:sub', subNames, e.sub),
      ),
      bar(check('保留 WAV 分轨', 'stems', e.stems), link('预览字幕', 'srt', 'captions')),
      div(
        'fileSample',
        div('fileGlyph', icon('file-video')),
        grow(
          h(fileName(e) + '.mp4'),
          sm(
            clock(total()) +
              ' · H.264 / AAC · 约 ' +
              Math.ceil((total() * ([8, 14, 4][e.quality] + 0.192)) / 8) +
              ' MB',
          ),
          e.sub === 1 ? sm(fileName(e) + '.srt') : null,
          e.stems ? sm('另存 WAV 分轨') : null,
        ),
      ),
      div(
        'publishBottom',
        n ? reviewList() : div('publishPass', icon('circle-check'), '已通过成片检查'),
        n ? primary('回到检查', 'reviewAll', 'list-checks') : primary('模拟导出本集', 'renderFilm', 'download'),
        sm('演示仅保存版本参数，不生成视频文件。'),
      ),
    );
    return [
      publishTitle('交互样片'),
      div('publishGrid' + (s.ratio ? ' landscape' : ''), publishViewer(), report),
      foot(back(unitLabel('整集拼接'), 'nav:edit'), link('导出记录', 'history', 'history')),
    ];
  }
  function finished() {
    const e = ep(),
      r = e.editions.at(-1);
    return [
      pageTitle('导出完成', '本次结果为交互样片，未写入视频文件。', tag('模拟完成', 'green', 'circle-check')),
      div(
        'filmboard' + (s.ratio ? ' landscape' : ''),
        player(),
        div(
          'plate stack finished',
          tag(en() + ' · V' + r.v, 'pink', 'film'),
          h2(r.file + '.mp4'),
          txt(r.spec),
          pair('时长', r.time),
          pair('片段', r.takes.map((n, j) => pad(j + 1) + ' V' + n).join('　')),
          pair('字幕', subNames[r.sub]),
          pair('音频', r.stems ? '混音 + WAV 分轨' : '成片混音'),
          inline(secondary('播放样片', 'beginPlay', 'play'), link('导出记录', 'history', 'history')),
        ),
      ),
      foot(
        back('调整导出', 'nav:export'),
        secondary('项目总览', 'nav:home', 'layout-grid'),
        s.ids.some((i) => ep(i).k !== 7) ? primary('继续下一集', 'nextEp') : null,
      ),
    ];
  }
  function history() {
    const entries = s.ids.flatMap((i) =>
      [...ep(i).editions]
        .reverse()
        .map((r) =>
          entry(
            pic(data(i).pic, 'wide'),
            r.file + '.mp4',
            r.spec + ' · ' + r.time + ' · ' + subNames[r.sub],
            tag('模拟 V' + r.v, 'green'),
          ),
        ),
    );
    return [
      pageTitle('导出记录', '保留每集最近 3 个版本的参数', back('项目总览', 'nav:home')),
      entries.length
        ? plate(...entries)
        : div('dash', icon('inbox'), h('还没有导出的样片'), primary('继续制作', 'resume')),
    ];
  }
  function srtText() {
    return subtitles(cues());
  }
  function downloadSubtitles() {
    const anchor = mk('a');
    anchor.href = URL.createObjectURL(new Blob([srtText()], { type: 'application/x-subrip;charset=utf-8' }));
    anchor.download = project.title + '_E' + pad(s.ep + 1) + '.srt';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
  }
  function status(e) {
    if (e.error || e.fail >= 0) return ['失败', 'red'];
    if (e.pause) return ['暂停', 'gold'];
    if (e.task > 0) return runningIds().includes(s.episodes.indexOf(e)) ? ['生成中', 'blue'] : ['排队', 'violet'];
    if (e.flags.length) return ['待复核', 'gold'];
    if (hasEdition(e)) return ['已导出', 'green'];
    if (e.k === 0) return ['待开始', ''];
    if (e.k === 1 || (e.k === 3 && unmade(e) < 0) || e.k >= 5 || e.review || e.gateHold) return ['待确认', 'gold'];
    return ['可继续', 'violet'];
  }
  const group = (e) =>
    e.error || e.fail >= 0 ? 2 : e.task && !e.pause ? 3 : hasEdition(e) ? 4 : status(e)[1] === 'gold' ? 1 : 5;
  const namesShort = ['设置', '剧本', '提示词', '视频', '混音', '拼接', '导出'];
  function movieHeader() {
    const { units, title, seconds, plan } = s.movie;
    const complete = s.ids.filter((i) => ep(i).plan.length && unmade(ep(i)) < 0);
    const scripts = s.ids.filter((i) => ep(i).plan.length);
    const acts = [...new Set(units.map((u) => u.act))];
    const count = new Set(units.map((u) => u.scene)).size;
    const stages = div('movieStages');
    for (const [label, detail, target, symbol] of [
      ['角色与场景', actorCount + ' 个造型 · ' + sceneCount + ' 处场景', 'nav:assets', 'images'],
      ['批量生成分镜', scripts.length + ' / ' + units.length + ' 单元已写入剧本', 'batch', 'scroll-text'],
      ['全片生成视频', complete.length + ' / ' + units.length + ' 单元视频已齐', 'reviewMovieClips', 'clapperboard'],
      ['整片导出', '检查时间轴与成片', 'nav:movieExport', 'film'],
    ]) {
      const item = button('', target, 'movieStage', symbol);
      item.append(grow(sub(label), sm(detail)), icon('chevron-right'));
      stages.append(item);
    }
    const strip = div('movieActs');
    const all = pressed(button('全部场次', 'movieAct:0'), !s.movieAct);
    strip.append(all);
    for (const act of acts) {
      const group = units.filter((u) => u.act === act);
      const segment = pressed(button('', 'movieAct:' + act), s.movieAct === act);
      segment.append(sub('第 ' + act + ' 幕'), mono(clock(group[0].offset)), sm(new Set(group.map((u) => u.scene)).size + ' 场'));
      strip.append(segment);
    }
    const next = s.ids.find((i) => !ep(i).plan.length);
    const nextAction = !s.locked
      ? primary('确认角色与场景', 'nav:assets', 'images')
      : next != null ? primary('制作' + en(next), 'open:' + next)
        : complete.length < s.ids.length ? primary('检查全片视频', 'reviewMovieClips', 'clapperboard')
          : primary('整片导出', 'nav:movieExport', 'film');
    return [
      div('movieHero',
        div('movieIntro',
          div('movieOverline', icon('film'), span('电影制作'), mono(projectFormat(s).ratio + '　' + projectFormat(s).resolution)),
          h2(plan),
          txt('改编自《' + title + '》'),
          inline(mono(clock(seconds)), span(count + ' 场'), span(units.length + ' 个制作单元')),
          inline(nextAction, button('查看分场表', 'nav:source', 'movieGhost', 'book-open')),
        ),
      ),
      stages,
      strip,
    ];
  }
  const dashboardIds = () => s.ids.filter((i) => !s.movie || !s.movieAct || s.movie.units[i].act === s.movieAct);
  const dashboardRows = () => dashboardIds().filter((i) => !s.filter || group(ep(i)) === s.filter);
  function dashboard() {
    const list = dashboardRows();
    const scope = dashboardIds();
    const controls = bar(
      h2(s.movie ? '分场进度' : '分集进度'),
      inline(
        s.arm.length ? link('清空选择', 'unarm') : null,
        isDemo ? link('确认规则', 'rules', 'sliders-horizontal') : null,
        primary((s.movie ? '批量写分镜' : '批量生成') + (s.arm.length ? ' · ' + s.arm.length : ''), 'batch', 'layers-3'),
      ),
    );
    const tabsBar = tabs(
      ['全部', '待处理', '失败', '队列中', '已导出', '待制作'].map(
        (t, v) => t + ' ' + (v ? scope.filter((i) => group(ep(i)) === v).length : scope.length),
      ),
      'filter',
      s.filter,
      true,
    );
    const matrix = div('matrix');
    const perPage = 24;
    const pages = Math.max(1, Math.ceil(list.length / perPage));
    const current = clamp(s.sheet || 0, 0, pages - 1);
    const allTick = tick(s.movie ? '全选筛选后的制作单元' : '全选当前剧集', 'armAll', list.length && list.every((i) => s.arm.includes(i)));
    allTick.indeterminate = !allTick.checked && list.some((i) => s.arm.includes(i));
    allTick.disabled = !list.length;
    matrix.append(div('lineup', allTick, span(s.movie ? '场次与单元' : '剧集'), ...namesShort.map(span), span('操作')));
    for (const i of list.slice(current * perPage, (current + 1) * perPage)) {
      const d = data(i),
        e = ep(i),
        title = button('', 'open:' + i, 'seriesBtn');
      title.append(
        !isDemo && !d.pic ? node('span', 'art episodeNo', pad(s.movie ? s.movie.units[i].scene : i + 1)) : pic(d.pic),
        div(
          '',
          mk('b', '', (s.movie ? (d.pic ? en(i) + ' ' : '') : !isDemo && !d.pic ? '' : pad(i + 1) + ' ') + d.title),
          sm(s.movie
            ? '第 ' + s.movie.units[i].act + ' 幕 · ' + clock(e.plan.length ? total(e) : e.goal) +
              (s.movie.units[i].parts > 1 ? ' · ' + s.movie.units[i].part + '/' + s.movie.units[i].parts : '')
            : e.k ? clock(total(e)) + ' · ' + e.plan.length + ' 段' : '第 ' + (i + 1) + ' 章'),
        ),
      );
      title.setAttribute('aria-label', name(i));
      title.title = name(i);
      const cells = div('mrSteps'),
        [stat, color] = status(e);
      steps.forEach((step, j) => {
        const done = e.k > j || (j === 6 && hasEdition(e)),
          cur = e.k === j,
          dot = done ? 'check' : cur ? (e.fail >= 0 ? 'circle-alert' : color === 'gold' ? 'circle-pause' : null) : null;
        const text = done ? '' : cur && e.k === 3 ? progress(e) + '/' + e.plan.length : cur ? stat : '—';
        const a = button(text, 'open:' + i + ':' + j, 'stepcell ' + (done ? 'pass' : cur ? color : ''), dot);
        a.setAttribute('aria-label', en(i) + ' ' + step + ' ' + (done ? '已通过' : cur ? stat : '未开始'));
        a.append(span(namesShort[j]));
        cells.append(a);
      });
      const act =
        e.fail >= 0
          ? '失败续跑'
          : e.task
            ? '看队列'
            : e.flags.length
              ? '去复核'
              : hasEdition(e)
                ? '看成片'
                : e.k === 0
                  ? '开始制作'
                  : e.review
                    ? '核对造型'
                    : e.k === 1
                      ? '审剧本'
                      : e.k === 5
                        ? '审成片'
                        : '继续制作';
      const op = button(act, e.task ? 'queue' : 'open:' + i, 'op ' + color);
      op.setAttribute('aria-label', en(i) + ' ' + act);
      matrix.append(div('lineup', tick('选择' + name(i), 'arm:' + i, s.arm.includes(i)), title, cells, op));
    }
    if (pages > 1)
      matrix.append(
        bar(
          disable(back('上一页', 'sheet:' + (current - 1)), !current),
          sm('第 ' + (current + 1) + ' / ' + pages + ' 页'),
          disable(secondary('下一页', 'sheet:' + (current + 1), 'chevron-right'), current === pages - 1),
        ),
      );
    if (!list.length) matrix.append(div('dash', sm(s.movie ? '筛选范围内暂无场次' : '当前没有对应的剧集'), link('显示全部', 'filter:0')));
    if (s.movie) {
      const [hero, stages, acts] = movieHeader();
      return [
        pageTitle('电影总览', null, modelTag()),
        hero, stages,
        plate(controls, acts, tabsBar, matrix),
        bar(sm('长场次已分成连续单元，按分场表顺序拼接。'), link('制作记录', 'queue', 'list-video')),
      ];
    }
    return [
      pageTitle('项目总览', null, isDemo ? link('导出记录', 'history', 'history') : modelTag()),
      poster(true),
      !ready()
        ? hint(
            isDemo ? '先确认全剧资料，再按集制作。' : '请先完成小说分析，之后可以直接选择任一集制作。',
            'gold',
            'scan-eye',
            link('继续设置', s.configured ? 'nav:assets' : 'nav:global'),
          )
        : null,
      !isDemo && s.configured
        ? bar(
            sm('单集制作仅使用本集角色与场景。参考图可在生成视频前按需补充。'),
            link('查看全剧素材', 'nav:assets', 'images'),
          )
        : null,
      plate(controls, tabsBar, matrix),
      bar(sm('逐集保存，失败后可从上次进度继续。'), link('任务队列', 'queue', 'list-video')),
    ];
  }
  function rulePage() {
    return [
      pageTitle('人工确认规则', null, back('项目总览', 'nav:home')),
      plate(
        entry(
          icon('lock-keyhole'),
          '全剧资料与不确定的角色时期',
          '新版本先确认，已有的角色、场景与声线跨集复用。',
          tag('必须确认', 'gold'),
        ),
        ...['剧本分段', '视频提示词', '分段视频'].map((t, i) =>
          entry(
            icon(['scroll-text', 'wand-sparkles', 'clapperboard'][i]),
            t,
            ['生成剧本后停下，核对原文及段长。', '调用视频模型前，核对提示词和参考图。', '生成全部片段后，逐段审看。'][
              i
            ],
            check('人工确认', 'gate:' + i, s.gate[i]),
          ),
        ),
        entry(
          icon('lock-keyhole'),
          '最终审片与导出',
          '自动制作到整集样片后停下，由你确认导出。',
          tag('必须确认', 'gold'),
        ),
      ),
      hint('可选规则只影响新加入的批量任务。手动制作时可自行推进每一步。'),
      foot(back('项目总览', 'nav:home'), primary('选择批量任务', 'batch')),
    ];
  }
  function eligible(i) {
    const e = ep(i);
    const need = e.k < s.cap || (s.cap === 3 && e.k === 3 && unmade(e) !== -1);
    return need && !e.task && !e.review && !e.gateHold && !e.flags.length && (e.fail < 0 || s.retryBatch);
  }
  function batch() {
    const jobs = s.arm.filter(eligible),
      n = jobs.length;
    const list = div(
      'chapters',
      ...s.ids.map((i) => {
        const e = ep(i),
          on = s.arm.includes(i);
        const label = eligible(i)
          ? e.fail >= 0
            ? '仅补缺失段'
            : steps[e.k] + ' 起'
          : e.k >= s.cap
            ? '已达目标'
            : e.task
              ? '队列中'
              : e.fail >= 0
                ? '单独重试'
                : '待手动处理';
        return node(
          'label',
          'chapter',
          tick('选择' + name(i), 'arm:' + i, on),
          grow(sub(pad(i + 1) + ' ' + data(i).title), sm(label)),
        );
      }),
    );
    const phases = ['剧本', '提示词', '分段视频'].filter((_, i) => s.gate[i] && s.cap > i + 1);
    return [
      pageTitle('批量生成', null, back('项目总览', 'nav:home')),
      plate(
        bar(h('选择剧集'), inline(link('全选可制作', 'armEligible'), link('清空', 'unarm'))),
        list,
        two(
          select(
            '到达目标后停止',
            'g:cap',
            [
              [1, '剧本分段'],
              [2, '视频提示词'],
              [3, '分段视频'],
              [4, '配音混音'],
              [5, '整集样片 · 导出前'],
            ],
            s.cap,
          ),
          select(
            '并行上限',
            'g:parallel',
            [
              [1, '1 集'],
              [2, '2 集'],
              [3, '3 集'],
            ],
            s.parallel,
          ),
        ),
        s.ids.some((i) => ep(i).fail >= 0) ? check('包含失败任务，仅重试缺失片段', 'retryBatch', s.retryBatch) : null,
        hint(
          '将加入 ' +
            n +
            ' 集，跳过 ' +
            (s.arm.length - n) +
            ' 集。' +
            (phases.length ? '遇到' + phases.join('、') + '审核会暂停该集。' : '') +
            '导出需逐集确认。',
          'violet',
          'list-checks',
        ),
      ),
      foot(
        sm('演示队列，不调用模型，不计费。'),
        disable(primary('加入队列 · ' + n + ' 集', 'submit', 'list-plus'), !n),
      ),
    ];
  }
  const runningIds = () => s.queue.filter((i) => ep(i).task && !ep(i).pause).slice(0, s.parallel);
  function taskHint(e) {
    const index = s.episodes.indexOf(e);
    return hint(
      e.pause
        ? '任务已暂停'
        : runningIds().includes(index)
          ? '模拟生成中 · ' + progress(e) + ' / ' + e.plan.length + ' 段'
          : '等待空闲位置',
      'violet',
      'loader-circle',
      link(e.pause ? '继续' : '暂停', 'pause:' + index),
    );
  }
  function queue() {
    if (!s.imported)
      return [
        pageTitle('任务队列'),
        div('dash', icon('inbox'), h('还没有生成任务'), primary('从码字熊导入', 'nav:source')),
      ];
    const ids = [...new Set([...s.queue, ...s.ids.filter((i) => [1, 2].includes(group(ep(i))))])];
    const list = ids.map((i) => {
      const e = ep(i),
        [t, c] = status(e);
      return entry(
        pic(data(i).pic, 'wide'),
        name(i),
        e.fail >= 0
          ? '第 ' + pad(e.fail + 1) + ' 段超时，保留前 ' + e.fail + ' 段'
          : steps[e.k] + (e.k === 3 ? ' · ' + progress(e) + ' / ' + e.plan.length : ''),
        inline(
          tag(t, c),
          e.task ? link(e.pause ? '继续' : '暂停', 'pause:' + i) : null,
          secondary(e.fail >= 0 ? '失败续跑' : '查看', 'open:' + i),
        ),
      );
    });
    return [
      pageTitle(
        '任务队列',
        '并行 ' + s.parallel + ' 集 · 运行 ' + runningIds().length + ' 集 · 演示任务按步骤自动推进',
        back('项目总览', 'nav:home'),
      ),
      list.length
        ? plate(...list)
        : div('dash', icon('check-check'), h('暂无待处理任务'), primary('批量生成', 'batch')),
      s.events.length ? plate(h('最近动态'), ...s.events.map(sm)) : null,
      foot(
        sm('已通过的步骤不会重复生成。'),
        link('确认规则', 'rules', 'sliders-horizontal'),
        primary('批量生成', 'batch', 'layers-3'),
      ),
    ];
  }
  function enqueue(i, t, auto) {
    const e = ep(i);
    e.task = t;
    e.pause = false;
    e.auto = auto;
    e.rules = [...s.gate];
    e.gateHold = false;
    if (!s.queue.includes(i)) s.queue.push(i);
  }
  function release(i) {
    s.queue = s.queue.filter((v) => v !== i);
    ep(i).task = 0;
    ep(i).pause = false;
  }
  // Batch jobs stop at enabled approval gates and never cross the final review.
  function advanceTask(i) {
    const e = ep(i),
      k = e.k,
      goal = e.task;
    if (!goal) return;
    if (k === 0) {
      initPlan(i);
      e.task = goal;
    } else if (k === 1) {
      e.k = 2;
    } else if (k === 2) {
      e.k = 3;
    } else if (k === 3) {
      const j = unmade(e);
      if (isDemo && i === 2 && j === 3 && !e.hit) {
        e.fail = j;
        e.hit = true;
        release(i);
        addEvent(en(i) + ' · 第 04 段超时，等待重试。');
        if (s.ep === i && s.page === 'video') shotSelect(j);
        return;
      }
      if (j !== -1) e.use[j] = 1;
      if (unmade(e) !== -1) return;
      if (goal === 3 || (e.rules[2] && e.auto)) {
        release(i);
        e.gateHold = true;
        addEvent(en(i) + ' · 视频已就绪，等待确认。');
        return;
      }
      e.k = 4;
    } else if (k === 4) e.k = 5;
    const stop = e.review || (e.k === 1 && e.rules[0]) || (e.k === 2 && e.rules[1]);
    if (e.k === 3 && goal === 3) return;
    if (e.k >= goal || stop) {
      release(i);
      e.gateHold = stop;
      addEvent(en(i) + ' · ' + (stop ? (e.review ? '角色时期' : steps[e.k]) + '待确认' : '到达' + steps[e.k] + '阶段'));
    }
  }
  function schedule() {
    if (!isDemo || timer || !runningIds().length) return;
    timer = setTimeout(() => {
      timer = 0;
      const active = runningIds();
      for (const i of active) advanceTask(i);
      if (
        !busy &&
        !modal &&
        !running &&
        (['queue', 'home', 'video'].includes(s.page) || (active.includes(s.ep) && flow() >= 0))
      )
        render();
      else $('counter').textContent = s.queue.length || '';
      save();
      schedule();
    }, 850);
  }
  function panel(title, body, buttons) {
    return [pageTitle(title, null, back('返回', 'close')), plate(...body), buttons];
  }
  function overlay() {
    const e = ep(),
      j = s.index;
    if (modal === 'media') return mediaPage();
    if (!isDemo && modal === 'editShot') return editLiveShot();
    if (!isDemo && modal === 'guide')
      return panel(
        '使用指南',
        [
          entry(icon('book-open'), '导入小说', '一章一集，只读取已保存的原文。全剧设定中输入要求后开始分析。'),
          entry(icon('images'), '按集制作', '总览选择剧集，管理本集素材，也可从全剧库补选。参考图可自己上传或生成。'),
          entry(
            icon('scroll-text'),
            '真实改编',
            '分集生成剧本、确认分段后生成提示词。项目总览可批量生成所有缺失的剧本与提示词。',
          ),
          entry(
            icon('clapperboard'),
            '媒体模型',
            '生图与视频可分别配置。使用火山方舟或中转站时，请填写对应协议、模型 ID 和 API Key。',
          ),
          hint('账号版进度存入数据库，上传与第三方素材保存在本机短剧服务。ComfyUI 生成文件留在其输出目录。'),
        ],
        foot(primary('返回工作台', 'close')),
      );
    if (modal === 'guide')
      return panel(
        '体验指南',
        [
          entry(
            icon('book-open'),
            '01　导入与设定',
            '选择《西游记·石猴出世》的章节，设置画幅和模型。每章一集，模型决定每段最长时长。',
          ),
          entry(icon('images'), '02　确认全剧资料', '选择石猴不同时期的造型与声音。点击生成新版即可比较示例参考图。'),
          entry(
            icon('clapperboard'),
            '03　分镜与视频',
            '以第 01 集为例，从分段进入提示词，按顺序生成所有片段。第 03 集内置一次可恢复的超时。',
          ),
          entry(
            icon('audio-lines'),
            '04　混音与拼接',
            '试听配乐、修改字幕。选择第 04 段重生成后，试试复核转场与动作音效。',
          ),
          entry(
            icon('download'),
            '05　导出模拟样片',
            '选择 MP4 参数并模拟导出。预览使用示意图、配乐和音效，不会调用模型或生成文件。',
          ),
          hint('演示数据来自虚构书架，原著与真实项目不受影响。', 'violet', 'shield-check'),
        ],
        foot(!s.imported ? secondary('直接体验已有项目', 'demo') : null, primary('返回工作台', 'close')),
      );
    if (modal === 'reset' && !isDemo)
      return panel(
        '重新导入《' + project.title + '》',
        [
          hint(
            (store?.account ? '重新导入会清除账号数据库中本书的短剧项目。' : '重新导入会清除本机的短剧项目。') +
              '小说原文及其他短剧项目保持不变。',
            'gold',
            'triangle-alert',
          ),
        ],
        foot(back('保留当前进度', 'close'), primary('清除短剧进度并重新导入', 'resetYes', 'rotate-ccw')),
      );
    if (modal === 'reset')
      return panel(
        '重新体验',
        [txt('这会清除本次原型的分段、生成进度和模拟导出记录。码字熊小说及真实项目不受影响。')],
        foot(back('保留当前进度', 'close'), primary('重新从导入开始', 'resetYes', 'rotate-ccw')),
      );
    if (modal === 'assetText')
      return panel(
        '修改参考描述',
        [
          row(pic(artIds[s.asset]), h(looks[s.asset])),
          input('图像提示词', 'assetDraft', tempAsset, 7, 5000),
          hint('更新后，已生成的视频保留原版，引用它的段落会标记为待核对。'),
        ],
        foot(back('取消', 'close'), primary('更新参考版本', 'assetSave', 'check')),
      );
    if (modal === 'assetRedo') {
      const a = pic(artIds[s.asset], 'wide'),
        b = pic(artIds[s.asset], 'wide');
      (s.refs[s.asset] % 2 ? b : a).style.filter = 'contrast(1.1) saturate(.77) brightness(1.07)';
      return panel(
        '参考图版本对比',
        [
          two(stack(a, h('当前 V' + s.refs[s.asset])), stack(b, h('候选 V' + (s.refs[s.asset] + 1)))),
          txt(s.descriptions[s.asset]),
          hint('以同一参考图的色调差异示意重新生成。原有视频不会被自动重做。'),
        ],
        foot(back('保留当前版本', 'close'), primary('采用候选版本', 'newAsset', 'check')),
      );
    }
    if (modal === 'replan')
      return panel(
        '重新试排本集',
        [
          hint('新参数会替换本集现有分段与工作版本。已导出的记录会保留。', 'gold', 'triangle-alert'),
          bar(
            h(plan().length + ' 段 · ' + clock(total())),
            icon('arrow-right'),
            h(propose().length + ' 段 · ' + clock(e.custom ? e.goal : data().total)),
          ),
        ],
        foot(back('保留原分段', 'cancelPlan'), primary('确认重新分段', 'planYes')),
      );
    if (modal === 'editShot')
      return panel(
        '编辑' + clipName(),
        [
          input('剧情与动作', 'draft:action', form.action, 2, 120),
          input('运镜', 'draft:camera', form.camera, 2, 120),
          input('尾帧状态', 'draft:tail', form.tail, 2, 100),
          two(
            select('角色造型', 'draft:look', looks.slice(0, actorCount), form.look),
            select(
              '场景',
              'draft:scene',
              looks.slice(actorCount, actorCount + sceneCount).map((label, i) => [i + actorCount, label]),
              form.scene,
            ),
          ),
          select('衔接方式', 'draft:feed', ['自动判断', '独立起镜'], form.feed),
          hint('本段自动提示词会更新。若已有成片，保留现有视频并标记需要检查的引用。'),
        ],
        foot(back('取消', 'close'), primary('保存本段', 'saveShot', 'check')),
      );
    if (modal === 'editPrompt')
      return panel(
        '修改' + clipName() + '提示词',
        [
          input('发送给视频模型的文本', 'promptDraft', tempPrompt, 13, 12000),
          hint('手动提示词只应用在当前段，可随时恢复自动版本。'),
        ],
        foot(back('取消', 'close'), primary('保存提示词', 'savePrompt', 'check')),
      );
    if (modal === 'showInput') {
      const preview = !isDemo && previewVodShot(s, j, provider('video'));
      return panel(
        '第 ' + pad(j + 1) + ' 段 · 模型输入',
        [
          refList(j, preview || null),
          pair('衔接', handoff()),
          continuationPreview(preview),
          div('prompt copytext', preview?.prompt ?? promptText(j)),
        ],
        foot(
          back('返回', 'close'),
          link('选中全文', 'selectText', 'text-select'),
          primary('调整提示词', 'editPrompt', 'pencil-line'),
        ),
      );
    }
    if (modal === 'srt')
      return panel(
        '整集字幕 · SRT',
        [div('prompt copytext', srtText())],
        foot(
          back('返回', 'close'),
          secondary('选中字幕文本', 'selectText', 'text-select'),
          primary('下载字幕', 'downloadSrt', 'download'),
        ),
      );
    if (modal === 'structure')
      return panel(
        '更新片段结构',
        [
          hint(
            '此操作会改变片段编号，将清空本集的工作视频、对白偏移与拼接标记，保留导出记录。',
            'gold',
            'triangle-alert',
          ),
          txt('可以取消并单独修改本段，以保留其他片段的工作进度。'),
        ],
        foot(back('取消', 'close'), primary('确认更新分段', 'structureYes')),
      );
    if (modal === 'exporting')
      return [
        div(
          'dash',
          icon('film'),
          h('正在模拟合成整集'),
          sm('画面 · 配音 · 字幕 · 配乐 · 音效'),
          id(meter(0.08), 'progressExport'),
          link('取消导出', 'cancelExport'),
        ),
      ];
    return [];
  }
  function render() {
    if (!isDemo && s.bible) {
      const scope = s.page === 'assets' && s.catalogScope === 'global' ? undefined : s.ep;
      artIds = s.images.map((files) => referenceFile(files, scope, s));
    }
    $('page').querySelector('.chapterDesk')?.capture();
    $('page').querySelector('.roleVoice .sampleDeck')?.release();
    stopWatching?.();
    stopWatching = null;
    $('picture')?.cleanCaption?.();
    const previewVideo = $('picture')?.querySelector('video:not(.seamStill)');
    const sameScreen = lastScreen === s.page + '/' + modal;
    const scrollable = '.chapters,.assetList,.mixBoard>.plate';
    const inspector = $('page').querySelector('.mixBoard>.plate');
    const panelKey = String(s.page === 'audio' ? s.mix : s.edit);
    const scroll =
      sameScreen && (!inspector || inspector.dataset.tab === panelKey)
        ? $('page').querySelector(scrollable)?.scrollTop
        : 0;
    const focused = document.activeElement?.dataset;
    const focusKey = focused?.key ? 'key' : focused?.a ? 'a' : null;
    rail();
    const managed = !!remote || sending || !!connection;
    root.dataset.screen = managed ? 'task' : busy ? 'busy' : modal || s.page;
    $('rail').inert = managed;
    $('rail').title = managed ? '此项目正在生成。如需编辑，请在暂停后结束任务。' : '';
    if ($('mediaConfig')) $('mediaConfig').disabled = managed;
    if (managed) {
      $('message').hidden = true;
      $('page').replaceChildren(...serverPage().filter(Boolean));
      showServerTime();
      return;
    }
    const pages = {
      source,
      reader,
      home: dashboard,
      movieExport: () => [
        pageTitle('电影母版', s.movie.plan, back('返回总览', 'nav:home')),
        cinemaExport({
          s, book, films,
          revision: async () => {
            await pendingSave;
            if (!writable) throw new Error('请先同步电影项目。');
            return store.revision;
          },
          openEpisode: (i) => go('open:' + i),
        }),
      ],
      global: globalPanel,
      assets,
      setup,
      script,
      prompt: promptPanel,
      video,
      audio,
      edit,
      export: output,
      done: finished,
      queue,
      batch,
      rules: rulePage,
      history,
    };
    if (!isDemo)
      Object.assign(pages, {
        global: globalLive,
        assets: assetLive,
        setup: setupPage,
        video: liveVideo,
        batch: batchPage,
        queue: liveQueue,
        export: liveExport,
      });
    let nodes;
    if (busy) nodes = busyPage();
    else if (modal) nodes = overlay();
    else if (flow() >= 0 && ep().task && s.page !== 'video')
      nodes = [topStage('正在批量制作'), plate(taskHint(ep()), primary('查看队列', 'queue'))];
    else nodes = (pages[s.page] || source)();
    $('page').replaceChildren(...nodes.filter(Boolean));
    syncChapterRoute();
    const head = $('page').querySelector(':scope > .pageTitle .stepTitle');
    const symbolName =
      (s.movie ? movieNav : navs).find(([key]) => key === root.dataset.screen)?.[2] ||
      { media: 'settings-2', queue: 'list-video', batch: 'layers-3', done: 'circle-check', history: 'history' }[
        root.dataset.screen
      ];
    if (head && symbolName) {
      const symbol = div('pageSymbol', icon(symbolName));
      symbol.setAttribute('aria-hidden', 'true');
      head.prepend(symbol);
    }
    const strip = $('page').querySelector('.segStrip');
    const shotButton = strip?.querySelector('[aria-pressed="true"]');
    if (shotButton) strip.scrollLeft = shotButton.offsetLeft - (strip.clientWidth - shotButton.offsetWidth) / 2;
    const nextInspector = $('page').querySelector('.mixBoard>.plate');
    if (nextInspector) nextInspector.dataset.tab = panelKey;
    if (previewVideo && $('picture') && !isDemo && plan().length) {
      const current = selectedFile(mod(atTime(s.cursor)));
      if (current && previewVideo.dataset.key === mediaUrl(current)) $('picture').append(previewVideo);
    }
    if (!isDemo && !busy && !modal) {
      const activeJob = {
        setup: 'analyze',
        batch: 'batchRun',
        script: 'prompts',
        assets: $('page').querySelector('[data-a="image"]') ? 'image' : null,
        prompt: 'regen',
        video: 'clip',
      }[s.page];
      if (activeJob && !(s.page === 'script' && ep().k >= 2)) {
        if (activeJob === 'prompts') {
          const panel = concurrencyPanel(activeJob);
          if (panel) $('page').querySelector('.foot')?.before(panel);
        }
        const estimate = estimates(activeJob);
        if (estimate)
          $('page')
            .querySelector('.foot')
            ?.before(div('estimate', s.page === 'video' ? '单段 · ' : null, estimate));
      }
      if (['home', 'queue'].includes(s.page) && s.continuation && ready()) $('page').firstChild.after(resumeBanner());
      if (s.page === 'home' && s.pending)
        $('page').firstChild.after(hint('全文分析尚未完成。', 'violet', 'info', link('查看进度', 'nav:global')));
    }
    if (!isDemo && !busy && !modal && flow() >= 0 && ep().error)
      $('page').children[0].after(hint(ep().error, 'gold', 'circle-alert'));
    const tip = $('message');
    tip.hidden = !message;
    if (message) tip.replaceChildren(icon('info'), grow(message), sq('关闭提示', 'dismiss', 'x'));
    if (!busy && !modal && s.page === 'script' && ep().review)
      $('page').children[1].after(
        hint(
          '第 03 段为石猴跳出水帘，已匹配湿毛造型。请核对出镜状态。',
          'gold',
          'scan-eye',
          link('核对造型', 'checkLook'),
        ),
      );
    if (!busy && !modal && flow() >= 2 && ep().flags.some((f) => f[0] === 'r'))
      $('page').children[0].after(
        hint(
          '分镜或参考图已修改。可保留已有视频，或对当前段重新生成。',
          'gold',
          'circle-alert',
          link('核对受影响段', 'goStale'),
        ),
      );
    if (!busy && !modal && s.page === 'video' && ep().flags.includes('r' + s.index))
      $('page').children[1].after(
        hint('当前段仍使用上次生成的素材。', 'gold', 'refresh-cw', link('接受原版', 'acceptOld')),
      );
    if (!modal && s.page === 'video' && ep().flags.some((k) => k.startsWith('r')) === false && ep().flags.length)
      $('page').append(hint('已更新片段版本，拼接时复核 ' + ep().flags.length + ' 项。', 'violet', 'list-checks'));
    const screen = s.page + '/' + modal;
    if (!sameScreen) {
      window.scrollTo(0, 0);
      lastScreen = screen;
    } else {
      const list = $('page').querySelector(scrollable);
      if (list && scroll) list.scrollTop = scroll;
      if (focusKey)
        root
          .querySelector('[data-' + focusKey + '="' + CSS.escape(focused[focusKey]) + '"]')
          ?.focus({ preventScroll: true });
    }
    stopWatching = root.querySelector('.cutPanel')?.attach();
    syncPlayer();
    schedule();
  }
  // Book switches use real URLs. Keep one browser history entry for the
  // directory, independent of the chapter being previewed or selected.
  let showingDesk, previousView;
  function syncChapterRoute() {
    if (isDemo || !book || modal || busy || remote) return;
    if (s.movie) {
      const hash = s.page === 'movieExport' ? '#cinema-export' : '';
      if (location.hash !== hash) window.history.replaceState(null, '', location.pathname + location.search + hash);
      return;
    }
    const visible = s.page === 'source';
    if (visible === showingDesk) return;
    if (visible) {
      const href = chapterUrl(book.id);
      const method = showingDesk === undefined ? 'replaceState' : 'pushState';
      const reader = showingDesk === undefined && window.history.state?.chapterReading === book.id;
      window.history[method]({ chapterDesk: book.id, chapterReading: reader ? book.id : null }, '', href);
    } else if (showingDesk) {
      const url = new URL(location.href);
      url.searchParams.delete('view');
      url.searchParams.delete('chapter');
      window.history.pushState({ fromDirectory: book.id }, '', url);
    }
    showingDesk = visible;
    if (!visible) previousView = s.page;
  }
  let writable = !!store,
    pendingSave;
  function save(snapshot) {
    if (!writable || !s.imported || remote || (!isDemo && s.page === 'source')) return;
    pendingSave = store.save(structuredClone(s), snapshot).catch((error) => {
      if (writable) showWarning(error.message);
      writable = false;
    });
    return pendingSave;
  }
  async function returnHome() {
    // Wait only for edits already being saved. A background job can keep running.
    await pendingSave;
    location.href = s.movie ? '/mazixiong/cinema.html' : 'drama.html';
  }
  root.querySelector('a.logo')?.addEventListener('click', (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    returnHome();
  });
  function forkExisting() {
    s = newProject();
    s.imported = s.configured = s.locked = true;
    s.refs.fill(1);
    [7, 5, 3, 4, 1, 1].forEach((k, i) => {
      initPlan(i);
      const e = ep(i);
      e.k = k;
      e.use = e.plan.map((_, j) => (k >= 4 || (i === 2 && j < 3) ? 1 : 0));
      if (i === 2) {
        e.fail = 3;
        e.hit = true;
      }
      if (!i) {
        e.serial = 1;
        e.editions = [
          { v: 1, file: '西游记·石猴出世_E01_v01', spec: res(e), time: '01:00', takes: [...e.use], sub: 0, stems: false },
        ];
      }
      if (i === 3) enqueue(i, 5, true);
    });
    home();
    message = '本地演示，不调用模型或渲染视频。第 01 集可查看分镜与混音，第 03 集可模拟重试。';
  }
  // A new reference marks affected clips for review without deleting their chosen takes.
  function changeAsset(a, diff) {
    s.refs[a] = Math.max(1, s.refs[a] + diff);
    for (const i of s.ids) {
      const old = s.ep;
      s.ep = i;
      const e = ep(i);
      e.plan.forEach((q, j) => {
        if (e.use[j] && refsFor(j).includes(a)) flag('r' + j, e);
      });
      if (e.flags.length) e.k = Math.min(e.k, 5);
      s.ep = old;
    }
  }
  function invalidate(j) {
    const e = ep();
    if (e.use[j]) flag('r' + j);
    if (e.use[j + 1]) flag(isDemo ? 'j' + j : 'r' + (j + 1));
    if (e.k > 5) e.k = 5;
  }
  function structure(action) {
    const e = ep(),
      j = s.index,
      q = shot(),
      n = shot(j + 1);
    const count = action === 'split' ? 1 : -1,
      mapper = {};
    for (const [key, attrs] of Object.entries(e.mod)) {
      const z = +key;
      if (z === j || (count === -1 && z === j + 1)) continue;
      mapper[z > j ? z + count : z] = attrs;
    }
    if (!isDemo) {
      if (action !== 'split' || mod(j).sections) return;
      const q1 = structuredClone(mod(j));
      const at = Math.ceil(q1.cuts.length / 2);
      const later = q1.cuts.length === 1 ? structuredClone(q1.cuts) : q1.cuts.splice(at);
      const half = Math.ceil(q1.dialogue.length / 2);
      mapper[j + 1] = {
        ...q1,
        opening: q1.cuts.at(-1).action,
        feed: 0,
        cuts: later,
        action: later.map((c) => c.action).join('，'),
        dialogue: q1.dialogue.splice(half),
      };
      mapper[j] = { ...q1, tail: mapper[j + 1].opening, action: q1.cuts.map((c) => c.action).join('，') };
      e.plan.splice(j, 1, ...splitClip(q, chapterText[s.ep]));
      for (const k of [j, j + 1]) {
        const m = mapper[k];
        for (const key of ['prompt', 'aiPrompt', 'take', 'files', 'promptModel']) delete m[key];
      }
      e.plan.forEach((q, i) => {
        q[0] = i;
        q[3] = [];
      });
    } else if (action === 'split') {
      mapper[j] = { ...mod(j), prompt: '' };
      mapper[j + 1] = { ...mod(j), prompt: '' };
      if (!isDemo && mod(j).action) {
        const text = Array.from(mod(j).action);
        const middle = Math.ceil(text.length / 2);
        mapper[j].action = text.slice(0, middle).join('');
        mapper[j + 1].action = text.slice(middle).join('');
      }
      e.plan.splice(j, 1, ...splitClip(q, chapterText[s.ep]));
    } else {
      mapper[j] = { ...mod(j), action: brief(j) + '，' + brief(j + 1), tail: tail(j + 1), prompt: '' };
      e.plan.splice(j, 2, mergeClips(q, n));
    }
    e.mod = mapper;
    if (!isDemo) refreshCatalog();
    e.use = isDemo ? [] : e.plan.map((_, k) => (selectedFile(mapper[k]) ? mapper[k].take + 1 : 0));
    e.k = 1;
    e.fail = -1;
    e.flags = [];
    e.edits = {};
    e.joins = {};
    s.detail = 0;
    s.cursor = starts();
    message = unitLabel('分段结构已更新，整集时长保持不变。');
  }
  function applyVersion() {
    const e = ep(),
      j = s.index;
    const old = total();
    e.use[j] = s.candidate;
    clearFlag('r' + j);
    flag('f' + j);
    if (j < plan().length - 1) flag('j' + j);
    e.k = Math.min(e.k, 5);
    s.candidate = 0;
    s.cursor = starts(j) + 0.2;
    s.videoTab = 0;
    message =
      clipName() +
      unitLabel('已换版，整集 ') +
      clock(old) +
      ' → ' +
      clock(total()) +
      '。复用台词、字幕与配乐，已标记需要复核的位置。';
  }
  let renderTimeout = 0;
  function exportMock() {
    const e = ep();
    if (checks().length) {
      s.page = 'edit';
      s.edit = 2;
      return;
    }
    modal = 'exporting';
    let pct = 0;
    renderTimeout = setInterval(() => {
      const fill = $('progressExport');
      if (!fill) {
        clearInterval(renderTimeout);
        return;
      }
      pct += 0.2;
      fill.firstChild.style.width = pct * 100 + '%';
      if (pct < 1) return;
      clearInterval(renderTimeout);
      modal = '';
      const file = fileName(e);
      e.serial = (e.serial || 0) + 1;
      e.editions.push({
        file,
        spec: res(e),
        v: e.serial,
        time: clock(total()),
        takes: [...e.use],
        sub: e.sub,
        stems: e.stems,
      });
      e.editions = e.editions.slice(-3);
      e.k = 7;
      s.page = 'done';
      s.cursor = 0;
      addEvent(name() + ' · 已模拟导出 V' + e.serial);
      render();
      save();
    }, 240);
  }
  function reviseSettings() {
    const e = ep();
    if (e.plan.length && e.applied && e.applied !== [model(e), e.custom, e.goal, e.direction].join('|')) {
      modal = 'replan';
      return;
    }
    if (!e.plan.length) initPlan();
    e.applied = [model(e), e.custom, e.goal, e.direction].join('|');
    e.saved = [e.limit, e.custom, e.goal, e.direction];
    openEp(s.ep, 'script');
  }
  function go(code) {
    if (sending) return;
    if (code === 'projects' || (!book && !isDemo && code === 'close')) {
      returnHome();
      return;
    }
    if (code === 'switchNovel') return chooseNovel();
    if (code === 'jobLogin') return window.open('/', '_blank', 'noopener');
    if (code === 'jobRefresh' || (connection && code === 'queue')) return refreshJobs();
    if (connection) return;
    if (code.startsWith('jobBook:')) {
      const target = shelf.books[Number(code.split(':')[1])];
      if (target) location.href = jobUrl(target.id);
      return;
    }
    if (remote) {
      const command = { jobPause: 'pause', jobResume: 'resume', jobRetry: 'retry', jobRelease: 'release' }[code];
      if (command) commandJob(command);
      if (code === 'queue') {
        refreshJobs();
        window.scrollTo(0, 0);
      }
      return;
    }
    if (code === 'queue' && store?.account) refreshJobs();
    const [a, v, w] = code.split(':'),
      n = +v,
      e = ep(),
      j = s.index;
    if (!isDemo && liveAction(a, n, w)) {
      halt();
      return;
    }
    if (modal === 'media' && a === 'close') providerDraft = null;
    if (a === 'downloadSrt') {
      downloadSubtitles();
      return;
    }
    if (a === 'reload') {
      location.reload();
      return;
    }
    if (a === 'selectText') {
      const area = root.querySelector('.copytext');
      if (area) {
        const selection = window.getSelection(),
          r = document.createRange();
        r.selectNodeContents(area);
        selection.removeAllRanges();
        selection.addRange(r);
      }
      return;
    }
    if (a === 'play' || a === 'beginPlay') {
      if (a === 'beginPlay') halt();
      const video = s.page === 'video',
        lo = video ? starts() : 0,
        hi = video ? end(j) : total();
      const from = a === 'beginPlay' || s.cursor >= hi - 0.1 || s.cursor < lo ? lo : s.cursor;
      play(from, hi);
      return;
    }
    if (a === 'linePlay' || a === 'listenMusic' || a === 'fxPlay' || a === 'seam') {
      if (a === 'seam') play(end(s.cut) - 2, end(s.cut) + 2);
      if (a === 'linePlay') {
        const c = cues()[s.activeLine];
        play(Math.max(0, c.at - 0.15), Math.min(total(), c.at + c.len + 0.24));
      }
      if (a === 'listenMusic') {
        const start = musicOf(e)?.start || 0;
        play(start, Math.min(total(), start + 12), 'music');
      }
      if (a === 'fxPlay') {
        const f = effects()[s.activeFx];
        play(Math.max(0, f.at - 2), Math.min(total(), f.at + 2));
      }
      return;
    }
    halt();
    message = '';
    if (['mute', 'join', 'voiceReset'].includes(a)) e.k = Math.min(e.k, 5);
    if (['nav', 'open', 'queue', 'home', 'guide', 'reset', 'history', 'rules', 'demo'].includes(a)) {
      modal = '';
      clearInterval(renderTimeout);
    }
    switch (a) {
      case 'nav':
        goto(v);
        break;
      case 'demo':
        if (!isDemo) {
          location.href = '?demo=ready';
          return;
        }
        forkExisting();
        break;
      case 'guide':
      case 'reset':
      case 'assetRedo':
      case 'srt':
      case 'showInput':
        modal = a;
        break;
      case 'resetYes':
        if (!writable) {
          location.reload();
          return;
        }
        clearTimeout(timer);
        root.inert = true;
        store
          .save(null, null)
          .then(() => location.replace(isDemo ? '?demo=1' : location.href))
          .catch((error) => {
            root.inert = false;
            showWarning(error.message);
          });
        return;
      case 'close':
      case 'cancelExport':
        modal = '';
        clearInterval(renderTimeout);
        break;
      case 'selectAll':
        s.picked = [...available];
        break;
      case 'selectNone':
        s.picked = s.imported ? [...s.ids] : [];
        break;
      case 'read':
        s.returnTo = s.page;
        s.doc = n;
        s.page = 'reader';
        break;
      case 'doc':
        s.doc = n;
        break;
      case 'return':
        s.page = s.returnTo;
        break;
      case 'import': {
        const prior = s.imported;
        const added = s.picked.some((i) => !s.ids.includes(i));
        s.ids = [...s.picked].sort((a, b) => a - b);
        s.imported = true;
        if (!prior) {
          s.ep = s.ids[0];
          resetIndex();
        }
        if (!isDemo && added) {
          s.locked = s.configured = false;
          delete s.pending;
        }
        s.page = prior && (isDemo || !added) ? 'home' : 'global';
        message = '已关联 ' + s.ids.length + ' 章，保留原章节编号。';
        break;
      }
      case 'extract':
        if (!s.configured) s.refs.fill(1);
        s.configured = true;
        s.page = 'assets';
        break;
      case 'asset':
        s.asset = n;
        break;
      case 'assetText':
        tempAsset = isDemo ? s.descriptions[s.asset] : assetsInUse(s)[s.asset].description;
        modal = 'assetText';
        break;
      case 'assetSave':
      case 'newAsset':
      case 'assetUndo':
        {
          const key = s.asset,
            previous = (s.priorAssets[key] ??= []);
          if (a === 'assetUndo' && previous.length) s.descriptions[key] = previous.pop();
          else if (a !== 'assetUndo') previous.push(s.descriptions[key]);
          if (a === 'assetSave' && tempAsset.trim()) s.descriptions[key] = tempAsset.trim();
        }
        changeAsset(s.asset, a === 'assetUndo' ? -1 : 1);
        modal = '';
        message = '参考版本已更新。已生成的关联片段保留原视频，等待复核。';
        break;
      case 'lockAssets':
        s.locked = true;
        openEp(s.ep);
        break;
      case 'custom':
        editableSettings(e).custom = !!n;
        break;
      case 'analyze':
        reviseSettings();
        break;
      case 'cancelPlan':
        if (e.saved) [e.limit, e.custom, e.goal, e.direction] = e.saved;
        modal = '';
        break;
      case 'planYes':
        initPlan();
        modal = '';
        reviseSettings();
        break;
      case 'nativeShot':
        s.page = 'audio';
        s.mix = 0;
        shotSelect(n);
        s.cursor = starts(n);
        break;
      case 'shot':
        shotSelect(n);
        break;
      case 'detail':
        s.detail = n;
        break;
      case 'lock':
        patchShot(j, { locked: !mod().locked });
        break;
      case 'checkLook':
        s.index = findShot(2);
        s.detail = 1;
        message = '确认本段角色造型后，点击下方确认分段即可继续。';
        break;
      case 'editShot':
        form = {
          action: brief(),
          camera: camera(j),
          tail: tail(j),
          scene: locationOf(),
          look: shotLook(),
          feed: mod().feed || 0,
        };
        if (!isDemo)
          Object.assign(form, {
            opening: mod().opening,
            sound: mod().sound,
            cast: refsFor(j).filter((i) => i < actorCount),
            dialogueText: mod()
              .dialogue.map((d) => d.speaker + '：' + d.line)
              .join(nl),
            cuts: structuredClone(mod().cuts),
          });
        modal = 'editShot';
        break;
      case 'saveShot':
        patchShot(j, { ...form, prompt: '' });
        invalidate(j);
        modal = '';
        message = '已保存当前段，自动提示词同步更新。';
        break;
      case 'split':
      case 'merge':
        if (e.k > 1) {
          modal = 'structure';
          form = a;
        } else structure(a);
        break;
      case 'structureYes':
        structure(form);
        modal = '';
        break;
      case 'prompts':
        e.k = Math.max(2, e.k);
        e.gateHold = e.review = false;
        goto('prompt');
        break;
      case 'pt':
        s.promptTab = n;
        break;
      case 'editPrompt':
        tempPrompt = promptText(j);
        modal = 'editPrompt';
        break;
      case 'savePrompt':
        patchShot(j, { prompt: tempPrompt.trim() });
        invalidate(j);
        modal = '';
        message = '已更新' + clipName() + '的提示词。';
        break;
      case 'autoPrompt':
        patchShot(j, { prompt: '' });
        invalidate(j);
        break;
      case 'toVideo':
        e.k = Math.max(3, e.k);
        e.gateHold = false;
        goto('video');
        break;
      case 'vt':
        s.videoTab = n;
        break;
      case 'makeOne':
        if (!e.use[j] && (!j || e.use[j - 1])) {
          e.use[j] = 1;
          e.fail = -1;
          message = '已生成' + clipName() + ' V1。';
        }
        break;
      case 'makeAll':
        enqueue(s.ep, 3, false);
        break;
      case 'retry':
        e.fail = -1;
        enqueue(s.ep, 3, false);
        message = '保留已完成的片段，只补失败与后续缺失段。';
        break;
      case 'redo':
        s.videoTab = 1;
        s.candidate = e.use[j] === 1 ? 2 : 1;
        s.cursor = end(j) - 0.4;
        break;
      case 'keep':
        s.candidate = 0;
        break;
      case 'adopt':
        applyVersion();
        break;
      case 'goStale':
        s.page = 'video';
        s.videoTab = 0;
        shotSelect(+e.flags.find((k) => k.startsWith('r')).slice(1));
        break;
      case 'acceptOld':
        clearFlag('r' + j);
        break;
      case 'toAudio':
        e.k = Math.max(4, e.k);
        e.gateHold = false;
        goto('audio');
        break;
      case 'mixTab':
        s.mix = n === 3 ? 3 : n;
        s.page = 'audio';
        if (s.mix === 1) {
          const near = closestCue(s.cursor);
          if (near) selectCue(near.i);
        } else if (s.mix === 0 && isDemo) selectCue(s.activeLine);
        else {
          s.index = atTime(s.cursor);
          s.activeFx = s.index;
        }
        break;
      case 'cue':
        s.page = 'audio';
        s.mix = +w;
        selectCue(n);
        break;
      case 'fx':
        s.mix = 3;
        s.page = 'audio';
        s.activeFx = n;
        s.index = n;
        s.cursor = effects()[n].at;
        break;
      case 'voiceReset': {
        const c = cues()[s.activeLine];
        patchShot(c.j, { native: 0 });
        if (e.edits['d' + c.i]) delete e.edits['d' + c.i].voice;
        break;
      }
      case 'mute':
        rememberMix();
        e.mutes = e.mutes.includes(n) ? e.mutes.filter((m) => m !== n) : [...e.mutes, n];
        break;
      case 'at':
        s.cursor = n;
        break;
      case 'toEdit':
        e.k = Math.max(5, e.k);
        goto('edit');
        if (e.flags.length) s.edit = 2;
        break;
      case 'editTab':
        s.edit = n;
        break;
      case 'join':
        e.joins[s.cut] = [n, getJoin(s.cut)[1]];
        s.cursor = end(s.cut) - 0.2;
        break;
      case 'revisit':
        s.page = 'video';
        shotSelect(n);
        s.videoTab = 1;
        break;
      case 'resolve': {
        const y = +v.slice(1);
        if (v === 'silence' || v === 'hidden') e.mutes = e.mutes.filter((t) => t !== (v === 'silence' ? 0 : 1));
        else if (v[0] === 'j') {
          s.page = 'edit';
          s.edit = 0;
          s.cut = y;
          s.cursor = end(y) - 0.35;
        } else if (v[0] === 'f') {
          s.page = 'edit';
          s.edit = 1;
          s.activeFx = y;
          s.cursor = effects()[y].at;
        } else if (v[0] === 'r') {
          goto('video');
          shotSelect(y);
        } else {
          s.page = 'audio';
          s.mix = v[0] === 'l' ? 0 : 1;
          selectCue(y);
        }
        break;
      }
      case 'checked':
        clearFlag(v);
        s.edit = 2;
        break;
      case 'reviewAll':
        s.page = 'edit';
        s.edit = 2;
        break;
      case 'toExport':
        e.k = Math.max(6, e.k);
        goto('export');
        break;
      case 'renderFilm':
        exportMock();
        break;
      case 'history':
      case 'queue':
      case 'rules':
        s.page = a;
        break;
      case 'nextEp':
        openEp(s.ids.find((i) => i > s.ep && ep(i).k < 7) ?? s.ids.find((i) => ep(i).k < 7));
        break;
      case 'resume':
        openEp(s.ep);
        break;
      case 'open': {
        if (!ready()) {
          if (!isDemo && s.ids.includes(n)) s.ep = n;
          goto('setup');
          break;
        }
        const target = ep(n),
          k = w == null ? Math.min(6, target.k) : +w;
        if (!isDemo && (k === 6 || (w == null && hasEdition(target))) && target.plan.length && unmade(target) < 0) {
          openEp(n, 'export');
          break;
        }
        openEp(n, w == null ? undefined : screens[Math.min(target.k, k)]);
        if (w != null && k > target.k) message = '当前还在「' + steps[target.k] + '」，先完成本步。';
        if (target.flags.length && w == null && target.k >= 5) {
          s.page = 'edit';
          s.edit = 2;
        }
        break;
      }
      case 'movieAct':
        s.movieAct = n;
        s.filter = s.sheet = 0;
        break;
      case 'sheet':
        s.sheet = n;
        window.scrollTo(0, 0);
        break;
      case 'filter':
        s.filter = n;
        s.sheet = 0;
        break;
      case 'unarm':
        s.arm = [];
        break;
      case 'batch':
        if (!s.locked) {
          goto('setup');
          break;
        }
        s.page = 'batch';
        if (!s.arm.length) s.arm = s.ids.filter(eligible);
        break;
      case 'armEligible':
        s.arm = s.ids.filter(eligible);
        break;
      case 'submit': {
        const ids = s.arm.filter(eligible);
        for (const i of ids) {
          ep(i).fail = -1;
          enqueue(i, s.cap, true);
        }
        s.arm = [];
        s.page = 'queue';
        message = '本次提交 ' + ids.length + ' 集。模拟生成中，当前任务可暂停。';
        break;
      }
      case 'pause':
        ep(n).pause = !ep(n).pause;
        break;
    }
    render();
    if (a === 'asset' && !isDemo) {
      const target = $('page').querySelector('.lookGallery, .catalogLayout > .plate');
      if (target && (target.getBoundingClientRect().top < 75 || target.getBoundingClientRect().top > innerHeight * 0.56))
        target.scrollIntoView({ block: 'start' });
    }
    save(a === 'import' && !isDemo && !book?.frozen ? project.snapshot(s.ids) : undefined);
  }
  function toggleIn(arr, n, on) {
    return on ? [...new Set([...arr, n])].sort((a, b) => a - b) : arr.filter((v) => v !== n);
  }
  function change(t) {
    const key = t.dataset.key,
      [a, v] = key.split(':'),
      e = ep(),
      n = +v;
    const check = t.type === 'checkbox',
      on = t.checked,
      isSelect = t.tagName === 'SELECT';
    const val = check ? on : t.type === 'range' ? t.valueAsNumber : isSelect && !isNaN(+t.value) ? +t.value : t.value;
    if (
      root.querySelector('.cutPanel') &&
      (['d', 'f', 'native', 'sound', 'segmentSound', 'clipNative', 'cueVoice', 'transition'].includes(a) ||
        (a === 'e' && mixKeys.includes(v)))
    )
      rememberMix(t);
    if (
      ['d', 'f', 'native', 'segmentSound', 'clipNative', 'cueVoice', 'transition'].includes(a) ||
      (a === 'e' && ['music', 'level', 'amb', 'duck', 'fx', 'sub', 'pos'].includes(v))
    )
      e.k = Math.min(e.k, s.page === 'export' ? 6 : 5);
    if (!isDemo && s.bible && a === 'g' && ['rules', 'style', 'avoid', 'promptRules'].includes(v) && s[v] !== val) {
      for (const i of s.ids) ep(i).plan.forEach((_, k) => markStale(ep(i), k));
    }
    if (a === 'stems' || (a === 'e' && ['res', 'quality', 'fps'].includes(v))) e.k = Math.min(e.k, 6);
    switch (a) {
      case 'localModel': {
        const p = mediaDraft[profileKind];
        p.workflow = chooseModel(p.workflow, slots[n], val);
        break;
      }
      case 'vodPreset': {
        const p = providerDraft[profileKind];
        if (val === 'custom') {
          p.model = '';
          p.version = '';
        } else {
          [p.model, p.version] = val.split('/');
          if (profileKind === 'video') applyVideoPreset(p);
        }
        break;
      }
      case 'providerKind':
        providerDraft[profileKind] = providerDefaults(profileKind, val);
        if (profileKind === 'image' && val !== 'tencent') delete providerDraft.video.useImageKey;
        slots = [];
        break;
      case 'remote': {
        const item = providerDraft[profileKind];
        if (v === 'baseUrl' && item.baseUrl !== val) {
          item.apiKey = '';
          const keyField = root.querySelector('[data-key="remote:apiKey"]');
          if (keyField) {
            keyField.value = '';
            keyField.placeholder = '地址已变更，请填写对应密钥';
          }
        }
        item[v] = val;
        break;
      }
      case 'profile':
        if (['workflow', 'address'].includes(v)) slots = [];
        mediaDraft[profileKind][v] = val;
        break;
      case 'catalogEpisode':
        s.ep = val;
        resetIndex();
        s.catalogScope = plan().length ? 'used' : 'episode';
        catalogQuery = '';
        break;
      case 'cast':
        if (on && !isDemo) form.cast = form.cast.filter((id) => project.actors[id].person !== project.actors[n].person);
        form.cast = toggleIn(form.cast, n, on);
        break;
      case 'cutDraft':
        form.cuts[n][key.split(':')[2]] = val;
        break;
      case 'take':
        mod().take = val;
        selectTake(s.index);
        break;
      case 'videoJoin':
        mod().videoJoin = val;
        break;
      case 'book':
        location.href = val === -1 ? '?demo=1' : '?book=' + encodeURIComponent(shelf.books[val].id);
        break;
      case 'actorVoice':
        if (isDemo) s.voice = val;
        else s.voices[project.actors[s.asset].person] = val;
        for (const id of s.ids) {
          if (ep(id).k <= 5) continue;
          if (isDemo || episodeAssets(s, id, true).some((v) => v.person === project.actors[s.asset].person))
            ep(id).k = 5;
        }
        break;
      case 'nav':
        modal = '';
        goto(val);
        break;
      case 'chapter':
        s.picked = toggleIn(s.picked, n, on);
        break;
      case 'arm':
        s.arm = toggleIn(s.arm, n, on);
        break;
      case 'armAll': {
        const matches = new Set(dashboardRows());
        s.arm = on ? [...new Set([...s.arm, ...matches])].sort((a, b) => a - b) : s.arm.filter((i) => !matches.has(i));
        break;
      }
      case 'gate':
        s.gate[n] = on;
        break;
      case 'episode':
        openEp(
          val,
          !isDemo && s.page === 'export' && ep(val).plan.length && unmade(ep(val)) < 0
            ? 'export'
            : screens[Math.min(ep(val).k, flow())],
        );
        break;
      case 'g':
        if (isDemo && v === 'ratio' && val !== s.ratio) for (const id of s.ids) ep(id).k = Math.min(ep(id).k, 5);
        if (v === 'base' && s.base !== val)
          for (const job of s.episodes)
            if (job.plan.length) {
              if (job.limit === -1) job.limit = s.base;
              if (job.saved?.[0] === -1) job.saved[0] = s.base;
            }
        s[v] = val;
        break;
      case 'retryBatch':
        s.retryBatch = on;
        break;
      case 'assetDraft':
        tempAsset = val;
        break;
      case 'draft':
        form[v] = val;
        break;
      case 'promptDraft':
        tempPrompt = val;
        break;
      case 'e':
        if (v === 'limit' || v === 'direction') editableSettings(e)[v] = val;
        else e[v] = val;
        break;
      case 'stems':
        e.stems = on;
        break;
      case 'goal':
        editableSettings(e).goal = val;
        break;
      case 'cue':
        selectCue(val);
        break;
      case 'cueVoice': {
        const edit = (e.edits['d' + s.activeLine] ??= {});
        if (val === -1) delete edit.voice;
        else edit.voice = val;
        patchShot(cues()[s.activeLine].j, { native: 0 });
        break;
      }
      case 'effectChoice': {
        const selected = audioClips(e, total()).find((c) => c.id === val);
        if (selected) selectEffect(selected);
        break;
      }
      case 'sound': {
        const choices = audioClips(e, total());
        const clip =
          s.mix === 2
            ? choices.find((c) => c.kind === 'music')
            : choices.find((c) => c.id === e.selectedFx) || choices.find((c) => c.kind === 'fx');
        if (!clip) break;
        const edit = clip.edit;
        edit[v] = val;
        if (v === 'loop') delete edit.length;
        if (v === 'start') s.cursor = val;
        if (v === 'offset') edit.offset = Math.min(val, clip.item.seconds - 0.05);
        if (v === 'length') s.cursor = clip.start;
        if (clip.kind === 'fx') e.selectedFx = clip.id;
        break;
      }
      case 'voiceShot':
        shotSelect(val);
        s.cursor = starts(val);
        break;
      case 'segmentSound':
        patchShot(s.index, { native: val });
        break;
      case 'clipNative':
        patchShot(s.activeFx, { native: val });
        break;
      case 'native':
        patchShot(cues()[s.activeLine].j, { native: val });
        break;
      case 'd':
      case 'f': {
        const idx = a === 'd' ? s.activeLine : s.activeFx;
        if (!isDemo && a === 'd') editCaption(e, cues()[idx], { [v]: val });
        else (e.edits[a + idx] ??= {})[v] = val;
        s.cursor = a === 'd' ? cues()[idx].subAt + 0.08 : effects()[idx].at;
        break;
      }
      case 'fx':
        s.activeFx = val;
        s.index = val;
        s.cursor = effects()[val].at;
        break;
      case 'cut':
        s.cut = val;
        s.index = val;
        s.cursor = end(val) - 0.35;
        break;
      case 'transition':
        e.joins[s.cut] = [getJoin(s.cut)[0], val];
        break;
    }
  }
  root.addEventListener('click', (evt) => {
    const b = evt.target.closest('button');
    if (b && !b.disabled && b.dataset.a) go(b.dataset.a);
  });
  root.addEventListener('input', (evt) => {
    if (busy || remote || sending) return;
    const t = evt.target;
    if (t === $('scrub')) {
      halt();
      s.cursor = t.valueAsNumber;
      syncPlayer();
      return;
    }
    if (!t.dataset.key || t.tagName === 'SELECT' || t.type === 'checkbox') return;
    halt();
    change(t);
    if (t.type === 'range') {
      const output = t.closest('label').querySelector('output');
      output.textContent = t.value + t.dataset.unit;
      if (!isDemo && t.dataset.key === 'goal' && s.page === 'setup') {
        const schedule = episodeSchedule(scriptSettings(ep()));
        $('segmentPreview')?.replaceWith(schedulePanel(schedule));
        $('episodeSeconds').textContent = t.value + ' 秒';
        $('page').querySelector('[data-a="analyze"]').disabled = !!schedule.problem;
      }
    }
    syncPlayer();
  });
  root.addEventListener('change', (evt) => {
    if (busy || remote || sending) return;
    const t = evt.target;
    if (t === $('scrub')) {
      if (root.querySelector('.cutPanel')) commitTime(t.valueAsNumber);
      save();
      return;
    }
    if (!t.dataset.key) return;
    halt();
    change(t);
    message = '';
    historyTarget = null;
    if (t.dataset.key === 'd:word') {
      const undo = root.querySelector('.cutActions [aria-label="撤销上一次混音编辑"]');
      if (undo) undo.disabled = false;
      const line = cues()[s.activeLine],
        option = root.querySelector('[data-key="cue"]')?.options[s.activeLine];
      if (option && line) option.textContent = tc(line.subAt) + ' · ' + line.person + '　' + line.subtitle;
      const block = root.querySelector('[data-id="cue' + s.activeLine + '"]');
      if (block && line) {
        block.querySelector('.cutName').textContent = line.subtitle;
        block.title = line.subtitle + ' · ' + timeText(line.subAt) + ' — ' + timeText(line.subEnd);
        block.setAttribute('aria-label', '字幕 ' + block.title);
      }
    }
    if (t.dataset.key === 'book') return;
    if (modal === 'media' && profileKind === 'video' && ['remote:model', 'remote:version'].includes(t.dataset.key)) {
      applyVideoPreset(providerDraft.video);
      render();
    } else if (t.type === 'checkbox' || t.tagName === 'SELECT' || t.type === 'range') render();
    if (modal !== 'media') save();
  });

  function startFilm() {
    if (!films) return;
    halt();
    syncPlayer();
    const episode = s.ep;
    const e = ep(),
      format = projectFormat(s);
    const lines = cues().map(({ j, at, len, subAt, subEnd, subtitle }) => ({ j, at, len, subAt, subEnd, subtitle }));
    const items = plan().map((_, j) => ({
      file: selectedFile(mod(j))?.filename,
      seconds: dur(j),
      join: j + 1 < plan().length ? getJoin(j) : null,
    }));
    const embedded = e.sub === 0 && !mute(1) && lines.length,
      settings = captionConfig(e);
    const submittingVersion = pendingSave;
    return films.submit(book.id, episode, async (progress) => {
      await submittingVersion;
      if (!writable || pendingSave !== submittingVersion) throw Error('项目还在同步，请稍后重试。');
      const revision = store.revision;
      const layers = embedded ? await captionLayers(format, settings, lines, progress) : [];
      return { revision, items, lines, layers };
    });
  }
  function liveExport() {
    const e = ep(),
      format = projectFormat(s);
    const check = div('filmCheck', '正在检查原片和原声音轨…');
    const start = id(mixButton('', 'download', startFilm, true), 'startFilm');
    start.append(span(unitLabel('导出整集 MP4')));
    start.dataset.book = book.id;
    start.dataset.episode = s.ep;
    start.disabled = true;
    const missing = unmade();
    if (films && missing < 0) {
      const i = s.ep;
      Promise.resolve(pendingSave).then(() => {
        if (check.isConnected) films.preflight(book.id, i, store.revision, check, start);
      });
    } else {
      start.dataset.block = 'missing';
      check.textContent =
        missing >= 0 ? '第 ' + (missing + 1) + ' 段缺少本机视频，请先补齐。' : unitLabel('请在本机账号工作台导出整集 MP4。');
    }
    const joins = plan()
      .slice(1)
      .map((_, j) => getJoin(j)[0]);
    const transitions = styles
      .map((v, i) => [v, joins.filter((x) => x === i).length])
      .filter((x) => x[1])
      .map((x) => x.join(' × '))
      .join(' · ');
    const tracks = audioClips(e, total());
    const caption = captionPresets.find(([key]) => key === captionConfig(e).style)[1];
    const sound = tracks.filter((t) => t.kind === 'fx').length;
    const issues = checks().length;
    const metric = (title, value) => div('specValue', sm(title), node('strong', '', value));
    const line = (ico, title, value) => div('reportLine', icon(ico), span(title), node('strong', '', value));
    check.setAttribute('role', 'status');
    if (start.dataset.block === 'missing') check.classList.add('filmAlert');
    const report = div(
      'publishReport',
      div('reportHead', inline(icon('file-video'), h2('输出规格')), tag('MP4', 'violet')),
      div(
        'specGroup',
        metric('分辨率', format.width + ' × ' + format.height),
        metric('画幅', format.ratio),
        metric('帧率', renderFps + ' fps'),
        metric('编码', 'H.264 / AAC'),
      ),
      div(
        'reportMix',
        div(
          'reportHead',
          inline(icon('audio-lines'), h2('画面与声音')),
          link('调整混音', 'nav:audio', 'sliders-horizontal'),
        ),
        line('blend', '转场', transitions || '单段原片'),
        line(
          'volume-2',
          '原声',
          mute(0) ? '全部静音' : plan().filter((_, j) => usesNative(j)).length + ' 段开启 · 立体声',
        ),
        line('music', '配乐', mute(2) ? '已静音' : musicName(e) + ' · ' + e.level + '%'),
        line('audio-lines', '音效', mute(4) ? '已静音' : sound + ' 处'),
        div(
          'reportLine',
          icon('captions'),
          span('字幕'),
          sm(
            mute(1) ? '字幕轨已隐藏' : e.sub === 2 ? '' : (e.sub === 0 ? caption + ' · ' : '') + cues().length + ' 句',
          ),
          select('字幕交付', 'e:sub', ['内嵌画面', '独立 SRT', '无字幕'], e.sub, true),
        ),
      ),
      div(
        'publishBottom',
        div(
          'reportStatus',
          check,
          issues
            ? bar(sm('时间轴有 ' + issues + ' 项待复核，仍可导出。'), link('去检查', 'reviewAll', 'list-checks'))
            : null,
        ),
        start,
        id(sm('按当前时间轴导出，不覆盖原片。'), 'filmNote'),
      ),
    );
    if (films) queueMicrotask(() => films.draw());
    return [
      publishTitle('本机渲染'),
      div('publishGrid' + (s.ratio ? ' landscape' : ''), publishViewer(), report),
      films?.list(book.id, s.ep),
      node(
        'details',
        'plate filmAssets',
        node('summary', '', '源素材与剪辑清单 · ' + plan().length + ' 段'),
        stack(
          sm('原片、已上传的音频与 SRT 可独立下载，清单保留剪辑参数。'),
          ...plan().map((_, j) =>
            bar(
              mono(clipName(j)),
              grow(sm(selectedFile(mod(j))?.filename)),
              selectedFile(mod(j)) ? fileLink(selectedFile(mod(j))) : null,
            ),
          ),
          ...(ep().soundLibrary || []).map((item) =>
            bar(
              grow(sub(item.name), sm((item.kind === 'music' ? '配乐' : '音效') + ' · ' + round(item.seconds) + ' 秒')),
              audioFileLink(item),
            ),
          ),
          inline(
            disable(secondary('下载 SRT 字幕', 'downloadSrt', 'captions'), !cues().length),
            secondary('下载剪辑清单', 'saveManifest', 'download'),
          ),
        ),
      ),
      foot(back(unitLabel('整集拼接'), 'nav:edit'), secondary(unitLabel('项目总览'), 'nav:home')),
    ];
  }
  function setupLive() {
    refreshCatalog();
    const b = button('媒体模型', 'media', 'ghost', 'settings-2');
    b.id = 'mediaConfig';
    b.setAttribute('aria-label', '媒体模型');
    $('jobs').before(b);
    {
      const title = s.movie ? '电影工作台' : '工作台首页';
      const projects = id(secondary(title, 'projects', 'folder-open'), 'projectLibrary');
      projects.setAttribute('aria-label', title);
      b.before(projects);
    }
    fetch('/api/status', { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const status = await response.json();
        modelLabel = status.mode === 'live' ? status.model || status.provider : '请先在小说页配置写作模型';
      })
      .catch(() => {
        modelLabel = '模型状态读取失败';
      })
      .finally(() => {
        const label = $('writingModel');
        if (label) label.textContent = modelLabel;
      });
  }
  function refreshCatalog() {
    if (!s.bible) return;
    const list = assetsInUse(s);
    project.actors = list.filter((a) => a.type === 'look');
    actorCount = project.actors.length;
    sceneCount = list.length - actorCount;
    looks = list.map((a) => a.label);
    for (const i of s.ids) {
      data(i).total = s.bible.chapters[i + 1]?.seconds;
      const cover = list.findIndex((a, j) => a.episodes.includes(i + 1) && referenceFile(s.images[j], i, s));
      data(i).pic = referenceFile(s.images[cover], i, s);
      data(i).lines = ep(i).plan.flatMap((_, beat) =>
        ep(i).mod[beat].dialogue.map((d) => ({ beat, person: d.speaker, word: d.line })),
      );
    }
  }
  const modelTag = () => id(tag(modelLabel, 'violet', 'sparkles'), 'writingModel');
  const maxFor = (e) => {
    const { min, max, durations } = videoRange();
    return e.limit >= min && (!durations || durations.includes(e.limit)) ? Math.min(max, e.limit) : max;
  };
  const capText = (e) => '单段 ≤ ' + maxFor(e) + ' 秒';
  // Capabilities come from the authenticated API. An older server never
  // advertises a speed-up it cannot deliver.
  const textLimit = () => Math.min(maxTextConcurrency, shelf.background?.maxTextConcurrency || 1);
  const imageLimit = () => {
    const local = !provider('image') && media.image.address !== shelf.background?.mediaAddress;
    return local || !store?.account
      ? maxImageConcurrency
      : Math.min(maxImageConcurrency, shelf.background?.maxImageConcurrency || 1);
  };
  const concurrencyFor = (action) =>
    ['extract', 'organize', 'batchRun', 'prompts'].includes(action)
      ? clamp(Number.isInteger(s.textConcurrency) ? s.textConcurrency : 2, 1, textLimit())
      : 1;
  function concurrencyPanel(action) {
    if (!store?.account || textLimit() < 2) return null;
    const limit = concurrencyFor(action);
    const controls = tabs(
      Array.from({ length: textLimit() }, (_, i) => (i === 0 ? '1 路' : i + 1 + ' 路')),
      'textLimit',
      limit - 1,
    );
    controls.setAttribute('role', 'group');
    controls.setAttribute('aria-label', '文字生成并发数');
    const details =
      action === 'extract'
        ? '首批建立人物与场景基准，后续按组并行。同章分片依次读取，分轮统一角色、造型和场景。'
        : action === 'batchRun'
          ? s.movie ? '剧本按分场顺序生成。每个单元的提示词可以并行生成，沿用已确认的造型和场景。'
            : '剧本按集衔接，依次生成。每集的提示词可分组并行，沿用已确认的造型和场景。'
          : unitLabel('每组最多 4 段，共用本集分镜、前后帧和造型场景。已有手动提示词会保留。');
    return div(
      'parallelSettings',
      bar(
        inline(
          icon('layers-3'),
          h('文字生成并发数'),
          tag(limit === 1 ? '顺序生成' : '最多 ' + limit + ' 路', 'violet'),
        ),
        controls,
      ),
      sm(limit === 1 ? '每次只提交一批。可在开始下次生成前调整。' : details),
      sm(
        limit > 2
          ? '并发较高可能触发模型限流。使用同一账号写小说时，建议降低至 1–2 路。'
          : '仅影响本项目新提交的文字任务。实际用时受模型速度和额度限制。',
      ),
    );
  }
  function imageFormatLabel() {
    const format = projectFormat(s);
    const size = imageSize(provider('image'), format);
    return '参考图请求 ' + (size === 'auto' ? '模型默认档位' : size) + ' · 目标画面 ' + formatLabel(format);
  }
  const modelName = (p) => [p?.model, p?.version].filter(Boolean).join(' ') || 'ComfyUI';
  const pendingVideoSeconds = (e) => e.plan.reduce((sum, part, i) => sum + (selectedFile(e.mod[i]) ? 0 : part[1]), 0);
  function pricing(kind, units, profile = provider(kind), format = projectFormat(s), portraits = 0) {
    const tier = kind === 'image' ? imageSize(profile, format) : format.resolution;
    return feeEstimate(profile, kind, tier, units, portraits);
  }
  function shotFeeRows(profile, indices) {
    const e = ep(),
      list = assetsInUse(s, s.ep + 1);
    return indices.map((i) => ({
      seconds: e.plan[i][1],
      previousSeconds: previousShot(s, i)?.seconds,
      input: previewVodShot(s, i, profile, list, true),
    }));
  }
  function feeText(kind, units, profile = provider(kind), format = projectFormat(s), rows, portraits = 0) {
    if (!profile?.provider) return '本机工作流 · 费用由工作流决定';
    if (kind === 'video' && usesVideo(profile)) {
      const estimate = continuationFee(format.resolution, rows || shotFeeRows(profile, [s.index]));
      return estimate ? '预计费用 ' + estimate.amount + ' · ' + estimate.detail : '请选择海螺 H3 支持的分辨率后估价';
    }
    const quote = pricing(kind, units, profile, format, portraits);
    if (!quote) return '预计费用未知，请先向服务商核价';
    const suffix = quote.range ? (kind === 'image' ? ' · 默认档位' : ' · 原声按模型默认') : '';
    return (
      '预计费用 ' + quote.amount + ' · ' + units + (kind === 'image' ? ' 张' : ' 秒') + ' × ' + quote.rate + suffix +
      (portraits ? ' · 输入 ' + portraits + ' 张' + (portraitRate(profile) ? ' × ¥' + portraitRate(profile) : '（不另计）') : '')
    );
  }
  function modelSummary(profile, resolution) {
    const rule = vodRule(profile);
    if (!rule) return '';
    const { min, max, durations } = videoBounds(profile, resolution);
    const pictures =
      profile.mode === 'reference'
        ? usesVideo(profile)
          ? '1 段视频 · 最多 9 张图 · 素材合计 ≤ 12 份'
          : '最多 ' + rule.refs + ' 张参考图（含尾帧）'
        : profile.mode === 'text'
          ? '纯文字 · 不传图片'
          : '首帧 1 张';
    const lengths = durations?.join('、') || (max === min ? max : min + '–' + max);
    const quote = feeEstimate(profile, 'video', resolution, 1);
    return [
      modelName(profile),
      pictures,
      voiceSupport(profile) ? '最多 3 条角色样音' : '',
      '每段 ' + lengths + ' 秒',
      quote && resolution + ' · ' + (usesVideo(profile) ? '输出 ' : '') + quote.rate,
    ]
      .filter(Boolean)
      .join(' · ');
  }
  function formatSettings() {
    const format = projectFormat(s);
    const choices = resolutions(provider('video'));
    const supported = choices.includes(format.resolution);
    const options = choices.map((v) => [v, v]);
    if (!supported) options.unshift([format.resolution, format.resolution + ' · 需调整']);
    const base = configuredProvider('video');
    const active = usesVideo(provider('video'));
    const controls = div(
      'catalogHeader formatSettings',
      bar(
        inline(icon('sliders-horizontal'), h(unitLabel('全剧画面规格')), tag(unitLabel('全剧共用'), 'pink')),
        s.page === 'video' ? null : link('生图与视频模型', 'media', 'settings-2'),
      ),
      div(
        'formatFields',
        div('formatPreview' + (s.ratio ? ' wide' : ''), span(format.ratio)),
        select('画面比例', 'g:ratio', ratios, s.ratio),
        select('分辨率', 'g:outputResolution', options, format.resolution),
        grow(sub(format.width + ' × ' + format.height + ' px'), sm('角色、场景与各集视频')),
      ),
      base?.provider === 'tencent' || s.videoContinuation === 'h3'
        ? two(
            select(
              '镜头衔接 · 仅本项目',
              'g:videoContinuation',
              [
                ['default', '跟随媒体模型 · ' + modelName(base)],
                ['h3', '上段视频续拍 · 腾讯云海螺 H3'],
              ],
              s.videoContinuation || 'default',
            ),
            grow(
              sub(active ? '同场接着拍 · 换场独立起镜' : '上段视频续拍'),
              sm(
                active
                  ? '传上一段选中版本的无声画面，超过 15 秒取最后 15 秒。参考视频另计费，按剧本时长估算。'
                  : base?.provider === 'tencent'
                    ? '选择海螺 H3 后自动传入上段视频，并在提示词中要求接着拍。当前模式不传视频。'
                    : '请先配置腾讯云视频服务，或切回跟随媒体模型。',
              ),
            ),
          )
        : null,
      !supported
        ? hint(
            active
              ? '海螺 H3 不支持 ' + format.resolution + '，请在上方选择 768P、1080P、2K 或 4K。'
              : '当前视频模型不支持该分辨率，请切换可用档位。',
            'gold',
          )
        : null,
      vodRule(provider('video')) ? div('feeLine', modelSummary(provider('video'), format.resolution)) : null,
      sm('修改自动保存，仅用于后续生成。已有素材保留，调整规格无需重新分析全文。'),
    );
    if (s.page !== 'video') return controls;
    const summary = node(
      'summary',
      'formatSummary',
      inline(icon('sliders-horizontal'), h(unitLabel('全剧画面规格'))),
      inline(
        span(format.ratio + ' · ' + format.width + ' × ' + format.height + ' · ' + format.resolution),
        icon('chevron-right'),
      ),
    );
    const box = node('details', 'videoFormat', summary, controls);
    box.open = !supported || videoFormatOpen;
    box.ontoggle = () => {
      if (box.isConnected) videoFormatOpen = box.open;
    };
    return box;
  }
  let videoFormatOpen = false;
  function globalLive() {
    return [
      s.movie
        ? pageTitle('全片设定', s.movie.plan + ' · ' + s.ids.length + ' 个制作单元', modelTag())
        : pageTitle('全剧设定', '已导入 ' + s.ids.length + ' 章 · 每章一集', modelTag()),
      analysisBadge(),
      !s.movie && canTransfer && (s.pending?.cache?.part0 || s.bible)
        ? hint(
            '把已选正文和分析进度保存至 4187 的账号短剧项目。',
            'violet',
            'shield-check',
            secondary('同步至账号版', 'transferAccount', 'arrow-up-right'),
          )
        : null,
      formatSettings(),
      plate(
        bar(h2('改编要求'), link('单段最长 ' + videoLimit() + ' 秒 · 调整视频模型', 'mediaVideo')),
        input('视觉风格与年代', 'g:style', s.style, 2, 2000),
        input(s.movie ? '全片改编提示词' : '全剧改编提示词', 'g:rules', s.rules, 4, 6000),
        input('每段视频提示词的写法', 'g:promptRules', s.promptRules, 3, 4000),
        input('避免出现', 'g:avoid', s.avoid, 2, 1800),
      ),
      s.bible ? plate(bar(h2(s.movie ? '电影梗概' : '全剧梗概'), tag(s.bible.model, 'violet')), txt(s.bible.summary)) : null,
      ...(s.movie ? [
        hint('更改设定会用于后续生成。修改改编方案或分场表后，可以在电影工作台创建独立版本，保留本片进度。'),
        foot(back('电影总览', 'nav:home'), primary('查看角色与场景', 'nav:assets')),
      ] : [
      concurrencyPanel('extract'),
      bar(
        estimates('extract'),
        s.bible
          ? link('导出分析进度', 'downloadAnalysis', 'download')
          : link('导入分析进度', 'uploadAnalysis', 'folder-open'),
      ),
      hint(
        '分析会把所选章节的完整正文分批发送给当前写作模型，沿用码字熊现有的额度与计费规则。' +
          (store?.account
            ? '后台接收后可关闭浏览器。每批结果自动保存至账号数据库。'
            : '本机版保存在当前浏览器。切换账号版前可导出分析进度。'),
      ),
      foot(
        back('选择章节', 'nav:source'),
        s.configured ? secondary('查看已有资料', 'nav:assets') : null,
        primary(
          s.pending ? '继续全文分析' : s.bible ? '重新分析全文' : '分析全文，提取角色与场景',
          'extract',
          'sparkles',
        ),
      ),
      ]),
    ];
  }
  let catalogQuery = '';
  const category = (v) =>
    v.type === 'scene'
      ? '场景'
      : !s.organization
        ? '角色'
        : s.bible.characters[v.person].featured
          ? '常用角色'
          : '其他出镜';
  function catalogMenu(list, item, visible, scoped) {
    const menu = div('assetList');
    const search = mk('input', 'catalogSearch');
    search.type = 'search';
    search.placeholder = '搜索人名、别名、时期或场景';
    search.setAttribute('aria-label', search.placeholder);
    search.value = catalogQuery;
    const groups = new Map();
    for (const v of visible) {
      const key = v.type === 'look' ? 'role:' + v.person : 'scene:' + v.id;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(v.id - 1);
    }
    const rows = [...groups.values()].map((ids) => {
      const i = ids[0],
        v = list[i],
        person = s.bible.characters[v.person];
      const episodes = new Set(ids.flatMap((k) => [...list[k].episodes, ...(list[k].assigned || [])]));
      const aliases = (person || v).aliases || [];
      const count = ids.filter((k) => artIds[k]).length;
      const roleVoice = person && voiceFor(s, person.name);
      const detail =
        (roleVoice && ids.some((k) => voiceSelection(roleVoice, list[k].period).version) ? '有样音 · ' : '') +
        (person ? ids.length + ' 套造型 · ' : '') +
        (scoped ? (count ? count + ' 张参考图' : '文字设定') : episodes.size + ' 集');
      const words = [v.name, ...aliases, ...ids.map((k) => list[k].period)].join(' ').toLowerCase();
      return { i, ids, detail, words, v };
    });
    const filters = inline();
    for (const name of new Set(rows.map((r) => category(r.v)))) {
      const group = rows.filter((r) => category(r.v) === name);
      filters.append(
        pressed(
          secondary(name + ' ' + group.length, 'catalogGroup:' + group[0].i),
          category(item) === name && !catalogQuery,
        ),
      );
    }
    function draw() {
      menu.replaceChildren();
      const query = catalogQuery.trim().toLowerCase();
      for (const tab of filters.children)
        tab.setAttribute('aria-pressed', String(!query && tab.textContent.startsWith(category(item) + ' ')));
      for (const { i, ids, detail, words, v } of rows) {
        if (query ? !words.includes(query) : category(v) !== category(item)) continue;
        const target = query ? (ids.find((k) => list[k].period?.toLowerCase().includes(query)) ?? i) : i;
        const b = pressed(button('', 'asset:' + target, 'asset'), ids.includes(s.asset));
        b.append(
          artIds[ids.includes(s.asset) ? s.asset : target] || ids.some((id) => artIds[id])
            ? pic(artIds[ids.includes(s.asset) ? s.asset : target] || artIds[ids.find((id) => artIds[id])])
            : node('span', 'art monogram', v.type === 'look' ? Array.from(v.name || '人')[0] : icon('images')),
          grow(sub(v.name), sm(detail)),
        );
        b.style.setProperty('--tint', coverTone(v.name));
        menu.append(b);
      }
      if (!menu.children.length) menu.append(sm('没有匹配的资料，试试其他称呼。'));
    }
    search.oninput = () => {
      catalogQuery = search.value;
      draw();
    };
    draw();
    return { filters, menu: stack(search, menu) };
  }
  function organizationHistory() {
    const { changes, history = [] } = s.organization;
    const rows = div('catalogRows');
    for (const [i, entry] of [...changes, ...history].entries()) {
      if (i === changes.length) rows.append(sub('上次整理记录'));
      const names = [...new Set(entry.names)].join('　←　');
      rows.append(
        div(
          'catalogChange',
          tag(entry.type, 'violet'),
          grow(
            entry.canonical ? sub(entry.canonical) : sub(names),
            entry.canonical ? sm([...new Set(entry.names)].join('、')) : null,
            sm(entry.reason),
            sm(
              '合并 ' +
                entry.names.length +
                ' 条' +
                (entry.episodes.length ? ' · 第 ' + episodeRanges(entry.episodes) + ' 集' : ''),
            ),
          ),
        ),
      );
    }
    const restore = secondary('还原整理前版本', 'undoCatalog', 'undo-2');
    openPanel(
      '合并记录',
      '还原只针对最近一次整理。素材或分镜引用已有更改时，工作台会保留当前版本。',
      rows,
      foot(sm('本次 ' + changes.length + ' 组，原始资料已保留'), restore),
    );
  }
  function organizationBar() {
    if (!s.organization)
      return shelf.background?.canOrganize
        ? bar(
            grow(sub('AI 整理重复资料'), sm('复用现有分析，保留不同时期的造型。整理后可查看记录、还原原版。')),
            secondary('AI 自动整理', 'organize', 'sparkles'),
          )
        : null;
    const { before } = s.organization;
    const removed = [
      ['人物', before.characters.length - s.bible.characters.length],
      ['造型', before.characters.flatMap((c) => c.looks).length - actorCount],
      ['场景', before.scenes.length - sceneCount],
    ];
    return bar(
      grow(
        inline(
          tag('AI 已整理', 'violet', 'sparkles'),
          sub('合并重复条目 · ' + removed.map(([name, n]) => name + ' ' + n).join('　')),
        ),
        sm('临时角色与群演可在「其他出镜」查看。搜索可跨分类查找原称呼。'),
      ),
      secondary('合并记录', 'mergeHistory', 'history'),
    );
  }
  function catalogCounts(items) {
    const roles = new Set(items.filter((a) => a.type === 'look').map((a) => a.person));
    return roles.size + ' 个角色 · ' + items.filter((a) => a.type === 'scene').length + ' 个场景';
  }
  function referenceSource(file) {
    const from = file.referenceEpisode ?? file.sharedBy;
    if (from != null && from !== s.ep) return '复用' + en(from);
    return file.referenceEpisode === s.ep ? unitLabel('仅本集') : unitLabel('全剧共用');
  }
  function remakeScope(initial = 'episode', onChange) {
    const local = button(unitLabel('仅本集'), '');
    const shared = button(unitLabel('全剧共用'), '');
    const buttons = div('scopeSwitch', local, shared);
    const control = div('remakeScope', sub('新版使用范围'), buttons);
    buttons.setAttribute('role', 'group');
    buttons.setAttribute('aria-label', '重新生成的图片使用范围');
    const value = () => control.dataset.scope;
    const set = (scope) => {
      control.dataset.scope = scope;
      pressed(local, scope === 'episode');
      pressed(shared, scope === 'series');
    };
    set(initial);
    local.onclick = () => { set('episode'); onChange?.(); };
    shared.onclick = () => { set('series'); onChange?.(); };
    return { control, value };
  }
  function referenceButton() {
    const { items, missing } = referenceBatch(s);
    if (!items.length) return disable(secondary(unitLabel('本集暂无素材'), 'reviewImages', 'images'), true);
    return missing.length
      ? primary(unitLabel('补齐本集参考图 · ') + missing.length + ' 张', 'reviewImages', 'images')
      : primary(unitLabel('重新生成本集参考图'), 'reviewImages', 'refresh-cw');
  }
  function imageStamp(versions) {
    return JSON.stringify([s.ep, versions, provider('image')?.revision]);
  }
  function reviewImages() {
    const assetsInUseForReview = assetsInUse(s, s.ep + 1);
    const { scripted, items, missing, indices, versions } = referenceBatch(s, assetsInUseForReview);
    if (!items.length) return;
    const inventory = episodeLibrary(s, assetsInUseForReview);
    const unbound = new Set(indices);
    const cloud = provider('image');
    const configured = cloud || media.image.workflow.trim();
    const background = store?.account && media.image.address === shelf.background?.mediaAddress;
    const resume = s.continuation?.action === 'episodeImages' && s.continuation.ep === s.ep ? s.continuation : null;
    const pending = resume ? pendingReferences(s, resume.imageIndices ?? indices, resume.imageVersions) : [];
    const selected = new Set(pending.length ? pending : indices);
    const scope = remakeScope(resume?.imageScope, refresh);
    const usage = new Map();
    if (scripted) plan().forEach((_, j) => {
      for (const id of shotAssets(mod(j), assetsInUseForReview)) {
        if (!usage.has(id)) usage.set(id, []);
        usage.get(id).push(pad(j + 1));
      }
    });
    let width = clamp(Number.isInteger(s.imageConcurrency) ? s.imageConcurrency : 2, 1, imageLimit());
    const choices = [];
    const controls = [];
    const supports = portraitSupport(cloud) && items.some((item) => item.type === 'look');
    const carry = tick('自动参考同角色造型', '', supports);
    carry.onchange = refresh;
    const referenceCount = sm('');
    const references = new Map();
    const referenceMode = () => carry.checked ? 'auto' : 'off';
    let reviewed = {};
    const count = tag('', 'pink');
    const cost = div('feeLine');
    cost.setAttribute('aria-live', 'polite');
    const eta = sm('');
    eta.setAttribute('aria-live', 'polite');
    const toggle = (boxes, checked) => {
      for (const box of boxes) box.checked = checked;
      refresh();
    };
    const all = link('全选', '');
    const gaps = link('只选缺图', '');
    gaps.onclick = () => {
      for (const box of choices) box.checked = unbound.has(Number(box.dataset.image));
      refresh();
    };
    const clear = link('清空', '');
    all.onclick = () => toggle(choices, true);
    clear.onclick = () => toggle(choices, false);
    const groups = [
      ['look', '角色造型', drawingStyle(s.style) ? '单人全身动画设定图' : '单人全身定妆照'],
      ['scene', '场景', '无人全景'],
    ];
    const rows = groups.map(([type, title, rule]) => {
      const targets = items.filter((item) => item.type === type);
      if (!targets.length) return null;
      const group = tick('全选' + title, '', false);
      const counter = sub('');
      const boxes = targets.map((item) => {
        const box = tick(item.label, '', selected.has(item.id - 1));
        box.dataset.image = item.id - 1;
        box.onchange = refresh;
        return box;
      });
      choices.push(...boxes);
      group.onchange = () => toggle(boxes, group.checked);
      controls.push(() => {
        const n = boxes.filter((box) => box.checked).length;
        group.indeterminate = n > 0 && n < boxes.length;
        group.checked = n === boxes.length;
        counter.textContent = title + ' · ' + n + ' / ' + boxes.length;
      });
      return div(
        'referenceGroup',
        bar(node('label', 'inline', group, counter), sm(rule)),
        ...targets.map((item, i) => {
          const id = item.id - 1;
          const file = referenceFile(s.images[id], s.ep, s);
          const version = referenceVersion(s.images[id], s.ep, s);
          const segments = usage.get(id);
          const status = tag('', file ? 'violet' : 'gold');
          controls.push(() => {
            status.textContent = file
              ? (boxes[i].checked ? '重做' : '沿用') + ' V' + version
              : boxes[i].checked ? '补图' : '缺图';
          });
          const detail = !segments
            ? rule
            : segments.length > 3
              ? '第 ' + segments[0] + ' 段起 · 共 ' + segments.length + ' 段'
              : '第 ' + segments.join('、') + ' 段';
          const source = sm('');
          source.className = 'portraitSource';
          references.set(id, source);
          const label = node('label', 'imageOption', boxes[i], pic(file),
            grow(span(item.label), sm(file ? referenceSource(file) + (segments ? ' · ' + detail : '') : detail), source), status);
          label.title = item.label + ' · ' + (segments ? '第 ' + segments.join('、') + ' 段' : rule);
          const preview = sq('预览提示词 · ' + item.label, '', 'scroll-text');
          preview.title = '预览提示词';
          preview.onclick = () => {
            const ref = reviewed[id];
            previewImagePrompt(item, ref && portraitLabel(assetsInUseForReview, ref));
          };
          return div('referenceRow', label, preview);
        }),
      );
    });
    const lanes = div(
      'tabs',
      ...Array.from({ length: imageLimit() }, (_, i) => {
        const lane = button(i + 1 + ' 路', '');
        lane.onclick = () => {
          width = i + 1;
          refresh();
        };
        return lane;
      }),
    );
    lanes.setAttribute('role', 'group');
    lanes.setAttribute('aria-label', '生图并发数');
    const notice = cloud
      ? '将所选素材描述、风格和构图要求发送至 ' + new URL(cloud.baseUrl).host + '，服务商可能计费或限流。'
      : !configured
        ? '请先配置生图模型，保存后再确认生成。'
        : background
          ? '工作流将发送至本机短剧后台，结束后清除工作流副本。请确认工作流不含密钥。'
          : '浏览器将直连 ComfyUI，生成期间请保持页面打开。';
    const cancel = secondary('取消', '');
    const submit = configured
      ? primary('', 'episodeImages', 'sparkles')
      : primary('配置生图模型', 'mediaImage', 'settings-2');
    function refresh() {
      const checked = choices.filter((box) => box.checked);
      const n = checked.length;
      const redo = checked.filter((box) => !unbound.has(Number(box.dataset.image))).length;
      scope.control.hidden = redo === 0;
      gaps.disabled = !redo && n === missing.length;
      count.textContent = '已选 ' + n + ' / ' + choices.length + ' 张';
      all.disabled = n === choices.length;
      clear.disabled = n === 0;
      controls.forEach((sync) => sync());
      [...lanes.children].forEach((lane, i) => pressed(lane, width === i + 1));
      const ids = checked.map((box) => Number(box.dataset.image));
      reviewed = supports ? portraitLinks(s, assetsInUseForReview, ids, s.ep, referenceMode()) : {};
      const portraits = Object.keys(reviewed).length;
      const first = new Set(Object.values(reviewed).filter((v) => v.fresh).map((v) => v.id));
      for (const [id, source] of references) {
        const ref = reviewed[id];
        source.textContent = ref ? '参考 ' + assetsInUseForReview[ref.id].period + ' · V' + ref.version
          : first.has(id) ? '先生成，供其他造型参考' : '';
      }
      referenceCount.textContent = portraits ? '将发送 ' + portraits + ' 张参考图' : '仅发送文字';
      if (!configured) return;
      cost.textContent = n ? feeText('image', n, cloud, undefined, undefined, portraits) : '未选择参考图';
      const schedule = referencePlan(n, width);
      schedule.waves.image = imageGroups(ids, width, reviewed).length;
      const estimate = tracker(schedule, s.durations?.[historyKey('episodeImages')] || {}).view();
      eta.textContent = n
        ? '预计约 ' + duration(estimate.eta) + (estimate.measured ? ' · 按近期耗时' : ' · 初始估算')
        : '请至少选择一张图';
      submit.disabled = !n;
      const action = redo && redo === n ? '重新生成' : '确认生成';
      submit.replaceChildren(action + ' ' + n + ' 张', icon('sparkles'));
      summary.textContent = !n
        ? '勾选需要重新生成的造型或场景，未勾选的继续使用原图。'
        : redo
          ? (n > redo ? '补缺 ' + (n - redo) + unitLabel(' 张全剧共用。') : '') + '重做 ' + redo + ' 张，' +
            (scope.value() === 'series' ? unitLabel('更新共用图，其他集已拍镜头和专用图保留。') : '仅用于' + en() + unitLabel('，不改其他集。'))
          : '只生成 ' + n + ' 张缺图，后续同一造型或场景自动复用。勾选已有图可重做。';
    }
    const summary = sm('');
    summary.className = 'referenceImpact';
    summary.setAttribute('aria-live', 'polite');
    refresh();
    const dialog = openPanel(
      en() + (missing.length ? unitLabel(' · 生成本集参考图') : unitLabel(' · 重新生成本集参考图')),
      (scripted ? '按当前 ' + plan().length + ' 段分镜去重' : unitLabel('按本集出场清单统计')) +
        ' · 已有 ' + (items.length - missing.length) + ' 张 · 缺 ' + missing.length + ' 张',
      bar(inline(count, all, missing.length && missing.length < items.length ? gaps : null, clear), configured ? eta : null),
      div(
        'catalogRows referenceRows',
        inventory.unused && missing.length ? libraryBanner(inventory) : null,
        scripted ? null : hint('分段后可能只用到部分素材。想节省用量，可以先生成剧本分段。', 'gold'),
        ...rows,
      ),
      div(
        'referenceFooter',
        supports ? bar(node('label', 'check', carry, span('自动参考同角色造型')), referenceCount) : null,
        configured ? bar(inline(icon('layers-3'), sub('生图并发数')), lanes) : null,
        scope.control,
        configured ? cost : null,
        configured ? summary : null,
        sm(
          imageFormatLabel() + '。' + notice + (cloud?.provider === 'tencent' ? ' 估算按公开价，实际以账单为准。' : ''),
        ),
        bar(
          configured ? tag(cloud ? [cloud.model, cloud.version].filter(Boolean).join(' ') : 'ComfyUI', 'violet') : null,
          inline(cancel, submit),
        ),
      ),
    );
    cancel.onclick = () => dialog.close();
    if (!configured) submit.onclick = () => dialog.close();
    dialog.dataset.batch = imageStamp(versions);
    dialog.imageScope = () => scope.control.hidden ? 'series' : scope.value();
    if (supports) dialog.portraitPlan = () => ({ portraitMode: referenceMode(), portraitLinks: reviewed });
  }
  function episodeCard() {
    const items = episodeAssets(s, s.ep, !!plan().length);
    const sample = items
      .filter((a) => a.type === 'look')
      .filter((a, i, all) => all.findIndex((b) => b.person === a.person) === i)
      .slice(0, 5);
    return div(
      'catalogHeader episodeLibrary',
      bar(
        grow(
          inline(tag(plan().length ? '分镜已用' : unitLabel('本集素材'), 'pink', 'images'), h(catalogCounts(items))),
          sm(unitLabel('只按本集资料写剧本。参考图可稍后上传、生成或复用。')),
        ),
        inline(secondary(unitLabel('管理本集素材'), 'nav:assets', 'images'), referenceButton()),
      ),
      inline(
        ...sample.map((a) => {
          const b = button('', 'showAsset:' + (a.id - 1), 'roleChip');
          b.append(
            artIds[a.id - 1] ? pic(artIds[a.id - 1]) : node('span', 'art monogram', Array.from(a.name || '人')[0]),
            span(a.name),
          );
          b.style.setProperty('--tint', coverTone(a.name));
          return b;
        }),
        sm('已有参考图 ' + items.filter((a) => artIds[a.id - 1]).length + ' 张'),
      ),
    );
  }
  function lookVoiceLabel(entry, period) {
    const { override, version, active } = voiceSelection(entry, period);
    return (override === undefined ? '沿用默认' : '单独指定') + ' · ' + (version ? 'V' + (active + 1) : '无样音');
  }
  function voiceCard(person, period) {
    const name = person.name;
    if (roleName(s, name) !== name) return hint(unitLabel('角色名无法唯一匹配，请先核对全剧角色。'), 'gold');
    const entry = voiceFor(s, name);
    const specific = validVoicePeriod(s, name, period);
    const selection = voiceSelection(entry, specific ? period : undefined);
    const { override, version, active } = selection;
    const base = voiceSelection(entry);
    function choice(local) {
      const label = local ? '当前造型音色' : '角色默认音色';
      const menu = mk('select');
      menu.setAttribute('aria-label', label);
      if (local) menu.add(new Option('沿用默认' + (base.version ? ' · V' + (base.active + 1) : ' · 无样音'), 'inherit'));
      entry.versions.forEach((v, i) =>
        menu.add(new Option('V' + (i + 1) + ' · ' + v.source + ' · ' + v.seconds + ' 秒', i)),
      );
      menu.add(new Option('不带样音', -1));
      menu.value = local ? (override ?? 'inherit') : base.active;
      menu.disabled = !writable;
      menu.onchange = async () => {
        if (!writable || remote || sending || busy) return;
        selectVoice(entry, menu.value === 'inherit' ? undefined : Number(menu.value), local ? period : undefined);
        render();
        $('page').querySelector('select[aria-label="' + label + '"]')?.focus({ preventScroll: true });
        await save();
      };
      return node('label', 'field', span(label), menu);
    }
    function audition() {
      const compare = version && base.version && active !== base.active ? link('', '') : null;
      const player = samplePlayer(mk('audio'), name + ' 的角色样音', compare);
      function listen(defaultOnly, autoplay) {
        const selected = defaultOnly ? base : selection;
        const title = (defaultOnly ? '角色默认' : '当前造型') + ' · V' + (selected.active + 1);
        player.load(selected.version, title, autoplay);
        if (compare) {
          compare.textContent = defaultOnly ? '试听当前造型' : '试听角色默认';
          compare.onclick = () => listen(!defaultOnly, true);
        }
      }
      listen(!version, false);
      return player.frame;
    }
    const ai = secondary('AI 设计音色', '', 'sparkles'),
      upload = secondary('上传样音', '', 'folder-open'),
      video = secondary('从视频提取', '', 'video');
    ai.onclick = () => designVoice(person, period);
    upload.onclick = () => sampleEditor(name, false, period);
    video.onclick = () => sampleEditor(name, true, period);
    return div(
      'roleVoice',
      bar(
        inline(
          h('角色音色'),
          tag(
            entry ? lookVoiceLabel(entry, specific ? period : undefined) : '未绑定',
            version ? 'green' : 'violet',
            'audio-lines',
          ),
        ),
        sm('同一造型跨集沿用'),
      ),
      specific ? null : hint('造型名称无法唯一匹配，当前仅可设置角色默认音色。', 'gold'),
      entry ? div('voiceChoices', choice(false), specific ? choice(true) : null) : null,
      version || base.version ? audition() : null,
      div('voiceActions', ai, upload, video),
      sm(
        !entry
          ? '添加样音时可设为角色默认，也可以只给当前造型使用。'
          : override === undefined
            ? '更换角色默认音色时，所有沿用默认的造型会一起更新。'
            : '当前造型已单独指定。选择「沿用默认」即可重新跟随角色音色。',
      ),
      sm(
        voiceSupport(videoProfile())
          ? usesVideo(videoProfile())
            ? '海螺 H3 每段最多 3 条样音，合计最多 15 秒。已生成的视频保持原样。'
            : '有台词时自动带入 Vidu，每段最多 3 条。已生成的视频保持原样。'
          : '可先保存样音。视频使用音色需选择 Vidu q4-preview 多图参考或海螺 H3 续拍并开启原声。',
      ),
    );
  }
  function voiceTarget(name, period) {
    const entry = voiceFor(s, name);
    const picker = mk('select');
    picker.setAttribute('aria-label', '新样音应用范围');
    picker.add(new Option('设为角色默认 · 所有沿用默认的造型', 'default'));
    if (validVoicePeriod(s, name, period))
      picker.add(new Option('仅当前造型 · ' + period, 'look', false, !!entry));
    const note = sm('');
    const refresh = () => {
      note.textContent = picker.value === 'look'
        ? '仅用于「' + period + '」，不改变其他造型的声音。'
        : '单独指定过音色的造型会保留自己的设置。';
    };
    picker.onchange = refresh;
    refresh();
    return {
      field: node('label', 'field voiceTarget', span('新样音应用范围'), picker, note),
      period: () => picker.value === 'look' ? period : undefined,
    };
  }
  function designVoice(person, period) {
    const target = voiceTarget(person.name, period);
    const entry = voiceFor(s, person.name);
    const { version } = voiceSelection(entry, target.period());
    const p = provider('video');
    const ready = p?.provider === 'tencent';
    const description = mk('textarea'),
      text = mk('textarea'),
      fee = div('feeLine');
    description.rows = 3;
    description.maxLength = 500;
    function suggestion() {
      const look = target.period();
      const chosen = voiceSelection(entry, look);
      const age = look?.match(/^(幼年|童年|儿童|少年|少女|青年|成年|中年|老年|暮年)/u)?.[1];
      // Keep an explicitly designed voice. Don't seed a childhood prompt with
      // an inherited adult description or send the entire costume description.
      if (chosen.version?.prompt && (!age || chosen.override !== undefined)) return chosen.version.prompt;
      const identity = (person.identity || '').match(
        /^(?:年轻|年长|年迈|中年|青年|老年)?(?:女子|男子|女性|男性|男人|女人|少年|少女|男孩|女孩)/u,
      )?.[0];
      const gender = identity?.includes('女') ? '女声' : identity?.includes('男') ? '男声' : '';
      const subject = age ? age + '时期的' + (gender || '声音') : identity;
      return (subject ? subject + '，' : '') + '自然的普通话，生活化的影视对白，有呼吸和停顿，情绪克制，近距离收音，干净无配乐。';
    }
    description.value = suggestion();
    let edited = false;
    target.field.addEventListener('change', () => {
      if (!edited) description.value = suggestion();
    });
    text.rows = 2;
    text.maxLength = 70;
    text.value = version?.text || '先别急，等我把这盏灯点起来。外面风大，你靠近些，我慢慢说给你听。';
    const submit = primary('生成并绑定样音', '', 'sparkles');
    function refresh() {
      fee.textContent = voiceCost(text.value);
      submit.disabled = !ready || !description.value.trim() || text.value.trim().length < 12;
    }
    const cancel = secondary('取消', '');
    const dialog = openPanel(
      'AI 设计音色 · ' + person.name,
      '腾讯云 MPS  /  MiniMax · 复用视频模型凭据',
      div(
        'catalogRows',
        ready ? null : hint('请先在媒体模型中配置腾讯云视频。', 'gold'),
        target.field,
        person.identity ? sm('角色设定 · ' + person.identity.slice(0, 160)) : null,
        node('label', 'field', span('音色描述 · 建议写明性别、年龄感、音域和说话方式'), description),
        node('label', 'field', span('试听台词 · 12–70 字，建议一句自然对白'), text),
        sm(
          '仅向腾讯云发送以上描述和试听台词。需开通 MPS 音色设计权限。样音保留前 11.8 秒，成功后绑定为新版本，可随时切回。',
        ),
      ),
      div(
        'referenceFooter',
        bar(fee, estimates('voice')),
        sm('仅请求试听。正式合成首次使用另计 ¥9.90 / 音色，本次不会发起正式合成。以腾讯云账单为准。'),
        bar(cancel, submit),
      ),
    );
    description.oninput = () => {
      edited = true;
      refresh();
    };
    text.oninput = refresh;
    refresh();
    cancel.onclick = () => dialog.close();
    submit.onclick = () => {
      if (submit.disabled || !writable || busy || remote || sending) return;
      dialog.close();
      commandJob(
        'start',
        'voice',
        { revision: p.revision },
        { voice: { name: person.name, period: target.period(), prompt: description.value.trim(), text: text.value.trim() } },
      );
    };
  }
  function sampleEditor(name, extract, period) {
    const target = voiceTarget(name, period);
    const cancel = secondary('取消', ''),
      submit = disable(primary('保存并绑定', '', 'check'), true);
    const sources = extract ? existingRecordings(s, name) : [];
    const picker = mk(extract ? 'select' : 'input');
    if (extract) {
      sources.forEach(({ ep, index, take, lines }, i) =>
        picker.add(
          new Option(
            '第 ' +
              pad(ep + 1) +
              ' 集 · 第 ' +
              pad(index + 1) +
              ' 段 · V' +
              (take + 1) +
              (lines.length ? ' · 有' + name + '的台词' : ''),
            i,
          ),
        ),
      );
      picker.disabled = !sources.length;
    } else {
      picker.type = 'file';
      picker.accept = 'audio/*,video/mp4,video/webm';
    }
    picker.setAttribute('aria-label', extract ? '选择已有视频' : '选择样音文件');
    const original = div('voiceSource'),
      controls = div('voiceTrim'),
      previewArea = div('voicePreview'),
      status = sm(extract && !sources.length ? '暂无项目视频。也可以通过上传样音选择本地视频。' : '请选择音频或视频。');
    status.setAttribute('role', 'status');
    const dialog = openPanel(
      (extract ? '从视频提取' : '上传样音') + ' · ' + name,
      '本机截取 · 仅使用有权使用的声音',
      div(
        'catalogRows',
        target.field,
        node(
          'label',
          'field',
          span(extract ? '选择视频分段' : '选择音频或视频'),
          picker,
          sm(extract ? '优先列出有该角色台词的分段。' : '支持浏览器可解码的 MP3、WAV、M4A、MP4 等。'),
        ),
        original,
        controls,
        previewArea,
      ),
      div(
        'referenceFooter',
        status,
        sm('请选择单人对白，截取会保留背景声。保存不计费，生成视频时才会发送样音。'),
        bar(cancel, submit),
      ),
    );
    dialog.classList.add('voiceDialog');
    let request, previewUrl, localUrl, selected;
    const release = () => {
      request?.abort();
      dialog.querySelectorAll('audio,video').forEach((v) => v.pause());
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      if (localUrl) URL.revokeObjectURL(localUrl);
    };
    dialog.addEventListener('close', release);
    cancel.onclick = () => dialog.close();
    async function load() {
      release();
      controls.replaceChildren();
      previewArea.replaceChildren();
      original.replaceChildren();
      selected = null;
      submit.disabled = true;
      const record = extract ? sources[Number(picker.value)] : null;
      const file = extract ? record?.file : picker.files[0];
      if (!file) return;
      const { signal } = (request = new AbortController());
      const source = mk(extract || file.type.startsWith('video/') ? 'video' : 'audio');
      const recording = samplePlayer(source, source.tagName === 'AUDIO' ? '原始音频' : '视频原声');
      source.playsInline = true;
      source.preload = 'metadata';
      source.src = extract ? mediaUrl(file) : (localUrl = URL.createObjectURL(file));
      original.append(recording.frame);
      if (record)
        original.append(sm(record.dialogue.map((l) => l.speaker + ' · ' + l.line).join('　') || '本段没有剧本对白。'));
      status.textContent = '正在本机读取音轨…';
      try {
        const mono = await decodeSample(file, signal);
        if (signal.aborted) return;
        recording.draw(mono);
        const duration = Math.floor(mono.length / 240) / 100;
        const input = (label, value) => {
          const x = mk('input');
          x.type = 'number';
          x.step = 0.01;
          x.min = 0;
          x.max = duration;
          x.value = value;
          x.setAttribute('aria-label', label);
          return x;
        };
        const start = input('开始秒数', 0),
          end = input('结束秒数', Math.min(8, duration));
        const preview = mk('audio');
        const player = samplePlayer(preview, '截取试听');
        const refresh = () => {
          preview.pause();
          submit.disabled = true;
          player.frame.hidden = true;
          selected = null;
          if (previewUrl) URL.revokeObjectURL(previewUrl);
          try {
            const a = start.valueAsNumber,
              b = end.valueAsNumber;
            const { samples, pcm, wav } = sampleWindow(mono, a, b);
            preview.src = previewUrl = URL.createObjectURL(wav);
            player.frame.hidden = false;
            player.draw(samples);
            const tag = record
              ? en(record.ep) + ' · 第 ' + (record.index + 1) + ' 段 · V' + (record.take + 1)
              : '本地上传';
            selected = { pcm, label: tag + ' · ' + a + '–' + b + ' 秒' };
            status.textContent = '已选 ' + round(b - a) + ' 秒 / 原声 ' + duration + ' 秒 · 请先试听确认';
            submit.disabled = false;
          } catch (err) {
            status.textContent = err.message;
          }
        };
        const edge = (title, target) => {
          const mark = link('取当前时间', '');
          mark.onclick = () => {
            target.value = Math.min(duration, round(source.currentTime));
            refresh();
          };
          target.oninput = refresh;
          return div('field', bar(span(title), mark), target);
        };
        source.onplay = () => preview.pause();
        preview.onplay = () => source.pause();
        controls.append(two(edge('开始 / 秒', start), edge('结束 / 秒', end)));
        previewArea.append(player.frame);
        refresh();
      } catch (err) {
        if (!signal.aborted) status.textContent = err.message;
      }
    }
    picker.onchange = load;
    if (sources.length) load();
    submit.onclick = () => {
      if (!selected || !writable || busy || remote || sending) return;
      const { pcm, label } = selected;
      const scope = target.period();
      dialog.close();
      execute('uploadVoice', '保存样音', async ({ signal }) => {
        const file = await uploadSample(book.id, shelf.workspace, pcm, signal);
        signal.throwIfAborted();
        bindVoice(s, name, { file, seconds: file.seconds, source: extract ? '视频提取' : '上传', label }, scope);
        await save();
        if (!writable) throw new Error('样音关联未能同步，请刷新后核对版本。');
        message = name + ' · ' + (scope ?? '角色默认') + ' 已绑定新音色。仅在后续生成视频时使用。';
      });
    };
  }
  function referencePicker(a, hero) {
    const picker = mk('input');
    picker.type = 'file';
    picker.hidden = true;
    picker.accept = 'image/png,image/jpeg,image/webp';
    picker.setAttribute('aria-label', '上传参考图');
    const button = secondary('上传参考图', '', 'folder-open');
    button.onclick = () => picker.click();
    const take = (file) => {
      if (!file || busy || remote || sending || a !== s.asset) return;
      execute('uploadImage', '上传参考图', async ({ signal }) => {
        if (!writable) throw new Error('项目不可保存，请先检查同步状态。');
        const photo = await uploadReference(file, shelf.workspace, book.id, store.account, signal);
        signal.throwIfAborted();
        bindImage(s, a, photo, imageTarget(s, a, s.catalogScope === 'global' ? 'series' : 'episode'));
        await save();
        if (!writable) throw new Error('未能保存图片关联，请刷新并核对项目版本。');
        message = '已使用上传的图片，相关视频保留原版。';
      });
    };
    picker.onchange = () => take(picker.files?.[0]);
    if (hero.tagName !== 'IMG') {
      hero.classList.add('dropReference');
      hero.removeAttribute('aria-hidden');
      hero.setAttribute('role', 'button');
      hero.tabIndex = 0;
      hero.append(sub('选择或拖入参考图'), sm('JPG · PNG · WebP'));
      hero.onclick = () => picker.click();
      hero.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          picker.click();
        }
      };
    }
    hero.ondragover = (e) => {
      e.preventDefault();
      hero.classList.add('dropping');
    };
    hero.ondragleave = () => hero.classList.remove('dropping');
    hero.ondrop = (e) => {
      e.preventDefault();
      hero.classList.remove('dropping');
      take(e.dataTransfer.files?.[0]);
    };
    return inline(picker, button);
  }
  function episodeRanges(episodes) {
    const ranges = [];
    for (const n of [...new Set(episodes)].sort((a, b) => a - b)) {
      const last = ranges.at(-1);
      if (last && last[1] + 1 === n) last[1] = n;
      else ranges.push([n, n]);
    }
    return ranges.map(([a, b]) => (a === b ? a : a + '–' + b)).join('、');
  }
  let portraitChoice;
  function portraitLabel(list, source) {
    return list[source.id].label + ' · V' + source.version + (source.fresh ? '（本批先生成）' : '');
  }
  function singlePortrait(list, cloud) {
    if (!portraitSupport(cloud) || list[s.asset]?.type !== 'look') return {};
    const episode = ['episode', 'used'].includes(s.catalogScope) ? s.ep : undefined;
    const options = portraitOptions(s, list, s.asset, episode);
    const selection = portraitChoice?.item === s.asset && portraitChoice.episode === episode ? portraitChoice.mode : 'auto';
    const portraitMode = selection === 'off' || options.some((v) => v.id === selection) ? selection : 'auto';
    const links = portraitLinks(s, list, [s.asset], episode, portraitMode);
    const source = links[s.asset];
    return { options, episode, source, payload: { portraitMode, portraitLinks: links } };
  }
  function promptButton(title, item, reference, saved) {
    const view = link(title, '', 'scroll-text');
    view.onclick = () => previewImagePrompt(item, reference, saved);
    return view;
  }
  function previewImagePrompt(item, reference, saved) {
    const input = saved || referenceInput(s, item, !!reference);
    const close = secondary('关闭预览', '');
    const dialog = openPanel(
      saved ? '这张图的生成记录' : '下一次生成提示词',
      [item.label, saved ? [saved.model, saved.version].join(' ') : modelName(provider('image'))].join(' · '),
      div('catalogRows promptContent',
        inline(tag(reference ? '同角色参考' : '纯文字生图', 'violet'), reference ? sm(reference) : null),
        sub('正向提示词'), div('promptText', input.prompt),
        sub('负向提示词'), div('promptText', input.negative || '未填写'),
      ),
      bar(sm(saved ? '该版本提交时的内容，后续修改不影响此记录。' : '仅预览，不提交生成。'), close),
    );
    close.onclick = () => dialog.close();
  }
  function portraitControl(list, choice) {
    if (!choice.options) return sm('此模型当前使用文字生图，不发送其他造型的图片。');
    if (!choice.options.length) return sm('暂无同角色的其他造型图，先按本期描述生成。');
    const { source, episode, options, payload } = choice;
    const file = source && s.images[source.id][source.version - 1];
    const picker = select('同角色参考图', '', [
      ['auto', '自动匹配' + (payload.portraitMode === 'auto' ? (source ? ' · ' + portraitLabel(list, source) : ' · 无同风格图片') : '')],
      ['off', '不带参考图 · 仅用文字'],
      ...options.map((o) => [o.id, portraitLabel(list, o) +
        (o.match === 0 ? ' · 风格不同' : o.file.origin === 'upload' ? ' · 已上传' : o.match === 1 ? ' · 旧图' : '')]),
    ], payload.portraitMode);
    picker.querySelector('select').onchange = (event) => {
      const value = event.target.value;
      portraitChoice = { item: s.asset, episode, mode: /^\d+$/.test(value) ? Number(value) : value };
      render();
    };
    return div('portraitControl', file ? pic(file) : null, grow(picker,
      sm(file
        ? (file.generation?.style === s.style ? '沿用五官，' : '请核对参考图画风，') + '按当前年龄和服饰生成。'
        : payload.portraitMode === 'auto' ? '已跳过风格不同或未记录画风的旧图，可手动选择。' : '不会发送其他造型的图片。')));
  }
  function lookEpisodes(item) {
    const numbers = [...item.episodes, ...(item.assigned || [])];
    if (!numbers.length) return unitLabel('未关联剧集');
    if (s.movie) return '第 ' + episodeRanges([...new Set(numbers.map((n) => s.movie.units[n - 1].scene))]) + ' 场';
    return '第 ' + episodeRanges(numbers) + ' 集';
  }

  // A viewer has its own cursor. Looking at another outfit or version never
  // selects a reference, writes to the project, or changes the episode scope.
  function previewLooks(name, pictures, start) {
    let cursor = start;
    const stage = div('lookStage');
    const title = h('');
    const info = sm('');
    const count = mono('');
    const original = div('inline');
    const previous = sq('上一张', '', 'chevron-left');
    const next = sq('下一张', '', 'chevron-right');
    const caption = grow(title, info);
    caption.setAttribute('aria-live', 'polite');
    const dialog = openPanel(name, '参考图预览', div('lookViewer', previous, stage, next),
      bar(caption, original, count));
    dialog.classList.add('lookLightbox');
    const show = (index) => {
      cursor = (index + pictures.length) % pictures.length;
      const { item, file, version, note } = pictures[cursor];
      const image = pic(file);
      image.alt = item.label + ' · V' + version;
      image.loading = 'eager';
      stage.replaceChildren(image);
      title.textContent = item.label + ' · V' + version;
      info.textContent = note;
      count.textContent = (cursor + 1) + ' / ' + pictures.length;
      original.replaceChildren(fileLink(file.original || file, '查看原图'));
    };
    previous.hidden = next.hidden = pictures.length === 1;
    previous.onclick = () => show(cursor - 1);
    next.onclick = () => show(cursor + 1);
    dialog.onkeydown = (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      show(cursor + (event.key === 'ArrowLeft' ? -1 : 1));
    };
    show(start);
  }

  function lookGrid(name, entries, album = false) {
    const pictures = entries.filter((entry) => entry.file);
    const grid = div('lookGrid');
    const wide = pictures.filter(({ file }) => {
      const format = file.format || file;
      return format.width && format.height ? format.width > format.height : format.ratio === '16:9';
    });
    if (wide.length > pictures.length / 2) grid.classList.add('lookWide');
    let index = 0;
    for (const { item, file, version, note, voice, title = item.period } of entries) {
      const id = item.id - 1;
      const edit = 'editLook:' + id;
      const card = div('lookCard');
      if (!album && id === s.asset) card.setAttribute('aria-current', 'true');
      const label = grow(sub(title), sm(note));
      const caption = album ? div('lookCaption', label) : button('', edit, 'lookCaption');
      if (!album) {
        caption.setAttribute('aria-label', '编辑造型 · ' + item.period);
        caption.title = '编辑造型 · ' + item.period + ' · ' + note;
        caption.append(label, icon('pencil-line'));
      } else caption.title = title + ' · ' + note;
      if (file) {
        const position = index++;
        const open = button('', '', 'lookPhoto');
        const image = pic(file);
        image.alt = item.label;
        open.setAttribute('aria-label', '放大查看 · ' + title + ' · V' + version);
        open.title = '放大查看 · ' + title;
        open.append(image, node('span', 'lookVersion', 'V' + version), node('span', 'lookZoom', icon('eye')));
        if (voice) {
          const audio = node('span', 'lookSound', icon('audio-lines'));
          audio.title = voice;
          open.append(audio);
        }
        open.onclick = () => previewLooks(name, pictures, position);
        card.append(open);
      } else {
        const add = button('', edit, 'lookEmpty');
        add.setAttribute('aria-label', '管理待补图造型 · ' + item.period);
        add.append(icon('images'), span('待补图'));
        card.append(add);
      }
      card.append(caption);
      grid.append(card);
    }
    return grid;
  }

  function lookGallery(item, list, visible, scoped, person) {
    const actor = list.filter((v) => v.type === 'look' && v.person === item.person);
    const current = visible.filter((v) => v.type === 'look' && v.person === item.person);
    const bank = store?.account && voiceFor(s, person.name);
    const entries = current.map((v) => {
      const id = v.id - 1;
      // A look can have episode-only artwork and no shared default. Show it in
      // the global gallery without using it as the reference for other episodes.
      const files = s.images[id];
      const file = artIds[id] || (!scoped ? files.at(-1) : undefined);
      const version = artIds[id] ? referenceVersion(files, scoped ? s.ep : undefined, s) : file ? files.length : 0;
      const note = scoped && file ? referenceSource(file) + ' · ' + lookEpisodes(v)
        : file?.referenceEpisode == null ? lookEpisodes(v) : en(file.referenceEpisode) + '专用';
      return {
        item: v, file, version,
        note: v.archived ? '旧版造型' : file && !artIds[id] ? note + ' · 无共用图' : note,
        voice: voiceSelection(bank, v.period).version ? lookVoiceLabel(bank, v.period) : '',
      };
    });
    const ready = entries.filter((v) => v.file);
    const waiting = entries.filter((v) => !v.file);
    const all = [];
    for (const v of actor) {
      const files = s.images[v.id - 1];
      for (let k = files.length - 1; k >= 0; k--) {
        const file = files[k];
        const location = file.referenceEpisode == null ? unitLabel('全剧共用')
          : en(file.referenceEpisode) + (file.episodeOnly ? '专用' : '选图');
        const currentVersion = referenceVersion(files, file.referenceEpisode);
        const status = v.archived ? '旧版造型' : k + 1 === currentVersion ? '当前' : '历史';
        all.push({ item: v, file, version: k + 1, note: location + ' · ' + status });
      }
    }
    const album = secondary(unitLabel('全剧图集 · ') + all.length + ' 张', '', 'layout-grid');
    album.disabled = !all.length;
    album.onclick = () => {
      const dialog = openPanel(
        person.name + unitLabel(' · 全剧图集'),
        actor.length + ' 套造型 · 共 ' + all.length + ' 张参考图，含各集专用图与历史版本',
        div('catalogRows lookSheet', lookGrid(person.name, all, true)),
        sm('点击图片放大，仅查看，不切换已选版本。'),
      );
      dialog.classList.add('lookAlbum');
    };
    const gallery = div('lookGallery',
      bar(
        grow(inline(h2(person.name), tag(current.length + ' 套造型', 'violet')),
          sm((scoped ? en() + ' · ' : '') + ready.length + ' 套有图' +
            (waiting.length ? ' · ' + waiting.length + ' 套待补图' : '') +
            (scoped && actor.length > current.length ? unitLabel(' · 全剧 ') + actor.length + ' 套' : ''))),
        album,
      ),
      person.aliases?.length ? sm('别名 · ' + person.aliases.join('、')) : null,
      ready.length ? lookGrid(person.name, ready) : null,
      waiting.length && ready.length ? sub('待补图 · ' + waiting.length) : null,
      waiting.length ? lookGrid(person.name, waiting) : null,
    );
    gallery.tabIndex = -1;
    return gallery;
  }

  function scriptImageNotice() {
    const library = episodeLibrary(s);
    if (!library.unused || !library.missing.length) return null;
    return libraryBanner(library);
  }

  function libraryBanner(library) {
    const { groups, unused, scripted, missingLooks, missingScenes } = library;
    const linked = groups.filter((group) => group.linked);
    const shared = linked.filter(({ pictures }) => pictures[0].file.referenceEpisode !== s.ep);
    const thumbs = linked.length ? linked : groups;
    if (!groups.length) return null;
    const open = secondary('查看与复用', '', 'images');
    open.onclick = () => showEpisodeLibrary(library);
    const gaps = [missingLooks && missingLooks + ' 套角色造型', missingScenes && missingScenes + ' 个场景']
      .filter(Boolean).join('、');
    return div('episodeShelfLink',
      div('shelfThumbs', ...thumbs.slice(0, 4).map(({ pictures }) => pic(pictures[0].file))),
      grow(inline(sub(en() + (scripted ? ' · 分镜用图' : unitLabel(' · 本集用图'))),
          tag('已配 ' + linked.length + ' / ' + (linked.length + library.missing.length), 'violet'),
          shared.length ? tag('复用 ' + shared.length + ' 张', 'green', 'check') : null),
        sm((gaps ? '还缺 ' + gaps + '。' : unitLabel('本集用图已齐。')) +
          (unused ? '另有 ' + unused + ' 项未使用，可在图库查看。' : '相同造型和场景会自动复用。'))),
      open,
    );
  }

  function showEpisodeLibrary({ groups, missing, scripted }) {
    const episode = s.ep, source = ep(), command = commandNumber;
    const chosen = new Map();
    const count = groups.reduce((n, g) => n + g.pictures.length, 0);
    const title = en() + unitLabel(' · 本集图库');
    const rows = div('catalogRows lookSheet');
    const status = sm('');
    status.setAttribute('aria-live', 'polite');
    const close = secondary('关闭', '');
    const submit = primary('确认关联', '', 'check');
    const search = mk('input');
    search.type = 'search';
    search.placeholder = '搜索角色、造型或场景';
    search.setAttribute('aria-label', search.placeholder);
    const older = tick('显示历史版本', '', false);
    const dialog = openPanel(title, groups.length + ' 项素材 · 共 ' + count + ' 个图片版本',
      bar(search, node('label', 'check', older, span('显示历史版本'))),
      rows, bar(grow(status), inline(close, missing.length ? submit : null)));
    dialog.classList.add('lookAlbum', 'episodeShelf');
    close.onclick = () => dialog.close();
    const sync = () => {
      const taken = new Set([...chosen.values()].map((choice) => choice.target));
      for (const box of rows.querySelectorAll('select')) {
        for (const option of box.options)
          option.disabled = !option.selected && taken.has(Number(option.value));
        box.closest('.lookCard').toggleAttribute('data-picked', !!box.value);
      }
      submit.disabled = !chosen.size;
      status.textContent = chosen.size ? '已选 ' + chosen.size + unitLabel(' 项，含筛选外的选择。仅关联本集，不调用模型。')
        : missing.length ? unitLabel('选择图片下方的目标造型或场景，仅补本集未配图项。不会重新生图。')
        : '当前清单已配齐。点击图片放大查看，不会更改选图。';
    };
    const draw = () => {
      rows.replaceChildren();
      const query = search.value.trim().toLowerCase();
      for (const type of ['look', 'scene']) {
        const entries = [];
      for (const { item, pictures, reused } of groups) {
          if (item.type !== type || !item.label.toLowerCase().includes(query)) continue;
          const shown = older.checked ? pictures : pictures.slice(0, 1);
          for (const picture of shown) {
            const label = picture.current ? (scripted ? '分镜已用' : '当前使用')
              : picture !== pictures[0] ? '历史版本' : reused ? '已复用' : item.archived ? '旧版素材' : '未使用';
            const scope = referenceSource(picture.file);
            entries.push({ ...picture, title: item.label, note: label + ' · ' + scope });
          }
        }
        if (!entries.length) continue;
        const grid = lookGrid(title, entries, true);
        const options = missing.filter((v) => v.type === type);
        const noun = type === 'look' ? '角色造型' : '场景';
        rows.append(sub(noun + ' · ' + entries.length), grid);
        if (!options.length) continue;
        entries.forEach((entry, i) => {
          if (entry.current) return;
          const key = entry.item.id + ':' + entry.version;
          const box = mk('select');
          box.setAttribute('aria-label', entry.title + ' V' + entry.version + ' 关联到');
          box.add(new Option(unitLabel('关联到本集') + noun + '…', ''));
          const same = (v) => type === 'look' && v.person === entry.item.person;
          for (const target of [...options].sort((a, b) => Number(same(b)) - Number(same(a))))
            box.add(new Option(target.label, target.id));
          box.value = chosen.get(key)?.target ?? '';
          box.onchange = () => {
            if (box.value) chosen.set(key, { ...entry, target: Number(box.value) });
            else chosen.delete(key);
            sync();
          };
          grid.children[i].append(box);
        });
      }
      if (!rows.childElementCount) rows.append(sm('没有匹配的图片。'));
      sync();
    };
    search.oninput = draw;
    older.onchange = draw;
    draw();
    submit.onclick = async () => {
      const choices = [...chosen.values()];
      if (!choices.length || submit.disabled) return;
      const byId = new Map(missing.map((item) => [item.id, item]));
      const accepted = await reviewAction({
        title: '确认复用已有图', subject: name(),
        description: '请核对人物年龄、服饰和地点。只关联以下图片，不会调用生图模型。',
        facts: choices.map((v) => [v.title + ' · V' + v.version, byId.get(v.target).label]),
        keep: unitLabel('原图、已生成视频和其他集的用图保持不变。'), accept: '关联 ' + choices.length + ' 项',
      });
      if (!accepted) return;
      if (!writable || source !== ep() || command !== commandNumber || !dialog.open) {
        status.textContent = '同步状态已变化，请刷新后再关联。';
        return;
      }
      try {
        reuseEpisodePictures(s, episode, choices);
      } catch (error) {
        status.textContent = error.message;
        return;
      }
      submit.disabled = true;
      dialog.close();
      root.querySelector('dialog[open][data-batch]')?.close();
      s.catalogScope = scripted ? 'used' : 'episode';
      s.asset = choices[0].target - 1;
      catalogQuery = '';
      s.page = 'assets';
      refreshCatalog();
      message = '已为' + en() + '关联 ' + choices.length + ' 张已有图，未调用生成模型。';
      render();
      save();
    };
  }

  function assetLive() {
    const scoped = ['episode', 'used'].includes(s.catalogScope);
    const used = scoped && s.catalogScope === 'used' && !!plan().length;
    const list = assetsInUse(s, scoped ? s.ep + 1 : undefined);
    const library = episodeLibrary(s, list);
    const visible = scoped ? episodeAssets(s, s.ep, used, list) : list;
    if (scoped && !used) visible.push(...library.retained);
    const item = visible.find((v) => v.id - 1 === s.asset) ?? visible[0];
    const header = pageTitle(
      '角色与场景',
      (scoped ? name() : project.title) + ' · ' + catalogCounts(visible),
      select(
        unitLabel('素材所属剧集'),
        'catalogEpisode',
        s.ids.map((i) => [i, name(i)]),
        s.ep,
        true,
      ),
    );
    const scopes = inline(
      pressed(secondary(unitLabel('本集素材'), 'scope:0'), scoped && !used),
      plan().length ? pressed(secondary('分镜已用', 'scope:2'), used) : null,
      pressed(secondary(unitLabel('全剧素材'), 'scope:1'), !scoped),
    );
    const scopeBar = bar(
      grow(
        scopes,
        sm(
          scoped
            ? used
              ? unitLabel('只显示已绑定到本集分镜的素材。')
              : library.retained.length
                ? '含 ' + library.retained.length + ' 项旧版素材，保留供查看，不会自动加入分镜或批量生图。'
                : '自动复用相同造型和场景，换装或不同时期分开配图。'
            : unitLabel('全剧共用，选择剧集后可手动补充关联。'),
        ),
      ),
      div(
        'referenceAction',
        referenceButton(),
        sm(en() + (plan().length ? ' · 按分镜补图或重新生成' : unitLabel(' · 按本集出场清单选图'))),
      ),
    );
    const footer = foot(
      back(unitLabel('项目总览'), 'nav:home'),
      !scoped && !s.locked ? (s.movie ? primary : secondary)(s.movie ? '确认全片资料' : unitLabel('确认全剧资料'), 'confirmCatalog', 'check') : null,
      (s.movie && !s.locked ? secondary : primary)((ep().k ? '继续' : '制作') + en(), 'open:' + s.ep),
    );
    if (!item)
      return [
        header,
        div('catalogHeader', scopeBar, libraryBanner(library)),
        plate(
          h(unitLabel('暂无本集素材')),
          sm(unitLabel('请从全剧中选择所需的角色和场景，再添加到本集。')),
          secondary(unitLabel('选择全剧素材'), 'scope:1'),
        ),
        footer,
      ];
    const a = (s.asset = item.id - 1);
    const visual = artIds[a];
    const { menu, filters } = catalogMenu(list, item, visible, scoped);
    const person = s.bible.characters[item.person];
    const aliases = (person || item).aliases;
    const gallery = person ? lookGallery(item, list, visible, scoped, person) : null;
    const canReuse =
      s.images[a].length > Number(!!visual) ||
      (person && project.actors.some((v, id) => id !== a && v.person === item.person && artIds[id]));
    const links = [];
    for (const i of scoped ? [s.ep] : s.ids) {
      const e = ep(i);
      if (!e.plan.length && appearsIn(item, i + 1)) links.push(tag(en(i), 'violet'));
      e.plan.forEach((q, j) => {
        if (shotAssets(e.mod[j], list).includes(a))
          links.push(link(en(i) + ' / ' + clipName(j), 'locate:' + i + ':' + j));
      });
    }
    const cues = item.cues?.filter((c) => c.episodes.includes(s.ep + 1));
    const origin = visual?.origin === 'upload' ? '已上传' : visual?.origin === 'provider' ? '服务商生成' : '本机生成';
    const hero = pic(visual, person ? '' : 'wide');
    const choice = singlePortrait(list, provider('image'));
    const reference = choice.source && portraitLabel(list, choice.source);
    const generation = visual?.generation;

    const ui = plate(
      bar(
        person ? grow(sm(person.name + ' · 当前造型'), h2(item.period)) : h2(item.name),
        person ? link('返回图集', 'backToLooks', 'layout-grid') : tag('场景', 'violet'),
        !scoped && !item.archived && !item.episodes.includes(s.ep + 1)
          ? link((item.assigned?.includes(s.ep + 1) ? '撤销添加到' : '添加到') + en(), 'assignAsset')
          : null,
      ),
      !person && aliases?.length ? sm('合并前称呼 · ' + aliases.join('、')) : null,
      div(
        'refHero',
        hero,
        stack(
          item.archived ? hint('旧版素材已保留。重新分段默认沿用当前分镜绑定的造型和场景。', 'gold') : null,
          visual?.reusedFrom ? sm('复用自 ' + visual.reusedFrom.label + ' · V' + visual.reusedFrom.version) : null,
          bar(sub(person ? '本期造型描述' : '场景描述'), link('编辑描述', 'assetText', 'pencil-line')),
          div('guide', item.description),
          person ? portraitControl(list, choice) : null,
          inline(
            promptButton('预览完整提示词', item, reference),
            generation?.prompt ? promptButton('查看生成记录', item, generation.reference, generation) : null,
          ),
          visual?.origin === 'provider' && !generation ? sm('旧图未记录提示词，预览仅适用于下次生成。') : null,
          inline(
            visual ? fileLink(visual) : null,
            visual?.original ? fileLink(visual.original, '模型原图') : null,
          ),
        ),
      ),
      div(
        'referenceTools',
        bar(sm(imageFormatLabel()), link(unitLabel('全剧画面规格'), 'nav:global', 'sliders-horizontal')),
        div('feeLine', feeText('image', 1, undefined, undefined, undefined, Number(!!reference))),
        bar(
          inline(
            visual ? tag(origin + ' · V' + referenceVersion(s.images[a], scoped ? s.ep : undefined, s) + ' · ' + (scoped ? referenceSource(visual) : unitLabel('全剧共用')), 'green', 'check') : sm('支持 JPG、PNG、WebP，最大 12 MB'),
            canReuse ? link('复用已有图', 'reuseAsset', 'history') : null,
          ),
          link('配置生图', 'mediaImage', 'settings-2'),
        ),
        bar(
          sm(visual ? '生成新版时可选使用范围，原图和视频保留。' : unitLabel('首次补图全剧共用，相同造型和场景会自动复用。')),
          inline(referencePicker(a, hero), primary(visual ? '生成新版' : '生成参考图', 'image', 'images')),
        ),
      ),
      person && store?.account ? voiceCard(person, item.period) : null,
      cues?.length
        ? node(
            'details',
            'inset',
            mk('summary', '', en() + ' · 表演线索（仅用于分镜和视频）'),
            ...cues.map((c) => div('guide', c.when + ' · ' + c.detail)),
          )
        : null,
      div('inset', sub(unitLabel('出场集数与分段')), div('association', ...links), links.length ? null : sm('尚无分段引用')),
    );
    if (gallery) {
      ui.classList.add('lookDetail');
      ui.tabIndex = -1;
    }
    return [
      header,
      div('catalogHeader', scopeBar, libraryBanner(library), scoped ? null : organizationBar(), filters),
      div('assetLayout catalogLayout', menu, gallery ? div('lookWorkspace', gallery, ui) : ui),
      footer,
    ];
  }
  function episodeSchedule(e, lock) {
    const range = videoRange();
    const target = e.custom ? e.goal : data().total;
    try {
      const { choices, counts } = segmentOptions(target, maxFor(e), range.min, range.durations);
      const lengths = range.durations ? choices.join('、') : choices[0] + '–' + choices.at(-1);
      return {
        minimum: feasibleCounts(counts, lock)[0],
        clipMinimum: provider('video')?.mode === 'reference' && vodRule(provider('video')) && choices.length > 1 ? counts[0] : null,
        fixed: choices.length === 1,
        summary: choices.length === 1 ? '每段固定 ' + choices[0] + ' 秒' : '单段 ' + lengths + ' 秒',
      };
    } catch (error) {
      return { problem: error.message };
    }
  }
  function schedulePanel({ minimum, clipMinimum, fixed, summary, problem }, key = 'segmentPreview') {
    if (problem) return id(hint(problem, 'gold'), key);
    return id(
      div(
        'durationPreview',
        bar(
          inline(tag('按剧情分段', 'pink', 'clapperboard'), h(fixed ? '固定时长' : '长段优先')),
          mono(summary + (fixed ? ' · 共 ' : ' · 至少 ') + (clipMinimum || minimum) + ' 段'),
        ),
        sm(
          fixed
            ? '当前模型只支持一种时长。AI 会在每段内安排对白、动作和镜头切换。'
            : clipMinimum
              ? '同一场戏尽量连拍，短闪回、插镜和回到当下可在一段内完成。按时段保留造型和场景，关键转折单独切段。'
              : '同场对白、动作和反应尽量放在一起，换机位留在段内。转场、闪回或关键转折可以提前切，实际段数由剧情决定。',
        ),
      ),
      key,
    );
  }
  // Setup edits for an existing cut belong to the next generation. Opening the
  // dialog takes a separate draft so even an Escape after typing is a no-op.
  function editableSettings(e) {
    return !isDemo && e.plan.length ? (e.scriptDraft ??= scriptSettings(e)) : e;
  }
  function limitField(e) {
    const { min, durations } = videoRange();
    const choices = [...new Set([...(durations || [5, 10, 15, 30]), e.limit])]
      .filter((n) => n >= min && n < videoLimit() && (!durations || durations.includes(n)))
      .sort((a, b) => a - b);
    return select(
      unitLabel('本集分段上限'),
      'e:limit',
      [[-1, '跟随视频模型 · ' + videoLimit() + ' 秒'], ...choices.map((n) => [n, n + ' 秒'])],
      choices.includes(e.limit) ? e.limit : -1,
    );
  }
  function scriptSummary(e) {
    const prompts = e.plan.filter((_, j) => currentPrompt(e.mod[j])).length;
    const videos = e.plan.filter((_, j) => e.mod[j]?.files?.length).length;
    return [e.plan.length + ' 段', clock(total(e)), prompts + ' 条提示词', videos + ' 段视频'].join(' · ');
  }
  function scriptDialog(e, start) {
    const draft = scriptSettings(e);
    const version = nextScriptNumber(e);
    const episode = s.ep;
    const command = commandNumber;
    const cap = limitField(draft);
    draft.limit = Number(cap.querySelector('select').value);
    const goal = range('自定义时长', 'goal', draft.goal, 30, 120, 1, ' 秒');
    const seconds = tag('', 'violet');
    const modes = tabs(['AI 推荐', '自定义'], 'custom', draft.custom ? 1 : 0);
    const direction = input(unitLabel('本集补充要求（选填）'), 'e:direction', draft.direction || '', 3, 3000);
    direction.lastChild.placeholder = '例如，保留对峙时的停顿，尽量让同场对白和反应在一段内完成。';
    const preview = div('scriptPreview');
    const cancel = secondary('取消', '');
    const submit = primary('生成新版本 V' + version, '', 'sparkles');
    const notice = sm('保留旧版 · 仅调用写作模型');
    const assets = assetsInUse(s, episode + 1);
    const canReselect = assets.some((a) => a.type === 'scene' && appearsIn(a, episode + 1));
    let lock, problem;
    try {
      lock = scriptLock(e, assets);
      if (!lock) problem = '原版缺少素材关联，请核对后再选择是否重新选材。';
    } catch (error) {
      problem = error.message;
    }
    const looks = lock?.items.filter((a) => a.type === 'look') || [];
    const bound = lock?.items.filter((a) => referenceVersion(s.images[a.id - 1], episode, s)).length;
    const summary = lock && new Set(looks.map((a) => a.person)).size + ' 个角色 · ' + looks.length +
      ' 套造型 · ' + (lock.items.length - looks.length) + ' 个场景 · 沿用 ' + bound + ' 张参考图';
    const choice = check(unitLabel('允许 AI 更换本集角色、造型和场景（仅这次）'), '', false);
    const reselect = choice.firstChild;
    const heading = sub(''), detail = sm(''), status = grow(heading, detail);
    status.setAttribute('aria-live', 'polite');
    const protection = div('scriptImpact', icon('lock'), grow(status, choice));
    const assetMode = () => {
      const keep = !reselect.checked;
      const safe = keep && !!lock;
      protection.classList.toggle('scriptKeep', safe);
      protection.firstChild.replaceWith(icon(safe ? 'lock-keyhole' : 'triangle-alert'));
      heading.textContent = safe ? '锁定当前版角色、造型和场景' :
        keep ? '无法锁定原素材' : unitLabel('本集可能更换角色、造型或场景');
      detail.textContent = keep ? problem || summary + unitLabel('。只调整本集分镜和节奏，不改其他集。') :
        unitLabel('新分镜可从本集素材中重新挑选，可能需要补图。原图保留在本集图库，全剧设定和其他集不变。');
    };
    const currentSchedule = () => {
      if (!reselect.checked && problem) return { problem };
      if (reselect.checked && !canReselect) return { problem: unitLabel('请先从全剧素材中添加本集场景。') };
      return episodeSchedule(draft, reselect.checked ? null : lock);
    };
    const body = div('catalogRows scriptForm',
      div('scriptOrigin', tag('当前 V' + scriptNumber(e), 'pink'), span(scriptSummary(e))),
      protection,
      two(cap, div('field', bar(span('目标时长'), seconds), modes)),
      goal, preview, direction,
      div('scriptSafe', icon('shield-check'),
        grow(sub('保留当前剧本、视频和剪辑'),
          sm('成功后自动打开 V' + version + '，可随时切回旧版。新分段需要单独生成提示词和视频。'))),
    );
    const dialog = openPanel('重新生成分段', name(), body,
      bar(grow(sm('预计用时约 ' + duration(timerFor('analyze').view().eta)), notice), inline(cancel, submit)));
    dialog.classList.add('scriptDialog');
    const update = () => {
      const schedule = currentSchedule();
      goal.hidden = !draft.custom;
      seconds.textContent = (draft.custom ? draft.goal : data().total) + ' 秒';
      Array.from(modes.children).forEach((b, i) => pressed(b, !!i === draft.custom));
      preview.replaceChildren(schedulePanel(schedule, 'draftPreview'));
      submit.disabled = !!schedule.problem;
    };
    // Keep the editor's delegated autosave and page navigation out of this form.
    body.oninput = body.onchange = body.onclick = (event) => event.stopPropagation();
    assetMode();
    reselect.onchange = () => {
      assetMode();
      update();
    };
    cap.lastChild.onchange = (event) => {
      draft.limit = Number(event.target.value);
      update();
    };
    Array.from(modes.children).forEach((b, i) => {
      b.onclick = () => {
        draft.custom = !!i;
        update();
      };
    });
    goal.lastChild.oninput = (event) => {
      draft.goal = event.target.valueAsNumber;
      goal.querySelector('output').textContent = draft.goal + ' 秒';
      update();
    };
    cancel.onclick = () => dialog.close();
    submit.onclick = () => {
      if (episode !== s.ep || e !== ep() || command !== commandNumber || remote || busy || sending || connection || !writable) {
        notice.textContent = '任务或同步状态已变化，请关闭并刷新后再试。';
        return;
      }
      if (store?.account && (!shelf.background?.scriptVersions || !shelf.background?.scriptAssetLock)) {
        notice.textContent = '后台尚未支持素材锁定，已停止提交。请刷新页面或更新短剧服务。';
        return;
      }
      if (currentSchedule().problem) return update();
      submit.disabled = true;
      draft.direction = direction.lastChild.value;
      if (reselect.checked) draft.reselectAssets = true;
      e.scriptDraft = draft;
      dialog.close();
      start();
    };
    update();
  }
  function previewScriptVideos(cut) {
    const clips = cut.plan.flatMap((_, i) => (cut.mod[i].files || []).map((file, take) => ({
      file,
      selected: cut.mod[i].take === take,
      label: clipName(i) + ' · 视频 V' + (take + 1) + (cut.mod[i].take === take ? ' · 已选用' : ''),
    })));
    const choice = mk('select');
    choice.setAttribute('aria-label', '预览分段与视频版本');
    for (const [i, clip] of clips.entries()) choice.add(new Option(clip.label, i));
    choice.selectedIndex = Math.max(0, clips.findIndex(({ selected }) => selected));
    const stage = div('scriptScreen');
    const original = div('');
    const pause = () => stage.querySelector('video')?.pause();
    const show = () => {
      pause();
      const { file } = clips[choice.selectedIndex];
      stage.replaceChildren(mediaPlayer(file));
      original.replaceChildren(fileLink(file, '打开原视频'));
    };
    choice.onchange = show;
    const dialog = openPanel('视频预览 · 剧本 V' + scriptNumber(cut), name(), stage, bar(choice, original));
    dialog.classList.add('scriptDialog', 'scriptPlayback');
    dialog.addEventListener('close', pause);
    show();
  }
  function scriptVersionDialog(e) {
    const rows = div('catalogRows scriptList');
    const episode = s.ep;
    const command = commandNumber;
    const note = sm(unitLabel('切换会载入该版的剧本、提示词、视频和时间轴。各版分镜使用的角色和场景可能不同，原图保留在本集图库。'));
    const dialog = openPanel('剧本版本', name(), rows, note);
    dialog.classList.add('scriptDialog');
    const versions = scriptVersions(e).sort((a, b) => scriptNumber(b) - scriptNumber(a));
    for (const cut of versions) {
      const number = scriptNumber(cut);
      const active = cut === e;
      const created = cut.scriptCreated
        ? new Date(cut.scriptCreated).toLocaleString('zh-CN', { hour12: false })
        : '原有剧本';
      const source = cut.mergedFrom;
      const title = inline(h('V' + number), active ? tag('当前使用', 'pink', 'check') : null,
        source ? tag('手动合并 · V' + source.version + ' 第 ' + source.first + '–' + source.last + ' 段', 'violet') : null, sm(created));
      const use = secondary('切换到 V' + number, '', 'refresh-cw');
      const preview = link('预览视频', '', 'play');
      preview.onclick = () => previewScriptVideos(cut);
      const hasClips = cut.plan.some((_, i) => cut.mod[i].files?.length);
      const row = div('scriptEdition', bar(title, inline(hasClips ? preview : null, active ? null : use)),
        sub(scriptSummary(cut)), sm(cut.direction || cut.mod[0]?.action || cut.scriptModel || '按原著改编'));
      if (active) row.setAttribute('aria-current', 'true');
      rows.append(row);
      use.onclick = () => {
        if (episode !== s.ep || e !== ep() || command !== commandNumber || remote || busy || sending || connection || !writable) {
          note.textContent = '任务或同步状态已变化，请关闭并刷新后再试。';
          return;
        }
        const target = switchScript(e, number);
        s.episodes[episode] = target;
        // A previous segment index and undo stack must never address a different cut.
        resetIndex();
        historyTarget = null;
        if ((s.page === 'video' && target.k < 3) || (s.page === 'prompt' && target.k < 2)) s.page = 'script';
        dialog.close();
        refreshCatalog();
        message = en() + ' 已切换到剧本 V' + number + '。';
        render();
        save();
      };
    }
    if (versions.length === 1) rows.append(hint('重新生成分段后，新旧版本都会保存在这里。'));
  }
  function setupPage() {
    const e = ep(), d = data();
    const settings = scriptSettings(e);
    const schedule = episodeSchedule(settings);
    return [
      topStage('生成设置'),
      episodeCard(),
      plate(
        bar(h2(d.title), readButton()),
        txt(s.bible.chapters[s.ep + 1].synopsis),
        two(
          limitField(settings),
          node(
            'div',
            'field',
            bar(span('目标时长'), id(tag((settings.custom ? settings.goal : d.total) + ' 秒', 'violet'), 'episodeSeconds')),
            tabs([s.movie ? '分场时长' : 'AI 推荐', '自定义'], 'custom', settings.custom ? 1 : 0),
          ),
        ),
        settings.custom ? range('自定义时长', 'goal', settings.goal, 30, 120, 1, ' 秒') : null,
        schedulePanel(schedule),
        input(unitLabel('本集补充要求（选填）'), 'e:direction', settings.direction, 3, 3000),
        bar(
          sm('跟随模型时，切换视频模型会同步更新时长上限。'),
          link('视频模型设置', 'mediaVideo', 'settings-2'),
        ),
      ),
      e.plan.length
        ? hint(
            '现有剧本 ' +
              e.plan.length +
              ' 段 · ' +
              clock(total()) +
              '。修改只用于新版本，当前剧本、视频和剪辑都会保留。',
          )
        : null,
      foot(
        back(unitLabel('项目总览'), 'nav:home'),
        e.plan.length ? secondary('查看剧本', 'nav:script') : null,
        disable(primary(e.plan.length ? '重新生成分段' : '生成剧本分段', 'analyze', 'sparkles'), !!schedule.problem),
      ),
    ];
  }
  const fileLink = (file, label = '打开原文件') => {
    const a = mk('a', 'textBtn', label);
    Object.assign(a, {
      href: mediaUrl(file),
      target: '_blank',
      rel: 'noopener noreferrer',
      referrerPolicy: 'no-referrer',
    });
    return a;
  };
  const providerNames = {
    local: '本机 ComfyUI',
    tencent: '腾讯云 · VOD AIGC',
    ark: '火山引擎 · 方舟',
    'ark-relay': '方舟兼容中转站',
    openai: 'OpenAI 兼容中转站',
  };
  function providerDefaults(kind, type) {
    const prior = configuredProvider(kind);
    if (prior && prior.provider === type) return { ...prior, apiKey: '' };
    const video = kind === 'video',
      standard = type === 'openai';
    if (type === 'tencent')
      return {
        provider: type,
        revision: prior?.revision,
        region: 'ap-guangzhou',
        subAppId: '',
        model: video ? 'Kling' : 'GG',
        version: video ? '3.0-Omni' : '3.1',
        ...(video
          ? {
              mode: 'reference',
              max: 15,
              resolution: 'auto',
              audio: 'auto',
              useImageKey: providerDraft?.image?.provider === 'tencent',
            }
          : { size: 'auto' }),
      };
    return {
      provider: type,
      revision: prior?.revision,
      apiKey: '',
      baseUrl: type === 'ark' ? 'https://ark.cn-beijing.volces.com/api/v3' : '',
      model: type === 'ark' ? (video ? 'doubao-seedance-2-0-260128' : 'doubao-seedream-5-0-lite-260128') : '',
      ...(video
        ? { mode: standard ? 'text' : 'reference', max: standard ? 12 : 15 }
        : { size: standard ? '1024x1536' : '2K' }),
    };
  }
  function vodFields(profile, video) {
    const shared = video && providerDraft.image.provider === 'tencent';
    const same = shared && profile.useImageKey;
    const saved = configuredProvider(profileKind)?.provider === 'tencent';
    const secret = (label, k) => {
      const field = input(label, 'remote:' + k, profile[k] || '', 0, 256);
      Object.assign(field.lastChild, {
        type: 'password',
        autocomplete: 'new-password',
        spellcheck: false,
        placeholder: saved ? '已配置，留空沿用' : '请输入腾讯云密钥',
      });
      return field;
    };
    const versions = video
      ? vodPresets
      : [
          'GG/3.1',
          'GG/3.0',
          'GG/2.5',
          'GG/3.1-lite',
          'Qwen/0925',
          'SI/5.0-pro',
          'SI/5.0-flash',
          'SI/5.5',
          'OG/image2_medium',
          'OG/image2_high',
          'OG/image2_low',
          'Hunyuan/3.0',
          'Kling/3.0',
          'Kling/3.0-Omni',
          'Vidu/q2',
        ];
    const live = profile.model + '/' + profile.version;
    const rule = video && vodRule(profile);
    const sizes = video
      ? ['auto', ...(rule?.sizes ?? ['540P', '720P', '768P', '1080P', '2K', '4K'])]
      : ['auto', '720P', '1K', '2K', '4K'];
    const tier =
      rule &&
      (rule.sizes.includes(s.outputResolution)
        ? s.outputResolution
        : profile.resolution === 'auto'
          ? rule.sizes[0]
          : profile.resolution);
    const cap = input('模型单段上限（秒）', 'remote:max', rule ? videoBounds(profile, tier).max : profile.max);
    cap.lastChild.readOnly = !!rule;
    const pending = rule && book && ep()?.plan?.length ? pendingVideoSeconds(ep()) : 0;
    const priceLink = Object.assign(mk('a', 'textBtn', '腾讯云公开价'), {
      href: 'https://cloud.tencent.com/document/product/266/95125',
      target: '_blank',
      rel: 'noopener noreferrer',
      referrerPolicy: 'no-referrer',
    });
    const resolution = select(
      unitLabel('模型默认分辨率（全剧设定优先）'),
      video ? 'remote:resolution' : 'remote:size',
      sizes.map((v) => [v, v === 'auto' ? '模型默认' : v]),
      video ? profile.resolution : profile.size,
    );
    return stack(
      bar(h('腾讯云点播 · VOD'), tag('TC3 签名', 'violet')),
      shared ? check('本次保存沿用生图的密钥、地域和应用 ID', 'remote:useImageKey', same) : null,
      same
        ? sm('保存后两项配置可独立修改。')
        : stack(
            two(secret('SECRET_ID', 'secretId'), secret('SECRET_KEY', 'secretKey')),
            two(
              input('地域 · VOD_REGION', 'remote:region', profile.region),
              input('应用 ID · VOD_SUB_APP_ID', 'remote:subAppId', profile.subAppId),
            ),
          ),
      select(
        '常用模型与版本',
        'vodPreset',
        [['custom', '自定义 · 按开通的模型填写'], ...versions.map((v) => [v, v.replace('/', ' · ')])],
        versions.includes(live) ? live : 'custom',
      ),
      two(
        input('模型名称 · ModelName', 'remote:model', profile.model),
        input('模型版本 · ModelVersion', 'remote:version', profile.version),
      ),
      video
        ? two(
            cap,
            select(
              '视频输入',
              'remote:mode',
              [
                ['text', '纯文字 · 不传图片'],
                ['first', '首帧 · 优先上段尾帧'],
                ['reference', '多图 · 角色、场景及上段尾帧'],
              ].filter(([mode]) => !rule || rule.modes.includes(mode)),
              profile.mode,
            ),
          )
        : null,
      video
        ? two(
            resolution,
            select(
              '模型原声',
              'remote:audio',
              [
                ['auto', '模型默认'],
                ['Enabled', '开启'],
                ['Disabled', '关闭'],
              ],
              profile.audio,
            ),
          )
        : resolution,
      rule ? bar(div('feeLine', modelSummary(profile, tier)), priceLink) : null,
      pending && rule.sizes.includes(projectFormat(s).resolution)
        ? sm(en() + '待生成 · ' + feeText('video', pending, profile))
        : null,
      sm(
        video
          ? '保存后所有短剧共用此模型，已生成的视频会保留。参考图合计不超过 7 MB。费用按腾讯云公开价估算，以实际账单为准。'
          : '角色与场景按项目画幅生成。请按已开通的模型核对版本和分辨率。',
      ),
      hint(
        '密钥在本机后台加密保存。保存不调用模型，点击生成并确认后才提交到腾讯云。结果使用临时链接，完成后下载到本机。',
      ),
    );
  }
  function remoteFields(profile, video) {
    if (profile.provider === 'tencent') return vodFields(profile, video);
    const official = profile.provider === 'ark',
      standard = profile.provider === 'openai';
    const key = input('API Key', 'remote:apiKey', profile.apiKey, 0, 4096);
    const saved = configuredProvider(profileKind);
    Object.assign(key.lastChild, {
      type: 'password',
      autocomplete: 'new-password',
      spellcheck: false,
      placeholder:
        saved?.provider === profile.provider && saved.baseUrl === profile.baseUrl
          ? '已配置，留空沿用原密钥'
          : '请输入此服务商的密钥',
    });
    const address = input('基础地址', 'remote:baseUrl', profile.baseUrl, 0, 1024);
    address.lastChild.readOnly = official;
    address.lastChild.placeholder = standard ? 'https://你的服务域名/v1' : 'https://你的服务域名/api/v3';
    const endpoint = video ? (standard ? '/videos' : '/contents/generations/tasks') : '/images/generations';
    const model = input('模型 ID 或接入点 ID', 'remote:model', profile.model);
    model.lastChild.placeholder = '按服务商控制台填写';
    const site = mk('a', 'textBtn', '打开方舟密钥管理');
    site.href = 'https://ark.volcengine.com/region:cn-beijing/apikey';
    site.target = '_blank';
    site.rel = 'noopener noreferrer';
    const modes = [
      ['text', '纯文字 · 不传图片'],
      ['first', '首帧 · 连续段优先用上段尾帧'],
    ];
    if (!standard) modes.unshift(['reference', '多图参考 · 本段已有图片与上段尾帧']);
    return stack(
      bar(h('服务连接'), official ? site : tag('Bearer 鉴权', 'violet')),
      address,
      sm('自动拼接 ' + endpoint + '，基础地址请勿重复填写此路径。'),
      two(model, key),
      video
        ? two(
            input('模型单段上限（秒）', 'remote:max', profile.max),
            select('视频输入', 'remote:mode', modes, profile.mode),
          )
        : input('图片尺寸', 'remote:size', profile.size),
      video
        ? sm(
            standard
              ? '适用 POST /videos、按 ID 查询和 /content 下载 MP4 的协议。首帧使用 input_reference，请核对模型允许的时长和图片尺寸。'
              : '多图模式按角色、场景附图，最多 9 张。首帧模式只传 1 张。请按模型实际能力填写时长上限。',
          )
        : sm(
            standard
              ? '服务需返回 data[0].url 或 data[0].b64_json。'
              : '尺寸可用 2K 或模型支持的像素值。请核对账号已开通该模型。',
          ),
      hint(
        '本机短剧后台加密保存密钥。保存不会调用模型，生成前将确认发送内容与计费。切换回本机并保存会移除此项第三方配置。',
      ),
    );
  }
  async function saveMediaConfig(signal) {
    const settings = { ...media };
    const active = shelf.background?.providers;
    const kinds = ['image', 'video'];
    for (const kind of kinds)
      if (providerDraft[kind].provider === 'local') settings[kind] = validateProfile(mediaDraft[kind]);
    if (providerDraft.video.useImageKey && providerDraft.image.provider === 'tencent') {
      const { region, subAppId } = providerDraft.image;
      Object.assign(providerDraft.video, { region, subAppId, secretId: '', secretKey: '' });
    }
    const changes = kinds.some((kind) => JSON.stringify(settings[kind]) !== JSON.stringify(media[kind]));
    if (changes && !mediaStore) throw new Error('浏览器存储不可用，无法保存本地配置。');
    if (active && kinds.some((kind) => active[kind] || providerDraft[kind].provider !== 'local')) {
      const response = await fetch('/api/drama/media', {
        method: 'PUT',
        credentials: 'same-origin',
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspace: shelf.workspace, settings: providerDraft }),
      });
      const updated = await response.json().catch(() => null);
      if (!response.ok || !updated) throw new Error(updated?.message || '媒体模型设置未保存。');
      shelf.background.providers = updated;
      for (const kind of kinds) providerDraft[kind] = providerDefaults(kind, updated[kind]?.provider || 'local');
    }
    if (changes) await mediaStore.save(settings);
    media = settings;
    if (book) {
      providerDraft = null;
      modal = '';
    }
    message = '已保存生图与视频配置，未调用生成接口。';
  }
  function mediaPage() {
    const video = profileKind === 'video';
    const p = mediaDraft[profileKind];
    const profile = providerDraft[profileKind];
    const picker = mk('input');
    picker.type = 'file';
    picker.accept = 'application/json,.json';
    picker.addEventListener('change', async () => {
      const file = picker.files[0];
      if (!file) return;
      if (file.size > 2000000) {
        message = '工作流不能超过 2 MB。';
        render();
        return;
      }
      try {
        slots = [];
        p.workflow = await file.text();
        message = '已读取工作流，请核对节点和占位符后保存。';
      } catch {
        message = '无法读取该文件。';
      }
      render();
    });
    return [
      pageTitle(
        '媒体模型',
        shelf.background?.providers
          ? '生图与视频可分别选择本机、腾讯云 VOD、火山方舟或兼容中转站。'
          : '本机 ComfyUI · 在 4187 本机账号工作台可配置第三方服务。',
        back('返回', 'close'),
      ),
      plate(
        tabs(['生成参考图', '生成视频'], 'profile', video ? 1 : 0),
        video && s.videoContinuation === 'h3'
          ? hint(
              '本项目已选海螺 H3 续拍。这里保存的是共用模型。如需在本项目使用它，请在「视频生成」将镜头衔接改为「跟随媒体模型」。',
            )
          : null,
        shelf.background?.providers
          ? select('服务商与接口协议', 'providerKind', Object.entries(providerNames), profile.provider)
          : null,
        profile.provider !== 'local'
          ? remoteFields(profile, video)
          : stack(
              bar(
                grow(input('本机服务地址', 'profile:address', p.address)),
                secondary('测试连接', 'ping', 'refresh-cw'),
              ),
              two(input('长边像素', 'profile:long', p.long), input('短边像素', 'profile:short', p.short)),
              video
                ? two(input('模型单段上限（秒）', 'profile:max', p.max), input('帧率', 'profile:fps', p.fps))
                : null,
              input('输出节点 ID（留空自动选择）', 'profile:outputNode', p.outputNode),
              node('label', 'field', span('从 ComfyUI 导入 API 格式工作流'), picker),
              bar(h('本机模型文件'), secondary('读取可选模型', 'listModels', 'refresh-cw')),
              ...slots.map((item, i) =>
                select(
                  item.label,
                  'localModel:' + i,
                  item.choices,
                  item.choices.indexOf(readWorkflow(p.workflow)[item.node].inputs[item.key]),
                ),
              ),
              input('工作流 JSON · 使用本机已安装的模型', 'profile:workflow', p.workflow, 9, 2000000),
              txt(
                '请只使用可信工作流。正向文本填 {{prompt}}，可选 {{negative}}、{{width}}、{{height}}、{{seed}}。数值占位符请写成带双引号的字符串。',
              ),
              video
                ? txt(
                    '可选 {{duration}} 秒、{{fps}}、{{frames}}。{{reference}}、{{reference_2}} 等按角色、场景顺序传图。{{first_frame}} 在连续段传上段尾帧，首段和独立段使用第一张参考图。',
                  )
                : null,
              hint(
                '浏览器直连本机，跨域访问请在 ComfyUI 启动参数中加入 --enable-cors-header ' +
                  location.origin +
                  ' 。仅测试连接不会运行工作流。',
              ),
            ),
      ),
      foot(back('取消', 'close'), primary('保存模型配置', 'saveMedia', 'check')),
    ];
  }
  const videoProfile = () => provider('video') || media.video;
  const referenceNote = (preview) =>
    preview?.textOnly.length
      ? '参考图 ' +
        preview.requested +
        ' → ' +
        preview.files.length +
        ' 张 · ' +
        preview.textOnly.map((v) => v.name || v.label).join('、') +
        '改用文字描述'
      : '';
  const videoStamp = (indices) =>
    JSON.stringify([
      s.ep,
      indices,
      projectFormat(s),
      provider('video')?.revision,
      s.videoContinuation,
      indices.map((i) => [mod(i).videoJoin, selectedFile(priorMod(i))?.filename]),
      indices.map((i) => voicePlan(s, mod(i), videoProfile()).refs),
    ]);
  function movieVideoIssue(profile) {
    if (s.videoContinuation === 'h3' && !usesVideo(profile)) return '请先重新选择视频续拍模型。';
    if (!profile.provider && !profile.workflow?.trim()) return '请在媒体模型中配置视频工作流。';
    if (!resolutions(profile).includes(projectFormat(s).resolution)) return '当前视频模型不支持全片分辨率，请调整设定。';
    if (store?.account && (profile.provider || profile.address === shelf.background?.mediaAddress)
      && !shelf.background?.movieClips) return '当前后台不支持全片视频任务，请先更新服务。';
    return '';
  }
  const movieStamp = (indices) => JSON.stringify([
    indices, projectFormat(s), provider('video')?.revision, s.videoContinuation, commandNumber,
  ]);
  function reviewMovieClips() {
    const profile = videoProfile();
    const format = projectFormat(s);
    const { pending, indices, blocked, seconds } = movieVideoBatch(s, profile);
    const issue = movieVideoIssue(profile);
    const background = store?.account && (profile.provider || profile.address === shelf.background?.mediaAddress);
    const sent = ['提示词'];
    if (profile.mode !== 'text') sent.push('可用参考图与衔接尾帧');
    if (pending.some((r) => r.input?.video)) sent.push('上段无声画面（最多 15 秒）');
    if (pending.some((r) => r.voice.refs.length)) sent.push('角色样音');
    const notice = profile.provider
      ? sent.join('、') + '会发送至 ' + new URL(profile.baseUrl).host + '，服务商可能逐段计费，实际以账单为准。'
      : background ? '工作流将交给本机后台，请检查其中不含密钥。' : '浏览器将直连 ComfyUI，生成时请保持本页打开。';
    const missing = pending.filter((r) => r.missing && !r.error).length;
    const ready = !pending.length && !blocked.length;
    const close = secondary('返回', '');
    const confirm = ready ? primary('整片导出', '', 'film')
      : blocked.length ? primary('去补齐', '', 'arrow-right')
        : issue ? primary('调整视频模型', '', 'settings-2')
          : primary('确认生成 ' + pending.length + ' 段', 'movieClips', 'clapperboard');
    const byEpisode = new Map();
    for (const row of pending) {
      if (!byEpisode.has(row.episode)) byEpisode.set(row.episode, []);
      byEpisode.get(row.episode).push(row);
    }
    const problems = new Map();
    for (const row of blocked) if (!problems.has(row.episode)) problems.set(row.episode, row);
    const dialog = openPanel(
      '全片生成视频',
      '按场次顺序提交，每段保存后继续。跳过已有视频，保留当前选用的版本。',
      div('catalogRows', ...s.ids.map((i) => {
        const rows = byEpisode.get(i) || [];
        const problem = problems.get(i);
        const seconds = rows.reduce((sum, r) => sum + r.seconds, 0);
        const join = rows.find((r) => !r.i && r.handoff === '承接同场上一单元');
        return div('videoRow',
          mono(en(i)),
          grow(sub(data(i).title), sm(problem ? (ep(i).plan.length ? clipName(problem.i) + ' · ' : '') + problem.error
            : !rows.length ? '保留当前视频' : [rows.length + ' 段 · ' + seconds + ' 秒', join?.handoff].filter(Boolean).join(' · '))),
          tag(problem ? '待补齐' : rows.length ? '待生成' : '已完成', problem ? 'gold' : rows.length ? 'violet' : 'green'),
        );
      })),
      div('referenceFooter',
        bar(inline(tag('单路顺序', 'pink'), tag(modelName(profile), 'violet')), sm(formatLabel(format))),
        ready ? hint('全部视频已备齐，可继续检查整片时间轴。', 'green')
          : blocked.length ? hint('有 ' + problems.size + ' 个制作单元需要补齐，当前不会提交生成。', 'gold')
          : issue ? hint(issue, 'gold')
          : missing ? hint('有 ' + missing + ' 段参考图不齐，确认后将使用已有图片。', 'gold') : null,
        blocked.length || ready || issue ? null : stack(
          sub('待生成 ' + indices.length + ' 个单元 · ' + pending.length + ' 段 · ' + seconds + ' 秒'),
          div('feeLine', feeText('video', seconds, profile, format, pending)),
          sm(notice),
        ),
        bar(close, confirm),
      ),
    );
    dialog.classList.add('videoDialog');
    dialog.dataset.movie = movieStamp(indices);
    close.onclick = () => dialog.close();
    if (ready || blocked.length || issue) confirm.onclick = () => {
      dialog.close();
      if (ready) return go('nav:movieExport');
      if (!blocked.length) return go('mediaVideo');
      const first = blocked[0];
      if (!ep(first.episode).plan.length || !currentPrompt(ep(first.episode).mod[first.i]) || ep(first.episode).mod[first.i].stale) {
        s.arm = [...problems.keys()];
        return go('batch');
      }
      go('open:' + first.episode + ':3');
    };
    return true;
  }
  function reviewClips() {
    const profile = videoProfile();
    if (s.videoContinuation === 'h3' && !usesVideo(profile)) return liveAction('mediaVideo');
    if (!profile.provider && !profile.workflow?.trim()) return liveAction('mediaVideo');
    const { rows, pending, blocked, indices, seconds } = videoBatch(s, profile);
    const format = projectFormat(s);
    const unsupported = !resolutions(profile).includes(format.resolution);
    const missing = pending.filter((row) => row.missing && !row.error);
    const cancel = secondary('取消', '');
    const submit = disable(
      primary('确认生成 ' + pending.length + ' 段', 'allClips', 'video'),
      !pending.length || blocked.length || unsupported,
    );
    const notice = profile.provider
      ? '按当前输入模式将提示词' +
        (profile.mode === 'text' ? '' : '和对应图片') +
        (pending.some((r) => r.input?.video) ? '、清单所列上段视频的无声副本（最长取末尾 15 秒）' : '') +
        (pending.some((r) => r.voice.refs.length) ? '及清单中的角色样音' : '') +
        '发送至 ' +
        new URL(profile.baseUrl).host +
        '，服务商可能逐段计费。'
      : store?.account && shelf.background.mediaAddress === profile.address
        ? '工作流将交给本机后台，请确认其中不含密钥。'
        : '浏览器将直连 ComfyUI，生成期间请保持页面打开。';
    const dialog = openPanel(
      en() + ' · 顺序生成视频',
      '共 ' + rows.length + ' 段，跳过已有的 ' + (rows.length - pending.length) + ' 段。每段保存后再开始下一段。',
      div(
        'catalogRows',
        ...rows.map(({ i, seconds, scene, handoff, existing, missing, error, input, voice }) => {
          const previous = existing?.format;
          const mismatch = previous && (previous.width !== format.width || previous.height !== format.height);
          return div(
            'videoRow',
            mono(clipName(i) + ' · ' + seconds + ' 秒'),
            grow(
              sub(scene || brief(i)),
              sm(existing ? (mismatch ? '保留旧规格 ' + formatLabel(previous) : '保留当前版本') : handoff),
              existing ? null : sm(voiceNote(voice)),
              !existing
                ? sm(
                    [
                      input?.textOnly.length
                        ? referenceNote(input)
                        : input?.files?.length
                          ? '参考图 ' +
                            input.files.length +
                            (Number.isFinite(input.limit) ? ' / ' + input.limit : '') +
                            ' 张'
                          : '',
                      usesVideo(profile)
                        ? continuationFee(format.resolution, [
                            { seconds, input, previousSeconds: previousShot(s, i)?.seconds },
                          ])?.amount
                        : pricing('video', seconds)?.amount,
                    ]
                      .filter(Boolean)
                      .join(' · '),
                  )
                : null,
            ),
            error
              ? tag(error, 'gold')
              : existing
                ? tag('已生成 · 跳过', mismatch ? 'gold' : 'green')
                : missing
                  ? tag('缺 ' + missing + ' 张参考图', 'gold')
                  : tag('待生成', 'violet'),
          );
        }),
      ),
      div(
        'referenceFooter',
        bar(inline(tag('单路顺序', 'pink'), tag(modelName(profile), 'violet')), sm(formatLabel(format))),
        unsupported
          ? hint(unitLabel('请先调整全剧分辨率。'), 'gold')
          : blocked.length
            ? hint('有 ' + blocked.length + ' 段缺少必要输入或超出模型限制，修正后再提交。', 'gold')
            : missing.length
              ? hint('有 ' + missing.length + ' 段参考图不齐，继续将只使用已有图片。可先返回补图。', 'gold')
              : null,
        bar(sub('待生成 ' + pending.length + ' 段 · ' + seconds + ' 秒'), estimates('allClips')),
        div('feeLine', feeText('video', seconds, profile, format, pending)),
        sm(notice + (profile.provider === 'tencent' ? ' 按公开价估算，实际以账单为准。' : '')),
        bar(cancel, submit),
      ),
    );
    dialog.classList.add('videoDialog');
    dialog.dataset.video = videoStamp(indices);
    cancel.onclick = () => dialog.close();
    return true;
  }
  function shotVoices(q) {
    const v = voicePlan(s, q, videoProfile());
    const recorded = selectedFile(q)?.voiceRefs;
    const links = v.speakers.map((name) => {
      const target = s.bible.characters.findIndex((c) => c.name === name);
      const look = speakerLook(s, q, name);
      const i = look?.id ?? project.actors.findIndex((a) => a.person === target);
      const b = link(name, '', 'audio-lines');
      b.title = look?.period ? '查看音色 · ' + look.period : '查看角色默认音色';
      b.onclick = () => {
        halt();
        s.catalogScope = 'global';
        catalogQuery = '';
        s.asset = i;
        s.page = 'assets';
        render();
        const card = $('page').querySelector('.roleVoice');
        card?.scrollIntoView({ block: 'start' });
        card?.querySelector(look?.period ? '.voiceChoices .field:last-child select' : '.voiceChoices select')
          ?.focus({ preventScroll: true });
        save();
      };
      return i < 0 ? null : b;
    });
    return div(
      'roleVoice',
      bar(h('生成时引用的音色'), tag(v.refs.length + ' / 3', v.error ? 'gold' : 'violet')),
      sub(voiceNote(v)),
      inline(...links, link('管理角色音色', 'nav:assets', 'sliders-horizontal')),
      recorded?.length ? sm('当前视频生成时使用了 ' + recorded.map((x) => x.name + ' V' + x.version).join('、')) : null,
      sm('按分镜造型匹配音色，未指定造型时沿用角色默认。无样音时由模型决定声音。修改只影响后续生成。'),
    );
  }
  function continuationPreview(preview) {
    if (!preview?.video || preview.video === true || preview.error) return null;
    const prev = previousShot(s, s.index);
    const label = (prev.episode !== s.ep ? en(prev.episode) + ' · ' : '') +
      clipName(prev.index) + ' · V' + (prev.shot.take + 1);
    const toggle = secondary('预览上段', '');
    const box = div(
      'inset stack',
      bar(grow(sub('参考视频 1 · ' + label), sm('仅传画面 · 最长取末尾 15 秒 · 接着拍 ' + dur() + ' 秒')), toggle),
    );
    let player;
    toggle.onclick = () => {
      if (player) {
        player.pause();
        player.remove();
        player = null;
        toggle.textContent = '预览上段';
      } else {
        player = mediaPlayer(preview.video);
        player.muted = true;
        player.addEventListener(
          'loadedmetadata',
          () => {
            if (player) player.currentTime = Math.max(0, player.duration - 3);
          },
          { once: true },
        );
        box.append(player);
        toggle.textContent = '收起预览';
      }
    };
    return box;
  }
  function liveVideo() {
    const q = mod(),
      e = ep(),
      file = selectedFile(q);
    const pendingSeconds = pendingVideoSeconds(e);
    const profile = provider('video'),
      preview = previewVodShot(s, s.index, profile);
    const recorded = file?.continuation;
    const issue = clipIssue();
    const view = file
      ? mediaPlayer(file)
      : hint('当前段暂无视频。确认输入后将调用 ' + (provider('video')?.model || '本机 ComfyUI') + '。');
    return [
      topStage('视频生成', link('切换视频模型', 'mediaVideo', 'settings-2')),
      formatSettings(),
      div(
        'plate stack episodeVideo' + (unmade() === -1 ? ' isReady' : ''),
        bar(
          grow(
            inline(h2(en() + unitLabel(' · 整集视频')), tag('单路顺序', 'violet')),
            sm('已生成 ' + progress() + ' / ' + plan().length + ' 段 · 已有视频自动跳过'),
          ),
          unmade() === -1
            ? tag(unitLabel('本集视频已齐'), 'green', 'circle-check')
            : primary(unitLabel('生成本集视频 · ') + (plan().length - progress()) + ' 段', 'reviewClips', 'video'),
        ),
        meter(progress() / Math.max(1, plan().length)),
        bar(
          pendingSeconds
            ? div(
                'feeLine',
                feeText(
                  'video',
                  pendingSeconds,
                  profile,
                  projectFormat(s),
                  usesVideo(profile) ? videoBatch(s, profile).pending : undefined,
                ),
              )
            : sm('全部已生成'),
          estimates('allClips'),
        ),
        sm('按分镜顺序逐段保存。预计费用只包含待生成段，实际以服务商账单为准。'),
      ),
      div(
        'shotRefs bar',
        grow(h(en() + ' · 分镜参考图'), sm(unitLabel('按本集分镜去重，可勾选已有图片生成新版。'))),
        referenceButton(),
      ),
      segmentBar(true),
      div(
        'takeBoard',
        div(
          'plate stack takeMovie',
          bar(h2(clipName() + ' · ' + dur() + ' 秒'), file ? fileLink(file) : tag(handoff(), 'violet')),
          view,
          q.files?.length > 1
            ? select(
                '使用版本',
                'take',
                q.files.map((_, i) => 'V' + (i + 1)),
                q.take,
              )
            : null,
          recorded
            ? sm(
                '此版本续接' + (recorded.episode != null ? en(recorded.episode) + ' · ' : '') + '第 ' +
                  recorded.segment +
                  ' 段 V' +
                  recorded.version +
                  ' · ' +
                  recorded.model +
                  (selectedFile(priorMod(s.index))?.filename !== recorded.filename ? ' · 上段已换版，请检查衔接' : ''),
              )
            : null,
        ),
        div(
          'plate stack takeSettings',
          bar(h2(file ? '下次生成输入' : '模型输入'), link('查看提示词', 'showInput', 'scan-eye')),
          usesVideo(profile) && (s.index > 0 || priorMod())
            ? select(
                '本段衔接',
                'videoJoin',
                [
                  ['auto', '按分镜 · ' + (continuousShot(e, s.index, s) ? '上段视频续拍' : '独立起镜')],
                  ['on', !s.index ? '接续同场上一单元末段' : '指定接续第 ' + pad(s.index) + ' 段视频'],
                  ['off', '独立起镜 · 不传上段'],
                ],
                q.videoJoin || 'auto',
              )
            : null,
          continuationPreview(preview),
          refList(s.index, preview),
          shotVoices(q),
          hint(mediaSummary()),
          issue ? hint(issue, 'gold') : null,
          bar(
            div('feeLine', (file ? '重生成 · ' : '') + feeText('video', dur())),
            inline(disable(primary(file ? '重生成本段' : '生成本段', 'clip', 'video'), !!issue)),
          ),
        ),
      ),
      foot(back('视频提示词', 'nav:prompt'), disable(primary('确认视频，进入配音', 'confirmClips'), unmade() !== -1)),
    ];
  }
  function mediaPlayer(file) {
    const v = mk('video', 'localPlayer');
    v.controls = true;
    v.playsInline = true;
    v.preload = 'metadata';
    v.crossOrigin = 'anonymous';
    v.src = mediaUrl(file);
    v.addEventListener('error', () =>
      v.replaceWith(hint('素材未能播放，请检查登录状态、输出文件及视频编码。', 'gold')),
    );
    return v;
  }
  function clipIssue() {
    const p = provider('video');
    if (s.videoContinuation === 'h3' && !usesVideo(p)) return '请配置腾讯云视频服务，或切回跟随媒体模型。';
    const voiceIssue = voicePlan(s, mod(), p).error;
    if (voiceIssue) return voiceIssue;
    if (!vodRule(p)) return '';
    const reason = videoError(p, dur(), projectFormat(s).resolution);
    if (reason) return reason + '。请调整分段或切换模型。';
    if (p.mode === 'first' && continuous(s.index) && !selectedFile(priorMod(s.index))) return '请先生成上一段获取尾帧。';
    const preview = previewVodShot(s, s.index, p);
    if (preview?.error) return preview.error;
    if (p.mode !== 'text' && !preview?.files.length && !preview?.video) return '请先为本段上传或生成参考图。';
    return '';
  }
  function mediaSummary() {
    const cloud = provider('video');
    const preview = previewVodShot(s, s.index, cloud);
    if (usesVideo(cloud))
      return [
        '腾讯云海螺 H3',
        handoff(),
        referenceNote(preview) || '参考图 ' + preview.files.length + ' 张',
        preview.video
          ? '传入无声上段视频，要求接续动作、不回放'
          : !continuous(s.index)
            ? '本段不传上段视频'
            : '等待上一段视频',
      ].join(' · ');
    if (preview?.textOnly.length)
      return (
        modelName(cloud) + ' · ' + referenceNote(preview) + '。上限含尾帧，优先保留尾帧、场景、主要角色和有台词的角色。'
      );
    if (cloud)
      return (
        modelName(cloud) +
        (preview?.files?.length ? ' · 实传 ' + preview.files.length + ' 张' : '') +
        ' · ' +
        (cloud.mode === 'text'
          ? '本段仅发送视频提示词。'
          : cloud.mode === 'first'
            ? continuous(s.index)
              ? '首帧使用上一段尾帧。'
              : '使用本段首张可用参考图。'
            : '使用本段已有参考图，连续段有上段视频时一并带入尾帧。')
      );
    const wf = media.video.workflow;
    if (!wf.trim()) return '尚未绑定视频工作流，请先配置媒体模型。';
    return (
      (wf.includes('{{reference') ? '按上方顺序传递已绑定槽位的参考图。' : '未绑定参考图节点，使用文字描述。') +
      (wf.includes('{{first_frame}}')
        ? continuous(s.index)
          ? '首帧使用上一段尾帧。'
          : '首帧使用第一张参考图。'
        : '未绑定首帧节点，按提示词衔接。')
    );
  }
  function historyKey(action) {
    if (action === 'voice') return '音色 · MPS · MiniMax';
    const kind = mediaKind(action);
    if (!kind) return '文字 · ' + modelLabel;
    return (kind === 'image' ? '生图' : '视频') + ' · ' + (provider(kind)?.model || media[kind].address);
  }
  function timerFor(action, batch) {
    const steps = taskPlan(
      action,
      s,
      project,
      maxFor,
      batch?.concurrency ?? concurrencyFor(action),
      batch?.imageIndices?.length,
    );
    if (action === 'allClips') steps.counts.video = plan().length - progress();
    if (action === 'movieClips')
      steps.counts.video = batch?.movieIndices?.reduce((n, row) => n + row.indices.length, 0) ?? 0;
    return tracker(steps, s.durations?.[historyKey(action)] || {});
  }
  function estimates(action) {
    const v = timerFor(action).view();
    if (!v.remaining) return null;
    const p = action === 'extract' ? analysisProgress(s, project) : null;
    return sm(
      (p ? '原文 ' + p.groups + ' 批 · 汇总 ' + p.merges + ' 次　' : '') +
        '预计还需约 ' +
        duration(v.eta) +
        (v.measured ? ' · 按近期耗时估算' : ' · 初始估算，生成中会更新'),
    );
  }
  function analysisBadge() {
    if (!s.pending) return null;
    const p = analysisProgress(s, project);
    if (s.pending.signature !== signatureFor(s, project))
      return hint(
        '当前改编要求与上次不同。继续原任务可恢复当时的要求。',
        'gold',
        'info',
        link('恢复上次要求', 'priorRules'),
      );
    return div(
      'saveBanner',
      bar(h('已保存的全文分析'), tag(store?.account ? '账号数据库' : '本机浏览器', 'green', 'check')),
      meter((p.reads + p.unified) / (p.groups + p.merges)),
      bar(
        sm('原文 ' + p.reads + ' / ' + p.groups + ' 批 · 汇总 ' + p.unified + ' / ' + p.merges + ' 次'),
        p.reads ? link('导出分析进度', 'downloadAnalysis', 'download') : null,
      ),
    );
  }
  function showTime() {
    if (!busy || !$('runBar')) return;
    const v = busy.timer.view();
    const set = (key, text) => {
      const el = $(key);
      if (el && el.textContent !== text) el.textContent = text;
    };
    const percent = v.total ? Math.min(100, Math.floor((busy.confirmed / v.total) * 100)) : 0;
    $('runBar').firstChild.style.width = percent + '%';
    $('runBar').setAttribute('aria-valuenow', String(percent));
    set('runPercent', percent + '%');
    set('runCount', busy.confirmed + ' / ' + v.total + ' 步已保存');
    set('runElapsed', duration(v.elapsed));
    set('runLeft', v.remaining ? '约 ' + duration(v.eta) : '正在保存');
    const d = new Date(v.until);
    set(
      'runUntil',
      v.remaining
        ? (d.getDate() !== new Date().getDate() ? d.getMonth() + 1 + ' 月 ' + d.getDate() + ' 日 ' : '') +
            pad(d.getHours()) +
            ':' +
            pad(d.getMinutes())
        : '即将完成',
    );
    set(
      'runNote',
      busy.pause
        ? '本次请求完成并保存后将暂停。'
        : v.overdue
          ? '本次耗时超过预估，正在重新估算。'
          : v.measured
            ? '按近期实际耗时动态估算。'
            : '预计时间包含后续步骤，首轮参考值会随实际耗时更新。',
    );
    const current = busy.titlePrefix + busy.progress;
    set('progressLabel', current);
    set(
      'runUnit',
      v.active
        ? '当前请求已用 ' + duration(v.running) + (v.overdue ? ' · 仍在生成' : ' · 预计还需 ' + duration(v.currentLeft))
        : '',
    );
    set(
      'checkpointLabel',
      busy.saving
        ? '保存中…'
        : busy.confirmed
          ? store?.account
            ? '已同步至账号数据库'
            : '已保存至本机浏览器'
          : '等待本次结果',
    );
  }
  function busyPage() {
    if (!busy.timer.view().total)
      return [
        pageTitle(busy.title),
        plate(
          id(txt(busy.progress), 'progressLabel'),
          div('busyLine'),
          foot(secondary('停止等待', 'cancelJob', 'circle-pause')),
        ),
      ];
    const progress = id(meter(0), 'runBar');
    progress.setAttribute('role', 'progressbar');
    progress.setAttribute('aria-label', '已保存进度');
    const metric = (label, key) => div('runMetric', sm(label), id(mk('strong'), key));
    return [
      pageTitle(busy.title, '生成进度', modelTag()),
      div(
        'plate stack runPanel',
        bar(tag('进行中', 'pink', 'sparkles'), id(mono(''), 'runCount')),
        bar(id(h2(busy.progress), 'progressLabel'), id(h2(''), 'runPercent')),
        progress,
        id(sm(''), 'runUnit'),
        div(
          'runMetrics',
          metric('已用时间', 'runElapsed'),
          metric('预计剩余', 'runLeft'),
          metric('预计完成', 'runUntil'),
        ),
        id(sm(''), 'runNote'),
        div(
          'runSave',
          icon('shield-check'),
          grow(id(sub(''), 'checkpointLabel'), sm('关闭页面会停止后续步骤。请先暂停并等到保存完成，再退出。')),
        ),
        foot(
          secondary('停止等待', 'cancelJob', 'circle-pause'),
          busy.timer.view().remaining > 1
            ? primary(busy.pause ? '取消暂停' : '本批完成后暂停', 'pauseJob', 'circle-pause')
            : null,
        ),
      ),
    ];
  }
  function projectCard(p) {
    const item = shelf.books.find((b) => b.id === p.id);
    const task = shelf.background?.jobs.find((j) => j.book === p.id && activeJob(j));
    const status = task ? statusLabels[task.status] : p.pending ? '分析未完成' : p.analyzed ? '已分析' : '已导入';
    const detail = task
      ? task.title + ' · ' + taskSummary(task)
      : p.organized
        ? '已整理角色与场景'
        : p.analyzed
          ? '可查看角色与场景'
          : '继续制作';
    const card = node(
      'a',
      'projectCard',
      div('projectGlyph', icon('clapperboard')),
      grow(
        inline(h(item.title || '未命名小说'), tag(status, p.analyzed ? 'violet' : 'gold')),
        sm(item.movieBookId ? '电影 · ' + p.episodes + ' 个制作单元 · ' + detail
          : p.episodes + ' 集 · ' + detail + (item.frozen ? ' · 原文快照' : '')),
      ),
      inline(span('打开项目'), icon('arrow-right')),
    );
    card.href = jobUrl(p.id);
    return card;
  }
  function bookOptions() {
    return shelf.books.map((item, i) => [
      i,
      (item.title || '未命名小说') +
        (shelf.projects?.some((p) => p.id === item.id && p.analyzed) ? ' · 已分析' : item.frozen ? ' · 短剧快照' : ''),
    ]);
  }
  function otherJobs() {
    const list = shelf.background?.jobs.filter((j) => j.book !== book.id && activeJob(j)) || [];
    if (!list.length) return null;
    return plate(
      h('其他项目 · ' + list.length),
      ...list.map((j) => {
        const i = shelf.books.findIndex((b) => b.id === j.book);
        return bar(
          grow(
            sub(shelf.books[i]?.title || '短剧项目'),
            sm(j.title + ' · ' + statusLabels[j.status] + ' · ' + taskSummary(j)),
          ),
          i >= 0 ? secondary('查看任务', 'jobBook:' + i, 'arrow-right') : null,
        );
      }),
    );
  }
  let retryWidth;
  function reconnectPanel() {
    const panel = hint(
      serverError + (remote ? ' 下方显示上次确认的进度。' : ''),
      'gold',
      'circle-alert',
      inline(
        connection === 'login' ? secondary('重新登录', 'jobLogin') : null,
        secondary('刷新进度', 'jobRefresh', 'refresh-cw'),
      ),
    );
    panel.setAttribute('role', 'alert');
    panel.classList.add('jobConnection');
    return panel;
  }
  function retryCost(job) {
    const profile = job.pricing;
    if (job.action === 'voice')
      return div(
        'feeLine',
        job.progress.mediaId
          ? '已收到腾讯云回执，继续查询，不重复提交。'
          : profile?.estimate || '请核对腾讯云 MPS 试听费用。',
      );
    const kind = mediaKind(job.action);
    if (!kind) return null;
    if (!profile?.format) return sm('此任务缺少报价信息，请先核对服务商费用。');
    const progress = job.progress;
    let units, rows, portraits = 0;
    if (kind === 'image') {
      const submitted = new Set(Object.keys(progress.mediaIds || {}));
      if (progress.mediaId) submitted.add(String(progress.mediaIndex));
      units = Math.max(0, progress.total - progress.completed - submitted.size);
      portraits = units ? Object.keys(profile.portraitLinks || {}).filter((id) =>
        !submitted.has(id) && (job.action === 'image' || s.images[id]?.length === profile.imageVersions?.[id]),
      ).length : 0;
    } else if (job.action === 'movieClips' && profile.movieIndices) {
      const remaining = profile.movieIndices.flatMap(({ episode, indices }) => indices.map((i) => ({ episode, i })))
        .slice(progress.completed + (progress.mediaId ? 1 : 0));
      const lists = new Map();
      units = remaining.reduce((sum, { episode, i }) => sum + s.episodes[episode].plan[i][1], 0);
      if (usesVideo(profile)) rows = remaining.map(({ episode, i }) => {
        const view = { ...s, ep: episode };
        if (!lists.has(episode)) lists.set(episode, assetsInUse(view, episode + 1));
        return {
          seconds: s.episodes[episode].plan[i][1], previousSeconds: previousShot(view, i)?.seconds,
          input: previewVodShot(view, i, profile, lists.get(episode), true),
        };
      });
    } else {
      const episode = s.episodes[profile.episode ?? s.ep];
      const indices = profile.indices || (job.action === 'clip' ? [progress.mediaIndex ?? s.index] : []);
      if (!indices.length) return sm('无法确定剩余分段，请先核对服务商费用。');
      const remaining = indices
        .slice(progress.completed)
        .filter((i) => !(progress.mediaId && progress.mediaIndex === i));
      units = remaining.reduce((sum, i) => sum + episode?.plan[i]?.[1], 0);
      if (usesVideo(profile)) rows = shotFeeRows(profile, remaining);
    }
    return stack(
      div(
        'feeLine',
        units === 0 ? '仅查询已提交的任务，不重复提交。' : feeText(kind, units, profile, profile.format, rows, portraits),
      ),
      rows?.some((r) => r.input?.video) ? sm('续拍会传入上一段视频的无声画面，参考视频按时长另计费。') : null,
      sm(modelName(profile) + ' · 仅估算尚需提交的内容，不含已保存和已有回执的请求。实际以腾讯云账单为准。'),
    );
  }
  function serverPage() {
    const job = remote,
      p = job?.progress;
    if (!job && connection) return [pageTitle('核对任务状态'), reconnectPanel()];
    if (!job) return [pageTitle('正在提交到后台'), plate(txt('请等到后台确认接收后再关闭页面。'), div('busyLine'))];
    const status = job.status,
      halted = ['failed', 'paused'].includes(status),
      queued = status === 'queued';
    const percent = p.total ? Math.min(100, Math.floor((p.completed / p.total) * 100)) : 0;
    const multi = p.concurrency > 1;
    const imageBatch = job.action === 'episodeImages';
    const videoBatchJob = ['allClips', 'movieClips'].includes(job.action);
    const watching = !halted && !queued;
    const liveTitle = id(sub(''), 'signalTitle');
    liveTitle.setAttribute('role', 'status');
    const failedClip =
      status === 'failed' && ['allClips', 'clip'].includes(job.action) && Number.isInteger(p.mediaIndex);
    const retryPreview =
      failedClip && !p.mediaId && job.pricing
        ? previewVodShot(s, p.mediaIndex, job.pricing, undefined, videoBatchJob)
        : null;
    const running = multi && !halted && !queued ? p.runningLabels || [] : [];
    const progress = id(meter(percent / 100), 'runBar');
    progress.setAttribute('role', 'progressbar');
    progress.setAttribute('aria-label', '已保存进度');
    progress.setAttribute('aria-valuenow', String(percent));
    const metric = (text, key) => div('runMetric', sm(text), id(mk('strong'), key));
    const stateText = halted
      ? '已保存到账号数据库，继续时会跳过已完成的步骤。'
      : status === 'pausing'
        ? multi
          ? '正在等待已发出的各批结果保存，暂停前不会再提交下一批。'
          : '等本次请求完成并保存后暂停。如果是最后一步，任务将直接完成。'
        : '可以关闭浏览器。请保持后台服务运行，重新打开本书即可查看最新进度。';
    const switcher = select('切换短剧项目', 'switchJob', bookOptions(), shelf.books.indexOf(book), true);
    switcher.classList.add('bookPicker');
    switcher.disabled = sending || !!connection;
    switcher.onchange = () => go('jobBook:' + switcher.value);
    let retrySetting = null;
    const maxWidth = imageBatch
      ? Math.min(maxImageConcurrency, shelf.background.maxImageConcurrency || 1)
      : textLimit();
    if (halted && maxWidth > 1 && (imageBatch || ['extract', 'organize', 'batchRun', 'prompts'].includes(job.action))) {
      const width = select(
        '继续时的并发数',
        'retryWidth',
        Array.from({ length: maxWidth }, (_, i) => [i + 1, i + 1 + ' 路']),
        retryWidth ?? p.concurrency ?? 1,
        true,
      );
      width.disabled = sending;
      width.onchange = () => {
        retryWidth = Number(width.value);
      };
      retrySetting = bar(
        grow(
          sub('继续时的并发数'),
          sm(
            imageBatch
              ? '只处理原清单中尚未完成的图片，已保存的自动跳过。'
              : '调整后只处理剩余步骤，提交后重新估算用时。',
          ),
        ),
        width,
      );
    }
    const buttons = halted
      ? [
          secondary('结束任务并返回编辑', 'jobRelease'),
          primary(
            status === 'paused' ? '继续生成' : '重试失败步骤',
            status === 'paused' ? 'jobResume' : 'jobRetry',
            status === 'paused' ? 'play' : 'refresh-cw',
          ),
        ]
      : status === 'pausing'
        ? [sm('正在等待本批保存…')]
        : [
            secondary(
              queued ? '暂停排队' : multi ? '当前批次保存后暂停' : '本批完成后暂停',
              'jobPause',
              'circle-pause',
            ),
          ];
    buttons.forEach((b) => {
      if (b.tagName === 'BUTTON') b.disabled = sending || !!connection;
    });
    return [
      pageTitle(job.title, project.title, tag(job.model, 'violet', 'sparkles')),
      connection ? reconnectPanel() : null,
      div(
        'plate stack runPanel',
        bar(
          inline(
            tag((connection ? '上次状态 · ' : '') + statusLabels[status], halted ? 'gold' : 'pink', 'sparkles'),
            videoBatchJob ? tag('单路顺序', 'violet') : null,
            multi
              ? tag(
                  halted || queued
                    ? '并发上限 ' + p.concurrency + ' 路'
                    : '并发 ' + p.inFlight + ' / ' + p.concurrency + ' 路',
                  'violet',
                )
              : null,
          ),
          watching && p.total === 1 && !p.completed
            ? id(sm(''), 'signalWorker')
            : mono(p.completed + ' / ' + p.total + (imageBatch ? ' 张已保存' : videoBatchJob ? ' 段已保存' : ' 步已保存')),
        ),
        bar(
          h2(
            queued
              ? '等待后台开始'
              : running.length > 1
                ? running.length + (imageBatch ? ' 张参考图同时生成中' : ' 批并行处理中')
                : p.label,
          ),
          id(h2((queued || connection) && !percent ? '—' : percent + '%'), 'runPercent'),
        ),
        progress,
        watching ? id(div('runSignal',
          bar(inline(span(''), liveTitle), id(sm(''), 'signalTime')),
          id(span(''), 'signalDetail'),
          id(sm(''), 'signalNote'),
          p.total !== 1 || p.completed ? id(sm(''), 'signalWorker') : null,
        ), 'signalPanel') : null,
        running.length > 1 ? div('parallelList', ...running.map((text) => row(icon('sparkles'), sm(text)))) : null,
        p.reads != null
          ? sm('原文 ' + p.reads + ' / ' + p.groups + ' 批　·　汇总 ' + p.unified + ' / ' + p.merges + ' 次')
          : null,
        div(
          'runMetrics',
          metric('已用时间', 'serverElapsed'),
          metric('预计剩余', 'serverLeft'),
          metric('预计完成', 'serverUntil'),
        ),
        id(sm(''), 'serverNote'),
        job.error
          ? hint(
              (failedClip ? clipName(p.mediaIndex) + ' · ' : '') +
                job.error +
                (imageBatch ? ' 已保存的图片会保留。' : multi ? ' 本组其他已成功的批次已保留。' : ''),
              'gold',
              'circle-alert',
            )
          : null,
        retryPreview?.textOnly.length
          ? hint(
              '本段最多使用 ' +
                retryPreview.limit +
                (usesVideo(job.pricing) ? ' 张图。重试时' : ' 张图，尾帧也占一张。重试时') +
                referenceNote(retryPreview) +
                '。已完成的视频不会重跑，重新提交可能计费。',
              'violet',
            )
          : null,
        p.failedMediaId && status === 'failed' ? sm('腾讯云任务 ID · ' + p.failedMediaId) : null,
        div(
          'runSave',
          icon('shield-check'),
          grow(sub(halted ? '断点已保留' : '由服务端执行 · 每步自动保存'), sm(stateText)),
        ),
        halted ? retryCost(job) : null,
        retrySetting,
        id(sm(sending ? '正在提交，请等待后台确认…' : connection ? '' : serverError), 'serverError'),
        foot(shelf.books.length > 1 ? inline(sm('切换项目'), switcher) : null, ...buttons),
      ),
      otherJobs(),
    ];
  }
  function showActivity(job, elapsedSincePoll) {
    const panel = $('signalPanel');
    if (!panel) return;
    const p = job.progress;
    const live = jobActivity(job, elapsedSincePoll);
    const update = (key, text) => {
      const item = $(key);
      if (item.textContent !== text) item.textContent = text;
      item.hidden = !text;
    };
    update('signalTitle', live.title);
    update('signalWorker', live.health);
    update('signalTime', live.signal);
    update('signalDetail', live.detail);
    update('signalNote', live.note);
    panel.classList.toggle('quiet', live.lag || live.quiet);
    $('signalWorker').classList.toggle('delayed', live.lag);
    const progress = $('runBar');
    const single = p.total === 1 && !p.completed;
    const fraction = p.completed ? p.completed / p.total : single ? live.fraction : null;
    const marker = single && live.marker ? live.marker : p.completed ? Math.floor(100 * fraction) + '%' :
      live.lag ? '待核对' : live.quiet ? '等待中' : p.remaining ? '处理中' : '保存中';
    update('runPercent', marker);
    progress.classList.toggle('waitingOutput', fraction == null && !live.lag && !live.quiet);
    progress.setAttribute('aria-label', p.completed ? '已保存进度' : live.title);
    progress.setAttribute('aria-valuetext', marker);
    progress.firstChild.style.width = (fraction == null ? 0 : Math.min(100, 100 * fraction)) + '%';
    if (fraction == null) progress.removeAttribute('aria-valuenow');
    else progress.setAttribute('aria-valuenow', String(Math.min(100, Math.floor(fraction * 100))));
    return live;
  }
  function showServerTime() {
    if (!remote || !$('serverElapsed')) return;
    if (connection) {
      // Keep the draft position from the last confirmed poll. Do not let
      // the local clock imply live model activity while disconnected.
      showActivity(remote, 0);
      if ($('signalPanel')) {
        $('signalPanel').classList.add('quiet');
        $('signalWorker').hidden = true;
        $('signalTitle').textContent = '上次收到的进度';
        $('signalTime').hidden = true;
        $('signalNote').hidden = true;
        $('runBar').classList.remove('waitingOutput');
        $('runBar').setAttribute('aria-label', '上次收到的进度');
        if (!$('runBar').hasAttribute('aria-valuenow')) {
          $('runPercent').textContent = '待更新';
          $('runBar').setAttribute('aria-valuetext', '待更新');
        }
      }
      $('serverElapsed').textContent = duration(jobClock(remote).elapsed);
      $('serverLeft').textContent = $('serverUntil').textContent = '—';
      $('serverNote').textContent = '恢复连接后将更新进度和预计用时。';
      return;
    }
    const sincePoll = Math.max(0, (Date.now() - receivedAt) / 1000);
    const { eta, elapsed, over, live } = jobClock(remote, sincePoll);
    const activity = showActivity(remote, sincePoll);
    const p = remote.progress;
    $('serverElapsed').textContent = duration(elapsed);
    if (activity?.lag || (live && over && p.remaining === 1)) {
      $('serverLeft').textContent = activity?.lag ? '—' : '已超预计';
      $('serverUntil').textContent = '—';
      $('serverNote').textContent = activity?.lag ? '恢复后台状态后再估算完成时间。' : '本步已超出历史预计用时，完成时间待定。';
      return;
    }
    $('serverLeft').textContent = eta ? '约 ' + duration(eta) : '—';
    const end = new Date(Date.now() + eta * 1000);
    const nextDay = end.toDateString() !== new Date().toDateString();
    $('serverUntil').textContent =
      live && eta
        ? (nextDay ? end.getMonth() + 1 + ' 月 ' + end.getDate() + ' 日 ' : '') +
          end.toLocaleTimeString('zh-CN', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          })
        : '—';
    $('serverNote').textContent = !live
      ? '预计用时不含排队和暂停时间。'
      : over
        ? '本步用时已超出预计，后台仍在等待模型返回。'
        : p.measured
          ? '按本项目近期生成耗时估算，每批完成后更新。'
          : '初始估算，随实际耗时调整。';
  }
  const jobUrl = (key) => '?book=' + encodeURIComponent(key);
  function acceptJob(job) {
    if (!activeJob(job)) {
      location.replace(
        jobUrl(book.id) + (job?.status === 'completed' ? '&finished=' + encodeURIComponent(job.id) : ''),
      );
      return;
    }
    const changed =
      !remote || remote.status !== job.status || remote.updatedAt !== job.updatedAt || remote.id !== job.id;
    const redraw = changed || !!connection;
    if (job.id !== remote?.id || job.status !== remote?.status) retryWidth = undefined;
    remote = job;
    receivedAt = Date.now();
    if (redraw) serverError = connection && !changed ? '连接已恢复，任务状态未变。' : '';
    connection = '';
    if (redraw) render();
    showServerTime();
  }
  let reading = false;
  async function refreshJobs() {
    if (!store?.account || reading || sending || busy) return;
    reading = true;
    const epoch = commandNumber;
    try {
      const data = await serverJobs(shelf.workspace);
      if (epoch !== commandNumber || busy) return;
      const before = shelf.background.jobs.filter(activeJob);
      shelf.background = data;
      const job = data.jobs.find((j) => j.book === book.id);
      const others = (jobs) =>
        jobs.filter((j) => j.book !== book.id && activeJob(j)).map((j) => [j.id, j.status, j.updatedAt]);
      const changed = JSON.stringify(others(before)) !== JSON.stringify(others(data.jobs));
      if (remote || activeJob(job)) acceptJob(job);
      else if (connection) {
        connection = serverError = '';
        if (job?.status === 'completed' && job.progress.revision > store.revision) return location.reload();
        message = '已连接后台，当前没有进行中的任务。';
        render();
      }
      if (changed && (remote || s.page === 'queue')) render();
      $('counter').textContent = data.jobs.filter(activeJob).length + (films?.count() || 0) || '';
    } catch (error) {
      if ((remote || connection) && epoch === commandNumber && error.connection && serverError !== error.message) {
        connection = error.connection;
        serverError = error.message;
        render();
      }
    } finally {
      reading = false;
    }
  }
  // A poll can update the running task while a decision is on screen.
  async function reviewAction(options) {
    const scope = () => JSON.stringify([commandNumber, remote?.id, remote?.status, s.page, s.ep, s.index, s.asset]);
    const before = scope();
    if (!(await askAction(options))) return false;
    if (before !== scope() || busy || sending || connection) {
      message = '任务或当前内容已变化，请重新核对。';
      render();
      return false;
    }
    return true;
  }
  async function commandJob(command, action, profile, batch) {
    if (sending || connection) return;
    if (command === 'release') {
      if (!remote || !['failed', 'paused'].includes(remote.status)) return;
      const { title, progress } = remote;
      if (!(await reviewAction({
        title: '结束任务并返回编辑',
        subject: title + ' · ' + project.title,
        symbol: 'unlock',
        facts: [['已保存进度', progress.completed + ' / ' + progress.total + ' 步']],
        change: '结束后将解锁编辑，剩余步骤不会继续执行。',
        keep: '已保存的结果会保留。',
        accept: '结束任务',
        destructive: true,
      }))) return;
    }
    commandNumber++;
    sending = true;
    serverError = '';
    message = '';
    modal = '';
    halt();
    render();
    try {
      let payload = { command, jobId: remote?.id };
      if (command === 'resume' || command === 'retry') payload.concurrency = retryWidth;
      if (command === 'start') {
        await save();
        if (!writable) throw new Error('项目尚未同步，未开始生成。请刷新后核对。');
        const { title, genre, world } = project;
        payload = {
          command,
          action,
          revision: store.revision,
          max: videoLimit(),
          concurrency: concurrencyFor(action),
          source: { title, genre, world },
          profile,
          ...batch,
        };
      }
      const next = await serverJobs(shelf.workspace, book.id, payload);
      sending = false;
      if (command === 'start') window.history.replaceState(null, '', jobUrl(book.id));
      shelf.background.jobs = [next, ...shelf.background.jobs.filter((job) => job.book !== book.id)];
      acceptJob(next);
    } catch (err) {
      sending = false;
      connection = err.connection || '';
      serverError = err.message || '提交状态未知，请刷新核对。';
      if (!remote && !connection) message = serverError;
      render();
      if (connection !== 'login') await refreshJobs();
    }
  }

  function videoMaterials(profile) {
    if (profile.mode === 'text') return [['发送内容', '本段提示词']];
    const preview = previewVodShot(s, s.index, profile);
    const prior = priorMod();
    const previous = needsPrevious(ep(), s.index, profile, s) && selectedFile(prior);
    const refs = preview?.files ?? shotReferences(mod(), assetsInUse(s, s.ep + 1), s.images, s.ep, s).filter((r) => r.file);
    const pictures = preview ? refs.filter((v) => !v.tail).length
      : profile.mode === 'first' ? Number(!previous && refs.length > 0) : refs.length;
    const facts = [['发送内容', '本段提示词' + (pictures ? '、' + pictures + ' 张参考图' : '')]];
    if (previous) {
      const part = (s.index ? clipName(s.index - 1) : '同场上一单元末段') + ' V' + (prior.take + 1);
      facts.push(['衔接素材', part + (preview?.video ? ' 无声视频（末尾最多 15 秒）' : ' 尾帧')]);
    }
    if (preview?.voices?.length)
      facts.push(['角色样音', voiceNote({ refs: preview.voices, missing: [] })]);
    return facts;
  }
  function mediaDecision(kind, profile, background, reference) {
    const image = kind === 'image';
    const versions = image ? s.images[s.asset]?.length : mod().files?.length;
    const format = projectFormat(s);
    const size = image && imageSize(profile, format);
    const specification = image && size !== format.resolution
      ? (size === 'auto' ? '模型默认' : size) + ' → ' + formatLabel(format)
      : formatLabel(format);
    const noun = image ? '参考图' : '本段视频';
    const cloud = !!profile?.provider;
    const details = {
      title: (versions ? '重新生成' : '生成') + noun,
      subject: image ? looks[s.asset] : name() + ' · ' + clipName() + ' · ' + dur() + ' 秒',
      symbol: image ? 'images' : 'video',
      accept: versions ? '生成新版本' : '确认生成',
      facts: [
        ['生成模型', cloud ? modelName(profile) : 'ComfyUI · ' + (background ? '本机后台' : '浏览器连接')],
        ['画面规格', specification],
        ['预计用时', '约 ' + duration(timerFor(image ? 'image' : 'clip').view().eta)],
      ],
      keep: versions
        ? '生成后将选用 V' + (versions + 1) + '，旧版本会保留。' + (image ? '已有视频不会自动重做。' : '其他分段不会重新生成。')
        : '',
    };
    if (!cloud) {
      details.change = background
        ? '本次工作流将发送到同机短剧后台。请确认工作流不含密钥。任务结束后清除工作流副本，媒体文件留在 ComfyUI。'
        : '此地址未启用本机媒体后台。浏览器将直接连接 ComfyUI，生成期间请保持页面打开。';
      return details;
    }
    details.facts.push(['接收服务', new URL(profile.baseUrl).host]);
    if (image) {
      details.facts.push(['发送内容', reference ? '素材描述、画面风格、1 张同角色参考图' : '素材描述、画面风格']);
      if (reference) details.facts.push(['参考来源', reference]);
    }
    else details.facts.push(...videoMaterials(profile));
    details.fee = feeText(kind, image ? 1 : dur(), profile, format, undefined, Number(!!reference));
    return details;
  }
  async function execute(action, title, operation, batch) {
    if (action === 'image') {
      const cloud = provider('image');
      const list = assetsInUse(s);
      const choice = singlePortrait(list, cloud);
      const background = store?.account && media.image.address === shelf.background?.mediaAddress;
      const details = mediaDecision('image', cloud, background, choice.source && portraitLabel(list, choice.source));
      const inEpisode = s.catalogScope !== 'global' || episodeAssets(s).some((a) => a.id === s.asset + 1);
      const redo = inEpisode && referenceFile(s.images[s.asset], s.ep, s);
      const scope = remakeScope(redo && s.catalogScope !== 'global' ? 'episode' : 'series');
      if (redo) {
        details.controls = scope.control;
        details.subject = en() + ' · ' + details.subject;
        details.keep = unitLabel('选择仅本集时，只替换') + en() + unitLabel('的选图。选择全剧共用会更新默认图，其他集已拍镜头和专用图保留。');
      } else {
        details.facts.push(['使用范围', unitLabel('全剧共用')]);
        details.keep = '相同造型或场景自动复用，保留已有图片和视频。';
      }
      const manifest = { episode: s.ep, imageIndex: s.asset, imageVersion: s.images[s.asset].length };
      if (!(await reviewAction(details))) return;
      if (provider('image')?.revision !== cloud?.revision) {
        message = '生图模型已变化，请重新确认。';
        render();
        return;
      }
      batch = { ...manifest, imageScope: scope.value(), ...choice.payload };
    }
    if (store?.account) {
      if (['extract', 'analyze', 'prompts', 'regen', 'batchRun'].includes(action)) return commandJob('start', action);
      if (mediaKind(action)) {
        const kind = mediaKind(action);
        const cloud = provider(kind);
        const profile = media[kind];
        const background = shelf.background.mediaAddress && profile.address === shelf.background.mediaAddress;
        if (!batch && !(await reviewAction(mediaDecision(kind, cloud, background)))) return;
        if (cloud) {
          if (provider(kind)?.revision !== cloud.revision) {
            message = '媒体模型已变化，请重新确认。';
            render();
            return;
          }
          return commandJob('start', action, { revision: cloud.revision, continuation: cloud.continuation }, batch);
        }
        if (background) return commandJob('start', action, profile, batch);
      }
    }
    const controller = new AbortController(),
      timer = timerFor(action, batch);
    const initial = timer.view();
    const job = (busy = {
      controller,
      title,
      progress: '正在准备…',
      titlePrefix: '',
      timer,
      confirmed: initial.completed,
      pause: false,
      saving: false,
    });
    const { signal } = controller;
    const report = (text) => {
      job.progress = text;
      if ($('progressLabel')) $('progressLabel').textContent = text;
      showTime();
    };
    const checkpoint = async () => {
      job.saving = true;
      showTime();
      await save();
      if (!writable) throw new Error('保存未完成，已停止后续生成。请检查同步提示。');
      job.saving = false;
      job.confirmed = timer.view().completed;
      showTime();
    };
    const measure = async (kind, work) => {
      signal.throwIfAborted();
      if (job.pause && job.confirmed > initial.completed) throw new DOMException('暂停', 'AbortError');
      timer.begin(kind);
      showTime();
      const value = await work();
      timer.finish();
      (s.durations ??= {})[historyKey(action)] = timer.history;
      return value;
    };
    const call = (kind, input) => measure(kind, () => requestDrama(shelf.workspace, kind, input, signal));
    const ai = adaptation(s, project, { call, checkpoint, report, video: provider('video') });
    message = '';
    render();
    showTime();
    const ticker = setInterval(showTime, 1000);
    const multi = ['batchRun', 'prompts', 'allClips', 'movieClips', 'episodeImages'].includes(action);
    try {
      if (initial.remaining) {
        if (batch?.imageIndices) {
          const prior = s.continuation;
          const same = prior?.action === action && prior.ep === s.ep && prior.address === media.image.address;
          s.continuation = {
            action,
            title,
            ep: s.ep,
            address: media.image.address,
            imageIndices: batch.imageIndices,
            imageVersions: batch.imageVersions,
            imageScope: batch.imageScope,
            mediaIds: same ? Object.fromEntries(
              Object.entries(prior.mediaIds ?? {}).filter(([i]) => batch.imageVersions[i] === (prior.imageVersions?.[i] ?? 0)),
            ) : {},
          };
        } else if (multi) s.continuation = { action, title, ep: s.ep, arm: [...s.arm], withPrompts: s.withPrompts };
        await checkpoint();
      }
      await operation({ ai, signal, report, checkpoint, measure, timer, imageScope: batch?.imageScope });
      if (s.continuation?.action === action) delete s.continuation;
      if (initial.remaining) await checkpoint();
      message = message || title + '完成。';
      addEvent(message);
    } catch (err) {
      const paused = signal.aborted || err.name === 'AbortError';
      message = paused
        ? job.confirmed
          ? '已暂停，完成的步骤已保存，可以关闭页面。'
          : '已停止等待。未完成的请求可能已经产生用量。'
        : err.message || '请求未完成，请重试。';
      if (!paused && ['analyze', 'prompts', 'batchRun', 'regen', 'clip', 'allClips', 'movieClips'].includes(action))
        ep().error = message;
      addEvent(title + ' · ' + message);
    } finally {
      clearInterval(ticker);
      busy = null;
      refreshCatalog();
      render();
      if (!['uploadImage', 'uploadVoice', 'saveMedia', 'listModels', 'ping'].includes(action)) save();
    }
  }
  function resumeBanner() {
    const next = s.continuation;
    if (!next || !ready()) return null;
    return hint('上次未完成 · ' + next.title, 'violet', 'circle-pause', link('继续任务', 'continueJob'));
  }
  async function downloadAnalysis() {
    try {
      const data = await exportAnalysis(s, project);
      const a = mk('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
      a.download = project.title + '-全文分析进度.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (err) {
      message = err.message;
      render();
    }
  }
  function importAnalysis() {
    const picker = mk('input');
    picker.type = 'file';
    picker.accept = '.json,application/json';
    picker.onchange = async () => {
      const file = picker.files[0];
      if (!file || busy) return;
      if (file.size > 32 * 1024 * 1024) {
        message = '分析文件过大，请检查文件。';
        render();
        return;
      }
      try {
        const archive = JSON.parse(await file.text());
        if (!(await reviewAction({
          title: '导入分析进度',
          subject: project.title,
          symbol: 'folder-open',
          facts: [['进度文件', file.name], ['当前章节', s.ids.length + ' 章']],
          change: '导入后将使用文件中的全剧改编要求和分析进度。',
          keep: '只有所选章节和正文完全一致时才会导入。',
          accept: '确认导入',
        }))) return;
        await restoreAnalysis(archive, s, project);
        refreshCatalog();
        await save();
        message = writable ? '分析进度已导入并保存。' : '分析进度未同步，请检查保存状态。';
        if (s.bible) s.page = 'assets';
      } catch (err) {
        message = err instanceof SyntaxError ? '无法读取进度文件。' : err.message;
      }
      render();
    };
    picker.click();
  }
  function batchPage() {
    const ids = s.arm.length ? s.arm : s.ids;
    const writing = ids.filter((i) => !ep(i).plan.length);
    const scripts = writing.length;
    const issues = s.movie ? writing.filter((i) => {
      const settings = scriptSettings(ep(i));
      return episodeSchedule({ ...settings, custom: true, goal: settings.custom ? settings.goal : data(i).total }).problem;
    }) : [];
    return [
      pageTitle('批量生成', null, back('返回总览', 'nav:home')),
      plate(
        bar(h2('已选择 ' + ids.length + (s.movie ? ' 个制作单元' : ' 集')), modelTag()),
        txt(s.movie
          ? '将为 ' + scripts + ' 个单元编写新分镜，保留已有剧本与手动提示词。'
          : '将生成 ' + scripts + ' 集新剧本。已完成的剧本会保留，已有的手动提示词会保留。'),
        check('继续生成所有缺失或待更新的视频提示词', 'g:withPrompts', s.withPrompts),
        issues.length ? hint(
          issues.length + ' 个单元的目标时长无法按当前模型分段。可更换视频模型或单独调整单元时长。',
          'gold', 'triangle-alert', link('调整' + en(issues[0]), 'open:' + issues[0] + ':0'),
        ) : null,
        hint(
          s.movie
            ? '按场次顺序将分场内容、原文节选和设定发给写作模型，可能产生用量。自动保存进度，失败可继续。生图和视频需另行确认。'
            : '逐集使用各集设置，自动保存进度。遇到失败时停止，再次提交会跳过已完成的部分。批量任务不调用生图和视频工作流。',
        ),
        div('rack', ...ids.map((i) => tag(en(i), issues.includes(i) ? 'gold' : 'violet'))),
      ),
      s.withPrompts ? concurrencyPanel('batchRun') : null,
      foot(back(unitLabel('项目总览'), 'nav:home'), disable(primary('开始批量生成', 'batchRun', 'sparkles'), !!issues.length)),
    ];
  }
  function liveQueue() {
    return [
      pageTitle('任务记录', null, back('返回', 'nav:' + (s.imported ? 'home' : 'source'))),
      films?.list(),
      ...(shelf.projects?.filter((p) => p.analyzed).map(projectCard) || []),
      otherJobs(),
      plate(
        h2('最近任务'),
        ...(s.events.length ? s.events.map(txt) : [sm('当前没有任务')]),
        s.pending ? primary('回到全文分析', 'nav:global') : null,
        ...s.ids
          .filter((i) => ep(i).error)
          .map((i) => entry(icon('circle-alert'), name(i), ep(i).error, link('继续', 'open:' + i))),
      ),
    ];
  }
  function liveAction(action, n, w) {
    const e = ep(),
      j = s.index;
    const run = (title, fn, batch) => {
      execute(action, title, fn, batch);
      return true;
    };
    // Keep the synchronous action router from falling through while the
    // dialog is open, including when it sits on top of another panel.
    const review = (options, proceed) => {
      reviewAction(options).then((accepted) => {
        if (accepted) return proceed();
      }).catch((error) => {
        message = error.message;
        render();
      });
      return true;
    };
    const done = (text = '') => {
      message = text;
      refreshCatalog();
      render();
      save();
      return true;
    };
    if (busy) {
      if (action === 'pauseJob') {
        busy.pause = !busy.pause;
        const control = root.querySelector('[data-a="pauseJob"]');
        control?.replaceChildren(
          document.createTextNode(busy.pause ? '取消暂停' : '本批完成后暂停'),
          icon('circle-pause'),
        );
        showTime();
      }
      if (action === 'cancelJob') busy.controller.abort();
      return true;
    }
    if (action === 'backToLooks' || action === 'editLook') {
      if (action === 'editLook') {
        if (project.actors[n]?.person !== project.actors[s.asset]?.person) return true;
        s.asset = n;
        done();
      }
      const target = $('page').querySelector(action === 'editLook' ? '.lookDetail' : '.lookGallery');
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'start' });
      return true;
    }
    if (action === 'scope' || action === 'showAsset') {
      catalogQuery = '';
      s.catalogScope = action === 'showAsset' ? (plan().length ? 'used' : 'episode') : ['episode', 'global', 'used'][n];
      if (action === 'showAsset') s.asset = n;
      s.page = 'assets';
      render();
      $('page').querySelector('.assetList')?.scrollTo(0, 0);
      return true;
    }
    if (action === 'assignAsset') {
      const record = [...s.bible.characters.flatMap((c) => c.looks), ...s.bible.scenes][s.asset];
      if (!record || record.archived) return true;
      record.assigned = toggleIn(record.assigned || [], s.ep + 1, !record.assigned?.includes(s.ep + 1));
      return done(
        record.assigned.includes(s.ep + 1)
          ? '已添加到' + en() + '，已有分镜保持不变。'
          : '已撤销手动关联。已有分镜引用仍会保留。',
      );
    }
    if (action === 'reuseAsset') {
      const versions = [];
      const current = project.actors[s.asset];
      for (const [id, files] of s.images.entries()) {
        if (id !== s.asset && (!current || project.actors[id]?.person !== current.person)) continue;
        files.forEach((f, i) => {
          if (artIds[s.asset] === f) return;
          const b = secondary('使用此图', 'chooseRef:' + id + ':' + i);
          versions.push(entry(pic(f), looks[id], 'V' + (i + 1) + (f.referenceEpisode == null ? ' · 共用' : ' · ' + en(f.referenceEpisode)), b));
        });
      }
      openPanel(
        '选择已有参考图',
        '只更新当前素材。请核对角色年龄与服装，避免混用不同时期。',
        div('catalogRows reuseRows', ...versions),
      );
      return true;
    }
    if (action === 'chooseRef') {
      const file = s.images[n]?.[+w];
      if (
        !file ||
        (n !== s.asset && (!project.actors[n] || project.actors[n].person !== project.actors[s.asset]?.person))
      )
        return true;
      root.querySelector('.catalogDialog')?.close();
      const scoped = s.catalogScope !== 'global';
      bindImage(s, s.asset, file, scoped ? s.ep : undefined);
      return done('已复用参考图。已生成的视频保留，相关片段可单独复核。');
    }
    if (action === 'confirmCatalog') {
      s.locked = true;
      home();
      return done(s.movie ? '全片资料已确认，可选择场次批量写分镜。' : '全剧资料已确认，可选择剧集批量生成。');
    }
    if (action === 'catalogGroup') {
      catalogQuery = '';
      s.asset = n;
      render();
      $('page').querySelector('.assetList').scrollTop = 0;
      return true;
    }
    if (action === 'mergeHistory') {
      organizationHistory();
      return true;
    }
    if (action === 'undoCatalog') {
      const history = root.querySelector('.catalogDialog[open]');
      return review({
        title: '还原整理前的版本',
        subject: project.title,
        symbol: 'undo-2',
        change: '将撤销本次合并，角色、造型和场景会恢复到整理前的版本。',
        keep: '无需重新分析小说，不消耗模型额度。',
        accept: '确认还原',
        destructive: true,
      }, async () => {
        history?.close();
        await undoOrganization(s);
        done('已还原整理前的版本。');
      });
    }
    if (action === 'organize')
      return review({
        title: '整理全剧素材',
        subject: project.title,
        symbol: 'combine',
        facts: [['写作模型', modelLabel], ['核对范围', '人物别名、同期造型和重复场景']],
        description: 'AI 将依据已有资料和摘要核对重复项，完成后自动合并。',
        change: '本次整理会消耗模型额度。',
        keep: '保留整理前版本，不重新分析小说原文。',
        accept: '开始整理',
      }, () => commandJob('start', 'organize'));
    if (action === 'textLimit' && n >= 0 && n < textLimit()) {
      s.textConcurrency = n + 1;
      return done();
    }
    if (action === 'transferAccount' && canTransfer) {
      offerTransfer(book);
      return true;
    }
    if (action === 'downloadAnalysis') {
      downloadAnalysis();
      return true;
    }
    if (action === 'uploadAnalysis') {
      importAnalysis();
      return true;
    }
    if (action === 'priorRules') {
      const [{ requirements: r }] = JSON.parse(s.pending.signature);
      for (const k of ['rules', 'style', 'avoid', 'promptRules']) s[k] = r[k];
      s.ratio = r.ratio === '16:9' ? 1 : 0;
      return done('已恢复上次分析要求。');
    }
    if (action === 'continueJob') {
      const next = s.continuation;
      if (!next || !ready() || !s.ids.includes(next.ep)) return done('请先确认全剧资料。');
      if (next.action === 'batchRun') {
        s.arm = next.arm.filter((i) => s.ids.includes(i));
        s.withPrompts = next.withPrompts;
        s.page = 'batch';
        return done('已恢复选集与生成范围。确认后会跳过已完成的部分。');
      }
      if (next.action === 'episodeImages') {
        openEp(next.ep, 'assets');
        s.catalogScope = plan().length ? 'used' : 'episode';
        const { indices, versions } = referenceBatch(s);
        if (!pendingReferences(s, next.imageIndices ?? indices, next.imageVersions).some((i) => Object.hasOwn(versions, i))) {
          delete s.continuation;
          return done('上次勾选的参考图没有待生成项。');
        }
        done();
        return liveAction('reviewImages');
      }
      if (s.movie && next.action === 'movieClips') return reviewMovieClips();
      if (!['prompts', 'allClips'].includes(next.action)) return false;
      openEp(next.ep, next.action === 'prompts' ? 'script' : 'video');
      if (!plan().length || (next.action === 'allClips' && ep().k < 3)) {
        openEp(next.ep);
        return done('分段或提示词已变化，请先复核。');
      }
      return liveAction(next.action === 'allClips' ? 'reviewClips' : next.action);
    }
    if (['media', 'mediaImage', 'mediaVideo'].includes(action)) {
      slots = [];
      profileKind = action === 'mediaVideo' || (action === 'media' && s.page === 'video') ? 'video' : 'image';
      mediaDraft = structuredClone(media);
      providerDraft = Object.fromEntries(
        ['image', 'video'].map((kind) => [kind, providerDefaults(kind, configuredProvider(kind)?.provider || 'local')]),
      );
      modal = 'media';
      message = '';
      render();
      return true;
    }
    if (action === 'profile') {
      slots = [];
      profileKind = n ? 'video' : 'image';
      render();
      return true;
    }
    if (action === 'listModels')
      return run('读取本机模型', async ({ signal }) => {
        slots = await localModels(mediaDraft[profileKind], AbortSignal.any([signal, AbortSignal.timeout(15000)]));
        message = slots.length
          ? '已读取 ' + slots.length + ' 个模型输入项。选择后保存配置即可生效。'
          : '工作流没有可自动切换的模型项，请直接修改工作流。';
      });
    if (action === 'ping')
      return run('连接测试', async ({ signal }) => {
        message =
          '已连接 · ' +
          (await checkLocal(mediaDraft[profileKind].address, AbortSignal.any([signal, AbortSignal.timeout(8000)])));
      });
    if (action === 'saveMedia') return run('保存媒体模型', ({ signal }) => saveMediaConfig(signal));
    if (action === 'extract') {
      const changed = s.pending && s.pending.signature !== signatureFor(s, project);
      const start = () => {
        if (changed) delete s.pending;
        return run('全文分析', async ({ ai }) => {
          await ai.analyze();
          s.page = 'assets';
        });
      };
      if (!changed && (!s.bible || s.pending)) return start();
      return review({
        title: changed ? '按新要求重新分析' : '重新分析全文',
        subject: project.title,
        symbol: 'scan-text',
        facts: [['分析范围', '已选 ' + s.ids.length + ' 章'], ['写作模型', modelLabel]],
        description: '重新分析将更新全剧人物、造型和场景，消耗写作模型额度。',
        change: changed ? '改编要求已变化，之前保存的分析批次会被替换。如需备份，请先取消并导出进度。'
          : '分析完成后需要重新核对视频提示词。',
        keep: '已有分集剧本、视频和小说原文保留。角色造型或场景名称可能变化，旧图可在「本集图库」查看与复用。',
        accept: '重新分析',
      }, start);
    }
    if (action === 'scriptVersions') {
      scriptVersionDialog(e);
      return true;
    }
    if (action === 'analyze') {
      if (!e.plan.length && !episodeAssets(s).some((a) => a.type === 'scene' && appearsIn(a, s.ep + 1))) {
        s.page = 'assets';
        s.catalogScope = 'global';
        s.asset = actorCount;
        catalogQuery = '';
        return done('请选择一个场景并添加到' + en() + '。');
      }
      const start = () => run(en() + ' · 剧本分段', async ({ ai }) => {
        await ai.script(s.ep, maxFor(scriptSettings(e)), videoRange().min, videoRange().durations);
        sessions.delete(e);
        resetIndex();
        s.page = 'script';
      });
      if (e.plan.length) {
        scriptDialog(e, start);
        return true;
      }
      const schedule = episodeSchedule(e);
      return schedule.problem ? done(schedule.problem) : start();
    }
    if (action === 'prompts' || action === 'regen') {
      const start = () => run(en() + ' · 视频提示词', async ({ ai }) => {
        await ai.prompts(s.ep, action === 'regen' ? j : undefined);
        s.page = 'prompt';
      });
      if (action !== 'regen' || !currentPrompt(mod())) return start();
      return review({
        title: '重新生成视频提示词',
        subject: name() + ' · ' + clipName() + ' · ' + dur() + ' 秒',
        symbol: 'wand-sparkles',
        facts: [['写作模型', modelLabel], ['预计用时', '约 ' + duration(timerFor(action).view().eta)]],
        change: mod().prompt ? '新提示词将覆盖你手动编辑的内容。' : '生成成功后将替换本段的提示词。',
        keep: '保留剧本、已有视频和其他分段的提示词。',
        accept: '重新生成',
      }, start);
    }
    if (action === 'batch' || action === 'rules') {
      if (!s.locked) {
        goto('assets');
        return done(s.movie ? '请先核对并确认全片资料，参考图可在生成视频前补齐。' : '批量生成前请确认全剧资料，无需预先生成图片。');
      }
      if (s.movie && !s.arm.length) {
        s.arm = dashboardRows();
        if (!s.arm.length) return done('当前筛选范围内没有制作单元。');
      }
      s.page = 'batch';
      return done();
    }
    if (action === 'batchRun') {
      const ids = [...(s.arm.length ? s.arm : s.ids)].sort((a, b) => a - b);
      return run('批量生成', async ({ ai, timer, signal }) => {
        for (const [position, i] of ids.entries()) {
          signal.throwIfAborted();
          busy.titlePrefix = s.movie ? en(i) + ' · ' : '第 ' + (position + 1) + ' / ' + ids.length + ' 集 · ';
          s.ep = i;
          resetIndex();
          if (!ep().plan.length) await ai.script(i, maxFor(ep()), videoRange().min, videoRange().durations);
          if (s.withPrompts) {
            timer.adjust(i, promptCalls(ep()));
            await ai.prompts(i);
          }
        }
        s.arm = [];
        home();
        message = '已处理 ' + ids.length + (s.movie ? ' 个制作单元。' : ' 集。');
      });
    }
    if (action === 'locate') {
      if (!ready()) return done('请先完成分析。');
      openEp(n, 'script');
      shotSelect(+w);
      s.detail = 1;
      return done();
    }
    if (action === 'assetSave') {
      if (tempAsset.trim() === assetsInUse(s)[s.asset].description) {
        modal = '';
        return done();
      }
      if (!tempAsset.trim()) return done('请填写参考描述。');
      s.descriptions[s.asset] = tempAsset.trim();
      for (const i of s.ids)
        ep(i).plan.forEach((_, k) => {
          if (assetIds(ep(i).mod[k]).includes(s.asset)) markStale(ep(i), k);
        });
      modal = '';
      return done('描述已保存，关联段落可重新生成提示词。参考图保留至生成新版。');
    }
    if (s.movie && action === 'reviewMovieClips') return reviewMovieClips();
    if (action === 'reviewClips') return reviewClips();
    if (action === 'reviewImages') {
      reviewImages();
      return true;
    }
    if (mediaKind(action)) {
      const kind = mediaKind(action),
        image = kind === 'image',
        p = media[kind];
      let batch;
      if (action === 'clip' && clipIssue()) return done(clipIssue());
      if (action === 'movieClips') {
        const dialog = root.querySelector('dialog[open][data-movie]');
        if (!s.movie || !dialog) return true;
        dialog.close();
        const profile = videoProfile();
        const { indices, blocked } = movieVideoBatch(s, profile);
        if (!indices.length || blocked.length || movieVideoIssue(profile) || dialog.dataset.movie !== movieStamp(indices))
          return done('全片视频清单或模型已变化，请重新核对。');
        batch = { movieIndices: indices, concurrency: 1 };
      }
      if (action === 'allClips') {
        const dialog = root.querySelector('dialog[open][data-video]');
        if (!dialog) return true;
        const { indices, blocked } = videoBatch(s, videoProfile());
        dialog.close();
        if (!indices.length || blocked.length || dialog.dataset.video !== videoStamp(indices))
          return done('视频清单已变化，请重新核对。');
        batch = { episode: s.ep, clipIndices: indices, concurrency: 1 };
      }
      if (action === 'episodeImages') {
        const dialog = root.querySelector('dialog[open][data-batch]');
        if (!dialog) return true;
        const imageIndices = [...dialog.querySelectorAll('input[data-image]:checked')].map((el) =>
          Number(el.dataset.image),
        );
        const concurrency =
          [...dialog.querySelectorAll('.tabs button')].findIndex((el) => el.getAttribute('aria-pressed') === 'true') +
          1;
        const { versions } = referenceBatch(s);
        dialog.close();
        if (
          !imageIndices.length ||
          imageIndices.some((i) => !Number.isInteger(i) || !Object.hasOwn(versions, i)) ||
          new Set(imageIndices).size !== imageIndices.length ||
          concurrency < 1 ||
          concurrency > imageLimit() ||
          dialog.dataset.batch !== imageStamp(versions)
        )
          return done('分集素材或模型已更新，请重新确认生成清单。');
        const imageVersions = Object.fromEntries(imageIndices.map((i) => [i, versions[i]]));
        batch = { episode: s.ep, imageIndices, imageVersions, imageScope: dialog.imageScope(), concurrency, ...dialog.portraitPlan?.() };
        s.imageConcurrency = concurrency;
      }
      if (!provider(kind) && !p.workflow.trim()) return liveAction(image ? 'mediaImage' : 'mediaVideo');
      const indices = batch
        ? batch.imageIndices || batch.clipIndices
        : image
          ? [s.asset]
          : action === 'clip'
            ? [j]
            : e.plan.map((_, k) => k).filter((k) => !selectedFile(mod(k)));
      return run(
        batch?.movieIndices ? '全片生成视频' : batch ? en() + (image ? ' · 生成参考图' : ' · 顺序生成视频') : image ? '生成参考图' : '生成视频',
        async ({ signal, report, checkpoint, measure, timer, imageScope }) => {
          const list = image
            ? assetsInUse(s, batch || ['episode', 'used'].includes(s.catalogScope) ? s.ep + 1 : undefined)
            : [];
          if (batch?.imageIndices) {
            return runReferenceBatch({
              s,
              indices,
              list,
              signal,
              timer,
              concurrency: batch.concurrency,
              imageVersions: batch.imageVersions,
              imageScope: batch.imageScope,
              mediaIds: s.continuation.mediaIds,
              generate: (i, resumeId, onQueued) =>
                generateLocal(p, {
                  kind,
                  signal,
                  report: () => {},
                  ...referenceInput(s, list[i]),
                  landscape: !!s.ratio,
                  format: projectFormat(s),
                  refs: [],
                  resumeId,
                  onQueued,
                }),
              persist: async (details, event) => {
                if (event === 'start' && busy.pause) throw new DOMException('暂停', 'AbortError');
                report(details.runningLabels.join('、') || details.label);
                if (event === 'start') return;
                (s.durations ??= {})[historyKey(action)] = timer.history;
                await checkpoint();
              },
            });
          }
          for (const group of batch?.movieIndices || [{ episode: s.ep, indices }]) {
            if (batch?.movieIndices) {
              s.ep = group.episode;
              resetIndex();
              refreshCatalog();
              artIds = s.images.map((files) => referenceFile(files, s.ep, s));
            }
            for (const [position, k] of group.indices.entries()) {
              busy.titlePrefix = image
                ? list[k].label + ' · '
                : (s.movie ? en() + ' · ' : '') + clipName(k) + '（' + (position + 1) + ' / ' + group.indices.length + '）· ';
              if (!image) s.index = k;
              if (!image && dur(k) > p.max) throw new Error(clipName(k) + '超过当前模型上限，请重新分段或调整模型。');
              if (!image && continuous(k) && p.workflow.includes('{{first_frame}}') && !selectedFile(priorMod(k)))
                throw new Error('请先生成上一段，取得衔接用的尾帧。');
              const file = await measure(kind, () =>
                generateLocal(p, {
                  kind,
                  signal,
                  report,
                  ...(image
                    ? referenceInput(s, list[k])
                    : { prompt: videoPrompt(mod(k), projectFormat(s), assetsInUse(s, s.ep + 1)), negative: s.avoid }),
                  landscape: !!s.ratio,
                  format: projectFormat(s),
                  duration: image ? undefined : dur(k),
                  refs: image ? [] : refsFor(k).map((i) => artIds[i]),
                  previous: !image && continuous(k) ? selectedFile(priorMod(k)) : null,
                }),
              );
              if (image) {
                bindImage(s, k, file, imageTarget(s, k, imageScope));
              } else {
                const q = mod(k);
                (q.files ??= []).push(file);
                q.take = q.files.length - 1;
                selectTake(k);
                ep().error = '';
              }
              await checkpoint();
            }
          }
          if (batch?.movieIndices) home();
        },
        batch,
      );
    }
    if (action === 'saveManifest') {
      const e = ep();
      const a = mk('a');
      const items = plan().map((_, k) => ({
        number: k + 1,
        start: starts(k),
        seconds: dur(k),
        file: selectedFile(mod(k))?.filename,
        action: mod(k).action,
        prompt: promptText(k),
        transition: k + 1 < plan().length ? getJoin(k) : null,
      }));
      a.href = URL.createObjectURL(
        new Blob(
          [
            JSON.stringify(
              {
                title: name(),
                format: projectFormat(s),
                items,
                subtitles: srtText(),
                caption: { ...captionConfig(e), delivery: e.sub },
                mix: {
                  music: musicName(e),
                  level: e.level,
                  duck: e.duck,
                  mutes: e.mutes,
                  native: plan().map((_, j) => usesNative(j)),
                  clips: audioClips(e, total()).map(({ item, kind, start, length, offset, volume, loop }) => ({
                    name: item.name,
                    file: item.file?.filename,
                    kind,
                    start,
                    length,
                    offset,
                    volume,
                    loop,
                  })),
                },
              },
              null,
              2,
            ),
          ],
          {
            type: 'application/json',
          },
        ),
      );
      a.download = project.title + '_E' + pad(s.ep + 1) + '.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      return true;
    }
    if (action === 'confirmClips') {
      if (unmade() >= 0) return done('请先完成各段视频。');
      e.k = Math.max(4, e.k);
      goto('audio');
      return done();
    }
    if (action === 'saveShot') {
      if (!form.action.trim() || !form.camera.trim() || !form.tail.trim() || !form.opening.trim())
        return done('请填写动作、运镜及首尾帧。');
      const cast = form.cast;
      const { dialogueText, ...fields } = form;
      const dialogue = dialogueText
        .split('\n')
        .filter((t) => t.trim())
        .map((t) => {
          const at = t.search(/[：:]/u);
          return at > 0
            ? { speaker: t.slice(0, at).trim(), line: t.slice(at + 1).trim() }
            : { speaker: '旁白', line: t.trim() };
        });
      delete fields.cast;
      if (mod(j).sections) {
        if (dialogue.length !== mod(j).dialogue.length) return done('按时间绑定的分段请保持对白行数不变。');
        patchShot(j, { ...fields, dialogue, look: mod(j).look, others: mod(j).others });
      } else patchShot(j, { ...fields, dialogue, look: cast[0] ?? -1, others: cast.slice(1) });
      markStale(e, j);
      markStale(e, j + 1);
      modal = '';
      s.page = 'script';
      return done('本段已更新，请确认分段后刷新相关视频提示词。');
    }
    if (action === 'savePrompt' && !tempPrompt.trim()) return done('提示词不能为空。');
    return false;
  }
  function selectTake(j) {
    const q = mod(j);
    ep().use[j] = q.take + 1;
    clearFlag('r' + j);
    if (ep().use[j + 1] && continuous(j + 1)) flag('r' + (j + 1));
    const next = ep(s.ep + 1);
    if (s.movie && j === plan().length - 1 && next?.use[0] && needsPrevious(next, 0, provider('video'), { ...s, ep: s.ep + 1 }))
      flag('r0', next);
    ep().k = 3;
  }
  function editLiveShot() {
    const list = episodeAssets(s);
    return panel(
      '编辑' + clipName(),
      [
        input('剧情与动作', 'draft:action', form.action, 3, 2000),
        two(input('运镜', 'draft:camera', form.camera, 3, 1000), input('声音', 'draft:sound', form.sound, 3, 1000)),
        input('对白 · 每行一条，使用「角色名：台词」', 'draft:dialogueText', form.dialogueText, 4, 5000),
        two(
          input('首帧状态', 'draft:opening', form.opening, 3, 1200),
          input('尾帧状态', 'draft:tail', form.tail, 3, 1200),
        ),
        ...form.cuts.map((c, i) =>
          div(
            'inset stack',
            sub('镜头 ' + (i + 1)),
            input('画面动作', 'cutDraft:' + i + ':action', c.action, 2, 1500),
            two(
              input('镜头语言', 'cutDraft:' + i + ':camera', c.camera, 2, 1000),
              input('声音设计', 'cutDraft:' + i + ':sound', c.sound, 2, 1000),
            ),
          ),
        ),
        ...(mod().sections ? [
          sub('段内造型与场景 · 编辑时保持对白行数不变'),
          ...sectionLabels(mod(), assetsInUse(s, s.ep + 1)).map((label) => sm(label)),
          select('衔接方式', 'draft:feed', ['同场接续', '独立起镜'], form.feed),
        ] : [
          sub(unitLabel('本集出镜造型 · 同一人单选，空镜可全不选')),
          div(
            'rack',
            ...list
              .filter((a) => a.type === 'look')
              .map(({ id, label }) => check(label, 'cast:' + (id - 1), form.cast.includes(id - 1))),
          ),
          two(
            select(
              '场景',
              'draft:scene',
              list.filter((a) => a.type === 'scene').map((a) => [a.id - 1, a.label]),
              form.scene,
            ),
            select('衔接方式', 'draft:feed', ['同场接续', '独立起镜'], form.feed),
          ),
        ]),
      ],
      foot(back('取消', 'close'), primary('保存本段', 'saveShot', 'check')),
    );
  }

  if (!book && !isDemo) return liveAction('media');
  const saved = store?.state;
  if (
    saved?.schema === (isDemo ? 1 : 2) &&
    saved.imported &&
    saved.ids.every((i) => available.includes(i)) &&
    (isDemo || store.snapshot)
  ) {
    const defaults = s;
    s = {
      ...defaults,
      ...saved,
      episodes: defaults.episodes.map((empty, i) => (saved.ids.includes(i) ? saved.episodes[i] : empty)),
    };
    s.picked = [...s.ids];
    s.page = s.movie ? (location.hash === '#cinema-export' ? 'movieExport' : 'home') : s.pending
      ? 'global'
      : s.locked || (!isDemo && s.ids.some((i) => ep(i).plan.length))
        ? 'home'
        : s.configured
          ? 'assets'
          : 'global';
    s.arm = [];
    if (s.movie) s.movieAct = 0;
    s.filter = 0;
    resetIndex();
    if (!isDemo && s.bible && !s.pending && query.get('view') === 'assets') {
      s.page = 'assets';
      s.catalogScope = 'global';
      s.asset = 0;
      const episode = Number(query.get('episode')) - 1;
      if (s.ids.includes(episode)) {
        s.ep = episode;
        resetIndex();
        s.catalogScope = plan().length && query.get('scope') !== 'episode' ? 'used' : 'episode';
      }
    }
    if (!isDemo && s.bible && !s.pending && ['audio', 'edit', 'export'].includes(query.get('view'))) {
      const episode = Number(query.get('episode')) - 1;
      if (
        s.ids.includes(episode) &&
        ep(episode).plan.length &&
        ep(episode).plan.every((_, i) => selectedFile(ep(episode).mod[i]))
      ) {
        openEp(episode, query.get('view'));
        if (s.page === 'audio' && saved.ep === episode && saved.page === 'audio') {
          s.mix = clamp(saved.mix || 0, 0, 3);
          s.cursor = clamp(saved.cursor || 0, 0, total());
          s.activeFx = s.index = atTime(s.cursor);
          s.activeLine = cues()[saved.activeLine]?.i ?? 0;
        }
      }
    }
    if (!isDemo && s.bible && !s.pending && query.get('view') === 'video') {
      const episode = Number(query.get('episode')) - 1;
      if (s.ids.includes(episode) && ep(episode).plan.length) {
        openEp(episode, ep(episode).k >= 3 ? 'video' : resume(ep(episode)));
        if (s.page === 'video') s.index = Math.max(0, unmade());
      }
    }
    if (isDemo && query.get('demo') === '1') goto('source');
  } else if (
    !isDemo &&
    saved?.schema === 1 &&
    saved.imported &&
    store.snapshot &&
    saved.ids.every((i) => available.includes(i))
  ) {
    for (const key of ['style', 'ratio', 'rules', 'avoid', 'ids', 'ep', 'imported']) s[key] = saved[key];
    s.picked = [...s.ids];
    s.page = 'global';
    message = '已保留原导入章节与全剧要求。请运行全文分析，以实际模型结果建立短剧项目。';
  } else if (isDemo && query.get('demo') === 'ready') {
    forkExisting();
    save();
  }
  if (!isDemo) {
    if (!s.movie && query.get('view') === 'source') s.page = 'source';
    window.addEventListener('pagehide', () => $('page').querySelector('.chapterDesk')?.capture());
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) $('page').querySelector('.chapterDesk')?.restore();
    });
    window.addEventListener('popstate', () => {
      if (s.movie || remote || busy || sending) return;
      const target = new URLSearchParams(location.search);
      if (target.get('book') !== book.id) return;
      const entering = target.get('view') === 'source';
      if (entering === showingDesk) {
        if (entering)
          $('page')
            .querySelector('.chapterDesk')
            ?.showReader(window.history.state?.chapterReading === book.id);
        return;
      }
      if (!s.imported) return;
      halt();
      modal = '';
      message = '';
      if (entering) {
        previousView = s.page;
        s.page = 'source';
      } else {
        s.page = previousView || 'home';
      }
      showingDesk = entering;
      render();
    });
    setupLive();
  }
  films?.start();
  if (store?.account) {
    if (s.page !== 'source' && lastJob?.status === 'completed' && lastJob.progress.revision === store.revision) {
      message = lastJob.title + '已完成，结果已保存到账号数据库。';
      if (
        query.get('finished') === lastJob.id &&
        ['script', 'prompt', 'video', 'assets', 'home'].includes(saved?.page)
      ) {
        s.page = saved.page;
        s.index = saved.index;
      }
    }
    if (lastJob?.status === 'completed' && lastJob.progress.revision > store.revision) {
      location.reload();
      return;
    }
    setInterval(() => {
      if (remote) showServerTime();
    }, 1000);
    setInterval(() => {
      if (connection === 'login') return;
      if (remote || connection || s.page === 'queue' || shelf.background.jobs.some(activeJob)) refreshJobs();
    }, 2200);
    window.addEventListener('pageshow', () => refreshJobs());
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refreshJobs();
    });
    refreshJobs();
  }
  render();
}
boot().catch((error) => {
  $('jobs').hidden = true;
  const login = error.connection === 'login';
  $('page').replaceChildren(
    pageTitle('短剧工作台'),
    plate(
      h2(login ? '请登录码字熊' : '暂时无法打开工作台'),
      txt(error.message || '请检查网络连接。'),
      login
        ? bar(primary('前往登录', 'login'), secondary('刷新进度', 'reload', 'refresh-cw'))
        : bar(back('返回小说书架', 'shelf'), secondary('重新加载', 'reload', 'refresh-cw')),
    ),
  );
  root.addEventListener('click', (event) => {
    const action = event.target.closest('button')?.dataset.a;
    if (action === 'login') window.open('/', '_blank', 'noopener');
    if (action === 'reload') location.reload();
    if (action === 'shelf') location.href = '/mazixiong/';
  });
});
