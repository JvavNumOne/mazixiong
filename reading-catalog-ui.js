import { catalog, catalogById } from './reading-catalog.js';
import { button, iconNode, node } from './ui.js';
import { classics, classicById, classicHref } from './classics.js';
import { classicShelf } from './classic-shelf.js';

const pageSize = 12;

// Catalog works stand alone. Only uploads need their owning book for lookup.
export function knowledgeCinemaHref(id, bookId) {
  if (classicById.has(id)) return classicHref(classicById.get(id));
  if (catalogById.has(id)) return '/mazixiong/cinema.html?work=' + encodeURIComponent(id);
  const owner = bookId ? '&owner=' + encodeURIComponent(bookId) : '';
  return '/mazixiong/cinema.html?source=' + encodeURIComponent(id) + owner;
}

// Original miniature jackets, kept stable across searches and page changes.
// The art is purely decorative. Book titles are always plain text.
const impressions = [
  '<path d="M0 88Q11 76 29 78T80 62V120H0Z"/><path d="M0 58Q18 83 40 85T80 94V120H0Z"/><path d="M0 111Q32 80 48 93T80 84V120H0Z"/>',
  '<path d="M0 54L22 40 42 75 59 54 80 81V120H0Z"/><path d="M0 59L42 98 65 78 80 88V120H0Z"/><path d="M0 95L14 89 44 110 80 79V120H0Z"/>',
  '<path d="M0 68Q21 81 36 79T80 50V120H0Z"/><path d="M0 52Q24 60 29 78T80 99V120H0Z"/><path d="M0 107Q19 84 47 86T80 65V120H0Z"/>',
  '<path d="M0 0H38Q24 44 80 102V120H0Z"/><path d="M0 76L23 52 39 120H0Z"/><path d="M0 120L80 64V120Z"/>',
  '<path d="M0 61L13 49 28 72 42 63 80 81V120H0Z"/><path d="M0 62L23 78 37 74 58 87 80 78V120H0Z"/><path d="M0 73L33 100 56 90 80 105V120H0Z"/>',
  '<path d="M0 43Q40 88 80 65V120H0Z"/><path d="M0 105Q57 90 80 28V120H0Z"/><path d="M0 84Q20 75 80 116V120H0Z"/>',
];

function jacket(book) {
  const index = catalog.indexOf(book);
  const cover = node('span', 'catalog-jacket');
  cover.dataset.tone = index % 10;
  cover.setAttribute('aria-hidden', 'true');
  const landscape = impressions[index % impressions.length];
  const [x, y, radius] = index % 3 === 0 ? [25, 59, 16] : [22, 35, 10];
  cover.innerHTML = `<svg viewBox="0 0 80 120" aria-hidden="true">
    <circle cx="${x}" cy="${y}" r="${radius}"/>${landscape}
    <g fill="none" stroke="var(--gleam)" stroke-width=".65">
      <path d="M-5 89Q18 75 38 89T86 75"/><path d="M-4 93Q25 79 42 92T86 80"/>
    </g>
  </svg>`;
  const shortTitle = book.title.split('（')[0];
  if (shortTitle.length > 7) cover.dataset.length = 'two-columns';
  else if (shortTitle.length > 5) cover.dataset.length = 'long';
  cover.append(node('span', '', shortTitle));
  return cover;
}

function externalLink(label, url) {
  const link = node('a', 'catalog-link', label);
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.append(iconNode('arrow-up-right'));
  return link;
}

function tagsFor(tags) {
  return tags.map(tag => node('span', 'catalog-tag', tag));
}

function classification(book, detail = false) {
  if (!book.edition) return detail ? `${book.label} · ${book.date}` : book.label;
  const award = detail ? `第 ${book.edition} 届茅盾文学奖` : '茅盾文学奖';
  return `${award} · ${book.year} ${book.group === 'winner' ? '获奖' : '入围'}`;
}

export function mountReadingCatalog({ getBook, saveSelection }) {
  const get = id => document.getElementById(id);
  const search = get('catalog-search');
  const group = get('catalog-group');
  const list = get('catalog-list');
  const dialog = get('catalog-dialog');
  const toggle = get('catalog-toggle');
  let page = 0;
  let entry;

  const inBook = id => (getBook()?.referenceIds || []).includes(id);
  const choices = [
    ['all', '全部书目'],
    ['classics', '公版原著 · 全本'],
    ['winner', '茅奖获奖'],
    ['finalist', '茅奖入围'],
    ['ranked', '起点收藏榜'],
    ['selected', '本书优先参考'],
  ];
  get('catalog-total').textContent = `(${catalog.length+classics.length})`;
  group.replaceChildren(...choices.map(([value, label]) => {
    const option = node('option', '', label);
    option.value = value;
    return option;
  }));

  function renderRow(book) {
    const row = button('', 'catalog-row');
    row.setAttribute('aria-haspopup', 'dialog');
    row.dataset.catalogId = book.id;
    row.dataset.group = book.group;
    row.addEventListener('click', () => open(book.id));
    const illustration = jacket(book);
    const main = node('span', 'catalog-row-main');
    const category = node('span', 'catalog-kicker', classification(book));
    const title = node('strong', 'catalog-row-title', book.title);
    const author = node('span', 'catalog-author', book.author);
    const tags = node('span', 'catalog-tags');
    tags.append(...tagsFor(book.tags.slice(0, 2)), node('span', 'catalog-tag catalog-tag-more', `+${book.tags.length - 2}`));
    main.append(title, author, category, tags);
    const state = iconNode(inBook(book.id) ? 'check' : 'arrow-up-right', 'catalog-row-state');
    state.setAttribute('aria-label', inBook(book.id) ? '已设为本书优先参考' : '查看详情');
    row.append(illustration, main, state);
    return row;
  }

  function render() {
    const words = search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    const scope = group.value;
    const full = ['classics','all'].includes(scope) ? classics.filter(b => {
      const index = [b.title,b.author,b.genre,b.edition,...b.tags].join(' ').toLowerCase();
      return words.every(w=>index.includes(w));
    }) : [];
    get('knowledge-classics').hidden = !full.length;
    get('classic-rows').innerHTML = classicShelf(full,[],true);
    const matches = catalog.filter(book => {
      if (scope === 'selected' && !inBook(book.id)) return false;
      if (scope !== 'selected' && scope !== 'all' && scope !== book.group) return false;
      const searchable = [book.title, book.author, book.label, classification(book, true), ...book.tags, book.note].join('\n').toLowerCase();
      return words.every(word => searchable.includes(word));
    });
    const pages = Math.max(1, Math.ceil(matches.length / pageSize));
    page = Math.min(page, pages - 1);
    get('catalog-matches').textContent = `${matches.length} 部作品`;
    get('catalog-origin').parentElement.hidden = !!full.length && !matches.length;
    get('catalog-origin').textContent = {
      winner: '第 7–11 届茅盾文学奖获奖作品 · 2008–2023',
      finalist: '第 7–11 届茅盾文学奖终评入围作品 · 选录',
      ranked: '书荒雷达收录的起点收藏榜 · 2026 年 12 月 5–8 日',
      selected: '这些笔记会在当前小说续写时优先检索。',
      classics: '公版原著 · 全本',
    }[scope] || '写作笔记 · 可另行导入对应作品的原著全文';
    const rows = matches.slice(page * pageSize, (page + 1) * pageSize).map(renderRow);
    if (!rows.length && !full.length) {
      const empty = node('div', 'catalog-empty');
      const message = scope === 'selected' && !words.length ? '还没有为本书选定优先参考的作品。' : '没有匹配的作品，试试其他关键词。';
      const reset = button('查看全部书目', 'outline-button');
      reset.addEventListener('click', () => {
        search.value = '';
        group.value = 'all';
        render();
        search.focus();
      });
      empty.append(iconNode('book'), node('p', '', message), reset);
      rows.push(empty);
    }
    list.replaceChildren(...rows);
    get('catalog-pages').hidden = pages < 2;
    get('catalog-page').textContent = `${page + 1} / ${pages}`;
    get('catalog-prev').disabled = page === 0;
    get('catalog-next').disabled = page === pages - 1;
  }

  function updateToggle() {
    toggle.hidden = !getBook();
    const selected = inBook(entry.id);
    toggle.textContent = selected ? '取消优先参考' : '优先参考此书';
    toggle.className = selected ? 'outline-button' : 'primary-button';
  }

  function open(id) {
    entry = catalogById.get(id);
    if (!entry) return;
    get('catalog-cover').replaceChildren(jacket(entry));
    get('catalog-label').textContent = classification(entry, true);
    get('catalog-title').textContent = entry.title;
    get('catalog-author').textContent = entry.author;
    get('catalog-note').textContent = entry.note;
    get('catalog-cinema').href = knowledgeCinemaHref(entry.id);
    get('catalog-cinema').title = `在新标签页将《${entry.title}》改编成电影`;
    get('catalog-tags').replaceChildren(...tagsFor(entry.tags));
    const links = [externalLink(entry.sourceLabel, entry.source)];
    if (entry.reading) links.push(externalLink(entry.readingLabel, entry.reading));
    get('catalog-links').replaceChildren(...links);
    updateToggle();
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
  }

  document.querySelectorAll('[data-knowledge-pane]').forEach(tab => {
    tab.addEventListener('click', () => {
      const pane = tab.dataset.knowledgePane;
      for (const sibling of tab.parentElement.querySelectorAll('button')) {
        sibling.setAttribute('aria-pressed', sibling === tab);
      }
      get('catalog-pane').hidden = pane !== 'catalog';
      get('uploads-pane').hidden = pane !== 'uploads';
    });
  });
  search.addEventListener('input', () => { page = 0; render(); });
  group.addEventListener('change', () => { page = 0; render(); });
  function movePage(step) {
    page += step;
    render();
    // Move focus to the first visible result when a page control becomes disabled.
    if (document.activeElement?.disabled) list.querySelector('button')?.focus();
    list.scrollIntoView({ block: 'start' });
  }
  get('catalog-prev').addEventListener('click', () => movePage(-1));
  get('catalog-next').addEventListener('click', () => movePage(1));
  let selectionChanged = false;
  toggle.addEventListener('click', () => {
    const book = getBook();
    if (!book) return;
    const ids = book.referenceIds || [];
    book.referenceIds = inBook(entry.id) ? ids.filter(id => id !== entry.id) : [...ids, entry.id];
    saveSelection();
    selectionChanged = true;
    updateToggle();
  });
  dialog.addEventListener('close', () => {
    if (!selectionChanged) return;
    selectionChanged = false;
    const previous = document.activeElement?.dataset.catalogId;
    render();
    if (previous) {
      const row = [...list.children].find(child => child.dataset.catalogId === previous);
      (row || group).focus({ preventScroll: true });
    }
  });
  return { open, render };
}
