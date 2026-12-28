import { bookGroups, newId } from './library-data.js';
import { bookMapLimits, graphKey, mapLimits } from './story-map-data.js';
import { button, iconNode, node } from './ui.js';
import { personStatus, statusName } from './evolution-ui.js';
import { findRecords, indexRecords } from './folio-index.js';
import { mountAtlas } from './atlas.js';

const $ = id => document.getElementById(id);
const names = { atlas: '故事地图', overview: '总览', characters: '人物', locations: '地点', scenes: '场景', beats: '剧情脉络', hooks: '钩子', chapters: '章节' };
const icons = { atlas: 'atlas', overview: 'open-book', characters: 'people', locations: 'pin', scenes: 'scenery', beats: 'timeline', hooks: 'link', chapters: 'pen' };
const PAGE = 24;

function command(text, icon, handler, style = 'folio-action', label = text) {
  const el = button('', style);
  if (icon) el.append(iconNode(icon));
  if (text) el.append(node('span', '', text));
  if (label && label !== text) {
    el.title = label;
    el.setAttribute('aria-label', label);
  }
  el.addEventListener('click', handler);
  return el;
}
function picker(name, options, value, change) {
  const select = node('select');
  select.setAttribute('aria-label', name);
  select.title = name;
  for (const [id, text] of options) select.append(new Option(text, id));
  select.value = value;
  select.addEventListener('change', () => change(select.value));
  return select;
}
function badge(row) {
  const image = node('span', 'folio-stamp');
  image.setAttribute('aria-hidden', 'true');
  if (row.group === 'characters') {
    image.textContent = Array.from(row.title)[0] || '人';
    image.dataset.ink = row.index % 6;
  } else if (row.group === 'beats') image.textContent = String(row.index + 1).padStart(2, '0');
  else image.append(iconNode(icons[row.group]));
  return image;
}
function summary(row, name = row.title) {
  const block = node('span', 'folio-summary');
  const title = node('strong', '', name || '未命名' + names[row.group]);
  block.append(title);
  if (row.summary) block.append(node('small', '', row.summary));
  return block;
}
function searchField(label) {
  const box = node('label', 'folio-search');
  const input = node('input');
  input.type = 'search';
  input.autocomplete = 'off';
  input.placeholder = label;
  input.setAttribute('aria-label', label);
  box.append(iconNode('search'), input);
  return { box, input };
}

function mountFinder({ getBook, openSetting, openChapter }) {
  const dialog = $('book-finder');
  const { box, input } = searchField('搜索人物、关系、地点、场景、情节或章节');
  const results = node('div', 'finder-results');
  results.id = 'finder-options';
  results.setAttribute('role', 'listbox');
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-controls', results.id);
  input.setAttribute('aria-expanded', 'true');
  input.setAttribute('aria-autocomplete', 'list');
  const header = node('header');
  header.append(box, command('', 'x', () => dialog.close(), 'icon-button', '关闭搜索'));
  const hint = node('footer');
  const total = node('span');
  total.setAttribute('role', 'status');
  const limit = 30;
  let all = [], hits = [], active = 0, start = 0;
  const prev = command('', 'arrow-left', () => turn(-1), 'icon-button', '上一页');
  const next = command('', 'arrow-right', () => turn(1), 'icon-button', '下一页');
  const pages = node('div', 'finder-pages');
  pages.append(prev, total, next);
  hint.append(pages, node('span', '', '↑ ↓ 选择　↵ 打开'));
  dialog.append(header, results, hint);
  function highlight(index) {
    const rows = results.querySelectorAll('button');
    if (!rows.length) { input.removeAttribute('aria-activedescendant'); return; }
    rows[active]?.setAttribute('aria-selected', 'false');
    active = (index + rows.length) % rows.length;
    const current = rows[active];
    current.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', current.id);
    current.scrollIntoView({ block: 'nearest' });
  }
  function search() {
    hits = findRecords(all, { query: input.value });
    start = 0;
    render();
  }
  function turn(direction, selectLast = false) {
    start += direction * limit;
    render();
    input.focus({ preventScroll: true });
    if (selectLast) highlight(-1);
  }
  function render() {
    const shown = hits.slice(start, start + limit);
    prev.hidden = next.hidden = hits.length <= limit;
    prev.disabled = start === 0;
    next.disabled = start + limit >= hits.length;
    total.textContent = hits.length > limit ? (start + 1) + '–' + (start + shown.length) + ' / ' + hits.length : hits.length + ' 项结果';
    results.replaceChildren(...shown.map((row, i) => {
      const target = button('', 'finder-entry');
      target.id = 'finder-result-' + i;
      target.tabIndex = -1;
      target.setAttribute('role', 'option');
      target.setAttribute('aria-posinset', start + i + 1);
      target.setAttribute('aria-setsize', hits.length);
      target.append(badge(row), summary(row), node('small', '', names[row.group]), iconNode('arrow-up-right'));
      target.addEventListener('click', () => {
        dialog.close();
        if (row.group === 'chapters') openChapter(row.item);
        else openSetting({ group: row.group, id: row.item.id });
      });
      return target;
    }));
    if (!hits.length) results.append(node('p', 'folio-quiet', '没有匹配的资料，试试姓名、身份或关系。'));
    results.scrollTop = 0;
    highlight(0);
  }
  function open() {
    if ($('app').dataset.view === 'home' || document.querySelector('dialog[open]')) return;
    const book = getBook();
    all = ['characters','locations','scenes','beats','hooks','chapters'].flatMap(group => indexRecords(book, group));
    input.value = '';
    dialog.showModal();
    search();
    input.focus();
  }
  dialog.addEventListener('close', () => { all = []; hits = []; results.replaceChildren(); });
  input.addEventListener('input', search);
  input.addEventListener('keydown', e => {
    if (e.isComposing) return;
    if (e.key === 'Enter') results.querySelector('[aria-selected=true]')?.click();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const down = e.key === 'ArrowDown';
      if (down && active === limit - 1 && !next.disabled) turn(1);
      else if (!down && active === 0 && !prev.disabled) turn(-1, true);
      else if (down ? active < results.childElementCount - 1 : active > 0) highlight(active + (down ? 1 : -1));
    }
  });
  for (const trigger of document.querySelectorAll('[data-find-book]')) trigger.addEventListener('click', open);
  $('finder-key').textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
  document.addEventListener('keydown', e => {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'k' || e.isComposing || e.defaultPrevented ||
        document.querySelector('dialog[open]') || $('app').dataset.view === 'home') return;
    e.preventDefault(); open();
  });
}

function editDialog(title, item, fields, submit, withStatus = false) {
  const dialog = $('folio-edit');
  const form = node('form');
  const head = node('header');
  const heading = node('h2', '', title);
  heading.id = 'folio-edit-title';
  head.append(heading, command('', 'x', () => dialog.close(), 'icon-button', '关闭编辑'));
  form.append(head);
  const values = {};
  const status = withStatus && personStatus(item);
  for (const [key, label, max, rows, placeholder] of fields) {
    const wrapper = node('label', 'folio-input');
    const field = node(rows ? 'textarea' : 'input');
    if (rows) field.rows = rows;
    field.name = key;
    field.value = item[key] || '';
    field.maxLength = max;
    field.placeholder = placeholder || '';
    field.required = key === 'name' || key === 'title';
    field.addEventListener('input', () => field.setCustomValidity(''));
    wrapper.append(node('span', '', label), field);
    values[key] = field;
    if (status && key === 'name') {
      const row = node('div', 'folio-edit-line');
      const statusLabel = node('label', 'folio-input');
      statusLabel.append(node('span', '', '人物状态'), status);
      row.append(wrapper, statusLabel);
      form.append(row);
    } else form.append(wrapper);
  }
  const footer = node('footer');
  const save = button('保存', 'primary-button');
  save.type = 'submit';
  footer.append(command('取消', '', () => dialog.close(), 'outline-button'), save);
  form.append(footer);
  form.addEventListener('submit', e => {
    e.preventDefault();
    const change = {};
    for (const [key, field] of Object.entries(values)) {
      if (field.required && !field.value.trim()) {
        field.setCustomValidity('请填写名称');
        field.reportValidity();
        return;
      }
      change[key] = field.value.trim();
    }
    if (status) change.status = status.value;
    dialog.close();
    submit(change);
  });
  dialog.replaceChildren(form);
  dialog.showModal();
  dialog.scrollTop = 0;
  form.querySelector('input,textarea').focus({ preventScroll: true });
}


export function mountFolio(options) {
  const { getBook, queueSave, syncBook, refreshIndex, bookProgress, openBookGraph, openChapter, bookHooks, refreshEvolution } = options;
  const view = $('book-view'), body = $('bible-body'), tabs = $('bible-tabs');
  const keys = Object.keys(names).filter(key => key !== 'chapters');
  let bookId, group, local = {}, unmountAtlas;
  mountFinder(options);

  function masthead() {
    const book = getBook();
    $('book-title').textContent = $('book-title').title = book.title;
    $('book-genre').textContent = book.genre;
    $('book-genre').hidden = !book.genre.trim();
  }
  function editOverview(world) {
    const book = getBook();
    editDialog(world ? '编辑世界观' : '编辑作品信息', book, world
      ? [['world', '时代、背景与规则', mapLimits.world, 12, '写下全书通用的规则与限制']]
      : [['title', '小说名', 60], ['genre', '题材', 32, 0, '例如，历史、玄幻、言情'],
        ['premise', '故事简介', 1100, 8, '谁在怎样的世界里，想要什么？']], change => {
      Object.assign(book, change);
      queueSave(); syncBook(); masthead(); refreshIndex();
      if (group === 'overview') render();
    });
  }
  $('folio-title-edit').addEventListener('click', () => editOverview(false));
  function overview(book) {
    const sheet = node('div', 'folio-overview');
    const text = node('section', 'folio-story');
    for (const [key, name, icon, placeholder] of [['premise','故事简介','open-book','写下主角、困境和故事的开端'], ['world','世界观','compass','设定故事发生的时代、地点和规则']]) {
      const block = node('article', 'story-note');
      if (key === 'world') { block.id = 'bible-world'; block.tabIndex = -1; }
      const heading = node('header');
      const edit = () => editOverview(key === 'world');
      heading.append(iconNode(icon), node('h2', '', name), command('编辑', 'pencil-small', edit, 'folio-action', '编辑' + name));
      block.append(heading);
      if (book[key]?.trim()) block.append(node('p', '', book[key]));
      else block.append(command(placeholder, 'plus', edit, 'folio-add-note'));
      text.append(block);
    }
    const people = node('aside', 'folio-overview-people');
    const heading = node('header');
    const rows = indexRecords(book, 'characters');
    heading.append(node('h2', '', '人物小传'), command('查看全部', 'chevron-right', () => show('characters'), 'folio-action folio-forward'));
    people.append(heading);
    rows.sort((a,b) => Number(!!b.item.starred) - Number(!!a.item.starred));
    for (const row of rows.slice(0, 5)) {
      const entry = button('', 'folio-shortcut');
      entry.append(badge(row), summary(row), iconNode('chevron-right'));
      entry.addEventListener('click', () => show('characters', row.item.id));
      people.append(entry);
    }
    if (!rows.length) people.append(command('添加第一位人物', 'plus', () => editRecord('characters'), 'folio-add-note'));
    if (rows.length > 1) people.append(command('人物关系图', 'map', () => graph(), 'outline-button'));
    sheet.append(text, people);
    body.append(sheet);
  }

  function graph(id) {
    openBookGraph(id);
    $('map-dialog').addEventListener('close', () => {
      if ($('app').dataset.view !== 'book') return;
      render(); refreshIndex();
      body.querySelector(id ? '.folio-person-map' : '.folio-open-map')?.focus({ preventScroll: true });
    }, { once: true });
  }
  function editRecord(key, item) {
    const book = getBook(), collection = book.bible[key];
    const label = key === 'beats' ? '情节' : names[key];
    const fields = [['name', key === 'characters' ? '姓名' : label + '名称', mapLimits.name]];
    for (const [field, name] of bookGroups[key].settings) {
      const short = field === 'role' || field === 'place';
      fields.push([field, name, short ? mapLimits.short : mapLimits.detail, short ? 0 : key === 'characters' ? 3 : 6]);
    }
    if (key === 'characters') fields.push(['state', '当前处境与成长', mapLimits.detail, 3]);
    editDialog((item ? '编辑' : '添加') + label, item || {}, fields, change => {
      if (!item && collection.length >= bookMapLimits[key]) return;
      if (item && key === 'locations' && item.name.trim() && item.name !== change.name) {
        for (const scene of book.bible.scenes) if (scene.location === item.id || (!scene.location && scene.place.trim() === item.name.trim())) {
          scene.place = change.name;
        }
      }
      const selected = item || { id: newId() };
      Object.assign(selected, change);
      if (selected.status === '') delete selected.status;
      if (!item) collection.push(selected);
      queueSave(); refreshIndex();
      if (group === 'atlas' && key === 'scenes') {
        local.atlas = { locate: 'scene:' + selected.id };
        show('atlas');
      } else show(key, selected.id);
    }, key === 'characters');
  }
  function removeRecord(row) {
    const book = getBook(), records = book.bible[group], { item } = row;
    if (!window.confirm('从全书设定移除「' + row.title + '」？' + (row.edges.length ? '关联的 ' + row.edges.length + ' 条全书关系也将移除。' : ''))) return;
    records.splice(row.index, 1);
    if (group === 'characters') {
      book.bible.relations = book.bible.relations.filter(link => link.from !== item.id && link.to !== item.id);
      delete book.bible.positions[graphKey('person', item.id)];
    }
    if (group === 'locations') {
      for (const scene of book.bible.scenes) if (scene.location === item.id) delete scene.location;
    }
    queueSave(); refreshIndex(); render();
  }
  function links(label, entries, renderLink) {
    const box = node('section', 'folio-links');
    const heading = node('h4', '', label);
    heading.append(node('small', '', entries.length));
    box.append(heading);
    const list = node('div');
    let count = 0;
    const more = command('更多', 'chevron-down', append, 'folio-action');
    function append() {
      more.remove();
      const end = Math.min(count + 8, entries.length);
      while (count < end) list.append(renderLink(entries[count++]));
      if (count < entries.length) list.append(more);
    }
    append();
    box.append(list);
    return box;
  }

  function profile(row, panel, state, back) {
    const book = getBook();
    const { item, edges, chapters } = row;
    const people = group === 'characters';
    const entry = node('article', 'folio-page');
    entry.dataset.recordId = item.id;
    entry.tabIndex = -1;
    const header = node('header', 'folio-info');
    const title = node('h3', '', row.title || '未命名' + names[group]);
    const controls = node('div', 'folio-tools');
    if (people) {
      controls.append(command('', 'atlas', () => {
        local.atlas = { person: item.id };
        show('atlas');
      }, 'icon-button', '在地图查看足迹'));
      const star = command('', 'star', () => {
        if (item.starred) delete item.starred;
        else item.starred = true;
        queueSave(); refreshIndex(); render();
      }, 'icon-button folio-star', item.starred ? '取消星标' : '设为星标');
      star.setAttribute('aria-pressed', String(!!item.starred));
      controls.append(star);
    }
    if (group === 'beats') for (const [step, icon, label] of [[-1, 'arrow-up', '前移情节'], [1, 'arrow-down', '后移情节']]) {
      const move = command('', icon, () => {
        const items = book.bible.beats, pos = row.index;
        [items[pos], items[pos + step]] = [items[pos + step], items[pos]];
        queueSave(); refreshIndex(); render(item.id);
      }, 'icon-button', label);
      move.disabled = !book.bible.beats[row.index + step];
      controls.append(move);
    }
    controls.append(command('编辑', 'pencil-small', () => editRecord(group, item), 'outline-button', '编辑' + row.title),
      command('', 'trash', () => removeRecord(row), 'icon-button folio-remove', '移除' + row.title));
    header.append(badge(row), title);
    if (people && statusName(item)) {
      const status = node('small', 'folio-life', statusName(item));
      status.dataset.status = item.status;
      header.append(status);
    }
    header.append(controls);
    entry.append(header);
    const fields = [...bookGroups[group].settings];
    if (people) fields.push(['state', '当前处境与成长']);
    for (const [key, label] of fields) {
      const section = node('section', 'folio-detail');
      section.append(node('h4', '', label));
      if (item[key]?.trim()) section.append(node('p', '', item[key]));
      else section.append(command('补充' + label, 'plus', () => editRecord(group, item), 'folio-quiet'));
      entry.append(section);
    }
    if (people) {
      const section = links('人物关系', edges, ({ peer, link, incoming }) => {
        const peerButton = button('', 'folio-link');
        const other = node('strong', '', peer.name);
        const arrow = iconNode(incoming ? 'arrow-left' : 'arrow-right');
        peerButton.append(arrow, other, node('span', '', link.label || '未标注'));
        peerButton.title = [incoming ? peer.name : row.title, '→', incoming ? row.title : peer.name, link.label, link.detail].filter(Boolean).join(' ');
        peerButton.addEventListener('click', () => {
          state.trail.push({ ...state, trail: undefined });
          show('characters', peer.id, true);
        });
        return peerButton;
      });
      section.querySelector('h4').append(command('查看关系图', 'map', () => graph(item.id), 'folio-action folio-person-map'));
      if (!edges.length) section.append(node('p', 'folio-quiet', '暂未建立人物关系'));
      entry.append(section);
    }
    if (chapters.length) entry.append(links('关联章节', chapters, ({ chapter, index }) => {
      const link = command(String(index + 1).padStart(2, '0') + '  ' + chapter.title, 'arrow-up-right', () => openChapter(chapter), 'folio-link folio-forward');
      link.title = chapter.title;
      return link;
    }));
    const nav = node('div', 'folio-back-row');
    const close = command('返回' + names[group] + '列表', 'arrow-left', back, 'folio-action folio-back');
    nav.append(close);
    if (state.trail.length) nav.append(command('上一位人物', 'history', () => {
      const before = state.trail.pop();
      Object.assign(state, before, { trail: state.trail });
      render();
    }));
    panel.replaceChildren(nav, entry);
    panel.scrollTop = 0;
  }


  function directory(book, focusId) {
    const people = group === 'characters', hooks = group === 'hooks';
    const state = local[group] ??= { query: '', filter: '', order: '', scroll: 0, trail: [], detail: false };
    const all = indexRecords(book, group);
    const filterRows = () => findRecords(all, { ...state, active: book.active });
    if (focusId) {
      if (!filterRows().some(r => r.item.id === focusId)) { state.query = ''; state.filter = ''; }
      Object.assign(state, { id: focusId, scroll: 0, detail: true });
    }
    const root = node('section', 'folio-directory');
    const tools = node('header', 'folio-toolbar');
    const { box, input } = searchField(people ? '搜索姓名、身份、关系或章节' : '搜索' + names[group] + '名称或内容');
    input.value = state.query;
    const column = node('div', 'folio-column');
    const panel = node('section', 'folio-profile');
    panel.setAttribute('aria-label', names[group] + '详情');
    const list = node('div', 'folio-list');
    const number = node('span');
    number.setAttribute('role', 'status');
    const pagebar = node('footer', 'folio-pagination');
    const frame = node('div', 'folio-split');
    frame.append(column, panel);
    if (!hooks && all.length < bookMapLimits[group]) {
      tools.append(command('添加' + (group === 'beats' ? '情节' : names[group]), 'plus', () => editRecord(group), 'primary-button'));
    }
    if (people && all.length) {
      tools.prepend(command('关系图', 'map', () => graph(), 'outline-button folio-open-map', '全书人物关系'));
    }
    if (!all.length) {
      const empty = node('div', 'folio-empty');
      empty.append(iconNode(icons[group]), node('h3', '', '还没有' + names[group]));
      if (hooks) empty.append(node('p', '', '在正文里选中文字，点击「标记钩子」即可添加。'));
      else empty.append(tools.lastChild);
      body.append(empty);
      return;
    }
    const filters = [['', '全部人物'], ['star', '星标人物'], ['current','本章人物'], ['active','在场'], ['absent','退场'], ['dead','离世'],
      ['unset','未标注'], ['linked','有关联'], ['detached','暂无关系']];
    const filter = picker('筛选人物', filters, state.filter, value => { state.filter = value; reset(); });
    if (people) tools.prepend(filter);
    tools.prepend(box);
    const orders = [['', '默认顺序'], ['name', '名称排序'], ['new', '最新添加']];
    if (!hooks && group !== 'beats') orders.push(['latest', '最近关联章节']);
    if (people) orders.push(['relations', '关系数量']);
    const sort = picker('排列顺序', orders, state.order, value => { state.order = value; reset(); });
    const upper = node('div', 'folio-counter');
    upper.append(number);
    if (group !== 'beats') upper.append(sort);
    column.append(upper, list, pagebar);
    const empty = node('div', 'folio-empty');
    empty.append(iconNode('search'), node('h3', '', '没有匹配的' + names[group]), command('清除筛选', 'refresh', () => {
      input.value = state.query = filter.value = state.filter = ''; reset(); input.focus();
    }, 'outline-button'));
    root.append(tools, frame, empty);
    body.append(root);
    let hits, selected, page, visible;
    function back() {
      state.detail = false;
      root.classList.remove('show-detail');
      list.querySelector('[aria-current]')?.focus({ preventScroll: true });
    }
    function select(row, explicit = false) {
      state.id = row.item.id;
      selected = hits.indexOf(row);
      if (explicit) { state.trail = []; state.detail = true; }
      root.classList.toggle('show-detail', state.detail);
      for (const [i, el] of Array.from(list.children).entries()) {
        if (visible[i] === row) el.setAttribute('aria-current', 'true');
        else el.removeAttribute('aria-current');
      }
      if (hooks) {
        panel.replaceChildren(command('返回钩子列表', 'arrow-left', back, 'folio-action folio-back'));
        bookHooks.renderCards(panel, [row.item]);
        panel.scrollTop = 0;
      } else profile(row, panel, state, back);
      if (explicit && !column.getClientRects().length) panel.querySelector('.folio-back')?.focus({ preventScroll: true });
    }
    function turn(to) {
      state.id = hits[to * PAGE].item.id;
      state.scroll = 0;
      state.trail = [];
      draw();
      list.firstElementChild?.focus({ preventScroll: true });
    }
    function draw() {
      hits = filterRows();
      empty.hidden = !!hits.length;
      frame.hidden = !hits.length;
      if (!hits.length) { root.classList.remove('show-detail'); return; }
      selected = Math.max(0, hits.findIndex(r => r.item.id === state.id));
      page = Math.floor(selected / PAGE);
      number.textContent = (state.query || state.filter ? '匹配 ' + hits.length + ' / ' : '共 ') + all.length + (people ? ' 人' : ' 项');
      visible = hits.slice(page * PAGE, (page + 1) * PAGE);
      list.replaceChildren(...visible.map(row => {
        const entry = button('', 'folio-row');
        entry.title = [row.title, row.summary].filter(Boolean).join(' · ');
        entry.append(badge(row), summary(row));
        if (row.item.starred) entry.append(iconNode('star', 'folio-starred'));
        if (people && ['absent','dead'].includes(row.status)) entry.append(node('small', 'folio-muted', statusName(row.item)));
        if (hooks) entry.append(node('small', 'folio-muted', row.item.payoff ? '已回收' : '待回收'));
        entry.append(iconNode('chevron-right'));
        entry.addEventListener('click', () => select(row, true));
        return entry;
      }));
      select(hits[selected]);
      const pages = Math.ceil(hits.length / PAGE);
      pagebar.hidden = pages < 2;
      pagebar.replaceChildren();
      if (pages > 1) {
        const prev = command('', 'chevron-right', () => turn(page - 1), 'icon-button', '上一页');
        const next = command('', 'chevron-right', () => turn(page + 1), 'icon-button', '下一页');
        const field = node('input');
        field.type = 'number';
        field.min = 1; field.max = pages; field.value = page + 1;
        field.setAttribute('aria-label', '跳到页码');
        field.addEventListener('focus', () => field.select());
        field.addEventListener('keydown', e => {
          if (e.key === 'Enter') {
            const target = field.valueAsNumber;
            if (field.value && field.checkValidity()) turn(target - 1);
            else field.value = page + 1;
          }
        });
        field.addEventListener('blur', () => { field.value = page + 1; });
        prev.disabled = page === 0; next.disabled = page + 1 === pages;
        pagebar.append(prev, field, node('span', '', '/ ' + pages), next);
      }
      list.scrollTop = state.scroll;
      const pick = list.querySelector('[aria-current]');
      if (pick && column.clientWidth) {
        const y = pick.getBoundingClientRect().top - list.getBoundingClientRect().top;
        if (y < 0 || y + pick.clientHeight > list.clientHeight) list.scrollTop += y - list.clientHeight / 2 + pick.clientHeight / 2;
      }
    }
    function reset() {
      Object.assign(state, { id: null, scroll: 0, trail: [], detail: false });
      draw();
    }
    list.addEventListener('scroll', () => { if (list.clientHeight) state.scroll = list.scrollTop; });
    input.addEventListener('input', () => { state.query = input.value; reset(); });
    function navigate(e) {
      if (e.isComposing || !hits.length) return;
      if (e.key === 'Enter' && e.target === input) {
        e.preventDefault();
        select(hits[selected], true);
        if (column.clientWidth) list.querySelector('[aria-current]')?.focus();
      }
      if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
      e.preventDefault();
      const next = Math.min(hits.length - 1, Math.max(0, selected + (e.key === 'ArrowDown' ? 1 : -1)));
      if (Math.floor(next / PAGE) !== page) { state.id = hits[next].item.id; draw(); }
      else select(hits[next]);
      const entry = list.querySelector('[aria-current]');
      entry?.scrollIntoView({ block: 'nearest' });
      if (e.target !== input) entry?.focus({ preventScroll: true });
    }
    list.addEventListener('keydown', navigate);
    input.addEventListener('keydown', navigate);
    root.addEventListener('keydown', e => { if (e.key === 'Escape' && state.detail) back(); });
    draw();
  }
  function render(id) {
    const book = getBook();
    unmountAtlas?.();
    unmountAtlas = undefined;
    view.dataset.section = group;
    body.replaceChildren();
    body.setAttribute('aria-labelledby', 'bible-tab-' + group);
    for (const tab of tabs.children) {
      const key = tab.dataset.tab;
      const selected = key === group;
      tab.tabIndex = selected ? 0 : -1;
      tab.setAttribute('aria-selected', selected);
      if (tab.querySelector('small')) tab.querySelector('small').textContent = key === 'hooks' ? book.hooks.length : book.bible[key].length;
    }
    if (group === 'atlas') {
      unmountAtlas = mountAtlas(body, { book, state: local.atlas ??= {}, show, editRecord, queueSave, openChapter });
    } else if (group === 'overview') overview(book);
    else directory(book, id);
  }
  function show(key, id, follow = false) {
    if (!keys.includes(key)) return;
    group = key;
    if (local[group] && !follow && id) local[group].trail = [];
    if (local[group] && !id) local[group].detail = false;
    render(id);
    view.scrollTop = 0;
    body.scrollTop = 0;
  }
  for (const key of keys) {
    const tab = command(names[key], icons[key], () => show(key), 'bible-tab');
    if (key !== 'overview' && key !== 'atlas') {
      const count = node('small');
      count.setAttribute('aria-hidden', 'true');
      tab.append(count);
    }
    tab.id = 'bible-tab-' + key;
    tab.dataset.tab = key;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', 'bible-body');
    tabs.append(tab);
  }
  tabs.addEventListener('keydown', e => {
    const i = keys.indexOf(group), n = keys.length;
    const key = keys[{ ArrowRight:(i+1)%n, ArrowLeft:(i+n-1)%n, Home:0, End:n-1 }[e.key]];
    if (!key) return;
    e.preventDefault(); show(key); $('bible-tab-' + key).focus();
  });
  return function renderBook(target) {
    const book = getBook();
    if (book.id !== bookId) { group = 'atlas'; local = {}; bookId = book.id; }
    $('book-progress').textContent = bookProgress(book);
    $('book-continue').hidden = !book.chapters.length;
    masthead();
    refreshEvolution();
    if (target) {
      show(target.group, target.id);
      const focus = target.id ? body.querySelector('[data-record-id]') :
        target.group === 'overview' ? $('bible-world') : body.querySelector('input[type=search]');
      focus?.focus({ preventScroll: true });
      if (target.group === 'overview') focus?.scrollIntoView({ block: 'nearest' });
    } else render();
  };
}
