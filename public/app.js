import { hydrateIcons } from './icons.js';
import { chapterOrdinal, manuscriptText, volumeHeading } from './manuscript.js';
import { button, iconNode, node } from './ui.js';
import { initialStory, sampleSources } from './seed.js';
import { plotGroups, plotTerms, featuredTerms } from './plots.js';
import { readNovelFile, readSources, removeSource, retrieve, saveSource } from './knowledge.js';
import { mountStoryMap } from './story-map.js';
import { currentScene, graphKey, writingMapFor } from './story-map-data.js';
import { bookContextFor, recentStageFor } from './story-context.js';
import { bookDirection, stageBookPlan, stageCheck, finishCheck } from './book-direction.js';
import { volumeProgress, volumeTarget } from './volume-data.js';
import { applyEvolution, canResumeOutline, pendingProposals, stageChapter } from './story-evolution.js';
import { plotContext, recordSection, selectDirection, stageBeats, updateBeats } from './story-tools.js';
import { previewActions } from './settings-tools.js';
import { mountDirector } from './director-ui.js';
import { libraryKey, loadLibrary, makeChapter, named } from './library-data.js';
import { mountLibrary, openBookAnimation } from './library.js';
import { mountVolumeDirectory } from './volume-ui.js';
import { mountModelSettings } from './model-settings.js';
import { catalogById, catalogReferences } from './reading-catalog.js';
import { knowledgeCinemaHref, mountReadingCatalog } from './reading-catalog-ui.js';
import { mountBookCompanion } from './book-companion.js';
import { streamPackets } from './stream-packets.js';
import { chapterSectionLimit, isChapterStatusQuestion } from './writing-intent.js';
import { applyRevisionEdits } from './revision-edits.js';
import { applyReviewedHooks, hooksForWriting, rebaseChapterHooks } from './book-hooks.js';
import { automaticContext, auditCandidate } from './automatic-context.js';
import { mergeLedger } from './story-ledger.js';
import { mountBookHooks } from './book-hook-ui.js';
import { mergeStoryNotes, outlineKey, readChapterOutline, selectStoryArchive } from './story-continuity.js';
import { normalizeWritingQuality, writingQualities } from './writing-quality.js';
import { writingFollow } from './writing-follow.js';

const $ = id => document.getElementById(id);
const app = $('app');
const editor = $('editor');
const prompt = $('prompt');
const playbackOptions = {
  slow: { delay: 70, size: 1 },
  normal: { delay: 47, size: 2 },
  fast: { delay: 28, size: 5 },
};
const cloudModule = await import('./cloud.js').catch(() => null);
let cloud;
hydrateIcons(document);
try { cloud = await cloudModule?.openCloud(); }
catch (error) {
  app.inert = true;
  const dialog = $('cloud-login');
  $('cloud-login-title').textContent = '暂时无法连接';
  $('login-tagline').textContent = error instanceof TypeError ? '请检查网络连接，再试一次。' : error.message || '书房暂时无法打开，请稍后重试。';
  $('account-form').hidden = true;
  dialog.querySelector('.login-switch').hidden = true;
  $('oidc-login').hidden = true;
  $('workspace-retry').hidden = false;
  $('workspace-retry').addEventListener('click', () => location.reload());
  dialog.addEventListener('cancel', event => event.preventDefault());
  dialog.showModal();
  await new Promise(() => {});
}
const library = loadLibrary(cloud ? { getItem: key => key === libraryKey ? JSON.stringify(cloud.initial) : null } : localStorage, initialStory);
let backgroundJob;
const checkingBooks = new Set();
const follow = cloud && writingFollow(sessionStorage);
let sourceRefresh;
let versionTarget;
let refreshPoints;
let candidateTarget;
let story = library.books.find(book => book.id === library.active) || library.books[0];
let renderedChapter;
const chapter = () => story.chapters.find(item => item.id === story.active) || story.chapters[0];
const characterCount = text => text.replace(/[^\p{L}\p{N}]/gu, '').length;
function updateChapterKicker() {
  const item = chapter();
  if (!item) return;
  const label = $('chapter-volume');
  label.textContent = label.title = volumeHeading(story, item);
  label.hidden = !label.textContent;
  $('chapter-number').textContent = '第' + chapterOrdinal(story.chapters.indexOf(item)) + '章';
}
let saveTimer;
let toastTimer;
let run;
let automaticWriting;
let draftReplay;
let chapterAssessment;
let nextChapterOrigin;
const composerConversations = new WeakMap();
let mode = 'demo';
let sources = structuredClone(sampleSources);
let activePreview;

function toast(message) {
  const target = $('toast');
  clearTimeout(toastTimer);
  target.textContent = message;
  target.hidden = false;
  toastTimer = setTimeout(() => { target.hidden = true; }, 4200);
}

function showSaveState(message, failed = false) {
  const status = $('save-status');
  if (failed && !status.hasAttribute('data-failed') && app.dataset.view !== 'home') toast(message);
  status.toggleAttribute('data-failed', failed);
  status.title = message;
  $('save-text').textContent = message;
}

function save() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (cloud) {
    if (run?.cloudRun && !run.cloudSettled) {
      cloud.stage(library).catch(() => showSaveState('本机暂存失败', true));
      return;
    }
    showSaveState('正在保存到云端');
    cloud.flush(library).then(() => showSaveState('已保存到云端')).catch(error => {
      showSaveState(error.status === 409 ? '版本冲突，编辑已暂存' : '待同步 · 已保留本机编辑', true);
      $('workspace-status').textContent = error.message;
    });
    return;
  }
  try {
    localStorage.setItem(libraryKey, JSON.stringify(library));
    showSaveState('已自动保存');
  } catch {
    showSaveState('本地保存失败', true);
  }
}

function queueSave() {
  if (saveTimer) return;
  showSaveState('保存中…');
  saveTimer = setTimeout(save, 520);
}

function setupDrawer(drawer = '') {
  app.dataset.drawer = drawer;
  $('mobile-scrim').hidden = !drawer;
  $('mobile-menu').setAttribute('aria-expanded', drawer === 'nav');
  $('mobile-controls').setAttribute('aria-expanded', drawer === 'controls');
}

function changeView(view, updateUrl = true, bookTarget) {
  if (!['home', 'book', 'writer', 'ideas', 'knowledge'].includes(view)) view = 'home';
  if (['writer', 'ideas'].includes(view) && !chapter()) view = 'book';
  if (app.dataset.view === 'home' && view !== 'home') libraryUI.cancelBlueprint();
  if (view !== 'writer') {
    if (automaticWriting) stopAutomaticWriting('已暂停');
    if (run) finishWriting(run, '已暂停');
  }
  if (draftReplay && (view !== 'writer' || renderedChapter !== chapter())) finishDraftReplay();
  if ($('next-chapter-dialog').open && (view !== 'writer' || nextChapterOrigin !== chapter())) $('next-chapter-dialog').close();
  if (view !== 'writer') {
    chapterAssessment = undefined;
    const discussion = currentComposerDiscussion(chapter());
    if (discussion) discussion.direction = '';
    storyMapUI.closePreview();
    companionUI.leaveChapter();
  }
  setupDrawer();
  app.dataset.view = view;
  $('book-drama').href = '/drama.html?from=' + encodeURIComponent(story.id);
  $('book-cinema').href = '/cinema.html?book=' + encodeURIComponent(story.id);
  $('chapter-history').hidden = !cloud || view !== 'writer';
  if (cloud && ['book', 'writer', 'knowledge'].includes(view)) refreshCloudSources(story.id);
  if (cloud && view === 'writer') checkBackgroundJob(story.id);
  for (const name of ['home', 'book', 'writer', 'ideas', 'knowledge']) $(`${name}-view`).hidden = name !== view;
  document.querySelectorAll('.nav [data-view-target]').forEach(element => {
    if (element.dataset.viewTarget === view) element.setAttribute('aria-current', 'page');
    else element.removeAttribute('aria-current');
  });
  document.querySelector('.nav [data-view-target="ideas"]').disabled = !chapter();
  if (view === 'home') libraryUI.renderShelf();
  if (view === 'book') libraryUI.renderBook(bookTarget);
  if (view === 'writer' && renderedChapter !== chapter()) renderChapter();
  if (view === 'writer') renderWritingQuality();
  hookUI.refresh();
  if (view === 'ideas') renderIdeas();
  if (view === 'knowledge') {
    catalogUI.render();
    renderSources();
  }
  renderChapterList();
  updateBreadcrumb();
  if (view !== 'home') libraryUI.renderBookIndex();
  if (updateUrl) {
    const root = `#book/${story.id}`;
    const hash = { home: '', book: root, writer: `${root}/chapter/${chapter()?.id || ''}`, ideas: `${root}/ideas`, knowledge: `${root}/knowledge` }[view];
    if (location.hash !== hash) history.pushState({}, '', `${location.pathname}${location.search}${hash}`);
  }
}

function selectBook(book) {
  if (story === book) return;
  if (automaticWriting) stopAutomaticWriting('已暂停');
  if (run) finishWriting(run, '已暂停');
  story = book;
  library.active = book.id;
  queueSave();
}

function applyLocation() {
  const [root, id, destination, chapterId] = location.hash.slice(1).split('/');
  const book = library.books.find(item => item.id === id);
  if (root !== 'book' || !book) { changeView(['ideas', 'knowledge'].includes(root) ? root : 'home', false); return; }
  selectBook(book);
  if (destination === 'chapter' && book.chapters.some(item => item.id === chapterId)) {
    if (book.active !== chapterId) {
      if (automaticWriting) stopAutomaticWriting('已暂停');
      if (run) finishWriting(run, '已暂停');
    }
    book.active = chapterId;
    changeView('writer', false);
  } else changeView(['ideas', 'knowledge'].includes(destination) ? destination : 'book', false);
}

function updateBreadcrumb() {
  const view = app.dataset.view;
  $('book-name').textContent = story.title;
  $('breadcrumb-book').textContent = story.title;
  $('breadcrumb-book').hidden = !['writer', 'ideas', 'knowledge'].includes(view);
  $('breadcrumb-chapter-chevron').hidden = $('breadcrumb-book').hidden;
  $('breadcrumb-current').textContent = { home: '我的书架', book: '全书设定', writer: chapter()?.title, ideas: '脑洞词库', knowledge: '知识库' }[view];
  document.title = view === 'home' ? '码字熊 · 小说写作台' : `${story.title} · 码字熊`;
}

const renderChapterList = mountChapterList();
function mountChapterList() {
  const size = 24;
  const list = $('chapter-list');
  const volumeScope = mountVolumeDirectory({
    getBook: () => story, count: characterCount,
    busy: () => !!(run || draftReplay || automaticWriting || backgroundJob?.bookId === story.id),
    change: id => draw(0, id),
    save(id) {
      queueSave();
      draw(0, id);
      updateChapterKicker();
      if (app.dataset.view === 'book') libraryUI.renderBook();
    },
  });
  const pager = node('form', 'chapter-pager');
  const number = node('input');
  number.type = 'number';
  number.inputMode = 'numeric';
  number.enterKeyHint = 'go';
  number.min = 1;
  number.required = true;
  number.placeholder = '章号';
  number.setAttribute('aria-label', '输入章号');
  number.addEventListener('focus', () => number.select());
  number.addEventListener('keydown', event => {
    if (event.key === 'Enter') event.stopPropagation();
  });
  const total = node('span');
  function control(label, icon) {
    const el = button('', 'icon-button');
    el.title = label;
    el.setAttribute('aria-label', label);
    el.append(iconNode(icon));
    return el;
  }
  const prev = control('上一页章节', 'chevron-right');
  const next = control('下一页章节', 'chevron-right');
  const jump = control('跳至指定章节', 'arrow-up-right');
  jump.type = 'submit';
  pager.append(prev, number, total, jump, next);
  list.before(pager);
  let bookId, activeId, pendingEntry, start = 0;
  // The narrow-screen drawer may still be hidden when a chapter opens.
  function reveal() {
    if (!pendingEntry || !list.clientHeight) return;
    list.scrollTop = pendingEntry.offsetTop - (list.clientHeight - pendingEntry.offsetHeight) / 2;
    pendingEntry = null;
  }
  new ResizeObserver(reveal).observe(list);
  prev.addEventListener('click', () => draw(-1));
  next.addEventListener('click', () => draw(1));
  pager.addEventListener('submit', event => {
    event.preventDefault();
    const target = story.chapters[number.valueAsNumber - 1];
    if (!target) return;
    activeId = undefined;
    number.value = '';
    openWritingChapter(target);
  });

  function draw(turn = 0, requestedVolume) {
    const { chapters } = story;
    const absolute = Math.max(0, chapters.findIndex(item => item.id === story.active));
    const selected = chapters[absolute]?.id;
    const changed = bookId !== story.id || activeId !== selected;
    const positions = volumeScope(absolute, changed, requestedVolume);
    const index = positions ? positions.indexOf(absolute) : absolute;
    const length = positions ? positions.length : chapters.length;
    // Keep manual paging stable during background saves and repeated view renders.
    if (requestedVolume !== undefined || bookId !== story.id || start >= length || (changed && (index < start || index >= start + size))) {
      start = Math.max(0, Math.min(index - size / 2, length - size));
      number.value = '';
    }
    bookId = story.id;
    activeId = selected;
    start = length <= size ? 0 : start + turn * size;
    // A partial first page keeps next/previous symmetric around a centered window.
    const first = Math.max(0, start);
    const end = Math.min(start + size, length);
    pager.hidden = chapters.length <= size;
    prev.disabled = first === 0;
    next.disabled = end === length;
    number.max = chapters.length;
    total.textContent = '/ ' + chapters.length;
    const current = app.dataset.view === 'writer' ? selected : null;
    const rows = positions ? positions.slice(first, end).map(i => chapters[i]) : chapters.slice(first, end);
    if (list.children.length !== rows.length || rows.some((item, i) => list.children[i].dataset.chapter !== item.id)) {
      list.replaceChildren(...rows.map(item => {
        const entry = button('', 'chapter-item');
        entry.dataset.chapter = item.id;
        entry.append(node('span', 'chapter-index'), node('span'));
        return entry;
      }));
    }
    rows.forEach((item, i) => {
      const entry = list.children[i];
      const ordinal = String((positions ? positions[first + i] : first + i) + 1).padStart(2, '0');
      if (entry.firstElementChild.textContent !== ordinal) entry.firstElementChild.textContent = ordinal;
      if (entry.lastElementChild.textContent !== item.title) entry.lastElementChild.textContent = item.title;
      if (item.id === current) entry.setAttribute('aria-current', 'location');
      else entry.removeAttribute('aria-current');
    });
    if (turn || pager.hidden || requestedVolume !== undefined) {
      pendingEntry = null;
      if (turn || requestedVolume !== undefined) list.scrollTop = 0;
    } else if (changed) {
      pendingEntry = list.children[index - first];
      reveal();
    }
  }
  return draw;
}

function wordCount() {
  $('word-count').textContent = `${characterCount(chapter().body).toLocaleString('zh-CN')} 字`;
}

function renderChapter() {
  const item = chapter();
  renderedChapter = item;
  companionUI.leaveChapter();
  storyMapUI.closePreview();
  storyMapUI.renderDock();
  updateChapterKicker();
  storyMapUI.updateSceneLabel();
  $('chapter-title').textContent = item.title;
  editor.textContent = item.body;
  prompt.value = item.prompt;
  $('paper-scroll').scrollTop = 0;
  $('run-status').textContent = backgroundJob?.bookId === story.id ? '后台创作中' : '';
  renderWritingCheck(item);
  configureRunButton(false);
  renderChapterList();
  renderPlotTags();
  renderReferences();
  wordCount();
  playDraftReplay(item);
}

function openWritingChapter(item, fromAutomaticWriting = false) {
  if (follow && item.id !== story.active) {
    const live = backgroundJob?.bookId === story.id && item.id === backgroundJob.chapterId;
    follow.record(story.id, live ? item.id : null);
  }
  if (story.active !== item.id) {
    if (automaticWriting && fromAutomaticWriting !== true) stopAutomaticWriting('已暂停');
    if (run) finishWriting(run, '已暂停');
    story.active = item.id;
    queueSave();
  }
  changeView('writer');
}

function addWritingChapter(item, fromAutomaticWriting = false) {
  story.chapters.push(item);
  openWritingChapter(item, fromAutomaticWriting);
  save();
}

function nextChapter() {
  return story.chapters[story.chapters.indexOf(chapter()) + 1];
}

function openNextChapter() {
  if (app.dataset.view !== 'writer' || !chapter()) return;
  if (automaticWriting) stopAutomaticWriting('已暂停');
  const next = nextChapter();
  if (next?.body.trim()) {
    openWritingChapter(next);
    return;
  }
  nextChapterOrigin = chapter();
  $('next-chapter-description').textContent = next
    ? `「${next.title}」还没有正文。要让 AI 承接上一章来写吗？`
    : '要让 AI 新建下一章，承接前面的故事继续写吗？';
  $('next-chapter-manual').textContent = next ? '手动写作' : '手动新建';
  $('next-chapter-dialog').showModal();
}

function chooseNextChapter(automatic) {
  const dialog = $('next-chapter-dialog');
  if (!dialog.open) return;
  dialog.close();
  if (app.dataset.view !== 'writer' || chapter() !== nextChapterOrigin) return;
  const next = nextChapter();
  if (next) openWritingChapter(next);
  if (!automatic) {
    if (!next) libraryUI.openChapterDialog();
    return;
  }
  if (next?.body.trim()) return;
  if (!next) {
    const previousPeople = named(chapter().map.characters);
    const picked = new Set(named(story.bible.characters).filter(entry => previousPeople.some(person =>
      person.bookPersonId ? person.bookPersonId === entry.id : person.name.trim() === entry.name.trim(),
    )).map(entry => graphKey('person', entry.id)));
    addWritingChapter(makeChapter(`第${chapterOrdinal(story.chapters.length)}章`, story, picked));
  }
  const previousScene = currentScene(nextChapterOrigin.map);
  const originalName = previousScene?.bookSceneId && story.bible.scenes.find(scene => scene.id === previousScene.bookSceneId)?.name.trim();
  const direction = '承接前章的结尾，结合全书主线和当前章设定开启新一章。推进新事件，延续前章已建立的事实和伏笔。' +
    (previousScene?.name.trim() && !chapter().map.scenes.length
      ? `前章活动场景为「${originalName || previousScene.name.trim()}」。仅当正文明确紧接同一场戏、没有转场时沿用其原名，不因换章另起场景。`
      : '');
  startWriting(direction, { section: 1, direction: '', wholeChapter: chapter().writeWholeChapter === true, savedPrompt: chapter().prompt });
}

const { renderPlotTags, togglePlot, selectedTerms } = mountDirector({
  chapter, getBook: () => story, queueSave, toast, characterCount,
  isBusy: () => Boolean(run || draftReplay || automaticWriting || backgroundJob?.bookId === story.id),
  jump(anchor) { setupDrawer(); hookUI.jump(anchor); },
});

const initialIdeas = [...featuredTerms, '只留一封信', '雨里拾光', '倒计时', '迟到的勇气', '局外人视角', '守住证物', '慢烧', '信被读完', '一镜到底', '未打烊的茶馆'];
const shuffled = plotTerms.filter(term => !initialIdeas.includes(term));
for (let index = shuffled.length - 1; index > 0; index--) {
  const other = Math.floor(Math.random() * (index + 1));
  [shuffled[index], shuffled[other]] = [shuffled[other], shuffled[index]];
}
const ideaOrder = [...initialIdeas, ...shuffled];
const ideaPageSize = 30;
let ideaPage = 0;

function renderIdeas() {
  const query = $('idea-search').value.trim().toLowerCase();
  const group = plotGroups.find(group => group.name === $('idea-category').value);
  const results = (group?.terms || ideaOrder).filter(term => term.toLowerCase().includes(query));
  const pages = Math.max(1, Math.ceil(results.length / ideaPageSize));
  ideaPage %= pages;
  $('shuffle-ideas').disabled = pages < 2;
  const showing = results.slice(ideaPage * ideaPageSize, (ideaPage + 1) * ideaPageSize);
  const selected = selectedTerms();
  $('idea-field').replaceChildren(...(showing.length ? showing.map((label, index) => {
    const term = button('', 'idea-chip');
    const isSelected = selected.includes(label);
    term.setAttribute('aria-pressed', isSelected);
    term.dataset.plot = label;
    term.style.setProperty('--delay', `${-((index * 13) % 23) / 4}s`);
    const face = node('span', 'idea-face');
    face.append(iconNode(isSelected ? 'check' : 'plus'), node('span', '', label));
    term.append(face);
    return term;
  }) : [node('p', 'idea-empty', '没有找到相关的情节词。')]));
  renderPlotTags();
}

function renderWritingQuality() {
  const quality = normalizeWritingQuality(story.writingQuality);
  $('quality-control').querySelectorAll('[data-quality]').forEach(element => {
    element.setAttribute('aria-pressed', element.dataset.quality === quality);
  });
  $('quality-hint').textContent = writingQualities[quality].hint;
}

function bookSources(id = story.id) {
  return sources.filter(source => (source.bookId || library.sourceBook) === id);
}

function selectedReferences() {
  const notes = (story.referenceIds || []).map(id => catalogReferences.get(id)).filter(Boolean);
  return [...notes, ...bookSources()];
}

function referenceSummary(receipt) {
  if (!receipt.live) return '本地演示未调用模型';
  if (!receipt.enabled) return '本次知识库检索已关闭';
  return receipt.references.length ? `已向模型发送 ${receipt.references.length} 个参考片段` : '本次未检索到相关片段';
}

function recentReceipt() {
  const stored = chapter()?.lastReferences;
  return stored || story.recentReferences;
}

function renderReferenceReceipt() {
  const receipt = recentReceipt();
  const current = receipt && receipt.chapterId === chapter()?.id;
  const writerButton = $('writer-references');
  writerButton.hidden = !current;
  if (current) {
    writerButton.textContent = receipt.references.length ? `参考 ${receipt.references.length}` : '参考记录';
    writerButton.title = referenceSummary(receipt);
  }
  $('knowledge-receipt').hidden = !receipt;
  if (receipt) {
    const title = story.chapters.find(item => item.id === receipt.chapterId)?.title || '最近续写';
    $('knowledge-receipt-text').textContent = `「${title}」 · ${referenceSummary(receipt)}`;
  }
}

function openReferenceReceipt() {
  const receipt = recentReceipt();
  if (!receipt) return;
  $('writing-references-summary').textContent = referenceSummary(receipt);
  $('writing-reference-list').replaceChildren(...receipt.references.map(source => {
    const article = node('article', 'writing-reference-item');
    article.append(node('h3', '', source.title),
      node('span', '', source.kind === 'craft' ? '书目写作笔记' : '本书导入片段'), node('p', '', source.text));
    return article;
  }));
  $('writing-references-dialog').showModal();
}

function renderReferences() {
  $('knowledge-switch').setAttribute('aria-checked', story.useKnowledge);
  const receipt = recentReceipt();
  const hits = receipt?.chapterId === chapter()?.id ? receipt?.references || [] : [];
  const sent = new Set(hits.map(source => source.id));
  const enabled = selectedReferences().filter(source => source.enabled);
  const unique = new Map([...hits, ...enabled].map(source => [source.id, source]));
  const shown = [...unique.values()].slice(0, 4);
  const rows = shown.map(source => {
    const entry = button('', 'reference-row');
    entry.dataset.source = source.id;
    if (sent.has(source.id)) entry.title = '最近一次续写已发送片段';
    entry.append(iconNode('file', 'reference-file'), node('span', 'reference-title', source.title), iconNode(sent.has(source.id) ? 'check' : 'chevron-right'));
    return entry;
  });
  const hint = story.useKnowledge ? '续写时会自动检索相关书目笔记。' : '已暂停检索参考资料。';
  $('reference-list').replaceChildren(...(story.useKnowledge && rows.length ? rows : [node('p', 'reference-empty', hint)]));
  if (story.useKnowledge && unique.size > shown.length) $('reference-list').append(node('p', 'reference-empty', `另有 ${unique.size - shown.length} 份当前资料`));
  renderReferenceReceipt();
}

function renderSources() {
  const available = bookSources();
  $('source-total').textContent = `(${available.length})`;
  const rows = available.map(source => {
    const row = node('div', 'source-data');
    const open = button('', 'source-open');
    const description = node('span');
    description.append(node('strong', '', source.title), node('small', '', `${(source.characters ?? characterCount(source.text || '')).toLocaleString('zh-CN')} 字`));
    open.dataset.source = source.id;
    open.append(iconNode('file', 'reference-file'), description);
    const toggle = button('', 'switch');
    toggle.dataset.toggleSource = source.id;
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-checked', source.enabled);
    toggle.setAttribute('aria-label', `续写时参考「${source.title}」`);
    toggle.append(node('span'));
    row.append(open, node('span', 'reference-state', source.state && source.state !== 'ready' ? ({ queued: '等待索引', indexing: '索引中', uploading: '等待上传', failed: '索引失败' }[source.state] || source.state) : source.enabled ? '已启用' : '已停用'), toggle);
    return row;
  });
  $('source-list').replaceChildren(...(rows.length ? rows : [node('p', 'reference-empty', '当前小说还没有导入资料。')]));
  const priority = (story.referenceIds || []).map(id => catalogReferences.get(id)).filter(Boolean);
  $('book-priority-references').hidden = !priority.length;
  $('book-priority-list').replaceChildren(...priority.map(source => {
    const entry = button('', 'reference-row');
    entry.dataset.source = source.id;
    entry.append(iconNode('book', 'reference-file'), node('span', 'reference-title', source.title), iconNode('chevron-right'));
    return entry;
  }));
}

async function refreshCloudSources(bookId) {
  if (!cloud) return;
  try {
    const result = await cloud.sources(bookId);
    sources = [...sources.filter(source => source.bookId !== bookId), ...result.sources];
    if (story.id !== bookId) return;
    renderReferences();
    renderSources();
    clearTimeout(sourceRefresh);
    if (result.sources.some(source => ['queued', 'indexing'].includes(source.state))) {
      sourceRefresh = setTimeout(() => refreshCloudSources(bookId), 1800);
    }
  } catch { /* The writer remains available while the source list reconnects. */ }
}

const knowledgeReady = cloud ? Promise.resolve() : readSources().then(saved => {
  sources = saved;
  renderReferences();
  renderSources();
}).catch(() => toast('当前浏览器无法打开本地知识库。'));

async function importFiles(files) {
  const bookId = story.id;
  await knowledgeReady;
  let added = 0;
  const errors = [];
  for (const file of files) {
    try {
      const source = await readNovelFile(file);
      source.bookId = bookId;
      if (bookSources(bookId).some(current => current.title === source.title && current.text === source.text)) {
        errors.push(`${source.title} 已在知识库里`);
        continue;
      }
      if (cloud) {
        await cloud.flush(library);
        const result = await cloud.addSource(bookId, file, source.text);
        if (result.duplicate) { errors.push(`${source.title} 已在知识库里`); continue; }
      } else {
        await saveSource(source);
        sources.push(source);
      }
      added++;
    } catch (error) { errors.push(error?.message || `无法保存 ${file.name}`); }
  }
  renderSources();
  renderReferences();
  if (cloud) await refreshCloudSources(bookId);
  if (added || errors.length) toast([added && (cloud ? `已提交 ${added} 份资料索引` : `已导入 ${added} 份资料`), ...errors].filter(Boolean).join(' · '));
}

async function showSource(id) {
  if (catalogById.has(id)) {
    catalogUI.open(id);
    return;
  }
  const source = bookSources().find(item => item.id === id);
  if (!source) return;
  activePreview = id;
  $('preview-title').textContent = source.title;
  $('source-cinema').href = knowledgeCinemaHref(source.id, story?.id);
  if (cloud) {
    $('preview-text').textContent = '正在载入资料…';
    $('source-dialog').showModal();
    try {
      const detail = await cloud.source(story.id, id);
      if (activePreview === id) $('preview-text').textContent = detail.text || detail.error || '资料正在索引。';
    } catch (error) { if (activePreview === id) $('preview-text').textContent = error.message; }
    return;
  }
  $('preview-text').textContent = source.text.length > 7200 ? `${source.text.slice(0, 7200)}\n\n（预览至此，检索会使用全文。）` : source.text;
  $('source-dialog').showModal();
}

async function toggleSource(element) {
  const old = bookSources().find(source => source.id === element.dataset.toggleSource);
  if (!old) return;
  element.disabled = true;
  try {
    const updated = { ...old, enabled: !old.enabled };
    if (cloud) await cloud.switchSource(story.id, old.id, updated.enabled);
    else await saveSource(updated);
    sources[sources.indexOf(old)] = updated;
    renderReferences();
    renderSources();
    [...$('source-list').querySelectorAll('[data-toggle-source]')].find(toggle => toggle.dataset.toggleSource === updated.id)?.focus();
  } catch {
    element.disabled = false;
    toast('无法更新参考资料状态。');
  }
}

function setMode(config) {
  if (!config?.mode) return;
  mode = config.mode;
  const state = $('model-state');
  state.dataset.mode = mode;
  state.toggleAttribute('data-personal', Boolean(config.personal));
  state.toggleAttribute('data-codex', Boolean(config.codex));
  $('model-text').textContent = mode === 'unavailable' ? '请重新选择模型' : config.codex ? 'Codex · ChatGPT' : config.personal ? `个人 · ${config.model}`
    : mode === 'live' ? (config.provider || config.model || '平台模型') : '本地演示';
  const detail = mode === 'unavailable' ? config.message : config.codex ? '本机 Codex · 使用 ChatGPT 账号额度，不扣码字熊积分'
    : config.personal ? `个人模型 · ${config.model}，不扣码字熊积分`
    : mode === 'live' ? `流式模型 · ${config.model}` : '当前使用示例续写';
  state.title = cloud ? detail + '。点击打开模型设置' : detail;
  state.setAttribute('aria-label', state.title);
}

function currentAssessment(item) {
  return chapterAssessment && chapterAssessment.item === item && chapterAssessment.draft === item.body ? chapterAssessment : null;
}

function currentComposerDiscussion(item) {
  const discussion = composerConversations.get(item)?.discussion;
  return discussion && discussion.draft === item.body ? discussion : null;
}

function shouldCheckChapter(item) {
  if (!item) return false;
  const instruction = item.prompt.trim();
  if (instruction) return isChapterStatusQuestion(instruction);
  if (currentComposerDiscussion(item)?.direction) return false;
  const assessment = currentAssessment(item);
  if (assessment) return assessment.status === 'complete';
  const checkpoint = item.writingReview;
  return checkpoint?.length === item.body.length && checkpoint.result?.chapterComplete === true;
}

function configureRunButton(active, reviewing = false) {
  const onlineAuto = backgroundJob?.bookId === story.id;
  const writingAutomatically = Boolean(automaticWriting || onlineAuto);
  active ||= onlineAuto;
  const write = $('write-button');
  const item = chapter();
  const followButton = $('follow-writing');
  const index = onlineAuto && backgroundJob.chapterId !== item?.id
    ? story.chapters.findIndex(entry => entry.id === backgroundJob.chapterId) : -1;
  followButton.hidden = index < 0;
  if (!followButton.hidden) {
    followButton.textContent = `跟到第 ${index + 1} 章 ↗`;
    followButton.title = '前往正在写的章节，后续自动跟随';
  }
  const checking = !active && shouldCheckChapter(item);
  const awaitingConfirmation = !active && !checking && Boolean(currentComposerDiscussion(item)?.direction);
  const sending = !active && !checking && (item?.prompt.trim() || awaitingConfirmation);
  const wholeChapter = $('write-whole-chapter');
  wholeChapter.checked = item?.writeWholeChapter === true;
  wholeChapter.disabled = active;
  const label = writingAutomatically ? '暂停创作' : run?.routing || run?.revising ? '取消' : reviewing ? '暂停核对' : active ? '暂停续写'
    : checking ? '检查本章' : sending ? '发送' : wholeChapter.checked ? '写完本章' : '写一段';
  write.replaceChildren(iconNode(active ? 'pause' : checking ? 'book' : 'arrow-up'),
    node('span', '', label));
  write.disabled = awaitingConfirmation && !item?.prompt.trim();
  $('check-chapter').hidden = checking;
  $('check-chapter').disabled = active;
  $('undo-revision').hidden = !item?.lastRevision;
  $('undo-revision').disabled = active;
  $('auto-write').disabled = active && !writingAutomatically;
  $('auto-write').dataset.running = writingAutomatically;
  $('auto-write-label').textContent = writingAutomatically ? '暂停创作' : '自动创作';
  $('auto-write').title = writingAutomatically ? '暂停并保留已显示的正文' : '从最新的稿子接着写';
  editor.contentEditable = active ? 'false' : 'plaintext-only';
  editor.dataset.streaming = active && !reviewing && !run?.routing && !run?.revising;
  $('chapter-title').contentEditable = active ? 'false' : 'plaintext-only';
  hookUI.refresh();
}

function setWritingDetails(open) {
  const toggle = $('writing-check-toggle');
  toggle.setAttribute('aria-expanded', open);
  toggle.textContent = open ? '收起' : '展开';
  $('writing-check-details').hidden = !open;
}

function showWritingCheck(title = '', text = '', { issues = [], retry = false, discussion, notes = [] } = {}) {
  const panel = $('writing-check');
  panel.hidden = !title;
  panel.dataset.state = discussion ? 'discussion' : issues.length || retry ? 'issue' : 'normal';
  $('writing-check-title').textContent = title;
  $('writing-check-text').textContent = issues.length ? `${issues.length} 处需要确认` : text;
  $('retry-review').hidden = !retry;
  $('writing-direction').hidden = !discussion?.direction;
  $('writing-direction-text').textContent = discussion?.direction || '';
  const detail = [text.length > 20 || discussion ? text : '', ...notes, discussion?.direction].filter(Boolean).join('\n\n');
  $('writing-check-full').textContent = detail;
  $('writing-check-full').hidden = !detail;
  $('writing-check-toggle').hidden = !detail && !issues.length;
  setWritingDetails(false);
  const list = $('writing-check-issues');
  list.hidden = !issues.length;
  list.replaceChildren(...issues.map(issue => {
    const entry = node('li');
    entry.append(node('strong', '', issue.problem), node('p', '', issue.evidence));
    if (issue.suggestion) entry.append(node('p', '', issue.suggestion));
    return entry;
  }));
}

function renderWritingCheck(item) {
  const pending = item.pendingReview?.end === item.body.length;
  const assessment = currentAssessment(item);
  if (assessment) {
    const labels = { complete: '本章已写完', incomplete: '本章尚未写完', uncertain: '暂时无法判断' };
    showWritingCheck(labels[assessment.status], assessment.reason, { retry: pending });
    return;
  }
  const discussion = currentComposerDiscussion(item);
  if (discussion) {
    const title = discussion.intent === 'confirm' && discussion.direction ? '待确认的续写' : '写作讨论';
    showWritingCheck(title, discussion.reply, { discussion, retry: pending });
    return;
  }
  if (item.lastRevision) {
    showWritingCheck(item.lastRevision.ending ? '结尾已修改' : '正文已修改', item.lastRevision.note);
    return;
  }
  if (pending) {
    showWritingCheck('本节待核对', item.pendingReview.message || '正文已保留，可以单独重新核对。', { retry: true });
    return;
  }
  const review = item.writingReview?.result;
  if (!review || item.writingReview.length !== item.body.length) {
    if (item.autoOutline) showAutomaticOutline(item);
    else showWritingCheck();
    return;
  }
  if (review.issues.length) {
    showWritingCheck('核对发现问题', '可以先修改正文或设定，再决定下一节。', { issues: review.issues });
  } else if (review.chapterComplete) {
    showWritingCheck('本章到达收束点', item.writingReview.stalePlan ? '设定已更新，可以重新检查整章。' : '本章已写到收束点，想补写时可以输入新的指令。');
  } else {
    const next = item.writingReview.stalePlan ? '设定已更新，下一节会重新规划。' : review.next?.goal;
    const label = review.mode === 'demo' ? '演示核对' : '本节核对完成';
    const remaining = review.coverage?.missing ?? [];
    showWritingCheck(label, next ? `下一节 · ${next}` : remaining.length ? '本章还有待落实的情节。' : '下一节可以另给写作指令。',
      { notes: remaining.map(beat => `待落实 · ${beat}`) });
  }
}

function finishDraftReplay() {
  if (!draftReplay) return;
  clearTimeout(draftReplay.timer);
  const { item } = draftReplay;
  draftReplay = undefined;
  configureRunButton(false);
  if (item !== chapter()) return;
  editor.textContent = item.body;
  hookUI.refresh();
  wordCount();
  $('run-status').textContent = '第一章已写完';
  renderWritingCheck(item);
}

function playDraftReplay(item) {
  let data;
  try {
    data = JSON.parse(sessionStorage.getItem('leafdraft-chapter-replay'));
    sessionStorage.removeItem('leafdraft-chapter-replay');
  } catch { return; }
  if (data?.bookId !== story.id || data.chapterId !== item.id || !Array.isArray(data.sections)
    || data.sections.at(-1)?.end !== item.body.length || data.sections.some((section, index) =>
      !Number.isInteger(section.end) || section.end <= (data.sections[index - 1]?.end || 0))) return;
  configureRunButton(true);
  $('write-button').replaceChildren(iconNode('x'), node('span', '', '结束回放'));
  const text = document.createTextNode('');
  editor.replaceChildren(text);
  const replay = { item, timer: undefined };
  draftReplay = replay;
  hookUI.refresh();

  function showSection(index) {
    const section = data.sections[index];
    if (!section) { finishDraftReplay(); return; }
    const label = `回放 · 第 ${index + 1} 节`;
    const count = $('word-count');
    $('run-status').textContent = `${label}规划`;
    showWritingCheck('本节目标', section.goal);
    const characters = Array.from(item.body.slice(data.sections[index - 1]?.end || 0, section.end));
    let next = 0;
    replay.timer = setTimeout(() => {
      $('run-status').textContent = `${label}出字`;
      function typeCharacter() {
        if (draftReplay !== replay) return;
        text.appendData(characters[next++]);
        if (next % 12 === 0 || next === characters.length) {
          const scroll = $('paper-scroll');
          scroll.scrollTop = scroll.scrollHeight;
          count.textContent = `${characterCount(text.data).toLocaleString('zh-CN')} 字`;
        }
        if (next < characters.length) replay.timer = setTimeout(typeCharacter, 17);
        else {
          $('run-status').textContent = `${label}核对`;
          showWritingCheck('小节核对', section.check);
          replay.timer = setTimeout(() => showSection(index + 1), 1050);
        }
      }
      typeCharacter();
    }, 850);
  }
  showSection(0);
}

function finishWriting(session, status, refocus = false, keepAutomatic = false) {
  if (run !== session) return;
  clearInterval(session.timer);
  session.controller.abort();
  if (cloud && session.cloudRun && !session.cloudSettled) {
    session.cloudSettled = cloud.settle(session.cloudRun, session.visible || 0, library, true)
      .catch(error => toast(error.message));
  }
  run = null;
  if (automaticWriting && !keepAutomatic) clearAutomaticWriting();
  configureRunButton(Boolean(automaticWriting));
  $('run-status').textContent = status;
  if (session.item === chapter()) renderPlotTags();
  renderWritingCheck(session.item);
  save();
  refreshPoints?.();
  if (refocus) prompt.focus();
}

function pumpWriting(session) {
  if (run !== session) return;
  const pace = playbackOptions[story.speed] || playbackOptions.slow;
  const now = performance.now();
  if (session.queue.length && now >= session.next) {
    const screen = $('paper-scroll');
    const keepBottom = screen.scrollHeight - screen.scrollTop - screen.clientHeight < 50;
    const piece = session.queue.splice(0, pace.size).join('');
    session.visible = (session.visible || 0) + piece.length;
    if (!session.started) {
      delete session.item.pendingReview;
      delete session.item.lastRevision;
      const draft = session.item.body;
      let separator = '';
      if (draft.trim()) {
        const terminal = /[。！？.!?…」』”’）)]\s*$/.test(draft);
        if (terminal || draft.endsWith('\n')) {
          separator = draft.endsWith('\n\n') ? '' : draft.endsWith('\n') ? '\n' : '\n\n';
        } else if (mode === 'demo') separator = '……\n\n';
      }
      session.item.body += separator;
      editor.textContent = session.item.body;
      editor.append(session.output);
      session.output.data = separator ? piece.trimStart() : piece;
      session.item.body += session.output.data;
      session.started = true;
      hookUI.refresh();
      story.recentReferences = {
        chapterId: session.item.id, live: mode === 'live', enabled: session.useKnowledge,
        references: mode === 'live' ? session.input.references || [] : [],
      };
      session.item.lastReferences = story.recentReferences;
      renderReferences();
      $('run-status').textContent = session.progress.wholeChapter ? `正在写第 ${session.progress.section} 节` : '正在写这一段';
    } else {
      session.output.appendData(piece);
      session.item.body += piece;
    }
    session.next = now + pace.delay;
    if (keepBottom && app.dataset.view === 'writer') screen.scrollTop = screen.scrollHeight;
    wordCount();
    queueSave();
  }
  if (session.done && !session.queue.length) {
    if (!session.error && session.started && session.item.body.slice(session.start).trim()) {
      beginReview(session);
    } else {
      const status = session.revising ? '改稿未完成' : session.routing ? '消息处理失败' : session.started ? '续写已中断' : '本次续写未开始';
      finishWriting(session, status);
      if (session.error) toast(session.error);
    }
  }
}

function previousWriting(item) {
  const before = story.chapters.slice(0, story.chapters.indexOf(item)).filter(ch => ch.body.trim()).slice(-2);
  return before.map(ch => `「${ch.title}」\n${ch.body.slice(-1250)}`).join('\n\n');
}

async function writingDigest(value) {
  if (!crypto.subtle) {
    // In API mode a LAN HTTP address may lack Web Crypto. This key only detects stale local drafts.
    let left = 2166136261;
    let right = 5381;
    for (let offset = 0; offset < value.length; offset++) {
      const code = value.charCodeAt(offset);
      left = Math.imul(left ^ code, 16777619);
      right = Math.imul(right, 33) ^ code;
    }
    return `local-${value.length}-${left >>> 0}-${right >>> 0}`;
  }
  const data = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(data), value => value.toString(16).padStart(2, '0')).join('');
}

function writingContext(item, draft, storyMap, instruction = item.prompt.trim(), companionDirection = '') {
  return {
    title: story.title, chapter: item.title, draft: draft.slice(instruction ? -14000 : -9000), instruction, companionDirection,
    storyMap, plots: [...item.plots], previous: previousWriting(item), hooks: hooksForWriting(story, item),
    bookMap: bookContextFor(story, item, instruction || companionDirection || draft.slice(-600)),
    plotContext: plotContext(item, story.chapters[story.chapters.indexOf(item) - 1]), knowledge: story.useKnowledge !== false,
    writingQuality: normalizeWritingQuality(story.writingQuality),
    bookPremise: story.premise, bookBeats: named(story.bible.beats).slice(0, 12),
    bookDirection: volumeProgress(story, item)?.prompt,
  };
}

function settingsDigest(input) {
  const { title, chapter, storyMap, bookPremise, bookBeats, plots, hooks, writingQuality } = input;
  const settings = [title, chapter, storyMap, bookPremise, bookBeats, input.plotContext?.plots || plots];
  if (input.plotContext?.blockedPlots.length) settings.push(input.plotContext.blockedPlots);
  if (hooks?.length) settings.push(hooks);
  if (writingQuality && writingQuality !== 'quick') settings.push(writingQuality);
  return writingDigest(JSON.stringify(settings));
}

async function previousCheckpoint(item, draft) {
  const checkpoint = item.writingReview;
  if (!checkpoint || checkpoint.length > draft.length) return null;
  return await writingDigest(draft.slice(0, checkpoint.length)) === checkpoint.digest ? checkpoint : null;
}

async function storyArchiveFor(item, draft, map, direction, nextMap) {
  const chapters = story.chapters;
  const index = chapters.indexOf(item);
  if (index < 1) return [];
  const checks = await Promise.all(chapters.slice(0, index).map(ch => previousCheckpoint(ch, ch.body)));
  const maps = [map, ...(nextMap ? [nextMap] : [])];
  const names = maps.flatMap(settings => [
    ...settings.characters.map(person => person.name), ...settings.locations.map(place => place.name),
    settings.activeScene?.name, settings.activeScene?.place,
  ]);
  const query = [direction, draft.slice(-650), item.title].filter(Boolean).join(' ');
  return selectStoryArchive(chapters, index, checks, names, query);
}

function verifiedCoverage(checkpoint, outline) {
  return outline && checkpoint?.outlineKey === outlineKey(outline) && !checkpoint.stalePlan
    ? checkpoint.result.coverage : null;
}

function automaticOutlineText(outline) {
  if (!outline?.goal) return '';
  return [`本章目标：${outline.goal}`, ...outline.beats.map((beat, index) => `${index + 1}. ${beat}`),
    outline.turn && `关键抉择及后果：${outline.turn}`, `必须写到的章末：${outline.ending}`].filter(Boolean).join('\n');
}

function showAutomaticOutline(item) {
  const { goal, beats, ending, turn, reward } = item.autoOutline;
  showWritingCheck('本章安排', goal, { notes: [...beats, ...(turn ? [turn] : []), ...(reward ? ['读者期待 · ' + reward] : []), `章末 · ${ending}`] });
}

function clearAutomaticWriting() {
  const job = automaticWriting;
  automaticWriting = null;
  job.controller.abort();
}

function stopAutomaticWriting(status, detail = '') {
  if (!automaticWriting) return;
  clearAutomaticWriting();
  if (run) finishWriting(run, status);
  else configureRunButton(false);
  $('run-status').textContent = status;
  if (detail) showWritingCheck(status, detail);
}

async function advanceAutomaticWriting(job, justFinished = false) {
  if (automaticWriting !== job || app.dataset.view !== 'writer') return;
  const item = chapter();
  const draft = item.body;
  const next = nextChapter();
  if (story.chapters.slice(story.chapters.indexOf(item) + 1).some(entry => entry.body.trim())) {
    stopAutomaticWriting('已暂停', '后面已有正文，请从最新一章接着创作。');
    return;
  }
  configureRunButton(true, true);
  $('run-status').textContent = justFinished ? '正在规划下一章' : '正在规划章节';
  showWritingCheck('章节规划中', justFinished ? '核对上一章的收束，并决定下一章怎样接。' : '正在读本书设定、已写正文和待回收的钩子。');
  const { signal } = job.controller;
  try {
    const map = writingMapFor(story, item);
    const nextMap = next && writingMapFor(story, next);
    const chapterOutline = readChapterOutline(item.autoOutline);
    const [checkpoint, storyArchive] = await Promise.all([previousCheckpoint(item, draft),
      storyArchiveFor(item, draft, map, job.direction || automaticOutlineText(chapterOutline), nextMap)]);
    signal.throwIfAborted();
    const coverage = verifiedCoverage(checkpoint, chapterOutline);
    const input = writingContext(item, draft, map, '');
    const writtenCharacters = story.chapters.slice(0, story.chapters.indexOf(item) + 1).reduce((total, ch) => total + characterCount(ch.body), 0);
    const direction = bookDirection(story, item, 0, writtenCharacters);
    Object.assign(input, await automaticContext(story, item, direction, job.direction || automaticOutlineText(item.autoOutline)));
    signal.throwIfAborted();
    const response = await fetch('/api/auto-chapter', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify({
        ...input, writingQuality: job.writingQuality, instruction: job.direction, chapterDirection: automaticOutlineText(item.autoOutline),
        bookMap: bookContextFor(story, item, job.direction || automaticOutlineText(item.autoOutline)),
        recentStage: recentStageFor(story, item), automatic: true,
        memory: checkpoint?.result, storyArchive, chapterOutline, beatEvidence: coverage?.beatEvidence,
        verifiedEnding: checkpoint?.length === draft.length ? coverage?.endingEvidence : '',
        writtenCharacters, volumeCount: direction.volumeCount, bookDirection: direction.planner || direction.prompt,
        completed: justFinished || Boolean(checkpoint?.length === draft.length && !checkpoint.stalePlan && checkpoint.result?.chapterComplete),
        next: next && { title: next.title, storyMap: nextMap },
      }),
    });
    const result = await response.json().catch(() => null);
    signal.throwIfAborted();
    if (!response.ok || !result?.plan) throw new Error(result?.message || '没有收到章节计划。');
    const plan = result.plan;
    if (direction.volumeCount && plan.action !== 'pause' && !(plan.action === 'current' && justFinished)) {
      if (result.coverage) plan.coverage = result.coverage;
      const check = (plan.action === 'finish' ? finishCheck : stageCheck)(story, item, plan, direction);
      if (!check.ok) return stopAutomaticWriting('已暂停，待确认', check.reason);
      if (stageBookPlan(story, plan, direction) && plan.action === 'finish') save();
    }
    if (plan.action === 'finish' || plan.action === 'pause' || (plan.action === 'current' && justFinished)) {
      stopAutomaticWriting(plan.action === 'finish' ? '全书已收束' : '已暂停，待确认', plan.reason);
      return;
    }
    let target = item;
    if (plan.action === 'next') {
      target = next || makeChapter(plan.title, story, new Set());
      if (direction.volumeCount) target.volumeId = direction.volumeIds[plan.bookPlan.stage - 1];
      if (next) openWritingChapter(target, true);
      else addWritingChapter(target, true);
    }
    const keepOutline = target === item && canResumeOutline(item, checkpoint, job.direction);
    stageChapter(story, target, plan, job.direction, keepOutline);
    stageBeats(target, plan, keepOutline);
    if (keepOutline) updateBeats(target, result.coverage?.beatEvidence);
    renderPlotTags();
    storyMapUI.renderDock();
    storyMapUI.updateSceneLabel();
    save();
    startWriting('', {
      section: 1, direction: [automaticOutlineText(target.autoOutline), target.autoOutline.authorDirection].filter(Boolean).join('\n\n'),
      wholeChapter: true, savedPrompt: target.prompt, automatic: job, writingQuality: job.writingQuality,
      initialBeatEvidence: keepOutline ? result.coverage?.beatEvidence : [],
    });
  } catch (error) {
    if (!signal.aborted) stopAutomaticWriting('创作已暂停', error instanceof TypeError ? '模型连接中断，已保留正文。' : error.message);
  }
}

function startAutomaticWriting(direction) {
  if (run || draftReplay || automaticWriting || app.dataset.view !== 'writer' || !chapter()) return;
  const latest = story.chapters.findLastIndex(item => item.body.trim());
  if (latest > story.chapters.indexOf(chapter())) openWritingChapter(story.chapters[latest]);
  const job = { direction, writingQuality: normalizeWritingQuality(story.writingQuality), controller: new AbortController() };
  automaticWriting = job;
  if (!navigator.locks) {
    advanceAutomaticWriting(job);
    return;
  }
  configureRunButton(true, true);
  navigator.locks.request(`leafdraft-auto-write:${story.id}`, { ifAvailable: true }, async lock => {
    if (automaticWriting !== job) return;
    if (!lock) {
      stopAutomaticWriting('创作已暂停', '这本小说已在另一个标签页自动创作。');
      return;
    }
    const stopped = new Promise(resolve => job.controller.signal.addEventListener('abort', resolve, { once: true }));
    advanceAutomaticWriting(job);
    await stopped;
  }).catch(() => {
    if (automaticWriting === job) stopAutomaticWriting('创作已暂停', '无法开启此标签页的自动创作，请重试。');
  });
}

function finishChapterAssessment(session, assessment) {
  const { item } = session;
  const conversation = composerConversations.get(item);
  if (conversation) conversation.discussion = null;
  chapterAssessment = { item, draft: item.body, ...assessment };
  if ((session.input?.instruction || isChapterStatusQuestion(session.originalPrompt)) && item.prompt === session.originalPrompt) {
    item.prompt = '';
    prompt.value = '';
  }
  finishWriting(session, '检查完成');
}

function finishComposerDiscussion(session, discussion) {
  const { item } = session;
  const history = composerConversations.get(item)?.history || [];
  composerConversations.set(item, {
    history: [...history, { role: 'user', text: session.originalPrompt }, {
      role: 'assistant', text: [discussion.reply, discussion.direction].filter(Boolean).join('\n\n'),
    }].slice(-10),
    discussion: { ...discussion, draft: item.body },
  });
  if (item.prompt === session.originalPrompt) {
    item.prompt = '';
    prompt.value = '';
  }
  finishWriting(session, '已回复');
}

function reviewSettings(session, actions) {
  const { item, originalPrompt } = session;
  const book = story;
  if (item !== chapter() || item.prompt !== originalPrompt || item.body !== session.draftSnapshot) {
    finishWriting(session, '输入已更新，未修改设定');
    return;
  }
  finishWriting(session, '等待确认设定');
  let preview;
  try { preview = previewActions(book, item, actions); }
  catch (error) {
    $('run-status').textContent = '未修改设定';
    showWritingCheck('请核对设定', error.message, { discussion: true });
    return;
  }
  const dialog = $('settings-review');
  $('settings-review-list').replaceChildren(...preview.lines.map(line => node('li', '', line)));
  dialog.returnValue = '';
  dialog.addEventListener('close', () => {
    if (book !== story || item !== chapter()) return;
    $('run-status').textContent = '未修改设定';
    if (dialog.returnValue !== 'apply') return;
    if (run || backgroundJob?.bookId === story.id || item.prompt !== originalPrompt || item.body !== session.draftSnapshot) {
      toast('稿件已更新，请再次发送指令。');
      return;
    }
    Object.assign(book, preview.bookEdit);
    Object.assign(item, preview.chapterEdit, { prompt: '' });
    if (item.writingReview) item.writingReview.stalePlan = true;
    composerConversations.delete(item);
    renderChapter();
    libraryUI.renderBookIndex();
    showWritingCheck('设定已更新', preview.lines.join('、'));
    save();
  }, { once: true });
  dialog.showModal();
}

function finishRevision(session, revision) {
  const { item } = session;
  if (item.body !== session.draftSnapshot || item.prompt !== session.originalPrompt) {
    finishWriting(session, '输入已更新，重新发送后改稿');
    return;
  }
  const offset = item.body.length - session.input.draft.length;
  const edits = Array.isArray(revision.edits) && revision.edits.map(edit => ({ ...edit, start: edit?.start + offset }));
  const result = applyRevisionEdits(item.body, edits);
  if (!result) throw new Error('改稿位置对不上原文，请重新发送。');
  item.lastRevision = {
    edits: result.undo, note: revision.note, ending: revision.ending,
    review: item.writingReview, pending: item.pendingReview,
  };
  const history = composerConversations.get(item)?.history || [];
  composerConversations.set(item, {
    history: [...history, { role: 'user', text: session.originalPrompt }, { role: 'assistant', text: revision.note }].slice(-10),
  });
  delete item.writingReview;
  delete item.pendingReview;
  rebaseChapterHooks(story, item.id, item.body, result.body);
  item.body = result.body;
  item.prompt = '';
  prompt.value = '';
  editor.textContent = item.body;
  wordCount();
  if (revision.ending) $('paper-scroll').scrollTop = $('paper-scroll').scrollHeight;
  finishWriting(session, '改稿完成');
}

function undoRevision() {
  const item = chapter();
  if (run || draftReplay || !item?.lastRevision) return;
  const { edits, review, pending } = item.lastRevision;
  const result = applyRevisionEdits(item.body, edits);
  if (!result) {
    toast('当前正文已变动，无法定位这次改稿。');
    return;
  }
  delete item.lastRevision;
  if (review) item.writingReview = review;
  if (pending) item.pendingReview = pending;
  chapterAssessment = undefined;
  rebaseChapterHooks(story, item.id, item.body, result.body);
  item.body = result.body;
  editor.textContent = item.body;
  wordCount();
  $('run-status').textContent = '已撤销改稿';
  renderWritingCheck(item);
  configureRunButton(false);
  save();
}

async function checkChapter() {
  const item = chapter();
  if (!item || run || draftReplay || automaticWriting) return;
  const session = { item, controller: new AbortController(), originalPrompt: item.prompt, reviewing: true, checkingChapter: true };
  run = session;
  configureRunButton(true, true);
  $('run-status').textContent = '正在检查本章';
  showWritingCheck('完章检查中', '正在核对正文是否写到本章的收束点。');
  const { signal } = session.controller;
  const draft = item.body;
  try {
    if (!draft.trim()) {
      finishChapterAssessment(session, { status: 'incomplete', reason: '本章还没有正文。' });
      return;
    }
    const storyMap = writingMapFor(story, item);
    const checkpoint = item.writingReview;
    if (checkpoint?.length === draft.length && !checkpoint.stalePlan && checkpoint.result?.chapterComplete === true) {
      const input = writingContext(item, draft, storyMap, '');
      const [digest, settings] = await Promise.all([writingDigest(draft), settingsDigest(input)]);
      signal.throwIfAborted();
      if (checkpoint.digest === digest && checkpoint.settings === settings) {
        finishChapterAssessment(session, { status: 'complete', reason: checkpoint.result.summary });
        return;
      }
    }
    const draftExcerpt = draft.length > 18000;
    const response = await fetch('/api/chapter-assessment', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify({
        title: story.title, genre: story.genre, chapter: item.title, premise: story.premise,
        writingQuality: normalizeWritingQuality(story.writingQuality),
        draft: draftExcerpt ? `${draft.slice(0, 3500)}\n\n〔中段略〕\n\n${draft.slice(-14000)}` : draft,
        draftExcerpt, plots: item.plots, storyMap, bookMap: bookContextFor(story, item, draft.slice(-800)),
      }),
    });
    const result = await response.json().catch(() => null);
    signal.throwIfAborted();
    if (!response.ok || !result?.assessment) throw new Error(result?.message || '没有收到完章判断，请重试。');
    finishChapterAssessment(session, result.assessment);
  } catch (error) {
    if (signal.aborted) return;
    finishWriting(session, '检查本章失败');
    toast(error instanceof TypeError ? '完章检查连接中断，请重试。' : error.message);
  }
}

function beginReview(session) {
  const { item, input } = session;
  const segment = {
    start: session.start, end: item.body.length, plan: session.plan || null,
    automatic: Boolean(input.automatic),
    plotDirection: session.plotDirection,
    chapterSection: input.chapterSection, chapterDirection: input.chapterDirection, chapterOutline: input.chapterOutline,
    writingQuality: input.writingQuality,
  };
  item.pendingReview = segment;
  if (item.prompt === session.originalPrompt) {
    item.prompt = '';
    prompt.value = '';
  }
  queueSave();
  if (cloud && session.cloudRun) {
    session.cloudSettled = cloud.settle(session.cloudRun, session.visible || 0, library, false);
  }
  checkSegment(session, segment);
}

// The standalone editor streams into the page before review. Always compare
// the new passage to the unmodified prefix, never to itself.
function localHistory(item, draft) {
  const index = story.chapters.indexOf(item);
  const chapter = { ...item, body: draft };
  const book = { ...story, chapters: story.chapters.slice() };
  book.chapters[index] = chapter;
  const written = book.chapters.slice(0, index + 1).reduce((n, ch) => n + characterCount(ch.body), 0);
  return { index, book, chapter, direction: bookDirection(book, chapter, 0, written) };
}

async function checkSegment(session, segment) {
  const { item, input } = session;
  clearInterval(session.timer);
  session.reviewing = true;
  configureRunButton(true, true);
  $('run-status').textContent = '正在核对本节';
  showWritingCheck('小节核对中', segment.plan?.goal || '检查新增正文和本章设定是否一致。');
  const { signal } = session.controller;
  const draft = item.body;
  try {
    if (session.cloudSettled) await session.cloudSettled;
    signal.throwIfAborted();
    const passage = draft.slice(segment.start, segment.end);
    const before = segment.automatic && localHistory(item, draft.slice(0, segment.start));
    if (before) Object.assign(input, await automaticContext(before.book, before.chapter, before.direction,
      [passage, segment.plan?.goal, input.chapterDirection].join('\n')));
    const response = await fetch('/api/review', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify({ ...input, instruction: '', companionDirection: '', references: [], plan: segment.plan, segment: passage }),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result?.review?.summary || !Array.isArray(result.review.issues)) {
      throw new Error(result?.message || '没有收到完整核对结果。');
    }
    const digest = await writingDigest(draft);
    if (run !== session || signal.aborted || item.body !== draft) return;
    const review = result.review;
    if (before) auditCandidate(before.book.chapters, before.index, passage, result);
    if (segment.automatic || input.memory?.ledger) {
      review.ledger = mergeLedger(input.memory?.ledger, review.issues.length ? [] : review.ledger, draft);
    }
    review.storyNotes = mergeStoryNotes(input.memory?.storyNotes, review.storyNotes);
    if (!review.issues.length) {
      const hooks = applyReviewedHooks(story, item, segment.start, segment.end, result.hookChanges);
      const changed = segment.automatic && applyEvolution(story, item, segment.start, segment.end, result.evolution);
      recordSection(item, segment.plotDirection, input, segment.plan, segment.start, segment.end, review);
      if (hooks || changed) libraryUI.renderBookIndex();
      if (segment.automatic) {
        input.storyMap = writingMapFor(story, item);
        storyMapUI.renderDock();
        storyMapUI.updateSceneLabel();
      }
      if (hooks) input.hooks = hooksForWriting(story, item);
    }
    const settings = await settingsDigest(input);
    if (run !== session || signal.aborted) return;
    item.writingReview = {
      length: draft.length, digest, settings, result: review,
      outlineKey: input.chapterOutline ? outlineKey(input.chapterOutline) : '',
    };
    delete item.pendingReview;
    const progress = session.progress;
    const promptUnchanged = progress?.savedPrompt === undefined ? !item.prompt.trim() : item.prompt === progress.savedPrompt;
    const needsNext = progress?.wholeChapter && !session.plan?.stopAfterSection && promptUnchanged && !review.issues.length && !review.chapterComplete;
    const reachedLimit = needsNext && progress.section >= chapterSectionLimit;
    const status = review.issues.length ? '核对完成，需确认' : review.chapterComplete ? '本章已写完'
      : reachedLimit ? '已暂停，待确认本章收束点' : '本节已核对';
    const stillHere = chapter() === item && app.dataset.view === 'writer';
    const writeMore = stillHere && needsNext && !reachedLimit;
    const nextAutomatically = stillHere && progress?.automatic && promptUnchanged && review.chapterComplete && !review.issues.length;
    finishWriting(session, status, false, Boolean(progress?.automatic && (writeMore || nextAutomatically)));
    if (nextAutomatically) {
      advanceAutomaticWriting(progress.automatic, true);
    } else if (writeMore) {
      startWriting('', { ...progress, section: progress.section + 1 });
    }
  } catch (error) {
    if (run !== session || signal.aborted) return;
    segment.message = error instanceof TypeError ? '核对连接中断，正文已保留。' : error.message;
    finishWriting(session, '核对失败，正文已保留');
  }
}

async function retryReview() {
  const item = chapter();
  const segment = item?.pendingReview;
  if (run || automaticWriting || !segment || segment.end !== item.body.length) return;
  chapterAssessment = undefined;
  const draft = item.body.slice(0, segment.start);
  const storyMap = writingMapFor(story, item);
  const input = writingContext(item, draft, storyMap, '', '');
  if (segment.plotDirection) Object.assign(input, { plots: segment.plotDirection.plots, plotReason: segment.plotDirection.reason,
    references: item.lastReferences?.references });
  input.writingQuality = segment.writingQuality || input.writingQuality;
  input.chapterSection = segment.chapterSection || 0;
  input.chapterDirection = segment.chapterDirection || '';
  input.chapterOutline = readChapterOutline(segment.chapterOutline);
  if (segment.automatic) Object.assign(input, {
    automatic: true, authorDirection: item.autoOutline?.authorDirection,
    proposals: pendingProposals(story, item), bookMap: bookContextFor(story, item, input.chapterDirection),
  });
  const session = { item, input, controller: new AbortController(), settingsSnapshot: JSON.stringify(storyMap), reviewing: true };
  run = session;
  configureRunButton(true, true);
  $('run-status').textContent = '正在核对本节';
  $('retry-review').hidden = true;
  try {
    const [checkpoint, storyArchive] = await Promise.all([
      previousCheckpoint(item, draft), storyArchiveFor(item, draft, storyMap, input.chapterDirection),
    ]);
    input.memory = checkpoint?.result;
    input.storyArchive = storyArchive;
    input.beatEvidence = verifiedCoverage(checkpoint, input.chapterOutline)?.beatEvidence;
    if (run === session) checkSegment(session, segment);
  } catch {
    if (run === session) finishWriting(session, '核对暂时无法开始');
  }
}

async function startWriting(companionDirection = '', progress) {
  const item = chapter();
  if (!item || run || draftReplay || backgroundJob?.bookId === story.id) return;
  if (automaticWriting && progress?.automatic !== automaticWriting) return;
  progress ??= { section: 1, direction: '', wholeChapter: item.writeWholeChapter === true };
  chapterAssessment = undefined;
  const storyMap = writingMapFor(story, item);
  const draft = item.body;
  const preservePrompt = progress.savedPrompt !== undefined || Boolean(companionDirection);
  const instruction = preservePrompt ? '' : item.prompt.trim();
  const input = writingContext(item, draft, storyMap, instruction, companionDirection);
  progress.writingQuality ??= input.writingQuality;
  input.writingQuality = progress.writingQuality;
  input.chapterSection = progress.wholeChapter ? progress.section : 0;
  input.chapterDirection = progress.direction;
  input.chapterOutline = progress.automatic ? readChapterOutline(item.autoOutline) : null;
  if (progress.automatic) Object.assign(input, {
    automatic: true, proposals: pendingProposals(story, item), bookMap: bookContextFor(story, item, input.chapterDirection),
  });
  if (input.automatic) {
    input.beatEvidence = progress.initialBeatEvidence && progress.section === 1 ? progress.initialBeatEvidence :
      verifiedCoverage(item.writingReview, input.chapterOutline)?.beatEvidence;
    const selection = selectDirection(input);
    input.plots = selection.plots;
    input.plotReason = selection.reason;
    renderPlotTags(selection);
  }
  const session = {
    item, originalPrompt: preservePrompt ? null : item.prompt, queue: [], next: 0, output: document.createTextNode(''),
    started: false, done: false, error: '', controller: new AbortController(),
    routing: Boolean(instruction),
    input, progress, useKnowledge: story.useKnowledge, start: draft.length, draftSnapshot: draft, settingsSnapshot: JSON.stringify(storyMap),
  };
  run = session;
  configureRunButton(true);
  $('run-status').textContent = session.routing ? '正在理解你的消息' : '正在准备续写';
  if (progress.automatic) showAutomaticOutline(item);
  else showWritingCheck();
  const { plots, previous } = input;
  const scene = storyMap.activeScene;
  const targets = [...plots, scene?.name, scene?.place, ...storyMap.characters.map(person => person.name)].filter(Boolean);
  const { signal } = session.controller;
  session.timer = setInterval(() => pumpWriting(session), 22);
  try {
    let packets;
    if (cloud) {
      await cloud.flush(library);
      signal.throwIfAborted();
      const remote = await cloud.start(story, item, 'segment', { ...input, history: composerConversations.get(item)?.history || [] });
      session.cloudRun = remote.id;
      if (signal.aborted) {
        await cloud.settle(remote.id, 0, library, true);
        return;
      }
      packets = cloudModule.runPackets(remote.id, signal);
    } else {
      await knowledgeReady;
      signal.throwIfAborted();
      const [references, checkpoint, key, storyArchive] = await Promise.all([
        session.useKnowledge ? retrieve([...bookSources(), ...catalogReferences.values()],
          `${story.genre} ${instruction || companionDirection || progress.direction} ${targets.join(' ')}`,
          `${item.title}\n${draft.trim() || previous}`, signal, plots, new Set(story.referenceIds || [])) : [],
        previousCheckpoint(item, draft),
        settingsDigest(input),
        storyArchiveFor(item, draft, storyMap, instruction || companionDirection || progress.direction),
      ]);
      signal.throwIfAborted();
      if (input.automatic) {
        const before = localHistory(item, draft);
        Object.assign(input, await automaticContext(before.book, before.chapter, before.direction, progress.direction));
        signal.throwIfAborted();
      }
      input.references = references;
      input.memory = checkpoint?.result;
      input.storyArchive = storyArchive;
      input.beatEvidence = (progress.section === 1 ? progress.initialBeatEvidence : undefined)
        ?? verifiedCoverage(checkpoint, input.chapterOutline)?.beatEvidence;
      if (!instruction && !companionDirection && !(progress.automatic && progress.section === 1) && checkpoint?.length === draft.length
        && checkpoint.settings === key && !checkpoint.stalePlan && !checkpoint.result.issues.length && !checkpoint.result.chapterComplete) {
        input.suggestedPlan = checkpoint.result.next;
      }
      const response = await fetch('/api/generate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
        body: JSON.stringify(instruction ? {
          ...input, history: composerConversations.get(item)?.history || [],
          bookMap: bookContextFor(story, item, instruction),
        } : input),
      });
      if (!response.ok) {
        const problem = await response.json().catch(() => null);
        throw new Error(problem?.message || '无法发起续写，请稍后再试。');
      }
      if (!response.body) throw new Error('没有收到续写正文。');
      packets = streamPackets(response.body);
    }
    let completed = false;
    for await (const packet of packets) {
      if (run !== session || signal.aborted) return;
      if (packet.mode) setMode(packet);
      if (packet.references) input.references = packet.references;
      if (packet.assessment && !session.plan) {
        if (progress.automatic && packet.assessment.status === 'complete') {
          finishWriting(session, '本章已到收束点', false, true);
          advanceAutomaticWriting(progress.automatic, true);
        } else finishChapterAssessment(session, packet.assessment);
        return;
      }
      if (packet.discussion && session.routing && !session.plan) {
        finishComposerDiscussion(session, packet.discussion);
        return;
      }
      if (packet.settings && session.routing && !session.plan) {
        reviewSettings(session, packet.settings);
        return;
      }
      if (packet.phase === 'revising' && session.routing && !session.plan) {
        session.revising = true;
        $('run-status').textContent = '正在修改正文';
      }
      if (packet.revision && session.revising && !session.plan) {
        finishRevision(session, packet.revision);
        return;
      }
      if (packet.phase === 'planning') $('run-status').textContent = '正在规划本节';
      if (packet.plan) {
        if (session.routing && item.prompt !== session.originalPrompt) {
          finishWriting(session, '输入已更新，重新发送后继续');
          return;
        }
        const conversation = composerConversations.get(item);
        if (conversation) conversation.discussion = null;
        session.plan = packet.plan;
        if (packet.plotDirection) {
          session.plotDirection = packet.plotDirection;
          input.plots = packet.plotDirection.plots;
          input.plotReason = packet.plotDirection.reason;
          renderPlotTags({ ...packet.plotDirection, goal: packet.plan.goal }, { phase: '正在写作' });
        }
        if (packet.scope === 'chapter' || packet.scope === 'section') progress.wholeChapter = packet.scope === 'chapter';
        else if (packet.plan.stopAfterSection) progress.wholeChapter = false;
        if (typeof packet.chapterDirection === 'string') progress.direction = packet.chapterDirection;
        input.chapterDirection = progress.direction;
        input.chapterSection = progress.wholeChapter ? progress.section : 0;
        session.routing = false;
        configureRunButton(true);
        const screen = $('paper-scroll');
        screen.scrollTop = screen.scrollHeight;
        const notes = [...(packet.plan.steps || []), ...(packet.plan.constraints || []), packet.plan.hold,
          progress.automatic && `章末 · ${item.autoOutline.ending}`].filter(Boolean);
        showWritingCheck('本节目标', packet.plan.goal, { notes });
        $('run-status').textContent = progress.wholeChapter ? `正在写第 ${progress.section} 节` : '正在写这一段';
      }
      if (packet.phase === 'refining') $('run-status').textContent = '匠写 · 正在审校本节安排';
      if (packet.phase === 'writing' && !packet.plan) $('run-status').textContent = '审校完成，正在准备正文';
      if (packet.text) {
        if (!session.plan) throw new Error('没有收到有效的续写计划。');
        session.queue.push(...Array.from(packet.text));
      }
      if (packet.message) throw new Error(packet.message);
      if (packet.done) completed = true;
    }
    if (!completed) throw new Error('续写连接提前结束，已保留生成内容。');
  } catch (error) {
    if (!signal.aborted) session.error = error instanceof TypeError ? '模型连接中断，请刷新后重试。' : error.message;
  } finally {
    session.done = true;
  }
}

function toggleWriting() {
  if (draftReplay) { finishDraftReplay(); return; }
  if (backgroundJob?.bookId === story.id) { pauseBackground(); return; }
  if (automaticWriting) { stopAutomaticWriting('已暂停，可修改方向后继续'); return; }
  if (run) {
    const status = run.revising ? '改稿已取消' : run.routing ? '发送已取消' : run.checkingChapter ? '检查已取消'
      : run.reviewing ? '核对已暂停，正文已保留' : '已暂停，可修改指令后继续';
    finishWriting(run, status, true);
    return;
  }
  if ($('write-button').disabled) return;
  if (shouldCheckChapter(chapter())) checkChapter();
  else startWriting();
}

function confirmWritingDirection() {
  const discussion = currentComposerDiscussion(chapter());
  if (app.dataset.view === 'writer' && discussion?.direction) startWriting(discussion.direction);
}

function openTextDialog() {
  const dialog = $('text-dialog');
  $('dialog-title').textContent = '编辑小说名';
  $('dialog-label').textContent = '小说名';
  $('dialog-text').value = story.title;
  $('dialog-text').setCustomValidity('');
  dialog.showModal();
  $('dialog-text').focus();
  $('dialog-text').select();
}

function exportStory() {
  const text = manuscriptText(story);
  const url = URL.createObjectURL(new Blob(['\ufeff', text], { type: 'text/plain;charset=utf-8' }));
  const download = node('a');
  download.href = url;
  download.download = `${story.title.replace(/[\\/:*?"<>|]/g, '_')}.txt`;
  download.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  toast('已导出整部小说');
}

async function downloadWorkspace() {
  try {
    let data;
    if (cloud) {
      await cloud.flush(library);
      data = await cloud.request('/api/v1/workspace-export');
    } else {
      const saved = await readSources();
      data = { format: 'leafdraft-workspace-v1', library, sources: saved };
    }
    const archive = structuredClone(data);
    for (const book of archive.library.books) delete book.incomingDraftDigests;
    const url = URL.createObjectURL(new Blob([JSON.stringify(archive)], { type: 'application/json' }));
    const link = node('a');
    link.href = url;
    link.download = '码字熊工作区.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast('工作区已导出');
  } catch (error) {
    if (cloud) {
      const url = URL.createObjectURL(new Blob([JSON.stringify({ format: 'leafdraft-workspace-v1', library, sources: [] })], { type: 'application/json' }));
      const link = node('a');
      link.href = url;
      link.download = '码字熊本机待同步书稿.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      toast('已下载本机当前书稿');
    } else toast(error.message || '工作区导出失败。');
  }
}

async function checkBackgroundJob(bookId, quiet = false) {
  if (!cloud || run || draftReplay || backgroundJob?.bookId === bookId || checkingBooks.has(bookId)) return;
  checkingBooks.add(bookId);
  try {
    const { runs } = await cloud.runs(bookId);
    if (story.id !== bookId || app.dataset.view !== 'writer' || run || draftReplay || backgroundJob?.bookId === bookId) return;
    const active = runs.find(item => item.kind === 'auto' && ['queued', 'running'].includes(item.state));
    if (active) attachBackground({ id: active.id, bookId, checkpoint: active.checkpoint, chapterId: active.chapterId,
      cursor: active.sequence, targetWords: active.checkpoint?.targetWords });
    if (quiet) return;
    const held = runs.find(item => item.kind === 'segment' && ['running', 'queued', 'awaiting_commit'].includes(item.state));
    if (held && !run) {
      showWritingCheck('有一节续写等待确认', '可以查看服务端已经收到的候选正文。');
      $('release-cloud-run').hidden = false;
      $('release-cloud-run').dataset.run = held.id;
    } else $('release-cloud-run').hidden = true;
  } catch { /* Retry when the connection comes back. */ }
  finally { checkingBooks.delete(bookId); }
}

// Joining a run that another tab started can skip many chapterPlanned events.
// Update the whole directory once. Follow only from the old tail, so reading
// or editing an earlier chapter never moves the author away from it.
async function catchUpWriting(job, followTail) {
  const here = chapter();
  const tracking = here === story.chapters.at(-1) || follow.watching(job.bookId, here?.id);
  const revision = here?._revision;
  const book = await cloud.refreshBook(library, job.bookId);
  if (backgroundJob !== job || book !== story || app.dataset.view !== 'writer') return;
  const target = story.chapters.find(item => item.id === job.chapterId);
  if (here === chapter() && !cloud.hasLocalEdits(library, job.bookId, here?.id)) {
    if (followTail && tracking && target && here !== target && !document.querySelector('dialog[open]')) {
      followChapter(target.id);
      return;
    }
    if (here?._revision !== revision) renderChapter();
  }
  updateChapterKicker();
  updateBreadcrumb();
  libraryUI.renderBookIndex();
  renderChapterList();
  configureRunButton(true, true);
}

function followChapter(id) {
  // A novel may advance thousands of times without a user navigation.
  // Keep Back useful and replace only the current writer entry.
  story.active = id;
  follow.record(story.id, id);
  renderedChapter = null;
  changeView('writer', false);
  history.replaceState({}, '', `#book/${story.id}/chapter/${id}`);
}

async function attachBackground(job) {
  if (backgroundJob?.id === job.id) return;
  backgroundJob?.controller.abort();
  job.controller = new AbortController();
  backgroundJob = job;
  configureRunButton(true, true);
  $('run-status').textContent = '后台创作中';
  let note = '';
  let progress = job.checkpoint || {};
  function showWait(time) {
    if (story.id !== job.bookId) return;
    const next = new Date(time).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    $('run-status').textContent = '等待额度恢复';
    showWritingCheck('等待自动恢复', '达到码字熊的每日调用上限，预计 ' + next + ' 继续。可随时暂停。');
  }
  function showRetry({ retryAt, timeoutRetries }) {
    if (story.id !== job.bookId || !retryAt) return;
    const at = new Date(retryAt).toLocaleTimeString('zh-CN', { hour12: false });
    $('run-status').textContent = '超时，准备重试';
    showWritingCheck('已保留正文', `本机模型响应超时，预计 ${at} 自动重试（${timeoutRetries}/2）。`);
  }
  try {
    if (job.chapterId && !job.startedHere) {
      await catchUpWriting(job, true);
      if (backgroundJob !== job) return;
      if (story.id === job.bookId) $('run-status').textContent = '后台创作中';
    }
    if (story.id === job.bookId && chapter()?.id === job.chapterId) {
      follow.record(story.id, job.chapterId);
      // A previous run's error may still be on screen after a reconnect.
      if ($('writing-check-title').textContent === '后台创作') renderWritingCheck(chapter());
    }
    if (progress.resumeAt) showWait(progress.resumeAt);
    if (progress.retryAt) showRetry(progress);
    const result = await cloudModule.events(job.id, async packet => {
      if (backgroundJob !== job) return;
      if (packet.resumeAt) showWait(packet.resumeAt);
      if (packet.retryAt) showRetry(packet);
      if (packet.started && story.id === job.bookId &&
          ['超时，准备重试', '等待额度恢复'].includes($('run-status').textContent)) {
        $('run-status').textContent = '后台创作中';
        renderWritingCheck(chapter());
      }
      if (story.id === job.bookId && packet.chapterId === chapter()?.id && packet.plotDirection) {
        const phase = { writing: '正在写作', reviewing: '正在核对', rewriting: '正在重写' }[packet.phase] || '正在规划';
        $('run-status').textContent = phase;
        renderPlotTags({ ...packet.plotDirection, goal: packet.goal }, { ...progress, phase,
          writtenCharacters: progress.written, targetCharacters: job.targetWords || progress.targetWords });
        if (packet.goal) showWritingCheck('本节目标', packet.goal);
      }
      if (packet.message) note = packet.message;
      if (packet.text && packet.review?.issues?.length) note += `\n\n候选正文\n${packet.text}`;
      if (packet.chapterSaved || packet.chapterPlanned) {
        const previous = job.chapterId;
        const id = packet.chapterSaved || packet.chapterPlanned;
        const updated = await cloud.refresh(library, job.bookId, id);
        if (backgroundJob !== job || !updated) return;
        job.chapterId = id;
        if (story.id !== job.bookId || app.dataset.view !== 'writer') return;
        const current = chapter()?.id;
        const canFollow = current === previous && !cloud.hasLocalEdits(library, job.bookId, current)
          && !document.querySelector('dialog[open]');
        if (packet.chapterPlanned && canFollow && story.chapters.some(item => item.id === id)) {
          followChapter(id);
          if (packet.plotDirection) renderPlotTags(packet.plotDirection, { ...progress, phase: '已规划',
            writtenCharacters: progress.written, targetCharacters: job.targetWords || progress.targetWords });
        } else if (current === packet.chapterSaved && !cloud.hasLocalEdits(library, job.bookId, current)) {
          const paper = $('paper-scroll');
          const top = paper.scrollTop;
          const atBottom = paper.scrollHeight - paper.clientHeight - top < 24;
          renderChapter();
          paper.scrollTop = atBottom ? paper.scrollHeight : top;
        }
        libraryUI.renderBookIndex();
        renderChapterList();
        configureRunButton(true, true);
      }
      if (story.id === job.bookId && packet.progress) {
        progress = packet.progress;
        const target = job.targetWords || progress.targetWords;
        $('run-status').textContent = target ? `全书 ${progress.written.toLocaleString('zh-CN')} / ${target.toLocaleString('zh-CN')} 字`
          : `已新增 ${progress.characters.toLocaleString('zh-CN')} 字`;
      }
    }, job.controller.signal, job.cursor);
    if (backgroundJob !== job) return;
    if (result?.state === 'conflict') {
      await catchUpWriting(job, false);
      if (backgroundJob !== job) return;
      note = cloud.hasLocalEdits(library, job.bookId)
        ? '检测到另一处修改。本机编辑已保留，请对照章节历史后再继续。'
        : '已同步云端最新章节。请核对内容，再点「自动创作」接着写。';
    }
    if (story.id === job.bookId) {
      $('run-status').textContent = result?.checkpoint?.completedBook ? '全书已完结' :
        result?.state === 'complete' ? '本次创作已完成' :
        result?.state === 'conflict' ? '版本变更，已暂停' :
        result?.state === 'paused' ? '后台创作已暂停' : '后台创作已停止';
      if (note || result?.error) showWritingCheck('后台创作', note || result.error, { discussion: Boolean(note.includes('候选正文')) });
    }
  } catch (error) {
    if (!job.controller.signal.aborted && story.id === job.bookId) {
      $('run-status').textContent = '正在重新连接';
      toast(error.message || '正在重新连接创作任务。');
    }
  } finally {
    if (backgroundJob === job) {
      backgroundJob = null;
      configureRunButton(Boolean(run || automaticWriting));
      if (story.id === job.bookId && chapter()) renderPlotTags();
    }
  }
}

async function startBackground(direction) {
  if (!cloud || run || backgroundJob?.bookId === story.id || !chapter()) return;
  const book = story;
  const index = book.chapters.findLastIndex(item => item.body.trim());
  const item = index > book.chapters.indexOf(chapter()) ? book.chapters[index] : chapter();
  $('auto-write').disabled = true;
  try {
    await cloud.flush(library);
    const wholeBook = $('auto-write-whole').checked;
    const targetWords = wholeBook ? Math.round(Number($('auto-write-target').value) * 10000) : 0;
    const job = await cloud.start(book, item, 'auto', { instruction: direction, writingQuality: book.writingQuality }, {
      wholeBook, targetWords,
      maxChapters: $('auto-write-chapters').value,
      maxChars: $('auto-write-characters').value,
    });
    attachBackground({ id: job.id, bookId: book.id, chapterId: item.id, startedHere: true, targetWords });
  } catch (error) {
    if (error.details?.runId) await checkBackgroundJob(book.id);
    toast(error.message);
  } finally {
    $('auto-write').disabled = false;
  }
}

async function pauseBackground() {
  const job = backgroundJob;
  if (!job) return;
  try {
    await cloud.settle(job.id, 0, library, true);
    $('run-status').textContent = '后台创作已暂停';
  } catch (error) { toast(error.message); }
}

function bindWorkspaceControls() {
  const toggle = $('workspace-menu-toggle');
  const menu = $('workspace-menu-list');
  function showMenu(open) {
    menu.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  }
  toggle.addEventListener('click', () => showMenu(menu.hidden));
  const closeOutside = event => {
    if (!menu.hidden && !toggle.parentElement.contains(event.target)) showMenu(false);
  };
  document.addEventListener('click', closeOutside);
  document.addEventListener('focusin', closeOutside);
  toggle.parentElement.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !menu.hidden) {
      showMenu(false);
      toggle.focus();
    }
  });
  menu.addEventListener('click', event => {
    if (event.target.closest('button')) showMenu(false);
  });
  $('export-workspace').addEventListener('click', downloadWorkspace);
  if (!cloud) return;
  for (const name of document.querySelectorAll('.workspace-name')) {
    name.textContent = name.title = cloud.user.username || cloud.user.email || '我的书房';
  }
  $('workspace-mode').hidden = true;
  if (cloud.user.isAdmin) {
    $('workspace-admin').hidden = false;
    $('workspace-admin').addEventListener('click', () => window.open('/admin.html', '_blank', 'noopener'));
  }
  mountModelSettings({ cloud, setMode, toast, setupDrawer });
  $('import-workspace').hidden = false;
  $('logout-workspace').hidden = false;
  $('auto-write-limits').hidden = false;
  $('auto-write-description').textContent = 'AI 会逐节选词、写作、核对，更新人物和情节。关闭页面后仍会继续，你可以随时暂停。';
  $('import-workspace').addEventListener('click', () => $('workspace-file').click());
  const logout = async () => {
    try {
      try { await cloud.flush(library); }
      catch { await cloud.stage(library); }
      await cloud.request('/api/v1/auth/logout', { method: 'POST', body: {} });
      history.replaceState({}, '', '/');
      location.reload();
    } catch (error) { toast(error.message); }
  };
  $('logout-workspace').addEventListener('click', logout);
  refreshPoints = cloudModule.mountPoints(cloud, logout);
  $('workspace-file').addEventListener('change', async event => {
    const file = event.currentTarget.files[0];
    event.currentTarget.value = '';
    if (!file) return;
    const status = $('workspace-status');
    status.textContent = '正在迁移并校验书稿…';
    try {
      if (file.size > 30 * 1024 * 1024) throw new Error('此迁移包超过 30 MB。');
      const data = JSON.parse(await file.text());
      const report = await cloud.request('/api/v1/imports', { method: 'POST', body: data });
      sessionStorage.setItem('leafdraft-import-report', `已迁移 ${report.books.length} 本书、${report.books.reduce((sum, book) => sum + book.chapters, 0)} 章及 ${report.sources} 份资料。`);
      if (location.hash) history.replaceState({}, '', '/');
      location.reload();
    } catch (error) { status.textContent = error.message; }
  });
  const report = sessionStorage.getItem('leafdraft-import-report');
  if (report) {
    $('workspace-status').textContent = report;
    sessionStorage.removeItem('leafdraft-import-report');
  }
  $('release-cloud-run').addEventListener('click', async event => {
    const target = event.currentTarget;
    try {
      let task = await cloud.request(`/api/v1/writing-runs/${target.dataset.run}`);
      if (['running', 'queued'].includes(task.state)) {
        await cloud.settle(task.id, 0, library, true);
        task = await cloud.request(`/api/v1/writing-runs/${task.id}`);
      }
      candidateTarget = task;
      $('cloud-candidate-text').textContent = task.candidate || '本轮还没有收到可用的正文。';
      $('keep-candidate').hidden = task.state !== 'awaiting_commit' || !task.candidate || chapter()?.id !== task.chapterId;
      $('cloud-candidate').showModal();
    } catch (error) { toast(error.message); }
  });
  $('discard-candidate').addEventListener('click', async () => {
    if (!candidateTarget) return;
    try {
      await cloud.settle(candidateTarget.id, 0, library, true);
      $('cloud-candidate').close();
      $('release-cloud-run').hidden = true;
    } catch (error) { toast(error.message); }
  });
  $('keep-candidate').addEventListener('click', async () => {
    if (!candidateTarget) return;
    try {
      await cloud.settle(candidateTarget.id, candidateTarget.candidate.length, library, false, true);
      $('cloud-candidate').close();
      $('release-cloud-run').hidden = true;
      renderChapter();
      save();
    } catch (error) { toast(error.message); }
  });
  $('chapter-history').addEventListener('click', async () => {
    const book = story;
    const item = chapter();
    if (!item || run || backgroundJob?.bookId === book.id) return;
    const list = $('history-list');
    list.textContent = '正在读取版本…';
    $('history-preview').hidden = true;
    $('restore-version').hidden = true;
    versionTarget = null;
    $('history-dialog').showModal();
    try {
      await cloud.flush(library);
      const { revisions } = await cloud.versions(book.id, item.id);
      const label = { edit: '手动保存', ai: 'AI 写入', import: '导入稿件', restore: '恢复版本' };
      list.replaceChildren(...revisions.map(revision => {
        const entry = button('', 'revision-entry');
        entry.append(iconNode('history'), node('strong', '', '版本 ' + revision.revision),
          node('span', '', label[revision.source] || '保存稿件'),
          node('time', '', new Date(revision.createdAt).toLocaleString('zh-CN')), iconNode('chevron-right'));
        entry.addEventListener('click', async () => {
          list.querySelector('[aria-current]')?.removeAttribute('aria-current');
          entry.setAttribute('aria-current', 'true');
          $('restore-version').hidden = true;
          versionTarget = null;
          const preview = $('history-preview');
          preview.textContent = '正在读取正文…';
          preview.hidden = false;
          try {
            const version = await cloud.version(book.id, item.id, revision.revision);
            if (!entry.isConnected || !entry.hasAttribute('aria-current')) return;
            versionTarget = { book, item, revision: revision.revision };
            preview.textContent = version.body || '此版本没有正文';
            preview.scrollTop = 0;
            $('restore-version').hidden = false;
          } catch (error) {
            if (entry.isConnected && entry.hasAttribute('aria-current')) preview.textContent = error.message;
          }
        });
        return entry;
      }));
      if (!revisions.length) list.textContent = '保存正文后会出现版本。';
    } catch (error) { list.textContent = error.message; }
  });
  $('restore-version').addEventListener('click', async () => {
    if (!versionTarget) return;
    const { book, item, revision } = versionTarget;
    try {
      Object.assign(item, await cloud.restore(book, item, revision));
      $('history-dialog').close();
      if (chapter() === item) renderChapter();
      save();
      toast('已恢复，原稿仍在版本历史中');
    } catch (error) { toast(error.message); }
  });
  window.addEventListener('online', save);
}

hydrateIcons(document);
const storyMapUI = mountStoryMap({
  getStory: () => story, chapter, queueSave, toast,
  onSettingsChange() {
    const item = chapter();
    if (!item) return;
    chapterAssessment = undefined;
    const discussion = currentComposerDiscussion(item);
    if (discussion) discussion.direction = '';
    if (item.writingReview) item.writingReview.stalePlan = true;
    if (automaticWriting) stopAutomaticWriting('章节设定已更新，创作已暂停');
    if (run?.checkingChapter) finishWriting(run, '设定已更新，请重新检查本章');
    else if (run && JSON.stringify(writingMapFor(story, run.item)) !== run.settingsSnapshot) {
      finishWriting(run, '章节设定已更新，续写已暂停');
    } else if (!run && !draftReplay) {
      renderWritingCheck(item);
      configureRunButton(false);
    }
  },
});
const catalogUI = mountReadingCatalog({
  getBook: () => story,
  saveSelection() { queueSave(); renderReferences(); renderSources(); },
});
const companionUI = mountBookCompanion({
  getChapter: chapter,
  beforeOpen: storyMapUI.closePreview,
  queueSave,
  contextFor(item, question) {
    const draft = item.body.length <= 16000 ? item.body : `${item.body.slice(0, 2800)}\n\n〔中段省略〕\n\n${item.body.slice(-13200)}`;
    return {
      title: story.title, genre: story.genre, premise: story.premise, chapter: item.title,
      writingQuality: normalizeWritingQuality(story.writingQuality),
      draft, plots: item.plots, previous: previousWriting(item), storyMap: writingMapFor(story, item),
      bookMap: bookContextFor(story, item, question || draft.slice(-600)),
    };
  },
  onConfirmWriting(direction) {
    if (run || automaticWriting || draftReplay || app.dataset.view !== 'writer' || !chapter()) return false;
    startWriting(direction);
    return true;
  },
});
const hookUI = mountBookHooks({
  getBook: () => story,
  getChapter: chapter,
  isWriter: () => app.dataset.view === 'writer',
  isBusy: () => Boolean(run || automaticWriting || draftReplay),
  openChapter: openWritingChapter,
  onChange() {
    queueSave();
    hookUI.refresh();
    libraryUI.renderBookIndex();
    if (app.dataset.view === 'book') libraryUI.renderBook();
  },
  toast,
});
const libraryUI = mountLibrary({
  getBook: () => story, getBooks: () => library.books, queueSave, syncBook: updateBreadcrumb,
  openBookGraph: storyMapUI.openBookGraph, openChapter: openWritingChapter,
  bookHooks: hookUI,
  openSetting: target => changeView('book', true, target),
  characterCount,
  openBook: (id, view = 'book') => { selectBook(library.books.find(book => book.id === id)); changeView(view); },
  async createBook(book) {
    library.books.unshift(book);
    selectBook(book);
    save();
    await openBookAnimation(book);
    changeView('book');
  },
  addedChapter: addWritingChapter,
});
$('term-count').textContent = plotTerms.length;
$('brain-count').textContent = plotTerms.length;
$('idea-category').replaceChildren(...['全部分类', ...plotGroups.map(group => group.name)].map((name, index) => {
  const item = node('option', '', name);
  item.value = index ? name : '';
  return item;
}));
bindWorkspaceControls();
app.removeAttribute('data-booting');
applyLocation();
save();
if (!cloud) fetch('/api/status').then(response => response.json()).then(setMode).catch(() => {});

window.addEventListener('popstate', applyLocation);
if (cloud) {
  const reconnect = () => {
    if (!document.hidden && app.dataset.view === 'writer' && !backgroundJob && !run && !draftReplay) {
      checkBackgroundJob(story.id, true);
    }
  };
  document.addEventListener('visibilitychange', reconnect);
  window.addEventListener('online', reconnect);
  window.addEventListener('pageshow', event => { if (event.persisted) reconnect(); });
  setInterval(reconnect, 15000);
  $('follow-writing').addEventListener('click', () => {
    if (backgroundJob?.bookId !== story.id) return;
    const latest = story.chapters.find(item => item.id === backgroundJob.chapterId);
    if (latest) openWritingChapter(latest);
  });
}
window.addEventListener('pagehide', () => {
  if (automaticWriting) stopAutomaticWriting('已暂停');
  if (cloud && run?.cloudRun && !run.cloudSettled) {
    cloud.stage(library).catch(() => {});
    fetch(`/api/v1/writing-runs/${run.cloudRun}/pause`, { method: 'POST', keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operationId: crypto.randomUUID(), visible: run.visible || 0 }) }).catch(() => {});
  } else if (saveTimer) save();
});
$('mobile-menu').addEventListener('click', () => setupDrawer(app.dataset.drawer === 'nav' ? '' : 'nav'));
const sidebarToggle = $('sidebar-toggle');
function setSidebar(collapsed) {
  app.dataset.sidebar = collapsed ? 'collapsed' : 'open';
  const label = collapsed ? '展开目录' : '收起目录';
  sidebarToggle.title = label;
  sidebarToggle.setAttribute('aria-label', label);
  sidebarToggle.setAttribute('aria-expanded', !collapsed);
}
setSidebar(localStorage.getItem('leafdraft-sidebar') === 'collapsed');
sidebarToggle.addEventListener('click', () => {
  const collapsed = app.dataset.sidebar !== 'collapsed';
  setSidebar(collapsed);
  localStorage.setItem('leafdraft-sidebar', app.dataset.sidebar);
});
$('mobile-controls').addEventListener('click', () => setupDrawer(app.dataset.drawer === 'controls' ? '' : 'controls'));
$('close-controls').addEventListener('click', () => setupDrawer());
$('mobile-scrim').addEventListener('click', () => setupDrawer());
$('add-chapter').addEventListener('click', libraryUI.openChapterDialog);
$('next-chapter').addEventListener('click', openNextChapter);
$('auto-write').addEventListener('click', () => {
  if (backgroundJob?.bookId === story.id) { pauseBackground(); return; }
  if (automaticWriting) {
    stopAutomaticWriting('已暂停，可修改方向后继续');
    return;
  }
  if (mode !== 'live') { toast('接入实时 AI 模型后即可自动创作。'); return; }
  if (cloud) {
    $('auto-write-whole').checked = Boolean(story.bookPlan?.targetWords && !story.bookPlan.finished &&
      (!story.bookPlan.volumeIds || story.bookPlan.whole));
    const target = story.bookPlan?.whole ? story.bookPlan.targetWords : volumeTarget(story) || story.bookPlan?.targetWords;
    $('auto-write-target').value = Math.min(1000, Math.max(0.1, Math.round((target || 200000) / 1000) / 10));
    $('auto-write-whole').dispatchEvent(new Event('change'));
  }
  $('auto-write-dialog').showModal();
  $('auto-write-direction').focus();
});
$('auto-write-form').addEventListener('submit', event => {
  event.preventDefault();
  const direction = $('auto-write-direction').value.trim();
  $('auto-write-dialog').close();
  if (cloud) startBackground(direction);
  else startAutomaticWriting(direction);
});
$('next-chapter-manual').addEventListener('click', () => chooseNextChapter(false));
$('next-chapter-write').addEventListener('click', () => chooseNextChapter(true));
$('rename-book').addEventListener('click', openTextDialog);
$('export').addEventListener('click', exportStory);

document.addEventListener('click', event => {
  const control = event.target.closest('button');
  if (!control) return;
  const { viewTarget, chapter: id, plot, quality, source, toggleSource: toggle, close } = control.dataset;
  if (viewTarget === 'writer' && !chapter()) libraryUI.openChapterDialog();
  else if (viewTarget) changeView(viewTarget);
  const selectedChapter = id && story.chapters.find(item => item.id === id);
  if (selectedChapter) openWritingChapter(selectedChapter);
  if (plot) togglePlot(plot);
  if (quality) {
    story.writingQuality = normalizeWritingQuality(quality);
    renderWritingQuality();
    if (run || automaticWriting) toast(`已选「${writingQualities[story.writingQuality].label}」，下次启动时生效。`);
    queueSave();
  }
  if (source) showSource(source);
  if (toggle) toggleSource(control);
  if (close) $(close).close();
});

$('text-form').addEventListener('submit', event => {
  event.preventDefault();
  const name = $('dialog-text').value.trim();
  if (!name) {
    $('dialog-text').setCustomValidity('请填写名称。');
    $('dialog-text').reportValidity();
    return;
  }
  story.title = name;
  updateBreadcrumb();
  if (app.dataset.view === 'book') libraryUI.renderBook();
  $('text-dialog').close();
  save();
});
$('dialog-text').addEventListener('input', () => $('dialog-text').setCustomValidity(''));

const title = $('chapter-title');
title.addEventListener('keydown', event => {
  if (event.isComposing) return;
  if (event.key === 'Enter' || event.key === 'Escape') {
    event.preventDefault();
    title.blur();
  }
});
title.addEventListener('input', () => {
  const name = title.innerText.replace(/\s+/g, ' ').trim().slice(0, 60);
  if (name) {
    chapter().title = name;
    const row = $('chapter-list').querySelector('[aria-current]');
    if (row) row.lastElementChild.textContent = name;
    $('breadcrumb-current').textContent = name;
    queueSave();
  }
});
title.addEventListener('blur', () => { title.textContent = chapter()?.title || ''; });
editor.addEventListener('input', () => {
  if (run) return;
  const item = chapter();
  const body = editor.innerText.replace(/\u00a0/g, ' ');
  if (body !== item.body) {
    if (!body.startsWith(item.body)) delete item.writingReview;
    delete item.pendingReview;
    delete item.lastRevision;
    chapterAssessment = undefined;
    rebaseChapterHooks(story, item.id, item.body, body);
    item.body = body;
    renderWritingCheck(item);
    configureRunButton(false);
  }
  wordCount();
  queueSave();
});
prompt.addEventListener('input', () => {
  chapter().prompt = prompt.value;
  if (automaticWriting) stopAutomaticWriting('已暂停，可以发送新的方向');
  if (!run && !draftReplay) configureRunButton(false);
  queueSave();
});
$('composer').addEventListener('submit', event => {
  event.preventDefault();
  toggleWriting();
});
prompt.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (!event.repeat && !run && !draftReplay && prompt.value.trim()) $('composer').requestSubmit();
});
$('retry-review').addEventListener('click', retryReview);
$('writing-check-toggle').addEventListener('click', event => {
  setWritingDetails(event.currentTarget.getAttribute('aria-expanded') !== 'true');
});
$('write-whole-chapter').addEventListener('change', event => {
  chapter().writeWholeChapter = event.currentTarget.checked;
  configureRunButton(false);
  queueSave();
});
$('check-chapter').addEventListener('click', checkChapter);
$('undo-revision').addEventListener('click', undoRevision);
$('confirm-writing-direction').addEventListener('click', confirmWritingDirection);
$('idea-search').addEventListener('input', () => { ideaPage = 0; renderIdeas(); });
$('idea-category').addEventListener('change', () => { ideaPage = 0; renderIdeas(); });
$('shuffle-ideas').addEventListener('click', () => { ideaPage++; renderIdeas(); });
$('knowledge-switch').addEventListener('click', () => {
  story.useKnowledge = !story.useKnowledge;
  renderReferences();
  queueSave();
});
$('choose-files').addEventListener('click', () => $('file-input').click());
$('catalog-import').addEventListener('click', () => {
  document.querySelector('[data-knowledge-pane="uploads"]').click();
  $('file-input').click();
});
$('writer-references').addEventListener('click', openReferenceReceipt);
$('knowledge-references').addEventListener('click', openReferenceReceipt);
$('file-input').addEventListener('change', () => {
  const files = [...$('file-input').files];
  $('file-input').value = '';
  importFiles(files);
});
const dropZone = $('drop-zone');
dropZone.addEventListener('dragover', event => {
  event.preventDefault();
  dropZone.dataset.dragging = '';
});
dropZone.addEventListener('dragleave', event => {
  if (!dropZone.contains(event.relatedTarget)) delete dropZone.dataset.dragging;
});
dropZone.addEventListener('drop', event => {
  event.preventDefault();
  delete dropZone.dataset.dragging;
  importFiles([...event.dataTransfer.files]);
});
$('delete-source').addEventListener('click', async event => {
  const control = event.currentTarget;
  const id = activePreview;
  control.disabled = true;
  try {
    if (cloud) await cloud.removeSource(story.id, id);
    else await removeSource(id);
    sources = sources.filter(source => source.id !== id);
    $('source-dialog').close();
    renderSources();
    renderReferences();
    toast('已移除参考资料');
  } catch { toast('无法移除参考资料。'); }
  finally { control.disabled = false; }
});
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing || event.repeat || document.querySelector('dialog[open]')) return;
  if ($('companion-panel').matches(':popover-open')) return;
  if (event.key === 'Escape' && $('map-preview').matches(':popover-open')) return;
  if (event.key === 'Escape' && app.dataset.drawer) {
    setupDrawer();
    return;
  }
  if (app.dataset.view !== 'writer') return;
  if ((event.key === 'Enter' && (event.metaKey || event.ctrlKey)) || (event.key === 'Escape' && (run || draftReplay))) {
    event.preventDefault();
    toggleWriting();
  }
});
