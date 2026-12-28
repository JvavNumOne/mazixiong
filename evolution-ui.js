import { anchorMatches, uniqueOccurrence } from './book-hooks.js';
import { graphKey } from './story-map-data.js';
import { button, iconNode, node } from './ui.js';

const $ = id => document.getElementById(id);
const statuses = { active: '在场', absent: '退场', dead: '离世' };
const types = { person: '新人物', state: '人物变化', relation: '关系变化', place: '新地点', scene: '新场景' };
const normalize = text => text.trim().normalize('NFKC').toLowerCase();
const recordText = item => normalize([item.name, item.role, item.personality, item.place, item.detail, item.state, statusName(item)].join(' '));

export function statusName(item) {
  return Object.hasOwn(statuses, item.status) ? statuses[item.status] : '';
}

// Only the inspector and global dossier save on change. Quick edit waits for submit.
export function personStatus(item, onChange) {
  const picker = node('select', 'person-status');
  picker.setAttribute('aria-label', '人物状态');
  picker.append(new Option('未标注', ''), ...Object.entries(statuses).map(([value, name]) => new Option(name, value)));
  picker.value = picker.dataset.status = statusName(item) ? item.status : '';
  picker.addEventListener('change', () => {
    picker.dataset.status = picker.value;
    if (!onChange) return;
    if (picker.value) item.status = picker.value;
    else delete item.status;
    onChange();
  });
  return picker;
}

export function mountEvolution({ getBook, jump }) {
  const dialog = $('evolution-dialog');
  const results = $('evolution-results');
  const list = $('evolution-list');
  const search = $('evolution-search');
  const type = $('evolution-type');
  type.append(new Option('全部类型', ''), ...Object.entries(types).map(([value, name]) => new Option(name, value)));
  let entries = [];

  function rowFor({ chapter, change }) {
    const { name, type, before, detail } = change;
    const quote = typeof change.quote === 'string' ? change.quote : '';
    const anchor = { chapterId: chapter.id, start: change.start, quote };
    if (!anchorMatches(chapter.body, anchor)) anchor.start = uniqueOccurrence(chapter.body, quote);
    const article = node('article', 'evolution-entry');
    const head = node('div', 'evolution-entry-head');
    const locate = button('', 'evolution-locate');
    const action = anchor.start >= 0 ? '看原文' : '看本章';
    locate.append(node('span', '', action), iconNode('arrow-up-right'));
    locate.setAttribute('aria-label', `${name}，${action}`);
    locate.addEventListener('click', () => { dialog.close(); jump(anchor); });
    head.append(node('span', 'evolution-kind', types[type]), node('h4', '', name), locate);
    article.append(head);
    if (before) article.append(node('p', 'evolution-before', '此前 · ' + before));
    if (detail) article.append(node('p', 'evolution-detail', detail));
    if (quote) article.append(node('blockquote', '', quote));
    if (anchor.start < 0) article.append(node('small', 'evolution-warning',
      quote && chapter.body.includes(quote) ? '引文出现多次，请在本章核对。' : '原文已改，请核对这条记录。'));
    return article;
  }

  // Keep the mounted list small even for books with thousands of chapters.
  function render() {
    const query = normalize(search.value);
    const matches = entries.filter(({ change, haystack }) => (!type.value || change.type === type.value) && haystack.includes(query));
    list.replaceChildren();
    list.scrollTop = 0;
    results.textContent = entries.length ? `${matches.length} 条记录 · 按章节倒序` : '';
    if (!matches.length) {
      list.append(node('p', 'bible-empty', entries.length ? '没有匹配的记录，试试其他关键词或类型。'
        : '自动创作时，正文中出现的新人物、新地点和关系变化会记录在这里。'));
      return;
    }
    let cursor = 0;
    let section;
    const more = button('加载更早的记录', 'outline-button evolution-more');
    function appendBatch() {
      const end = Math.min(cursor + 30, matches.length);
      const firstNew = cursor;
      while (cursor < end) {
        const entry = matches[cursor];
        if (matches[cursor - 1]?.chapter !== entry.chapter) {
          section = node('section', 'evolution-chapter');
          const title = node('h3');
          title.append(node('span', '', `第 ${entry.number} 章`), document.createTextNode(entry.chapter.title));
          section.append(title);
          list.append(section);
        }
        const article = rowFor(entry);
        section.append(article);
        if (firstNew && cursor === firstNew) article.querySelector('button').focus({ preventScroll: true });
        cursor++;
      }
      if (cursor < matches.length) list.append(more);
      else more.remove();
    }
    more.addEventListener('click', appendBatch);
    appendBatch();
  }

  $('evolution-open').addEventListener('click', () => {
    search.value = type.value = '';
    entries = [];
    const { chapters, bible } = getBook();
    const names = new Map([...bible.characters, ...bible.locations, ...bible.scenes].map(item => [item.id, item.name]));
    for (const edge of bible.relations) names.set(edge.id, [names.get(edge.from), names.get(edge.to)].join(' '));
    for (let index = chapters.length - 1; index >= 0; index--) {
      const chapter = chapters[index];
      if (!Array.isArray(chapter.evolution)) continue;
      for (const change of chapter.evolution) {
        if (!change || !Object.hasOwn(types, change.type)) continue;
        const haystack = normalize([`第${index + 1}章`, chapter.title, change.name, names.get(change.entityId), change.before, change.detail, change.quote].join(' '));
        entries.push({ chapter, change, number: index + 1, haystack });
      }
    }
    render();
    dialog.showModal();
  });
  search.addEventListener('input', render);
  type.addEventListener('change', render);
  dialog.addEventListener('close', () => { entries = []; list.replaceChildren(); });
  return () => {
    const count = getBook().chapters.reduce((n, chapter) => n + (Array.isArray(chapter.evolution) ? chapter.evolution.length : 0), 0);
    $('evolution-count').textContent = count ? count.toLocaleString('zh-CN') : '';
  };
}

// Keep checked inputs mounted across searches so the form always submits the full selection.
export function renderImportChoices(fieldset, entries, label, choiceFor) {
  const batch = 24;
  const choices = node('div', 'chapter-choices');
  const search = node('input', 'chapter-import-search');
  search.type = 'search';
  search.placeholder = `搜索${entries.length} 项${label}设定`;
  search.setAttribute('aria-label', search.placeholder);
  search.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) event.preventDefault(); });
  if (entries.length > batch) fieldset.append(search);
  fieldset.append(choices);
  const more = button('显示更多', 'text-button chapter-import-more');
  const selected = new Map();
  let matches = entries;
  let cursor = 0;
  function appendBatch() {
    const end = Math.min(cursor + batch, matches.length);
    while (cursor < end) {
      const item = matches[cursor++];
      const tag = choiceFor(item);
      tag.addEventListener('change', event => {
        if (event.target.checked) selected.set(item, tag);
        else selected.delete(item);
      });
      choices.append(tag);
    }
    if (cursor < matches.length) choices.append(more);
    else more.remove();
  }
  more.addEventListener('click', appendBatch);
  search.addEventListener('input', () => {
    const key = normalize(search.value);
    matches = entries.filter(item => !selected.has(item) && (!key || recordText(item).includes(key)));
    choices.replaceChildren(...selected.values());
    if (!matches.length) choices.append(node('span', 'chapter-import-hint', '没有其他匹配项。'));
    cursor = 0;
    appendBatch();
  });
  appendBatch();
}

// Project at most a screenful. Keep the original record and edge references so
// edits still apply to the book, but never add generated positions to its data.
export function castPage(data, { query = '', focusId, page = 0, size = 24 } = {}) {
  const people = data.characters;
  const target = focusId && people.find(item => item.id === focusId);
  const terms = [...new Set(query.split(/[,，、]/u).map(normalize).filter(Boolean))];
  let matches = people;
  if (target) matches = [target];
  else if (terms.length) {
    const exact = [], partial = [];
    for (const item of people) {
      const name = normalize(item.name);
      if (terms.includes(name)) exact.push(item);
      else if (terms.some(term => name.includes(term))) partial.push(item);
    }
    // Put exact matches first, but keep all similarly named people reachable.
    matches = [...exact, ...partial];
  }
  // Pin a small set of matches while paging through all of their contacts.
  const anchors = (target || terms.length) && matches.length <= size / 2 ? matches : [];
  const centers = new Set(anchors.map(item => item.id));
  let pool = matches;
  if (anchors.length) {
    const contacts = new Set();
    for (const edge of data.relations) {
      if (centers.has(edge.from)) contacts.add(edge.to);
      if (centers.has(edge.to)) contacts.add(edge.from);
    }
    pool = people.filter(item => contacts.has(item.id) && !centers.has(item.id));
  }
  const batch = (anchors.length === 1 ? Math.min(size, 12) : size) - anchors.length;
  const last = Math.max(0, Math.ceil(pool.length / batch) - 1);
  page = Math.min(last, Math.max(0, page));
  const start = page * batch;
  const end = Math.min(pool.length, start + batch);
  const characters = [...anchors, ...pool.slice(start, end)];
  const ids = new Set(characters.map(item => item.id));
  const relations = data.relations.filter(edge => ids.has(edge.from) && ids.has(edge.to));
  const positions = {};
  const columns = size <= 9 ? 3 : 6;
  const center = anchors.length === 1 && data.positions[graphKey('person', anchors[0].id)] || { x: 640, y: 315 };
  for (const [index, item] of characters.entries()) {
    const key = graphKey('person', item.id);
    if (data.positions[key]) {
      positions[key] = { ...data.positions[key] };
      continue;
    }
    let point;
    if (anchors.length === 1) {
      const angle = Math.PI * 2 * (index - 1) / Math.max(1, characters.length - 1);
      point = index ? { x: center.x + Math.cos(angle) * 290, y: center.y + Math.sin(angle) * 260 } : { ...center };
    } else if (characters.length >= 6) {
      point = { x: 150 + index % columns * 180, y: 80 + Math.floor(index / columns) * 165 };
    }
    if (point && characters.every(other => {
      const saved = data.positions[graphKey('person', other.id)];
      return !saved || Math.hypot(saved.x - point.x, saved.y - point.y) > 105;
    })) positions[key] = point;
  }
  return { page, last, start, end, total: pool.length, centers,
    map: { characters, positions, scenes: [], locations: [], relations } };
}

export function mountCastFilter(onChange) {
  const filter = $('cast-filter');
  const search = $('cast-search');
  const prev = $('cast-prev');
  const next = $('cast-next');
  const count = $('cast-count');
  const clear = button('全部人物', 'cast-clear');
  clear.title = '清除检索，返回全部人物';
  search.after(clear);
  const compact = matchMedia('(max-width: 625px)');
  const pageSize = () => compact.matches ? 9 : 24;
  let page = 0;
  let focusId;
  compact.addEventListener('change', () => {
    if (!$('map-dialog').open || !$('canvas-sync').hidden) return;
    page = 0;
    onChange();
  });
  prev.addEventListener('click', () => { page--; onChange(); });
  next.addEventListener('click', () => { page++; onChange(); });
  search.addEventListener('input', () => { focusId = undefined; page = 0; onChange(); });
  clear.addEventListener('click', () => { reset(); onChange(); search.focus(); });
  function reset(index = 0, target) {
    filter.hidden = true;
    focusId = target?.id;
    search.value = target?.name || '';
    page = Math.floor(index / pageSize());
  }
  function project(data) {
    if (focusId && !data.characters.some(item => item.id === focusId)) reset();
    filter.hidden = !data.characters.length && !search.value;
    clear.hidden = !focusId && !search.value;
    const result = castPage(data, { query: search.value, focusId, page, size: pageSize() });
    page = result.page;
    const { last, start, end, total, centers } = result;
    prev.disabled = page === 0;
    next.disabled = page === last;
    prev.hidden = next.hidden = !last;
    const span = last ? `${start + 1}–${end} / ${total}` : String(total);
    const matched = centers.size > 1 && !last ? `匹配 ${centers.size} 人 · ` : '';
    count.textContent = centers.size ? `${matched}关联 ${span} 人` : `${span} 人`;
    return result;
  }
  return {
    reset, project,
    focus(target) { reset(0, target); onChange(); },
    rename(item) { if (focusId === item.id) search.value = item.name; },
  };
}
