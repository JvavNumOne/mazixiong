import { mountFolio } from './folio.js';
import { bookGroups, makeBook, makeChapter, named } from './library-data.js';
import { graphKey, mapLimits } from './story-map-data.js';
import { mountEvolution, renderImportChoices, statusName } from './evolution-ui.js';
import { button, iconNode, node } from './ui.js';
import { chapterVolumePicker, volumeSections } from './volume-ui.js';

const $ = id => document.getElementById(id);
const jackets = ['harbor', 'palace', 'village', 'garden'];
const storySeeds = [
  '暴雨后，县城唯一的照相馆里多了一卷底片。洗出来的七张照片，拍的全是明天。',
  '母亲留下的嫁妆是一把铜钥匙。进京赶考那年，她用它打开了大理寺的卷宗库。',
  '一九三一年，皖北发了大水。少年摇着借来的船，一路替离散的人家捎口信。',
  '在一家替人保管遗憾的小店里，她收到了十年前自己寄存的一个夏天。',
  '山神退休后开了间夜班面馆。第一个客人，是当年给他立庙的那个小孩。',
];
const indexPreviewSize = 3;

function jacketFor(book) {
  if (book.demoJacket) return book.demoJacket;
  const genre = book.genre || book.title;
  const fallback = Array.from(book.id).reduce((sum, letter) => sum + letter.codePointAt(0), 0) % jackets.length;
  return /悬疑|推理|科幻|港|海/.test(genre) ? 'harbor'
    : /年代|乡村|乡土|农村|民国|干地/.test(genre) ? 'village'
    : /言情|古言|现言|青春|都市|爱情/.test(genre) ? 'garden'
    : /历史|古代|宫|玄幻|武侠|朝堂|大晟/.test(genre) ? 'palace' : jackets[fallback];
}

function coverFor(book) {
  const cover = node('span', 'book-cover');
  cover.dataset.jacket = jacketFor(book);
  cover.setAttribute('aria-hidden', 'true');
  cover.append(node('strong', '', book.title));
  return cover;
}

export function mountLibrary({ getBook, getBooks, characterCount, openBook, createBook, addedChapter, queueSave, syncBook, openBookGraph, openSetting, openChapter, bookHooks }) {
  let generating;
  const blueprintButton = $('blueprint-submit');
  const blueprintStatus = $('blueprint-status');
  const homePrompt = $('blueprint-prompt');
  const bookIndex = $('side-book-groups');
  const refreshEvolution = mountEvolution({ getBook, jump: bookHooks.jump });

  function bookProgress(book) {
    const count = book.chapters.reduce((total, chapter) => total + characterCount(chapter.body), 0);
    const volumes = book.volumes?.length ? book.volumes.length + ' 卷 · ' : '';
    return volumes + `${book.chapters.length} 章 · ${count.toLocaleString('zh-CN')} 字`;
  }

  function renderShelf() {
    const books = getBooks();
    $('shelf-count').textContent = `${books.length} 本`;
    $('bookshelf').replaceChildren(...books.map(book => {
      const item = node('article', 'shelf-book');
      const overview = button('', 'shelf-open');
      overview.title = '全书设定 · ' + book.title;
      const active = book.chapters.find(ch => ch.id === book.active) || book.chapters[0];
      const metadata = node('span', 'shelf-book-text');
      metadata.append(node('strong', '', book.title),
        node('small', '', (book.author ? [book.author, book.genre] : [book.genre, bookProgress(book)]).filter(Boolean).join(' · ')),
        node('span', 'shelf-summary', active ? active.title : '尚未创建章节'));
      overview.append(coverFor(book), metadata);
      overview.addEventListener('click', () => openBook(book.id));
      const shortcut = button(active ? '打开写作台' : '全书设定', 'shelf-continue');
      shortcut.setAttribute('aria-label', shortcut.textContent + ' · ' + book.title);
      shortcut.append(iconNode('arrow-right'));
      shortcut.addEventListener('click', () => openBook(book.id, active ? 'writer' : 'book'));
      item.append(overview, shortcut);
      if (books.length === 1) {
        const preview = node('div', 'shelf-excerpt');
        const text = active?.body?.trim();
        const quote = text?.slice(-260).replace(/\s+/g, ' ');
        const excerpt = text?.length > 260 ? quote.replace(/^.*?[。！？]\s*/, '') || quote : quote;
        preview.append(node('span', '', text ? '正文摘录' : '故事简介'),
          node('p', '', excerpt || book.premise || '写下故事的起点，或先去全书设定里添加人物和场景。'));
        item.append(preview);
      }
      return item;
    }));
  }

  function renderBookIndex() {
    const book = getBook();
    const groups = ['characters', 'scenes'].map(group => {
      const { label, icon } = bookGroups[group];
      const entries = named(book.bible[group]);
      const section = node('section', 'side-book-group');
      const heading = button('', 'side-book-group-link');
      heading.setAttribute('aria-label', `查看全书${label}`);
      heading.append(iconNode(icon), node('span', 'side-book-group-label', label),
        node('span', 'side-book-count', entries.length), iconNode('chevron-right'));
      heading.addEventListener('click', () => openSetting({ group }));
      const list = node('div', 'side-book-entries');
      list.id = `side-book-entries-${group}`;
      const visible = entries.filter(entry => entry.starred).concat(entries.filter(entry => !entry.starred)).slice(0, indexPreviewSize);
      for (const item of visible) {
        const entry = button('', 'side-book-entry');
        const detail = group === 'characters' ? item.role : item.place;
        entry.title = [item.name, detail, statusName(item), item.state].filter(Boolean).join('\n');
        entry.append(node('span', '', item.name));
        if (group === 'scenes' && detail) entry.append(node('small', '', detail));
        if (group === 'characters' && ['absent', 'dead'].includes(item.status)) entry.append(node('small', '', statusName(item)));
        entry.addEventListener('click', () => openSetting({ group, id: item.id }));
        list.append(entry);
      }
      if (!entries.length) list.append(node('p', 'side-book-empty', `暂无${label}`));
      section.append(heading, list);
      return section;
    });
    const shortcuts = node('div', 'side-book-shortcuts');
    for (const [group, label] of [['overview', '世界观'], ['locations', '地点'], ['beats', '剧情脉络']]) {
      const link = button(label, 'side-book-shortcut');
      link.addEventListener('click', () => openSetting({ group }));
      shortcuts.append(link);
    }
    const hookSection = node('section', 'side-book-group');
    const hookLink = button('', 'side-book-group-link');
    hookLink.setAttribute('aria-label', '查看全书钩子');
    hookLink.append(iconNode('link'), node('span', 'side-book-group-label', '钩子'),
      node('span', 'side-book-count', book.hooks.length), iconNode('chevron-right'));
    hookLink.addEventListener('click', () => openSetting({ group: 'hooks' }));
    hookSection.append(hookLink);
    const preview = [...book.hooks].reverse().sort((a, b) => Number(Boolean(a.payoff)) - Number(Boolean(b.payoff))).slice(0, 2);
    if (preview.length) {
      const entries = node('div', 'side-book-entries');
      for (const hook of preview) {
        const entry = button('', 'side-book-entry');
        const chapter = book.chapters.find(item => item.id === hook.origin.chapterId);
        entry.append(node('span', '', hook.title), node('small', '', chapter?.title || ''));
        entry.title = [hook.title, chapter?.title].filter(Boolean).join(' · ');
        entry.addEventListener('click', () => bookHooks.jump(hook.origin));
        entries.append(entry);
      }
      hookSection.append(entries);
    }
    bookIndex.replaceChildren(...groups, shortcuts, hookSection);
  }

  let seedIndex = Math.floor(Math.random() * storySeeds.length);
  let lastSeed = '';
  const inspire = $('inspire');
  function updatePrompt() {
    $('blueprint-count').textContent = `${homePrompt.value.length} / ${homePrompt.maxLength}`;
    // Once a draft has been edited, never replace it with another suggestion.
    const isSeed = homePrompt.value && homePrompt.value === lastSeed;
    inspire.hidden = Boolean(homePrompt.value && !isSeed);
    inspire.lastElementChild.textContent = isSeed ? '换个灵感' : '给我灵感';
    if (!generating) blueprintStatus.textContent = '';
  }
  inspire.addEventListener('click', () => {
    lastSeed = storySeeds[seedIndex++ % storySeeds.length];
    homePrompt.value = lastSeed;
    updatePrompt();
    homePrompt.focus();
  });
  function changeGeneration(active) {
    blueprintButton.replaceChildren(iconNode(active ? 'x' : 'sparkles'), node('span', '', active ? '取消生成' : '生成小说蓝图'));
    $('blueprint-form').setAttribute('aria-busy', active);
    inspire.disabled = active;
    homePrompt.readOnly = active;
    if (active) blueprintStatus.textContent = '正在构思全书的人物、场景和情节…';
  }

  $('blueprint-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (generating) { generating.abort(); return; }
    const premise = homePrompt.value.trim();
    if (!premise) { homePrompt.focus(); blueprintStatus.textContent = '先写下你的故事想法。'; return; }
    const controller = new AbortController();
    generating = controller;
    changeGeneration(true);
    try {
      const response = await fetch('/api/blueprint', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        signal: controller.signal, body: JSON.stringify({ premise }),
      });
      const result = await response.json();
      controller.signal.throwIfAborted();
      if (!response.ok) throw new Error(result.message);
      homePrompt.value = '';
      updatePrompt();
      blueprintStatus.textContent = '';
      createBook(makeBook(result.blueprint));
    } catch (error) {
      blueprintStatus.textContent = controller.signal.aborted ? '已取消，构思仍在。' : error instanceof TypeError ? '无法连接写作台，请重试。' : error.message;
    } finally {
      generating = undefined;
      changeGeneration(false);
    }
  });
  homePrompt.addEventListener('input', updatePrompt);
  updatePrompt();
  homePrompt.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) {
      event.preventDefault();
      $('blueprint-form').requestSubmit();
    }
  });
  $('home-shelf-link').addEventListener('click', () => $('home-shelf').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
  $('new-book').addEventListener('click', () => {
    generating?.abort();
    $('new-book-form').reset();
    $('new-book-name').setCustomValidity('');
    $('new-book-dialog').showModal();
    $('new-book-name').focus();
  });
  $('new-book-name').addEventListener('input', () => $('new-book-name').setCustomValidity(''));
  $('new-book-form').addEventListener('submit', event => {
    event.preventDefault();
    const name = $('new-book-name').value.trim();
    if (!name) { $('new-book-name').setCustomValidity('请填写小说名。'); $('new-book-name').reportValidity(); return; }
    $('new-book-dialog').close();
    createBook(makeBook({ title: name, genre: $('new-book-genre').value }));
  });

  const renderBook = mountFolio({ getBook, openSetting, openChapter, openBookGraph, bookHooks,
    queueSave, syncBook, refreshIndex: renderBookIndex, bookProgress, refreshEvolution });

  const chapterVolume = chapterVolumePicker();
  const importHint = '所选人物之间的全书关系会一并带入。';
  function openChapterDialog() {
    const book = getBook();
    chapterVolume.show(book);
    const frame = $('chapter-import-options');
    const groups = [['characters', 'person'], ['locations', 'place'], ['scenes', 'scene']];
    const content = [];
    for (const [group, kind] of groups) {
      const entries = named(book.bible[group]);
      if (!entries.length) continue;
      const fieldset = node('fieldset', 'chapter-import-group');
      const label = bookGroups[group].label;
      fieldset.append(node('legend', '', label));
      renderImportChoices(fieldset, entries, label, item => {
        const tag = node('label', 'chapter-import-choice');
        const input = node('input');
        input.type = 'checkbox';
        input.name = 'import';
        input.value = graphKey(kind, item.id);
        tag.title = [item.name, item.role, statusName(item), item.state, item.detail].filter(Boolean).join('\n');
        tag.append(input, node('span', '', item.name));
        if (kind === 'person' && ['absent', 'dead'].includes(item.status)) tag.append(node('small', '', statusName(item)));
        return tag;
      });
      content.push(fieldset);
    }
    frame.replaceChildren(...(content.length ? [node('h3', '', '从全书设定选入本章'), node('p', 'chapter-import-hint', importHint), ...content] : []));
    frame.scrollTop = 0;
    frame.hidden = content.length === 0;
    $('chapter-skip').hidden = content.length === 0;
    const title = $('chapter-create-name');
    title.value = '';
    title.placeholder = `第 ${book.chapters.length + 1} 章`;
    title.setCustomValidity('');
    $('chapter-create-dialog').showModal();
    title.focus();
  }
  $('book-add-chapter').addEventListener('click', openChapterDialog);
  $('chapter-import-options').addEventListener('change', event => {
    if (event.target.type !== 'checkbox') return;
    const hint = event.currentTarget.querySelector('[role=alert]');
    if (!hint) return;
    hint.removeAttribute('role');
    hint.textContent = importHint;
  });
  $('chapter-create-name').addEventListener('input', () => $('chapter-create-name').setCustomValidity(''));
  $('chapter-create-form').addEventListener('submit', event => {
    event.preventDefault();
    const title = $('chapter-create-name');
    const name = title.value.trim();
    if (!name) { title.setCustomValidity('请填写章节标题。'); title.reportValidity(); return; }
    const values = event.submitter?.value === 'skip' ? [] : new FormData(event.currentTarget).getAll('import');
    const chapter = makeChapter(name, getBook(), new Set(values));
    const volumeId = chapterVolume.selected();
    if (volumeId) {
      if (!volumeSections(getBook()).some(entry => entry.id === volumeId && entry.appendable)) {
        chapterVolume.show(getBook());
        title.setCustomValidity('卷目录已变化，请重新确认所属卷。');
        title.reportValidity();
        return;
      }
      chapter.volumeId = volumeId;
    } else delete chapter.volumeId;
    for (const group of ['characters', 'locations', 'scenes']) {
      if (chapter.map[group].length <= mapLimits[group]) continue;
      const hint = $('chapter-import-options').querySelector('.chapter-import-hint');
      hint.textContent = `本章最多选入 ${mapLimits[group]} 个${bookGroups[group].label}${group === 'locations' ? '（包括场景关联地点）' : ''}，请减少勾选。`;
      hint.setAttribute('role', 'alert');
      hint.scrollIntoView({ block: 'nearest' });
      return;
    }
    $('chapter-create-dialog').close();
    addedChapter(chapter);
  });
  return { renderShelf, renderBook, renderBookIndex, openChapterDialog, cancelBlueprint: () => generating?.abort() };
}

export function openBookAnimation(book) {
  const overlay = $('book-opening');
  const cover = overlay.querySelector('.opening-turn');
  overlay.dataset.jacket = jacketFor(book);
  for (const title of overlay.querySelectorAll('.opening-book-title')) title.textContent = book.title;
  $('opening-title').textContent = `打开《${book.title}》`;
  overlay.showModal();
  return new Promise(resolve => {
    function done() {
      clearTimeout(timeout);
      cover.removeEventListener('animationend', finished);
      overlay.close();
      resolve();
    }
    function finished(event) { if (event.target === cover) done(); }
    const timeout = setTimeout(done, matchMedia('(prefers-reduced-motion: reduce)').matches ? 260 : 1400);
    cover.addEventListener('animationend', finished);
  });
}

$('book-opening').addEventListener('cancel', event => event.preventDefault());
