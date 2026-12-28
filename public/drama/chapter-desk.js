import { icon } from './icons.js';

const pad = (n) => String(n).padStart(2, '0');
const number = (n) => n.toLocaleString('zh-CN');
const normalize = (text) => text.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
const key = (workspace, id) => 'inkbear.chapter.v1:' + JSON.stringify([workspace, id]);
export function coverTone(name) {
  let n = 0;
  for (const c of name || '') n = (n * 31 + c.codePointAt(0)) % 997;
  return [0, 36, -38, -86, 68, -145][n % 6] + 'deg';
}
export const chapterUrl = (id) => '?book=' + encodeURIComponent(id) + '&view=source';

// Store only navigation and unsubmitted chapter IDs, never prose or production state.
function recall(workspace, id) {
  try {
    return JSON.parse(sessionStorage.getItem(key(workspace, id))) || {};
  } catch {
    return {};
  }
}
function remember(workspace, id, view) {
  try {
    sessionStorage.setItem(key(workspace, id), JSON.stringify(view));
  } catch {
    /* The in-memory view remains usable. */
  }
}

export function restorePicks(order, available, imported, draft) {
  const fixed = new Set(imported);
  const requested = Array.isArray(draft) ? new Set(draft) : null;
  return available.filter((i) => !fixed.has(i) && (requested ? requested.has(order[i]) : !fixed.size));
}
export function matchingChapters(episodes, query, filter, locked, picked) {
  const q = normalize(query);
  const range = q.match(/^第?(\d+)章?(?:[-~至到—–]第?(\d+)章?)?$/u);
  const lo = range && Number(range[1]),
    hi = range && Number(range[2] ?? range[1]);
  return episodes.flatMap((e, i) => {
    if (filter === 'imported' && !locked.has(i)) return [];
    if (filter === 'picked' && !picked.has(i)) return [];
    if (filter === 'new' && (!e.count || locked.has(i))) return [];
    return (range ? i + 1 >= lo && i + 1 <= hi : normalize(e.title).includes(q)) ? [i] : [];
  });
}

function el(tag, cls, ...children) {
  const n = document.createElement(tag);
  n.className = cls;
  n.append(...children.filter((x) => x != null));
  return n;
}
const div = (cls, ...children) => el('div', cls, ...children);
const span = (cls, text) => el('span', cls, text);
function action(label, run, cls = 'textBtn', symbol) {
  const b = el('button', cls, symbol ? icon(symbol) : null, label);
  b.type = 'button';
  b.onclick = run;
  return b;
}
function searchBox(label, placeholder) {
  const field = el('input', '');
  field.type = 'search';
  field.autocomplete = 'off';
  field.maxLength = 80;
  field.placeholder = placeholder;
  field.setAttribute('aria-label', label);
  const shell = el('label', 'cdSearch', span('cdLens', ''), field);
  return { shell, field };
}

export function switchNovel(shelf, book, openPanel, navigate) {
  const { shell, field } = searchBox('搜索小说', '输入书名，查找书架小说或短剧快照');
  const results = div('cdBooks');
  const modal = openPanel('切换小说', '各本书的浏览位置和勾选分别保留。', shell, results);
  modal.classList.add('cdDialog');
  const projects = new Map((shelf.projects || []).map((p) => [p.id, p]));
  function draw() {
    results.replaceChildren();
    const items = shelf.books.filter((b) => normalize(b.title || '未命名小说').includes(normalize(field.value)));
    for (const b of items) {
      const current = b.id === book.id,
        meta = projects.get(b.id);
      const memo = recall(shelf.workspace, b.id);
      const info = [
        b.frozen ? '原文快照' : '小说书架',
        b.frozen ? (meta?.episodes ?? 0) + ' 章' : b.chapters.length + ' 章',
        meta?.analyzed ? '已分析' : meta ? '已导入' : null,
      ];
      if (memo.number) info.push('上次查看第 ' + memo.number + ' 章');
      const a = el(
        'a',
        'cdBook',
        div('cdMark'),
        div('cdName', el('strong', '', b.title || '未命名小说'), el('small', '', info.filter(Boolean).join(' · '))),
        current ? span('cdCurrent', '当前') : icon('chevron-right'),
      );
      a.style.setProperty('--tint', coverTone(b.title));
      a.href = chapterUrl(b.id);
      if (current) a.setAttribute('aria-current', 'page');
      a.onclick = (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        modal.close();
        if (!current) navigate(a.href);
      };
      results.append(a);
    }
    if (!items.length)
      results.append(
        div(
          'cdEmpty',
          '没有找到这本小说',
          action('清空搜索', () => {
            field.value = '';
            draw();
            field.focus();
          }),
        ),
      );
  }
  field.oninput = draw;
  draw();
  field.focus();
}

export function chapterDesk({ shelf, book, project, state, onSwitch, onHome, onImport, onEpisode, onRefresh }) {
  const { episodes, chapterText, available } = project;
  const order = project.snapshot([]).order;
  const view = recall(shelf.workspace, book.id);
  const locked = new Set(state.imported ? state.ids : []);
  const fresh = available.filter((i) => !locked.has(i));
  const picked = new Set(restorePicks(order, available, [...locked], view.picks));
  const hasNew = fresh.length > 0;
  const filters = [['all', '全部']];
  if (hasNew && locked.size) filters.push(['new', '未导入'], ['imported', '已导入']);
  if (hasNew) filters.push(['picked', '已选']);
  let filter = filters.some(([v]) => v === view.filter) ? view.filter : 'all';
  if ((filter === 'picked' && !picked.size) || (filter === 'new' && !fresh.length)) filter = 'all';
  let active = order.indexOf(view.chapter);
  if (active < 0) active = available.includes(state.ep) ? state.ep : (available[0] ?? 0);
  let size = [14, 16, 18, 20, 22].includes(view.size) ? view.size : 16;
  let visible = [],
    selected,
    lastBody = -1;
  const desk = div('chapterDesk');
  desk.style.setProperty('--tint', coverTone(book.title));
  const switcher = action('切换小说', onSwitch, 'secondary', 'replace');
  const top = div(
    'cdTop',
    div(
      'cdTitle',
      div('cdSpine'),
      div(
        'cdName',
        el('h1', '', project.title),
        div(
          'cdMeta',
          span('cdSource', book.frozen ? '原文快照' : '码字熊书架'),
          span('', '共 ' + episodes.length + ' 章'),
          locked.size ? span('cdSaved', '已导入 ' + locked.size + ' 章') : null,
          state.bible ? span('cdStatus', '已分析') : null,
        ),
      ),
    ),
    div(
      'cdTopActions',
      switcher,
      action(state.imported ? '项目总览' : '全部小说', onHome, 'secondary', state.imported ? 'layout-grid' : 'library'),
    ),
  );
  const { field, shell } = searchBox('搜索章节', '章名、章号或范围，如 12-24');
  field.value = typeof view.q === 'string' ? view.q : '';
  const list = div('cdChapters');
  list.role = 'list';
  list.setAttribute('aria-label', '章节列表');
  const count = span('cdCount', '');
  const locate = action('定位本章', () => reveal(active), 'textBtn', 'scan-eye');
  locate.title = '显示全部章节并回到当前章节';
  const tabs = div('cdFilters');
  const bulk = div('cdBulk');
  const directory = el(
    'section',
    'cdDirectory',
    div('cdTools', div('cdLine', el('h2', '', '章节目录', count), locate), shell, tabs, bulk),
    list,
  );
  const text = el('article', 'cdText');
  text.tabIndex = 0;
  text.setAttribute('aria-label', '原文正文');
  const head = div('cdReadingTitle');
  const prev = action('上一章', () => move(-1), 'cdPrev', 'chevron-left');
  const next = action('下一章', () => move(1), 'cdNext');
  next.append(icon('chevron-right'));
  const index = span('cdIndex', '');
  const back = action(
    '目录',
    () => {
      if (history.state?.chapterReading === book.id) history.back();
      else showReader(false);
    },
    'textBtn cdBack',
    'chevron-left',
  );
  const decrease = action('A−', () => resize(-2), 'cdFont');
  const increase = action('A+', () => resize(2), 'cdFont');
  decrease.setAttribute('aria-label', '缩小字号');
  increase.setAttribute('aria-label', '放大字号');
  const sizeLabel = span('cdSize', '');
  const tools = div(
    'cdLine cdReaderBar',
    div('inline', back, el('span', 'cdEyebrow', icon('book-open-text'), '原文预览')),
    div('cdType', decrease, sizeLabel, increase),
  );
  const preview = el('section', 'cdPreview', tools, head, text, div('cdLine cdReaderNav', prev, index, next));
  const footer = div('cdFooter');
  const note =
    project.changed && !book.frozen
      ? div('cdNotice', icon('info'), '有 ' + project.changed + ' 章原文已更新或移除，已导入的章节继续使用原快照。')
      : null;
  desk.append(top, ...(note ? [note] : []), div('cdSplit', directory, preview), footer);
  if (!hasNew) desk.classList.add('cdReadOnly');

  function persist() {
    if (!desk.isConnected) return;
    Object.assign(view, {
      q: field.value,
      filter,
      size,
      chapter: order[active],
      number: order.length ? active + 1 : 0,
      picks: [...picked].map((i) => order[i]),
    });
    if (list.clientHeight) {
      const first = list.children[Math.floor(list.scrollTop / (list.firstElementChild?.offsetHeight || 1))];
      view.top = list.scrollTop;
      view.anchor = first?.dataset.i != null ? order[Number(first.dataset.i)] : null;
      view.delta = first ? list.scrollTop - first.offsetTop : 0;
    }
    if (text.clientHeight && visible.length) view.read = text.scrollTop;
    remember(shelf.workspace, book.id, view);
  }
  function resize(delta) {
    const progress = text.scrollTop / Math.max(1, text.scrollHeight - text.clientHeight);
    size = Math.max(14, Math.min(22, size + delta));
    text.style.fontSize = size + 'px';
    sizeLabel.textContent = size;
    decrease.disabled = size === 14;
    increase.disabled = size === 22;
    if (delta) {
      text.scrollTop = progress * (text.scrollHeight - text.clientHeight);
      persist();
    }
  }
  function bringIntoView(i, center = false) {
    const row = list.querySelector('[data-i="' + i + '"]');
    if (!row || !list.clientHeight) return;
    const y = row.offsetTop,
      h = row.offsetHeight;
    if (center) list.scrollTop = y - (list.clientHeight - h) / 2;
    else if (y < list.scrollTop) list.scrollTop = y;
    else if (y + h > list.scrollTop + list.clientHeight) list.scrollTop = y + h - list.clientHeight;
  }
  function reveal(i) {
    field.value = '';
    filter = 'all';
    active = i;
    drawList();
    bringIntoView(i, true);
    persist();
  }
  function move(delta) {
    const i = active + delta;
    if (!episodes[i]) return;
    if (!visible.includes(i)) reveal(i);
    else choose(i);
  }
  function showReader(open) {
    persist();
    desk.classList.toggle('cdReading', open);
    if (open) text.scrollTop = view.read || 0;
    else {
      list.scrollTop = view.top || 0;
      bringIntoView(active);
    }
    persist();
  }
  function choose(i, open = false) {
    if (!episodes[i]) return;
    active = i;
    selected?.removeAttribute('aria-current');
    selected = list.querySelector('[data-i="' + i + '"]');
    selected?.setAttribute('aria-current', 'true');
    bringIntoView(i);
    drawReading();
    drawFooter();
    if (open && !preview.clientHeight && !desk.classList.contains('cdReading')) {
      history.pushState({ ...history.state, chapterReading: book.id }, '', location.href);
      showReader(true);
    }
    persist();
  }
  function drawReading() {
    if (!visible.length) {
      head.replaceChildren(el('h2', '', '暂无可预览章节'));
      text.textContent = episodes.length ? '请更换关键词或重置筛选。' : '请先在码字熊保存正文。';
      index.textContent = '';
      prev.disabled = next.disabled = true;
      lastBody = -1;
      return;
    }
    const current = episodes[active],
      title = current?.title || '暂无章节';
    head.replaceChildren(
      div(
        'cdLine',
        span('cdOrdinal', current ? '第 ' + pad(active + 1) + ' 章' : ''),
        span('cdWordCount', current ? number(current.count) + ' 字' : ''),
      ),
      el('h2', '', title),
    );
    if (active !== lastBody) {
      text.textContent = chapterText[active] || '本章暂无正文。';
      text.scrollTop = 0;
      view.read = 0;
      lastBody = active;
    }
    index.textContent = (current ? active + 1 : 0) + ' / ' + episodes.length;
    prev.disabled = active === 0;
    next.disabled = active >= episodes.length - 1;
  }
  function drawFooter() {
    const imported = visible.length && locked.has(active);
    const details = div('cdSummary');
    const controls = div('inline');
    if (hasNew) {
      const counter = el('strong', '', '已选 ' + picked.size + ' 章');
      counter.setAttribute('aria-live', 'polite');
      details.append(
        counter,
        el('small', '', locked.size ? '保留已导入的 ' + locked.size + ' 集' : '一章一集 · 保留原章号'),
      );
      if (visible.length && !imported && episodes[active]?.count) {
        const toggle = action(
          picked.has(active) ? '取消本章' : '选中本章',
          () => {
            togglePick(active, !picked.has(active));
          },
          'secondary cdToggleCurrent',
        );
        controls.append(toggle);
      }
    } else {
      details.append(
        el(
          'strong',
          '',
          imported
            ? '第 ' + pad(active + 1) + ' 章 · 已导入'
            : locked.size
              ? '已导入 ' + locked.size + ' 章'
              : '暂无可导入的正文',
        ),
        el('small', '', locked.size ? '可从目录选择章节进入制作' : '请先在码字熊保存正文'),
      );
    }
    if (imported) {
      const enter = action(
        '进入第 ' + pad(active + 1) + ' 集',
        () => {
          persist();
          onEpisode(active);
        },
        picked.size ? 'secondary' : 'primary',
      );
      enter.append(icon('arrow-right'));
      controls.append(enter);
    }
    if (hasNew) {
      const submit = action(
        (locked.size ? '追加 ' : '导入 ') + picked.size + ' 章',
        () => {
          if (!picked.size) return;
          persist();
          onImport([...locked, ...picked].sort((a, b) => a - b));
        },
        'primary',
      );
      submit.append(icon('arrow-right'));
      submit.disabled = !picked.size || !visible.length;
      controls.append(submit);
    }
    if (!book.frozen) {
      const refresh = action('', onRefresh, 'cdRefresh', 'refresh-cw');
      refresh.title = '刷新书架';
      refresh.setAttribute('aria-label', '刷新书架');
      details.prepend(refresh);
    }
    footer.replaceChildren(details, controls);
  }
  function togglePick(i, on) {
    if (locked.has(i) || !episodes[i]?.count) return;
    if (on) picked.add(i);
    else picked.delete(i);
    if (filter === 'picked') drawList();
    else {
      const box = list.querySelector('[data-i="' + i + '"] input');
      if (box) box.checked = on;
      drawTools();
      drawFooter();
    }
    persist();
  }
  function drawTools() {
    tabs.replaceChildren();
    bulk.replaceChildren();
    const candidates = visible.filter((i) => !locked.has(i) && episodes[i].count);
    const filtered = !!field.value || filter !== 'all';
    if (hasNew) {
      for (const [value, title] of filters) {
        const b = action(
          title + (value === 'picked' ? ' ' + picked.size : ''),
          () => {
            filter = value;
            drawList(true);
            persist();
          },
          'cdTab',
        );
        b.setAttribute('aria-pressed', String(filter === value));
        tabs.append(b);
      }
      const all = candidates.every((i) => picked.has(i));
      const toggle = action(
        all && candidates.length ? '取消全选' : filtered ? '全选结果' : '全选',
        () => {
          for (const i of candidates)
            if (all) picked.delete(i);
            else picked.add(i);
          drawList();
          persist();
        },
        'textBtn',
      );
      toggle.disabled = !candidates.length;
      const only = action(
        '仅选结果',
        () => {
          picked.clear();
          for (const i of candidates) picked.add(i);
          drawList();
          persist();
        },
        'textBtn',
      );
      only.title = '清除其他待选章节，只保留当前搜索结果';
      only.disabled = !candidates.length;
      bulk.append(toggle);
      if (field.value) bulk.append(only);
      if (picked.size && (!all || filtered) && filter !== 'picked') {
        bulk.append(
          action(
            '清空已选',
            () => {
              picked.clear();
              drawList();
              persist();
            },
            'textBtn',
          ),
        );
      }
    }
    if (filtered) bulk.prepend(action('重置筛选', () => reveal(active), 'textBtn', 'x'));
    bulk.hidden = !bulk.childElementCount;
    tabs.hidden = !tabs.childElementCount;
    count.textContent = filtered ? visible.length + ' / ' + episodes.length : String(episodes.length);
    locate.disabled = !episodes.length;
  }
  function drawList(reset = false) {
    const top = reset ? 0 : list.scrollTop;
    visible = matchingChapters(episodes, field.value, filter, locked, picked);
    const rows = document.createDocumentFragment();
    selected = null;
    if (visible.length && !visible.includes(active)) active = visible[0];
    for (const i of visible) {
      const e = episodes[i],
        imported = locked.has(i);
      const row = el('div', 'cdRow');
      row.role = 'listitem';
      row.dataset.i = i;
      if (i === active) {
        selected = row;
        row.setAttribute('aria-current', 'true');
      }
      if (!imported && e.count) {
        const checkbox = el('input', '');
        checkbox.type = 'checkbox';
        checkbox.checked = picked.has(i);
        checkbox.autocomplete = 'off';
        checkbox.setAttribute('aria-label', '选择第 ' + (i + 1) + ' 章 ' + e.title);
        checkbox.onchange = () => togglePick(i, checkbox.checked);
        row.append(el('label', 'cdCheck', checkbox));
      }
      const b = action('', () => choose(i, true), 'cdRead');
      b.setAttribute('aria-label', '预览第 ' + (i + 1) + ' 章 ' + e.title);
      b.append(
        span('cdNumber', pad(i + 1)),
        span('cdChapterName', e.title),
        imported
          ? span('cdLinked', '第 ' + pad(i + 1) + ' 集')
          : span('cdLength', e.count ? number(e.count) + ' 字' : '暂无正文'),
      );
      if (imported) b.title = '已导入 · 点击预览《' + e.title + '》';
      else b.title = e.title;
      row.append(b);
      rows.append(row);
    }
    if (!visible.length)
      rows.append(
        div(
          'cdEmpty',
          icon('book-open'),
          span(
            '',
            !episodes.length ? '暂无章节' : filter === 'picked' && !picked.size ? '还没有选择章节' : '没有匹配的章节',
          ),
          episodes.length ? action('显示全部章节', () => reveal(active), 'secondary') : null,
        ),
      );
    list.replaceChildren(rows);
    list.scrollTop = top;
    drawTools();
    drawReading();
    drawFooter();
    if (reset) bringIntoView(active);
  }
  function restore() {
    if (!desk.isConnected) return;
    field.value = view.q || '';
    const read = view.read || 0;
    const i = order.indexOf(view.anchor);
    const row = list.querySelector('[data-i="' + i + '"]');
    list.scrollTop = row ? row.offsetTop + (view.delta || 0) : view.top || 0;
    text.scrollTop = read;
    if (view.top == null) bringIntoView(active, true);
    persist();
  }
  function search() {
    drawList(true);
    persist();
  }
  field.oninput = search;
  field.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter' && visible.length) {
      e.preventDefault();
      choose(visible[0], true);
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      reveal(active);
    }
  };
  list.onkeydown = (e) => {
    if (!['ArrowUp', 'ArrowDown'].includes(e.key) || !visible.length) return;
    e.preventDefault();
    const i = visible.indexOf(Number(e.target.closest('.cdRow')?.dataset.i));
    const j = visible[Math.max(0, Math.min(visible.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
    choose(j);
    selected?.querySelector('button').focus({ preventScroll: true });
  };
  desk.onkeydown = (e) => {
    if (e.key === 'Escape' && desk.classList.contains('cdReading') && e.target !== field) back.click();
  };
  if (history.state?.chapterReading === book.id) desk.classList.add('cdReading');
  const initialRead = active >= 0 && order[active] === view.chapter ? view.read || 0 : 0;
  resize(0);
  drawList();
  view.read = initialRead;
  let timer;
  const onScroll = () => {
    clearTimeout(timer);
    timer = setTimeout(persist, 80);
  };
  list.onscroll = text.onscroll = onScroll;
  desk.showReader = showReader;
  desk.capture = persist;
  desk.restore = restore;
  queueMicrotask(restore);
  return desk;
}
