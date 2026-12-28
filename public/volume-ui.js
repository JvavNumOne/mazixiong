import { button, iconNode, node } from './ui.js';
import { chapterOrdinal } from './manuscript.js';
import { maxVolumes } from './volume-data.js';

function volumeLabel(index) {
  return '第' + chapterOrdinal(index) + '卷';
}

// Each section holds positions in the manuscript. Changing the filter must
// never renumber the chapters or rearrange the order used for auto-writing.
export function volumeSections(book) {
  const volumes = book.volumes || [];
  const sections = volumes.map((volume, i) => ({
    volume, id: volume.id, label: volumeLabel(i), title: volume.title, positions: [],
  }));
  if (!sections.length) return sections;
  const index = new Map(sections.map((section, i) => [section.id, i]));
  const loose = { id: '', title: '未分卷', positions: [] };
  let last = -1;
  for (const [position, chapter] of book.chapters.entries()) {
    const i = index.get(chapter.volumeId);
    (sections[i] || loose).positions.push(position);
    if (i !== undefined) last = Math.max(last, i);
  }
  for (const [i, section] of sections.entries()) {
    // A manual chapter is appended at the end of the manuscript, just like
    // an automatic one. Don't reopen an earlier volume after a later one.
    section.appendable = i > last || (i === last && section.positions.at(-1) === book.chapters.length - 1);
  }
  if (loose.positions.length) sections.push(loose);
  return sections;
}

// Compute and validate all moves before mutating any chapter. Only IDs change.
export function volumeChanges(book, target, first, last) {
  const ids = new Map((book.volumes || []).map((entry, n) => [entry.id, n]));
  if (!ids.has(target)) ids.set(target, ids.size);
  if (![first, last].every(Number.isInteger) || first < 1 || last > book.chapters.length || first > last) {
    return { error:'请填写有效的起止章号，起始章不能晚于结束章。' };
  }
  const changes = [];
  let previous = -1, previousPosition = -1;
  let detached = 0, moved = 0;
  for (const [i, chapter] of book.chapters.entries()) {
    const before = chapter.volumeId || '';
    const id = i >= first - 1 && i < last ? target : before === target ? '' : before;
    if (before !== id) {
      changes.push({ chapter, id });
      if (!id) detached++;
      else if (ids.has(before)) moved++;
    }
    const order = ids.get(id);
    if (order === undefined) continue;
    if (order < previous || (order === previous && previousPosition + 1 !== i)) {
      return { error:'这个范围会打乱卷序或拆开同一卷，请调整起止章号。' };
    }
    previous = order;
    previousPosition = i;
  }
  return { changes, detached, moved };
}

export function chapterVolumePicker() {
  const field = node('label', 'chapter-volume-field');
  field.append(node('span', '', '所属卷'));
  const select = node('select');
  field.append(select);
  document.getElementById('chapter-create-name').after(field);
  function show(book) {
    const sections = volumeSections(book).filter(s => s.volume);
    field.hidden = !sections.length;
    select.replaceChildren();
    if (!sections.length) return;
    const preferred = document.getElementById('volume-switch')?.value;
    const first = sections.find(s => s.appendable);
    for (const entry of sections) {
      const option = new Option(entry.label + ' · ' + entry.title, entry.id);
      option.disabled = !entry.appendable;
      select.append(option);
    }
    select.value = sections.find(s => s.appendable && s.id === preferred)?.id || first?.id || '';
    if (!first) select.append(new Option('未分卷', ''));
  }
  return { show, selected: () => field.hidden ? '' : select.value };
}

function wordLabel(words) {
  return words < 10000 ? words.toLocaleString('zh-CN') : Number((words / 10000).toFixed(2)) + '万';
}

export function mountVolumeDirectory({ getBook, change, save, busy, count }) {
  const addChapter = document.getElementById('add-chapter');
  const heading = addChapter.parentElement;
  const add = button('新建卷', 'volume-new');
  add.setAttribute('aria-haspopup', 'dialog');
  addChapter.before(add);
  const row = node('div', 'volume-row');
  const label = node('label', 'volume-switch');
  const title = node('strong'), meta = node('small');
  const select = node('select');
  select.id = 'volume-switch';
  select.setAttribute('aria-label', '切换卷');
  label.append(title, meta, iconNode('chevron-down'), select);
  const edit = button('', 'icon-button');
  edit.append(iconNode('pencil-small'));
  edit.setAttribute('aria-label', '编辑卷');
  edit.setAttribute('aria-haspopup', 'dialog');
  edit.title = '编辑卷纲与章节范围';
  const empty = button('', 'volume-empty');
  row.append(label, edit);
  heading.after(row, empty);
  const cache = new WeakMap();
  let current;
  select.addEventListener('change', () => change(select.value));
  function open(section) {
    const book = getBook();
    volumeDialog(book, section, () => getBook() !== book || busy(), save);
  }
  add.addEventListener('click', () => open());
  edit.addEventListener('click', () => open(current));
  empty.addEventListener('click', () => current.appendable ? addChapter.click() : open(current));
  return function scope(activeIndex, follow, preferred) {
    const book = getBook();
    const sections = volumeSections(book);
    const split = sections.length > 0;
    heading.firstElementChild.textContent = split ? '分卷目录' : '小说章节';
    row.hidden = !split;
    empty.hidden = true;
    if (!split) return;
    const active = book.chapters[activeIndex];
    const id = preferred ?? (follow ? active?.volumeId || '' : select.value);
    current = sections.find(item => item.id === id) || sections[0];
    const options = sections.map(item =>
      [item.label, item.title, item.positions.length + ' 章'].filter(Boolean).join(' · '));
    if (select.length !== sections.length || sections.some((entry, i) =>
      select.options[i].value !== entry.id || select.options[i].text !== options[i])) {
      select.replaceChildren(...sections.map((entry, i) => new Option(options[i], entry.id)));
    }
    select.value = current.id;
    const { positions, volume } = current;
    title.textContent = [current.label, current.title].filter(Boolean).join(' · ');
    label.title = title.textContent;
    const words = positions.reduce((sum, i) => {
      const chapter = book.chapters[i];
      let item = cache.get(chapter);
      if (item?.text !== chapter.body) {
        item = { text:chapter.body, words:count(chapter.body) };
        cache.set(chapter, item);
      }
      return sum + item.words;
    }, 0);
    meta.textContent = positions.length + ' 章 · ' + wordLabel(words) +
      (volume?.targetWords ? ' / ' + wordLabel(volume.targetWords) : '') + ' 字';
    edit.hidden = !volume;
    empty.hidden = positions.length > 0;
    if (!empty.hidden) {
      empty.replaceChildren(iconNode('plus'), node('span', '', current.appendable ? '在本卷开章' : '划入已有章节'));
    }
    return positions;
  };
}

function volumeDialog(book, section, busy, save) {
  const original = section?.volume;
  const id = original?.id || crypto.randomUUID();
  const volumes = book.volumes || [];
  const chapterCount = book.chapters.length;
  const dialog = node('dialog', 'dialog volume-dialog');
  dialog.setAttribute('aria-labelledby', 'volume-editor-title');
  const form = node('form');
  const heading = node('div', 'dialog-title-row');
  const title = node('h2', '', original ? '编辑卷' : '新建卷');
  title.id = 'volume-editor-title';
  const close = button('', 'icon-button');
  close.setAttribute('aria-label', '关闭');
  close.append(iconNode('x'));
  close.addEventListener('click', () => dialog.close());
  heading.append(title, close);
  form.append(heading);

  function field(parent, label, text, placeholder, lines = 0) {
    const wrap = node('label');
    const input = node(lines ? 'textarea' : 'input');
    if (lines) input.rows = lines;
    input.value = text || '';
    input.placeholder = placeholder;
    wrap.append(node('span', '', label), input);
    parent.append(wrap);
    return input;
  }
  const main = node('div', 'volume-main');
  form.append(main);
  const name = field(main, (section?.label || volumeLabel(volumes.length)) + ' · 卷名', original?.title, '输入卷名');
  name.maxLength = 28;
  name.required = true;
  const target = field(main, '目标篇幅（万字）', (original?.targetWords || 0) / 10000, '不限');
  Object.assign(target, { type:'number', min:0, max:1000, step:0.0001, inputMode:'decimal' });
  const goal = field(form, '本卷主线', original?.goal, '这一卷，谁要改变什么？', 3);
  const ending = field(form, '卷末落点', original?.ending, '用哪个事件收束本卷？', 2);
  goal.maxLength = ending.maxLength = 110;

  const range = node('div', 'volume-range');
  const toggle = node('label');
  const assign = node('input');
  assign.type = 'checkbox';
  const positions = section?.positions || [];
  assign.checked = !!positions.length;
  toggle.append(assign, node('span', '', positions.length ? '本卷章节范围' : '划入已有章节'));
  const bounds = node('div', 'volume-bounds');
  const start = positions.length ? positions[0] + 1 :
    Math.min(chapterCount, book.chapters.findLastIndex(item => item.volumeId) + 2);
  const from = field(bounds, '从第', start, '起始章');
  const to = field(bounds, '至第', positions.length ? positions.at(-1) + 1 : chapterCount, '结束章');
  bounds.append(node('span', '', '章'));
  for (const input of [from, to]) Object.assign(input, { type:'number', min:1, max:chapterCount, inputMode:'numeric', required:true });
  const hint = node('small', 'volume-range-hint');
  range.append(toggle, bounds, hint);
  range.hidden = !chapterCount;
  const message = node('p', 'volume-message');
  message.setAttribute('role', 'alert');
  const actions = node('div', 'dialog-actions');
  const cancel = button('取消', 'text-button');
  cancel.addEventListener('click', () => dialog.close());
  const submit = button(original ? '保存修改' : '创建卷', 'primary-button');
  submit.type = 'submit';
  actions.append(cancel, submit);
  form.append(range, message, actions);

  function moves() {
    if (!assign.checked) return { changes:positions.map(i => ({chapter:book.chapters[i], id:''})), detached:positions.length };
    if (positions.length && from.valueAsNumber === positions[0] + 1 && to.valueAsNumber === positions.at(-1) + 1) {
      return { changes:[] };
    }
    return volumeChanges(book, id, from.valueAsNumber, to.valueAsNumber);
  }
  function preview() {
    bounds.hidden = from.disabled = to.disabled = !assign.checked;
    const plan = moves();
    hint.textContent = plan.error || [
      plan.moved && plan.moved + ' 章将从其他卷移入',
      plan.detached && plan.detached + ' 章将移至未分卷',
      plan.changes?.length && '章序和正文不变',
    ].filter(Boolean).join('，');
    hint.hidden = !hint.textContent;
    hint.classList.toggle('is-warning', !!(plan.error || plan.moved || plan.detached));
  }
  range.addEventListener('input', preview);
  preview();
  function error(text) { message.textContent = text; }
  form.addEventListener('input', () => error(''));
  if (busy()) {
    error('请先暂停创作，再调整分卷。');
    submit.disabled = true;
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (busy() || book.chapters.length !== chapterCount) return error('章节已更新或正在写作，请稍后重新打开。');
    if (!original && volumes.length >= maxVolumes) return error('全书最多可设置 ' + maxVolumes + ' 卷。');
    if (!name.value.trim()) { name.focus(); return error('请填写卷名。'); }
    if (volumes.some(v => v.id !== id && v.title.trim() === name.value.trim())) {
      name.focus();
      return error('已有同名卷，请换一个卷名。');
    }
    const plan = moves();
    if (plan.error) return error(plan.error);
    if (plan.changes.length > 1500 || (plan.changes.length &&
        new Blob([JSON.stringify(plan.changes)]).size > 28 * 1024 * 1024)) {
      return error('本次调整超过单次同步大小，请分次扩大或缩小章节范围。');
    }
    const values = { title:name.value.trim(), targetWords:Math.round((target.valueAsNumber || 0) * 10000),
      goal:goal.value.trim(), ending:ending.value.trim() };
    if (original) Object.assign(original, values);
    else (book.volumes ??= []).push({ id, ...values });
    for (const entry of plan.changes) {
      if (entry.id) entry.chapter.volumeId = entry.id;
      else delete entry.chapter.volumeId;
    }
    dialog.close();
    save(id);
  });
  dialog.append(form);
  dialog.addEventListener('close', () => dialog.remove(), { once:true });
  document.body.append(dialog);
  dialog.showModal();
  name.focus();
}
