import { button, iconNode, node } from './ui.js';
import { bookMapLimits, currentScene, graphEntries, graphKey, graphKinds, graphLabels, mapLimits } from './story-map-data.js';
import { mountCastFilter, personStatus, statusName } from './evolution-ui.js';
import { asOfChapter } from './story-context.js';
import { createStoryCanvas } from './story-canvas.js';
import { syncBookRelations } from './library-data.js';

function named(items) { return items.filter(item => item.name.trim()); }

function control(label, className, symbol, action) {
  const element = button('', className);
  element.append(iconNode(symbol), node('span', '', label));
  element.addEventListener('click', action);
  return element;
}

function iconControl(label, symbol, action) {
  const element = button('', 'icon-button map-icon-button');
  element.append(iconNode(symbol));
  element.title = label;
  element.setAttribute('aria-label', label);
  element.addEventListener('click', action);
  return element;
}

function field(label, element) {
  const wrapping = node('label', 'map-field');
  wrapping.append(node('span', '', label), element);
  return wrapping;
}

function select(options, value) {
  const element = node('select');
  element.append(...options.map(([id, label]) => new Option(label, id)));
  element.value = value;
  return element;
}

export function mountStoryMap({ getStory, chapter, queueSave, toast, onSettingsChange }) {
  const $ = id => document.getElementById(id);
  const dock = $('map-dock');
  const edgeRail = $('map-edge');
  const edgeTab = $('map-edge-tab');
  const preview = $('map-preview');
  const dialog = $('map-dialog');
  const quickDialog = $('map-quick-dialog');
  const quickForm = $('map-quick-form');
  const inspector = $('canvas-inspector');
  const notes = $('map-notes-dialog');
  const notesBody = $('map-editor-body');
  const cast = mountCastFilter(() => { clearSelection(); renderGraph(true); });
  const graph = createStoryCanvas($('map-graph'), {
    onNode: chooseNode, onEdge: chooseEdge, onBlank: clearSelection,
    onMove(vertex) {
      if (scope === 'book') map().positions[vertex.key] = vertex.point;
      queueSave();
    },
    onConnect: (from, to) => connectNodes(from, to),
    onGuide: toast,
    emptyText: () => scope === 'book' ? (map().characters.length ? '没有匹配的人物' : '还没有全书人物') : '本章还没有条目',
    onZoom: scale => { $('canvas-zoom-level').textContent = `${Math.round(scale * 100)}%`; },
  });
  const thumbnail = createStoryCanvas($('map-preview-graph'), {
    onConnect: (from, to) => connectNodes(from, to, true), onMove: queueSave, onBlank: () => openCanvas(),
    onEditNode: editPreviewNode, onEditEdge: editPreviewEdge, onGuide: toast,
  });
  let scope = 'chapter';
  const map = () => scope === 'book' ? getStory().bible : chapter().map;
  let dockPinned = false;
  let previewSource = dock.firstElementChild;
  let returnFocus;
  let picked = {};
  let noteTab = 'beats';
  let saveQuick;
  let removeCategory;
  const customGroups = () => chapter()?.map.customGroups || [];
  const customGroup = id => customGroups().find(group => group.id === id);
  const nodeLabel = (kind, group) => group?.name || graphLabels[kind];

  function updateSceneLabel() {
    const scene = chapter() ? currentScene(chapter().map) : undefined;
    $('chapter-scene').hidden = !scene;
    $('chapter-scene-name').textContent = scene?.place.trim() || scene?.name.trim() || '';
    $('chapter-scene').title = scene?.name.trim() || '';
  }

  function update() {
    updateSceneLabel();
    queueSave();
    onSettingsChange();
  }

  function input(item, key, label, placeholder, limit, onChange, multiline = false) {
    const element = node(multiline ? 'textarea' : 'input');
    if (multiline) element.rows = 3;
    else element.type = 'text';
    element.value = item[key] || '';
    element.placeholder = placeholder;
    element.maxLength = limit;
    element.addEventListener('input', () => {
      item[key] = element.value;
      onChange?.();
      update();
    });
    return field(label, element);
  }

  function closePreview() {
    if (preview.matches(':popover-open')) preview.hidePopover();
  }

  function setDock(open) {
    dock.hidden = !open;
    edgeTab.setAttribute('aria-expanded', open);
  }

  function dismissDock() {
    dockPinned = false;
    closePreview();
    setDock(false);
  }

  function renderDock() {
    dock.querySelectorAll('[data-group-id]').forEach(element => element.remove());
    for (const group of customGroups()) {
      const trigger = button('', 'map-trigger');
      trigger.dataset.kind = 'custom';
      trigger.dataset.groupId = group.id;
      trigger.setAttribute('aria-controls', 'map-preview');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.append(iconNode('note'), node('span', 'map-trigger-label', group.name));
      $('map-add-category').before(trigger);
    }
  }

  function renderScenePicker() {
    const scenes = named(chapter().map.scenes);
    const active = currentScene(chapter().map);
    const picker = $('map-current-scene');
    picker.replaceChildren(...(active ? [] : [new Option('选择场景', '')]), ...scenes.map(scene => new Option(scene.name, scene.id)));
    picker.value = active?.id || '';
    $('map-scene-picker').hidden = previewSource.dataset.kind !== 'scene' || scenes.length === 0;
  }

  function renderThumbnail(reset = false) {
    thumbnail.setMap(chapter().map, { kind: previewSource.dataset.groupId || previewSource.dataset.kind, reset });
  }

  function positionPreview() {
    if (!preview.matches(':popover-open')) return;
    const anchor = previewSource.getBoundingClientRect();
    const left = Math.min(innerWidth - preview.offsetWidth - 12, anchor.left - 10 - preview.offsetWidth);
    const top = Math.min(innerHeight - preview.offsetHeight - 12, anchor.top + (anchor.height - preview.offsetHeight) / 2);
    preview.style.left = `${Math.max(12, left)}px`;
    preview.style.top = `${Math.max(12, top)}px`;
  }

  function showPreview(source, expandOnRepeat = true) {
    if (expandOnRepeat && preview.matches(':popover-open') && source === previewSource) { openCanvas(); return; }
    scope = 'chapter';
    previewSource = source;
    const group = customGroup(source.dataset.groupId);
    const label = nodeLabel(source.dataset.kind, group);
    $('map-preview-title').textContent = label;
    $('map-preview-rename').hidden = !group;
    $('map-preview-add').setAttribute('aria-label', `添加${label}`);
    $('map-preview-add').title = `添加${label}`;
    $('map-chapter-caption').textContent = `${$('chapter-number').textContent} · ${chapter().title}`;
    renderScenePicker();
    for (const trigger of dock.querySelectorAll('[data-kind]')) trigger.setAttribute('aria-expanded', trigger === source);
    setDock(true);
    if (!preview.matches(':popover-open')) preview.showPopover();
    renderThumbnail(true);
    thumbnail.resize();
    positionPreview();
  }

  function renderGraph(reset = false) {
    const data = map();
    const projected = scope === 'book' ? cast.project(data) : null;
    graph.setMap(projected?.map || data, { reset, round: !!projected, centers: projected?.centers });
    graph.setSelection({ vertex: picked.vertex?.key, edge: picked.edge?.id });
  }

  function openCanvas(kind = 'chapter', focusId) {
    closePreview();
    scope = kind;
    const isBook = scope === 'book';
    const target = isBook && focusId && map().characters.find(item => item.id === focusId);
    cast.reset(0, target);
    $('map-graph').setAttribute('aria-label', isBook ? '可编辑的全书人物关系' : '可编辑的章节关系图');
    returnFocus = isBook ? document.activeElement : previewSource;
    picked = {};
    $('map-editor-title').textContent = isBook ? '全书人物关系' : '章节设定';
    $('map-editor-chapter').textContent = isBook ? getStory().title : `${$('chapter-number').textContent} · ${chapter().title}`;
    $('canvas-sync').hidden = isBook;
    $('canvas-notes').hidden = isBook;
    $('canvas-add').open = false;
    const menu = $('canvas-add').querySelector('.canvas-add-menu');
    menu.querySelectorAll('[data-group-id]').forEach(element => element.remove());
    for (const item of menu.querySelectorAll('[data-add-kind]')) item.hidden = isBook && item.dataset.addKind !== 'person';
    if (!isBook) for (const group of customGroups()) {
      const add = control(`添加${group.name}`, '', 'note', () => addNode('custom', group));
      add.dataset.groupId = group.id;
      menu.append(add);
    }
    inspector.hidden = true;
    dialog.showModal();
    renderGraph(true);
    graph.resize();
  }

  function chooseNode(vertex) {
    picked = { vertex };
    renderInspector();
    graph.setSelection({ vertex: vertex.key });
  }

  function connectNodes(from, to, mini = false) {
    const data = mini ? chapter().map : map();
    const pending = data.relations.find(link => graphKey(link.fromKind, link.from) === from.key && graphKey(link.toKind, link.to) === to.key && !link.label.trim());
    const limit = (scope === 'book' && !mini ? bookMapLimits : mapLimits).relations;
    if (!pending && data.relations.length >= limit) {
      toast(`最多可添加 ${limit} 条关系。`);
      return;
    }
    const edge = pending || {
      id: crypto.randomUUID(), from: from.item.id, fromKind: from.kind, to: to.item.id, toKind: to.kind,
      label: '', detail: '',
    };
    if (!pending) data.relations.push(edge);
    if (mini) {
      renderThumbnail();
    } else {
      picked = { edge };
      renderGraph();
      renderInspector(true);
    }
    update();
  }

  function chooseEdge(edge) {
    picked = { edge: edge.item };
    graph.setSelection({ edge: edge.id });
    renderInspector(true);
  }

  function clearSelection() {
    picked = {};
    inspector.hidden = true;
    graph.setSelection({});
  }

  function entity(kind, id) {
    if (scope === 'book') return map().characters.find(item => item.id === id);
    return graphEntries(map()).find(entry => entry.kind === (kind || 'person') && entry.item.id === id)?.item;
  }

  function collection(kind, group) {
    return group?.nodes || map()[graphKinds[kind]];
  }

  function hasRoom(kind, group) {
    const limit = (scope === 'book' ? bookMapLimits : mapLimits)[group ? 'customNodes' : graphKinds[kind]];
    if (collection(kind, group).length < limit) return true;
    toast(`最多可添加 ${limit} 个${nodeLabel(kind, group)}条目。`);
    return false;
  }

  function createNode(kind, group) {
    const defaults = kind === 'person' ? { role: '', personality: '' } : { detail: '' };
    const item = { id: crypto.randomUUID(), name: '', ...defaults };
    if (kind === 'scene') Object.assign(item, { place: '', location: '' });
    collection(kind, group).push(item);
    if (kind === 'scene' && !map().activeScene) map().activeScene = item.id;
    return { kind, group, item, key: graphKey(kind, item.id) };
  }

  function addNode(kind, group) {
    $('canvas-add').open = false;
    if (!hasRoom(kind, group)) return;
    picked = { vertex: createNode(kind, group) };
    if (scope === 'book') cast.reset(map().characters.length - 1);
    renderGraph(scope === 'book');
    graph.reveal(picked.vertex.key);
    renderInspector(true);
    update();
  }

  function quickEditor(title, values, definitions, commit, remove) {
    const controls = definitions.map(([key, label, limit, multiline]) => {
      const element = key === 'status' ? personStatus(values) : node(multiline ? 'textarea' : 'input');
      element.name = key;
      if (key !== 'status') {
        element.value = values[key] || '';
        element.maxLength = limit;
        if (multiline) element.rows = 3;
      }
      return { element, field: field(label, element) };
    });
    const first = controls[0].element;
    first.required = true;
    first.addEventListener('input', () => first.setCustomValidity(''));
    $('map-quick-title').textContent = title;
    $('map-quick-fields').replaceChildren(...controls.map(entry => entry.field));
    $('map-delete-category').hidden = !remove;
    removeCategory = remove;
    saveQuick = () => {
      const data = Object.fromEntries(controls.map(({ element }) => [element.name, element.value.trim()]));
      const error = data[first.name] ? commit(data) : '请输入名称或文字。';
      if (!error) return true;
      first.setCustomValidity(error);
      first.reportValidity();
      return false;
    };
    quickDialog.showModal();
    first.focus();
    first.select();
  }

  function updateNode(vertex) {
    const { kind, item, key } = vertex;
    if (scope === 'book') cast.rename(item);
    if (kind === 'place') for (const scene of map().scenes) {
      if (scene.location === item.id) scene.place = item.name;
    }
    graph.refreshVertex(key);
    if (preview.matches(':popover-open')) thumbnail.refreshVertex(key);
  }

  function editPreviewNode(vertex) {
    const kind = vertex?.kind || previewSource.dataset.kind;
    const group = vertex ? vertex.group : customGroup(previewSource.dataset.groupId);
    const label = nodeLabel(kind, group);
    const fields = [['name', group ? '条目名称' : `${label}名称`, mapLimits.name]];
    if (kind === 'person') fields.push(['role', '本章身份与目标', mapLimits.short], ['personality', '性格与行为习惯', mapLimits.detail, true],
      ['status', '人物状态'], ['state', '本章处境与成长', mapLimits.detail, true]);
    else fields.push(['detail', '说明', mapLimits.detail, true]);
    if (!vertex && !hasRoom(kind, group)) return;
    quickEditor(`${vertex ? '编辑' : '添加'}${label}`, vertex?.item || {}, fields, values => {
      const edited = vertex || createNode(kind, group);
      Object.assign(edited.item, values);
      if (kind === 'person' && !values.status) delete edited.item.status;
      updateNode(edited);
      if (!vertex) renderThumbnail(true);
      renderScenePicker();
      positionPreview();
      update();
    });
  }

  function editPreviewEdge(edge) {
    quickEditor('编辑关系', edge.item, [['label', '关系文字', mapLimits.short], ['detail', '补充说明', mapLimits.detail, true]], values => {
      Object.assign(edge.item, values);
      thumbnail.refreshEdge(edge.id);
      graph.refreshEdge(edge.id);
      update();
    });
  }

  function deleteCustomGroup(group) {
    if (group.nodes.length && !window.confirm(`删除「${group.name}」及其 ${group.nodes.length} 个条目和相关连线？`)) return;
    const data = chapter().map;
    const ids = new Set(group.nodes.map(item => item.id));
    data.customGroups = data.customGroups.filter(item => item !== group);
    data.relations = data.relations.filter(edge => !(
      (edge.fromKind === 'custom' && ids.has(edge.from)) || (edge.toKind === 'custom' && ids.has(edge.to))
    ));
    for (const id of ids) delete data.positions[graphKey('custom', id)];
    quickDialog.close();
    closePreview();
    renderDock();
    $('map-add-category').focus();
    update();
  }

  function editCategory(group) {
    if (!group && customGroups().length >= mapLimits.customGroups) {
      toast(`本章最多可以添加 ${mapLimits.customGroups} 个自定义类别。`);
      return;
    }
    quickEditor(group ? '编辑类别' : '新增自定义类别', group || {}, [['name', '类别名称', mapLimits.groupName]], ({ name }) => {
      const key = name.normalize('NFKC').toLowerCase();
      const otherNames = [...Object.values(graphLabels), ...customGroups().filter(item => item !== group).map(item => item.name)];
      if (otherNames.some(label => label.normalize('NFKC').toLowerCase() === key)) return '这个类别已存在。';
      const edited = group || { id: crypto.randomUUID(), name, nodes: [] };
      edited.name = name;
      if (!group) chapter().map.customGroups.push(edited);
      update();
      renderDock();
      dockPinned = true;
      setDock(true);
      const trigger = [...dock.querySelectorAll('[data-group-id]')].find(element => element.dataset.groupId === edited.id);
      queueMicrotask(() => showPreview(trigger, false));
    }, group && (() => deleteCustomGroup(group)));
  }

  function deletePicked() {
    if (picked.edge) {
      map().relations = map().relations.filter(edge => edge.id !== picked.edge.id);
    } else {
      const { kind, group, item, key } = picked.vertex;
      const relates = edge => [graphKey(edge.fromKind, edge.from), graphKey(edge.toKind, edge.to)].includes(key);
      const attached = map().relations.filter(relates).length;
      if (attached && !window.confirm(`移除「${item.name.trim() || `新${nodeLabel(kind, group)}`}」也会移除 ${attached} 条自定义连线。继续移除？`)) return;
      const records = collection(kind, group);
      records.splice(records.indexOf(item), 1);
      delete map().positions[key];
      map().relations = map().relations.filter(edge => !relates(edge));
      if (kind === 'scene') {
        if (map().activeScene === item.id) map().activeScene = named(map().scenes)[0]?.id || '';
        for (const beat of map().beats) if (beat.scene === item.id) beat.scene = '';
      }
      if (kind === 'place') for (const scene of map().scenes) {
        if (scene.location !== item.id) continue;
        scene.location = '';
        scene.place = '';
      }
    }
    clearSelection();
    renderGraph();
    update();
  }

  function reusablePeople() {
    const existing = new Set(named(map().characters).map(item => item.name.trim()));
    const reusable = new Map();
    const book = asOfChapter(getStory(), chapter());
    for (const item of named(book.bible.characters)) {
      const name = item.name.trim();
      if (!existing.has(name) && !reusable.has(name)) reusable.set(name, { item, bookPersonId: item.id, chapterTitle: '全书设定' });
    }
    const index = book.chapters.findIndex(entry => entry.id === chapter().id);
    for (const other of book.chapters.slice(0, index).reverse()) {
      for (const item of named(other.map.characters)) {
        const name = item.name.trim();
        if (!existing.has(name) && !reusable.has(name)) reusable.set(name, { item, bookPersonId: item.bookPersonId, chapterTitle: other.title });
      }
    }
    return reusable;
  }

  function renderInspector(focus = false) {
    const { vertex, edge } = picked;
    inspector.hidden = !vertex && !edge;
    if (inspector.hidden) return;
    const header = node('div', 'canvas-inspector-heading');
    header.append(node('h3', '', vertex ? nodeLabel(vertex.kind, vertex.group) : '关系连线'), iconControl('收起详情', 'x', clearSelection));
    const fields = node('div', 'canvas-inspector-fields');
    if (edge) {
      const from = entity(edge.fromKind, edge.from)?.name.trim() || `新${graphLabels[edge.fromKind || 'person']}`;
      const to = entity(edge.toKind, edge.to)?.name.trim() || `新${graphLabels[edge.toKind || 'person']}`;
      const endpoints = node('div', 'canvas-inspector-endpoints');
      endpoints.append(node('strong', '', from), iconNode('arrow-right'), node('strong', '', to));
      fields.append(endpoints, input(edge, 'label', '关系文字', '例如，兄妹 / 受托调查 / 在场', mapLimits.short, () => graph.refreshEdge(edge.id)),
        input(edge, 'detail', '补充说明', '这条关系在本章有什么变化', mapLimits.detail, null, true));
    } else {
      const { kind, group, item, key } = vertex;
      const label = nodeLabel(kind, group);
      const nameLabel = group ? '条目名称' : `${label}名`;
      if (scope === 'book') {
        const peers = new Set();
        for (const edge of map().relations) {
          if (edge.from === item.id) peers.add(edge.to);
          if (edge.to === item.id) peers.add(edge.from);
        }
        if (peers.size) fields.append(control(`查看关联人物 · ${peers.size}`, 'outline-button cast-focus', 'map', () => {
          cast.focus(item);
          $('map-graph').querySelector('.cast-center .graph-node-face')?.focus({ preventScroll: true });
        }));
      }
      fields.append(input(item, 'name', nameLabel, `给${label}命名`, mapLimits.name, () => updateNode(vertex)));
      if (kind === 'person') {
        if (scope === 'chapter' && !item.name.trim()) {
          const reusable = reusablePeople();
          if (reusable.size) {
            const choices = select([['', '选择全书或前章人物'], ...Array.from(reusable, ([name, record]) =>
              [name, [name, statusName(record.item), record.chapterTitle].filter(Boolean).join(' · ')])], '');
            choices.addEventListener('change', () => {
              const imported = reusable.get(choices.value);
              if (!imported) return;
              for (const property of ['name', 'role', 'personality', 'status', 'state']) {
                if (imported.item[property] !== undefined) item[property] = imported.item[property];
              }
              if (imported.bookPersonId) {
                item.bookPersonId = imported.bookPersonId;
                item.bookStateOrigin = { status: item.status || '', state: item.state || '' };
              }
              graph.refreshVertex(key);
              renderInspector();
              update();
            });
            fields.append(field('沿用人物', choices));
          }
        }
        fields.append(input(item, 'role', scope === 'chapter' ? '本章身份与目标' : '身份与目标', '此刻想争取什么', mapLimits.short,
          scope === 'book' ? () => graph.refreshVertex(key) : null),
          input(item, 'personality', '性格与行为习惯', '说话的方式、习惯和面对压力的反应', mapLimits.detail, null, true),
          field('人物状态', personStatus(item, update)),
          input(item, 'state', scope === 'chapter' ? '本章处境与成长' : '当前处境与成长', '此时的处境、目标或变化', mapLimits.detail, null, true));
      }
      if (kind === 'place') fields.append(input(item, 'detail', '地点设定', '这里的环境、历史和限制', mapLimits.detail, null, true));
      if (group) fields.append(input(item, 'detail', '说明', '这条设定如何影响本章', mapLimits.detail, null, true));
      if (kind === 'scene') {
        const place = select([['', '未关联地点'], ...named(map().locations).map(location => [location.id, location.name])], item.location || '');
        place.addEventListener('change', () => {
          item.location = place.value;
          item.place = entity('place', place.value)?.name || '';
          renderGraph();
          update();
        });
        fields.append(field('关联地点', place), input(item, 'detail', '现场情况', '时间、在场人物或眼前的变化', mapLimits.detail, null, true));
        if (item.id === map().activeScene) fields.append(node('span', 'map-current-pill', '当前场景'));
        else fields.append(control('切到此场景', 'outline-button', 'pin', () => {
          map().activeScene = item.id;
          update();
          renderGraph();
          renderInspector();
        }));
      }
    }
    const footer = node('div', 'canvas-inspector-footer');
    footer.append(control(edge ? '移除连线' : '移除节点', 'text-button canvas-delete', 'trash', deletePicked));
    inspector.replaceChildren(header, fields, footer);
    if (focus) inspector.querySelector('input')?.focus();
  }

  function renderNotes() {
    notesBody.replaceChildren();
    $('map-edit-hint').textContent = '改动自动保存，续写时以最新设定为准。';
    if (noteTab === 'world') {
      const global = input(getStory(), 'world', '全书世界观', '所有章节共用的时代背景、规则与限制', mapLimits.world, null, true);
      const local = input(map(), 'world', '本章世界观补充', '这一章特有的规则、限制或暂不揭开的秘密', mapLimits.chapterWorld, null, true);
      global.querySelector('textarea').rows = 6;
      local.querySelector('textarea').rows = 5;
      notesBody.append(global, local);
      return;
    }
    const beats = map().beats;
    const header = node('div', 'map-section-title');
    header.append(node('h3', '', '本章情节'), control('添加情节', 'outline-button', 'plus', () => {
      if (beats.length >= mapLimits.beats) { $('map-edit-hint').textContent = `本章最多添加 ${mapLimits.beats} 项情节。`; return; }
      beats.push({ id: crypto.randomUUID(), name: '', detail: '', scene: '', done: false });
      update();
      renderNotes();
      notesBody.querySelector('.map-record:last-child input[type=text]')?.focus();
    }));
    const list = node('div', 'map-record-list');
    for (const [index, beat] of beats.entries()) {
      function move(step) {
        const next = index + step;
        [beats[index], beats[next]] = [beats[next], beats[index]];
        update();
        renderNotes();
      }
      const row = node('article', 'map-record');
      const rowHeader = node('div', 'map-record-header');
      const check = node('input');
      check.type = 'checkbox';
      check.checked = beat.done;
      check.addEventListener('change', () => { beat.done = check.checked; update(); });
      const state = node('label', 'map-check');
      state.append(check, node('span', '', '已发生'));
      const up = iconControl('前移情节', 'arrow-up', () => move(-1));
      const down = iconControl('后移情节', 'arrow-down', () => move(1));
      up.disabled = index === 0;
      down.disabled = index === beats.length - 1;
      rowHeader.append(node('h4', '', `情节 ${index + 1}`), state, up, down, iconControl('移除情节', 'trash', () => {
        beats.splice(index, 1); update(); renderNotes();
      }));
      const scene = select([['', '未指定'], ...named(map().scenes).map(item => [item.id, item.name])], beat.scene);
      scene.addEventListener('change', () => { beat.scene = scene.value; update(); });
      const pair = node('div', 'map-field-pair');
      pair.append(input(beat, 'name', '情节名称', '例如，发现一封没有地址的信', mapLimits.name), field('关联场景', scene));
      row.append(rowHeader, pair, input(beat, 'detail', '这一笔要写什么', '记下动作、发现或转折', mapLimits.detail, null, true));
      list.append(row);
    }
    if (!beats.length) list.append(node('p', 'map-editor-empty', '添加本章要发生的事件，可以调整顺序，也可以标记已发生。'));
    notesBody.append(header, list);
  }

  for (const [key, label, symbol] of [['beats', '情节脉络', 'timeline'], ['world', '世界观', 'book']]) {
    const tab = control(label, 'map-tab', symbol, () => selectNoteTab(key));
    tab.id = `map-tab-${key}`;
    tab.dataset.tab = key;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', 'map-editor-body');
    $('map-tabs').append(tab);
  }
  function selectNoteTab(key) {
    noteTab = key;
    for (const tab of $('map-tabs').children) {
      tab.tabIndex = tab.dataset.tab === key ? 0 : -1;
      tab.setAttribute('aria-selected', tab.dataset.tab === key);
    }
    notesBody.setAttribute('aria-labelledby', `map-tab-${key}`);
    notesBody.scrollTop = 0;
    renderNotes();
  }
  $('map-tabs').addEventListener('keydown', event => {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const key = event.key === 'Home' ? 'beats' : event.key === 'End' ? 'world' : noteTab === 'beats' ? 'world' : 'beats';
    selectNoteTab(key);
    $(`map-tab-${key}`).focus();
  });

  dock.addEventListener('click', event => {
    const trigger = event.target.closest('[data-kind]');
    if (trigger) showPreview(trigger);
  });
  $('map-add-category').addEventListener('click', () => editCategory());
  $('map-preview-add').addEventListener('click', () => editPreviewNode());
  $('map-preview-rename').addEventListener('click', () => editCategory(customGroup(previewSource.dataset.groupId)));
  $('map-delete-category').addEventListener('click', () => removeCategory?.());
  quickForm.addEventListener('submit', event => {
    event.preventDefault();
    if (saveQuick?.()) quickDialog.close();
  });
  edgeTab.addEventListener('click', () => {
    if (dockPinned) dismissDock();
    else {
      dockPinned = true;
      setDock(true);
    }
  });
  edgeRail.addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse') setDock(true);
  });
  edgeRail.addEventListener('pointerleave', event => {
    if (event.pointerType === 'mouse' && !dockPinned && !preview.matches(':popover-open') && !dock.contains(document.activeElement)) setDock(false);
  });
  edgeRail.addEventListener('focusout', event => {
    if (!edgeRail.contains(event.relatedTarget) && !edgeRail.matches(':hover') && !dockPinned && !preview.matches(':popover-open')) setDock(false);
  });
  preview.addEventListener('toggle', event => {
    if (event.newState === 'closed' && !preview.matches(':popover-open')) {
      for (const trigger of dock.querySelectorAll('[data-kind]')) trigger.setAttribute('aria-expanded', 'false');
    }
  });
  document.addEventListener('pointerdown', event => {
    if (!quickDialog.contains(event.target) && !edgeRail.contains(event.target) && !preview.contains(event.target)) dismissDock();
    if ($('canvas-add').open && !$('canvas-add').contains(event.target)) $('canvas-add').open = false;
  });
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.key !== 'Escape' || quickDialog.open) return;
    if (preview.matches(':popover-open')) {
      event.preventDefault();
      closePreview();
      previewSource.focus();
    } else if (!dock.hidden && edgeRail.contains(document.activeElement)) {
      event.preventDefault();
      edgeTab.focus();
      dismissDock();
    }
  });
  window.addEventListener('resize', positionPreview);
  $('map-edit').addEventListener('click', () => openCanvas());
  $('map-close-editor').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (dock.contains(returnFocus) && !$('writer-view').hidden) setDock(true);
    if (returnFocus?.isConnected && !returnFocus.closest('[hidden]')) returnFocus.focus();
  });
  $('map-current-scene').addEventListener('change', event => {
    map().activeScene = event.currentTarget.value;
    update();
    renderThumbnail();
    toast(`已切换场景 · ${currentScene(map())?.name || '未指定'}`);
  });
  for (const add of $('canvas-add').querySelectorAll('[data-add-kind]')) {
    add.addEventListener('click', () => addNode(add.dataset.addKind));
  }
  $('canvas-sync').addEventListener('click', () => {
    const { added, updated, limited } = syncBookRelations(asOfChapter(getStory(), chapter()), chapter().map);
    if (added || updated) { update(); renderGraph(); }
    const summary = [added && `新增 ${added} 条`, updated && `更新 ${updated} 条`, limited && `本章已满，${limited} 条未带入`].filter(Boolean);
    toast(summary.length ? summary.join(' · ') : '已同步截至本章的人物关系。');
  });
  $('canvas-zoom-in').addEventListener('click', () => graph.zoom(1.25));
  $('canvas-zoom-out').addEventListener('click', () => graph.zoom(.8));
  $('canvas-fit').addEventListener('click', graph.fit);
  $('canvas-notes').addEventListener('click', () => {
    $('map-notes-chapter').textContent = `${$('chapter-number').textContent} · ${chapter().title}`;
    selectNoteTab(noteTab);
    notes.showModal();
    $(`map-tab-${noteTab}`).focus();
  });
  $('map-done').addEventListener('click', () => notes.close());
  return { closePreview: dismissDock, renderDock, updateSceneLabel, openBookGraph: id => openCanvas('book', id) };
}
