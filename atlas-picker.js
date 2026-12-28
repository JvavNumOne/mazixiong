import { button, iconNode, node } from './ui.js';

const fold = value => String(value || '').trim().normalize('NFKC').toLowerCase();
const join = (...fields) => fields.filter(Boolean).join(' · ');
const pageSize = 32;

function action(text, icon, onClick, style = 'pick-icon') {
  const el = button('', style);
  if (icon) el.append(iconNode(icon));
  if (style === 'pick-icon') {
    el.setAttribute('aria-label', text);
    el.title = text;
  } else el.append(node('span', '', text));
  el.addEventListener('click', onClick);
  return el;
}

function caption(entry) {
  const copy = node('span', 'pick-copy');
  copy.append(node('strong', '', entry.name));
  if (entry.detail) copy.append(node('small', '', entry.detail));
  if (entry.hit) copy.append(node('small', 'pick-hit', entry.hit));
  copy.title = join(entry.name, entry.detail, entry.hit);
  return copy;
}

// Store normalized names and beat descriptions once per entity, not once
// per appearance. A long book can include the same cast in many chapters.
export function sceneChoices(stops, people, beats) {
  const cast = new Map(), events = new Map();
  for (const [id, item] of people) cast.set(id, { label: '人物', name: item.name, key: fold(item.name) });
  for (const [id, item] of beats) events.set(id, {
    label: '情节', name: item.name, key: fold(item.name), detail: fold(item.detail),
  });
  const links = (actors = [], actions = []) => [
    ...actors.map(id => cast.get(id)), ...actions.map(id => events.get(id)),
  ].filter(Boolean);
  return stops.map(stop => {
    const chapterNumber = stop.chapterNumber || 0;
    const detail = join(stop.place !== stop.name && stop.place, chapterNumber
      ? stop.chapterTitle !== stop.name && stop.chapterTitle : '全书规划');
    return {
      id: stop.id, name: stop.name, icon: 'pin', chapterNumber, detail,
      key: fold(stop.name), field: fold(join(stop.name, detail, stop.detail)),
      direct: links(stop.people, stop.beats), adjacent: links(stop.chapterPeople, stop.chapterBeats),
    };
  });
}

export function searchRows(entries, query) {
  const key = fold(query);
  if (!key) return entries;
  const scenes = entries[0]?.chapterNumber !== undefined;
  const number = scenes && key.match(/(?:^|\s)(?:第\s*)?(\d+)(?:\s*章)?(?=\s|$)/u);
  const chapter = number && Number(number[1]);
  const explicit = number && /第|章/u.test(number[0]);
  const words = key.split(/\s+/u);
  const rest = number && key.replace(number[0], ' ').trim().split(/\s+/u).filter(Boolean);
  const text = rest && rest.join(' ');
  // Bare digits also match titles (a year, for example), after the requested
  // chapter. An explicit chapter marker is a strict filter.
  const priority = () => ({ named: [], linked: [], prefix: [], other: [], adjacent: [] });
  const inChapter = priority(), others = priority();
  for (const entry of entries) {
    const same = chapter > 0 && entry.chapterNumber === chapter;
    if (explicit && !same) continue;
    const terms = same ? rest : words;
    if (!terms.length) { inChapter.named.push(entry); continue; }
    const term = same ? text : key;
    let related, adjacent;
    const matched = terms.every(word => {
      if (entry.field.includes(word)) return true;
      const has = link => link.key.includes(word) || link.detail?.includes(word);
      const direct = entry.direct?.find(has);
      if (direct) { related = direct; return true; }
      const other = entry.adjacent?.find(has);
      if (other) { adjacent = other; return true; }
      return false;
    });
    if (!matched) continue;
    const link = adjacent || related;
    const hit = link && join((adjacent ? '同章' : '关联') + link.label, link.name);
    const groups = same ? inChapter : others;
    const matches = adjacent ? groups.adjacent : entry.key === term ? groups.named : related?.key === term ?
      groups.linked : entry.key.startsWith(term) ? groups.prefix : groups.other;
    matches.push(hit ? { ...entry, hit } : entry);
  }
  return [...Object.values(inChapter), ...Object.values(others)].flat();
}

export function mountAtlasPicker({ root, book, people, beats, routes, stops, queueSave, update }) {
  const dialog = node('dialog', 'atlas-picker');
  root.append(dialog);
  for (const type of ['pointerdown', 'click', 'keydown', 'wheel']) {
    dialog.addEventListener(type, event => event.stopPropagation());
  }
  const close = () => dialog.close();
  function finish(patch, changed = false) {
    close();
    if (changed) queueSave();
    update(patch);
  }
  function frame(title, icon, description) {
    const head = node('div', 'pick-head');
    const text = node('div', 'pick-heading');
    text.append(node('h2', '', title));
    if (description) text.append(node('p', '', description));
    head.append(iconNode(icon, 'pick-symbol'), text, action('关闭', 'x', close));
    dialog.setAttribute('aria-label', title);
    dialog.replaceChildren(head);
  }
  function reveal(focus) {
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    focus?.focus({ preventScroll: true });
  }
  function castItems() {
    const chapters = new Map(book.chapters?.map(chapter => [chapter.id, chapter.title]));
    return [...people.values()].map(person => ({
      id: person.id, name: person.name, icon: 'person',
      detail: join(person.local && chapters.get(person.chapterId), person.role || person.state),
      extra: person.state,
    }));
  }

  // Selections live outside the paged DOM. Their insertion order is the route order.
  function choose({ title, icon, subtitle, items, hint, pick, initial, save, nameField, cancel = close }) {
    frame(title, icon, subtitle);
    if (nameField) dialog.append(nameField);
    const byId = new Map();
    for (const item of items) {
      item.key ??= fold(item.name);
      item.field ??= fold(join(item.key, item.detail, item.extra));
      byId.set(item.id, item);
    }
    const selected = new Set((initial || []).filter(id => byId.has(id)));
    const controls = node('div', 'pick-controls');
    const search = node('label', 'pick-search');
    const input = node('input');
    input.type = 'search';
    input.enterKeyHint = 'go';
    input.placeholder = hint;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', hint);
    search.append(iconNode('search'), input);
    controls.append(search);
    let only = false, page = 0;
    const picked = button('', 'pick-view');
    if (save) {
      picked.addEventListener('click', () => {
        only = !only;
        input.value = '';
        reset();
      });
      controls.append(picked);
    }
    const results = node('div', 'pick-results');
    const footer = node('div', 'pick-footer');
    const prev = action('上一页', 'chevron-right', () => { page--; draw(); });
    const next = action('下一页', 'chevron-right', () => { page++; draw(); });
    const count = node('span', 'pick-count');
    count.setAttribute('role', 'status');
    footer.append(prev, count, next);
    if (save) {
      const confirm = action('保存', '', () => save([...selected]), 'primary-button');
      confirm.disabled = !!nameField && !selected.size;
      footer.append(action('取消', '', cancel, 'pick-cancel'), confirm);
    }
    dialog.append(controls, results, footer);
    let matches;
    function reset() {
      page = 0;
      draw();
    }
    function draw(keepScroll = false, focusId) {
      const scroll = keepScroll ? results.scrollTop : 0;
      const positions = new Map([...selected].map((id, index) => [id, index + 1]));
      const pool = only ? [...selected].map(id => byId.get(id)) : items;
      matches = searchRows(pool, input.value);
      page = Math.min(page, Math.max(0, Math.ceil(matches.length / pageSize) - 1));
      const start = page * pageSize, visible = matches.slice(start, start + pageSize);
      prev.disabled = page === 0;
      next.disabled = start + visible.length >= matches.length;
      prev.hidden = next.hidden = matches.length <= pageSize;
      count.textContent = prev.hidden ? matches.length + ' 项' : (start + 1) + '–' + (start + visible.length) + ' / ' + matches.length;
      if (save) {
        picked.textContent = only ? '全部 ' + items.length : '已选 ' + selected.size;
        picked.setAttribute('aria-pressed', String(only));
        picked.title = only ? '返回全部' : '查看已选';
        footer.lastChild.disabled = !!nameField && !selected.size;
      }
      results.replaceChildren();
      let focus;
      for (const entry of visible) {
        const line = node('div', 'pick-line');
        const row = node(save ? 'label' : 'button', 'pick-row');
        if (save) {
          const box = node('input', 'pick-check');
          box.type = 'checkbox';
          box.checked = selected.has(entry.id);
          box.setAttribute('aria-label', entry.name);
          box.addEventListener('change', () => {
            if (box.checked) selected.add(entry.id);
            else selected.delete(entry.id);
            draw(true, entry.id);
          });
          if (focusId === entry.id) focus = box;
          row.append(box);
          if (nameField && box.checked) row.append(node('span', 'pick-rank', positions.get(entry.id)));
        } else {
          row.type = 'button';
          row.addEventListener('click', () => pick(entry.id));
          if (!entry.chapterNumber) row.append(iconNode(entry.icon, 'pick-small-icon'));
        }
        if (entry.chapterNumber) row.append(node('span', 'pick-chapter', '第' + entry.chapterNumber + '章'));
        row.append(caption(entry));
        if (!save) row.append(iconNode('chevron-right'));
        line.append(row);
        if (only && nameField) {
          const index = positions.get(entry.id) - 1;
          for (const step of [-1, 1]) {
            const move = action((step < 0 ? '前移' : '后移') + entry.name, step < 0 ? 'arrow-up' : 'arrow-down', () => {
              const order = [...selected], target = index + step;
              [order[index], order[target]] = [order[target], order[index]];
              selected.clear();
              for (const id of order) selected.add(id);
              page = Math.floor(target / pageSize);
              draw(true, entry.id);
            });
            move.disabled = index + step < 0 || index + step >= selected.size || !!input.value.trim();
            line.append(move);
          }
        }
        results.append(line);
      }
      if (!visible.length) results.append(node('p', 'pick-empty', input.value.trim() ? '没有匹配项，换个关键词试试。' :
        only ? '还没有选择，点「全部」返回列表。' : '暂无可选内容。'));
      results.scrollTop = scroll;
      if (focus) {
        focus.focus({ preventScroll: true });
        focus.scrollIntoView({ block: 'nearest' });
      }
    }
    input.addEventListener('input', reset);
    input.addEventListener('keydown', event => {
      if (event.isComposing) return;
      const first = results.querySelector('button.pick-row, input.pick-check');
      if (event.key === 'Enter' && first) { event.preventDefault(); first.click(); }
      if (event.key === 'ArrowDown' && first) { event.preventDefault(); first.focus(); }
    });
    results.addEventListener('keydown', event => {
      if (!['ArrowDown','ArrowUp'].includes(event.key) || event.isComposing) return;
      const rows = [...results.querySelectorAll('button.pick-row, input.pick-check')];
      const i = rows.indexOf(event.target);
      if (i < 0) return;
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      if (rows[i + step]) rows[i + step].focus();
      else if (step < 0 && prev.disabled) input.focus();
      else if (!(step < 0 ? prev : next).disabled) {
        page += step;
        draw();
        const fresh = results.querySelectorAll('button.pick-row, input.pick-check');
        fresh[step < 0 ? fresh.length - 1 : 0].focus();
      }
    });
    draw();
    reveal(nameField?.querySelector('input') || input);
  }

  function personPicker() {
    choose({ title: '追踪人物', icon: 'people', items: castItems(), hint: '搜索姓名或身份',
      pick: id => finish({ person: id }) });
  }
  function locate(scope = stops, title = '定位章节或场景', onPick) {
    choose({ title, icon: 'pin', items: sceneChoices(scope, people, beats),
      hint: '输入章号、场景、地点、人物或情节', subtitle: '输入章号，按回车直接跳转。可用空格组合关键词。',
      pick: id => {
        if (!onPick) return finish({ line: null, locate: id, depth: 0 });
        close();
        onPick(scope.find(stop => stop.id === id));
      } });
  }
  function associations(stop, key) {
    const cast = key === 'people';
    const items = cast ? castItems() : [...beats.values()].map(beat => ({
      id: beat.id, name: beat.name, detail: beat.detail, icon: 'timeline',
    }));
    choose({
      title: cast ? '关联人物' : '关联情节', subtitle: join(stop.place, stop.name),
      icon: cast ? 'people' : 'timeline', hint: cast ? '搜索姓名或身份' : '搜索情节或内容', items,
      initial: stop[key], save(ids) {
        const atlas = book.storyAtlas ??= {};
        const links = atlas.links ??= {};
        const inferred = new Set(stop.inferred?.[key] || []);
        const active = new Set(ids);
        links[stop.id] = { ...stop.binding, [key]: {
          add: ids.filter(id => !inferred.has(id)), remove: [...inferred].filter(id => !active.has(id)),
        } };
        finish({ locate: stop.id }, true);
      },
    });
  }
  function editLine(route) {
    const label = node('label', 'pick-name');
    const field = node('input');
    field.type = 'text';
    field.value = route?.name || '';
    field.required = true;
    field.maxLength = 48;
    field.placeholder = '例如，寻亲线';
    field.addEventListener('input', () => field.setCustomValidity(''));
    label.append(node('span', '', '故事线名称'), field);
    choose({
      title: route ? '编辑故事线' : '新建故事线', subtitle: '按勾选顺序串联场景，点「已选」调整次序。',
      icon: 'map', items: sceneChoices(stops, people, beats), hint: '搜索场景、地点或章节', nameField: label,
      initial: route?.stops.map(stop => stop.id), cancel: linePicker,
      save(ids) {
        const name = field.value.trim();
        if (!name) {
          field.setCustomValidity('请填写故事线名称');
          field.reportValidity();
          return;
        }
        const atlas = book.storyAtlas ??= {};
        const saved = atlas.routes ??= [];
        const id = route?.id ?? crypto.randomUUID();
        const at = saved.findIndex(entry => entry.id === id);
        const record = { id, name, stops: ids };
        if (at < 0) saved.push(record);
        else saved[at] = record;
        finish({ line: id, person: null }, true);
      },
    });
  }
  function deleteLine(route) {
    frame('删除故事线', 'trash');
    const warning = node('p', 'pick-warning', '确定删除「' + route.name + '」？所有场景、人物和章节都会保留。');
    const footer = node('div', 'pick-footer');
    const cancel = action('取消', '', linePicker, 'pick-cancel');
    footer.append(cancel, action('删除故事线', '', () => {
      const atlas = book.storyAtlas ??= {};
      atlas.routes = (atlas.routes || []).filter(entry => entry.id !== route.id);
      finish({ line: null, person: null }, true);
    }, 'primary-button pick-danger'));
    dialog.append(warning, footer);
    reveal(cancel);
  }
  function linePicker() {
    frame('故事线', 'map');
    const list = node('div', 'pick-results');
    for (const route of [{ id: null, name: '故事主线', stops }, ...routes]) {
      const line = node('div', 'pick-line');
      const row = button('', 'pick-row');
      const path = route.stops;
      const excerpt = path.length > 1 ? path[0].name + ' → ' + path.at(-1).name : path[0]?.name;
      row.append(iconNode(route.id ? 'timeline' : 'open-book', 'pick-small-icon'),
        caption({ name: route.name, detail: join(path.length + ' 个节点', excerpt) }));
      row.addEventListener('click', () => finish({ line: route.id, person: null }));
      line.append(row);
      if (route.id) {
        line.append(action('编辑' + route.name, 'pencil-small', () => editLine(route)),
          action('删除' + route.name, 'trash', () => deleteLine(route)));
      }
      list.append(line);
    }
    const footer = node('div', 'pick-footer');
    const add = action('新建故事线', 'plus', () => editLine(), 'primary-button');
    add.disabled = !stops.length;
    if (!stops.length) footer.append(node('span', 'pick-count', '先添加场景或章节'));
    footer.append(add);
    dialog.append(list, footer);
    reveal(list.querySelector('button'));
  }
  return { linePicker, personPicker, associations, locate };
}
