import { groupPlaces } from './atlas-places.js';
import { buildAtlas } from './atlas-data.js';
import { atlasHierarchy, rangeTrail, summarizeRange } from './atlas-ranges.js';
import { mountAtlasPicker } from './atlas-picker.js';
import { button, node, iconNode } from './ui.js';

function svg(tag, attrs) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  return el;
}
function action(text, icon, click, cls = '', label = text) {
  const el = button('', 'atlas-btn ' + cls);
  if (icon) el.append(iconNode(icon));
  if (text) el.append(node('span', '', text));
  el.title = label;
  el.setAttribute('aria-label', label);
  el.addEventListener('click', click);
  return el;
}
const unique = ids => [...new Set(ids)];
function landmark(stop) {
  const label = stop.place + stop.name;
  if (/工厂|电厂|纱厂|钢厂|车间|纺织|炼铁/u.test(label)) return 'factory';
  if (/铁道|铁路|火车|车站|列车/u.test(label)) return 'rail';
  if (/海|船|渡|水|港|码头|岸|渔|舟|河|江|滩|桥|湖/u.test(label)) return 'port';
  if (/村|镇|巷|家|庄|田|院|屋/u.test(label)) return 'town';
  if (/矿|山|岭|谷|野|林|峰|郊|坡|雪|煤|崖/u.test(label)) return 'hill';
  return 'city';
}

// Map notes belong to this book. A planned scene can become a chapter scene
// later, so retain its associations and custom route via its original ID.
export function atlasRoutes(book) {
  const data = buildAtlas(book);
  const people = new Map(data.people.map(person => [person.id, person]));
  const beats = new Map(data.beats.map(beat => [beat.id, beat]));
  const byId = new Map(data.stops.map(stop => [stop.id, stop]));
  const links = book.storyAtlas?.links || {};
  for (const stop of data.stops) {
    const origin = stop.sceneId && 'scene:' + stop.sceneId;
    if (origin && !byId.has(origin)) byId.set(origin, stop);
    stop.binding = links[stop.id] || (origin && links[origin]) || {};
    stop.inferred = { people: stop.people, beats: stop.beats };
    for (const [key, catalog] of [['people', people], ['beats', beats]]) {
      const change = stop.binding[key] || {};
      const remove = new Set(change.remove || []);
      stop[key] = unique([...stop[key], ...(change.add || [])]).filter(id => catalog.has(id) && !remove.has(id));
    }
    for (const id of stop.binding.people?.add || []) stop.personSources[id] = '手动关联';
    stop.chapterPeople = stop.chapterPeople.filter(id => !stop.people.includes(id));
    stop.chapterBeats = stop.chapterBeats.filter(id => !stop.beats.includes(id));
  }
  const routes = (book.storyAtlas?.routes || []).map(line => ({ ...line, stops: unique(line.stops.map(id => byId.get(id)).filter(Boolean)) }));
  return { ...data, people, beats, routes };
}

export function plotStops(count, width, height) {
  const cols = Math.min(count, width < 490 ? 2 : count <= 6 ? 3 : 4);
  const rows = Math.ceil(count / cols);
  return Array.from({ length: count }, (_, index) => {
    const r = Math.floor(index / cols);
    const n = Math.min(count - r * cols, cols);
    const c = index % cols;
    const x = (r % 2 ? n - c - .5 : c + .5) / n;
    const offset = ((r + c) % 2 ? .11 : -.08) * Math.min(height / rows, 240);
    return { x: width * x, y: height * (r + .5) / rows + (count === 1 ? 0 : offset) };
  });
}

export function mountAtlas(host, { book, state, show, editRecord, queueSave, openChapter }) {
  const { people, stops, beats, places, routes } = atlasRoutes(book);
  const selected = routes.find(line => line.id === state.line);
  const volumes = Array.isArray(book.volumes) ? book.volumes : [];
  const chapterVolumes = new Map(book.chapters.map(chapter => [chapter.id, chapter.volumeId]));
  const activeVolumes = new Set(chapterVolumes.values());
  const volume = !selected && volumes.find(v => v.id === state.volume && activeVolumes.has(v.id));
  const full = selected?.stops || (volume ? stops.filter(s => chapterVolumes.get(s.chapterId) === volume.id) : stops);
  const person = people.get(state.person);
  const tree = atlasHierarchy(full, !!selected);
  const trail = rangeTrail(tree, state.start || 0, state.depth || 0);
  const current = trail.at(-1);
  const path = current === tree ? full : full.slice(current.lo, current.hi);
  const { hubs, hubFor, unplaced } = groupPlaces(path, places);
  const grouped = tree.children.length > 0 || unplaced.length > 0 || (!selected && volumes.length > 0);
  const lines = new Map();
  for (const line of routes) {
    for (const stop of line.stops) {
      if (!lines.has(stop)) lines.set(stop, []);
      lines.get(stop).push(line);
    }
  }
  const hubIndex = new Map(hubs.map((hub, i) => [hub, i]));
  const summaries = new Map();
  function summary(hub) {
    if (!summaries.has(hub)) summaries.set(hub,
      summarizeRange({lo:0, hi:hub.stops.length}, hub.stops, lines, person?.id));
    return summaries.get(hub);
  }
  let size = 6, page = 0, zoom = 1, dx = 0, dy = 0, drag;
  const root = node('div', 'atlas');
  const controls = node('header', 'atlas-controls');
  const viewport = node('div', 'atlas-viewport');
  const layer = node('div', 'atlas-layer');
  const crumbs = node('nav', 'atlas-crumbs');
  crumbs.setAttribute('aria-label', '故事地图层级');
  const pane = node('aside', 'atlas-pane');
  pane.hidden = true;
  const footer = node('footer', 'atlas-footer');
  const legend = node('div', 'atlas-key');
  const pager = node('div', 'atlas-pager');
  const tools = node('div', 'atlas-zoom');
  const matching = stop => !person || stop.people.includes(person.id);
  const trace = person ? path.filter(matching) : [];
  const chapterOnly = person ? path.filter(s => s.chapterPeople.includes(person.id)) : [];
  const update = patch => {
    if ('line' in patch) Object.assign(state, { start:0, depth:0, volume:'' });
    Object.assign(state, { at: null, locate: null }, patch);
    show('atlas');
  };
  const anchor = path.find(s => s.id === (state.locate || state.at)) || trace[0] || chapterOnly[0];
  let index = hubIndex.get(hubFor.get(anchor)) || 0;
  function selectRange(part, depth) {
    update({ start:part.lo, depth });
  }
  function jumpWithin(scope, title) {
    picker.locate(scope, title, go);
  }
  root.append(controls);
  if (grouped) {
    root.classList.add('is-grouped');
    root.append(crumbs);
  }
  root.append(viewport, footer, pane);
  viewport.append(layer);
  host.append(root);
  const picker = mountAtlasPicker({ root, book, people, beats, routes, stops, queueSave, update });
  const line = action(selected?.name || '全书主线', 'timeline', picker.linePicker, 'route-switch');
  line.append(iconNode('chevron-down'));
  const cast = action(person?.name || '人物足迹', 'people', picker.personPicker, 'trace-switch');
  cast.setAttribute('aria-pressed', String(!!person));
  controls.append(line, cast);
  if (person) controls.append(action('', 'x', () => update({ person: null }), 'trace-clear', '清除人物足迹'));
  controls.append(action(grouped ? '跳到章节' : '定位场景', 'search', () => picker.locate(), 'atlas-find', '定位章节或场景'),
    action('加场景', 'plus', () => editRecord('scenes'), 'atlas-add', '添加场景'));
  const expand = action('', 'expand', () => {
    state.large = !state.large;
    toggleLarge();
  }, 'atlas-expand', '放大地图');
  function toggleLarge() {
    root.classList.toggle('atlas-large', !!state.large);
    const label = state.large ? '退出大图' : '放大地图';
    expand.replaceChildren(iconNode(state.large ? 'collapse' : 'expand'));
    expand.title = label;
    expand.setAttribute('aria-label', label);
  }
  controls.append(expand);
  toggleLarge();
  function go(stop) {
    if (!stop) return;
    const hub = hubFor.get(stop);
    if (hub) {
      index = hubIndex.get(hub);
      if (Math.floor(index / size) !== page || zoom !== 1 || dx || dy) {
        zoom = 1; dx = dy = 0;
        draw();
      }
    }
    state.at = state.locate = stop.id;
    describe(stop);
  }
  function closePane() {
    pane.hidden = true;
    state.locate = null;
    layer.querySelector('[aria-current]')?.removeAttribute('aria-current');
  }
  function highlight(hub) {
    layer.querySelector('[aria-current]')?.removeAttribute('aria-current');
    const marker = layer.querySelector('[data-stop="' + hubIndex.get(hub) + '"]');
    marker?.setAttribute('aria-current', 'true');
    pane.classList.toggle('atlas-pane-left', (marker?.offsetLeft || 0) > layer.clientWidth * .5);
  }
  function describeHub(hub) {
    if (hub.stops.length === 1) return go(hub.stops[0]);
    state.at = hub.stops[0].id;
    state.locate = null;
    index = hubIndex.get(hub);
    highlight(hub);
    const head = node('header');
    head.append(node('span', '', hub.sceneOnly ? '场景足迹' : '地点足迹'), action('', 'x', closePane, '', '关闭详情'));
    const content = node('div', 'atlas-description');
    content.append(node('h3', '', hub.name));
    if (hub.placeId) content.append(action('查看地点设定', 'pin', () => show('locations', hub.placeId)));
    const info = summary(hub);
    if (info.people.length) {
      content.append(node('h4', '', '关联人物 · ' + info.people.length));
      for (const id of info.people.slice(0, 8)) {
        content.append(action(people.get(id).name, 'person', () => update({ person:id, at:state.at }), 'atlas-chip'));
      }
      if (info.people.length > 8) content.append(action('更多人物', 'search', () => jumpWithin(hub.stops, '按人物查找章节')));
    }
    if (info.lines.length) {
      content.append(node('h4', '', '相关故事线'));
      for (const route of info.lines.slice(0, 5)) content.append(action(route.name, 'timeline', () => {
        update({ line:route.id, at:route.stops.find(s => hubFor.get(s) === hub).id });
      }, 'atlas-chip'));
    }
    const heading = node('h4', '', '场景与章节');
    heading.append(action('查找', 'search', () => jumpWithin(hub.stops, hub.name)));
    content.append(heading);
    for (const scene of hub.scenes.slice(0, 12)) {
      const records = scene.stops;
      const entry = button('', 'atlas-visit');
      const numbers = [...new Set(records.map(s => s.chapterNumber).filter(Boolean))];
      const runs = [];
      for (const n of numbers) {
        if (runs.at(-1)?.end === n - 1) runs.at(-1).end = n;
        else runs.push({start:n, end:n});
      }
      const label = runs.slice(0, 3).map(r => r.start === r.end ? r.start : r.start + '–' + r.end).join('、');
      entry.append(node('strong','',scene.name), iconNode('chevron-right'),
        node('small','',numbers.length ? '第' + label + '章' + (runs.length > 3 ? ' 等 ' + numbers.length + ' 章' : '') : '全书规划'));
      entry.addEventListener('click', () => records.length === 1 ? go(records[0]) : jumpWithin(records, scene.name));
      content.append(entry);
    }
    if (hub.scenes.length > 12) content.append(action('查看全部记录', 'search', () => jumpWithin(hub.stops, hub.name)));
    const foot = node('footer');
    foot.append(action('首次出现', 'arrow-left', () => go(hub.stops[0])), action('最后出现', 'arrow-right', () => go(hub.stops.at(-1))));
    pane.replaceChildren(head, content);
    if (hub.chapterCount > 1) pane.append(foot);
    pane.hidden = false;
  }
  function describe(stop) {
    const at = path.indexOf(stop);
    const hub = hubFor.get(stop);
    highlight(hub);
    const head = node('header');
    if (hub?.stops.length > 1) head.append(action('返回' + (hub.sceneOnly ? '场景' : '地点'), 'arrow-left', () => describeHub(hub)));
    head.append(node('span', '', stop.chapterNumber ? '第 ' + stop.chapterNumber + ' 章' : '全书规划'),
      action('', 'x', closePane, '', '关闭详情'));
    const content = node('div', 'atlas-description');
    content.append(node('h3', '', stop.name));
    if (stop.place) {
      const exists = book.bible.locations.some(e => e.id === stop.placeId);
      const place = action(stop.place, 'pin', () => show('locations', stop.placeId));
      place.disabled = !exists;
      content.append(place);
    }
    if (stop.detail) content.append(node('p', '', stop.detail));
    if (stop.sceneId) content.append(action('查看场景设定', 'arrow-up-right', () => show('scenes', stop.sceneId)));
    const through = lines.get(stop);
    if (through?.length) {
      content.append(node('h4', '', '经过此处的故事线'));
      for (const line of through) content.append(action(line.name, 'timeline', () => update({ line: line.id, locate: stop.id }), 'atlas-chip'));
    }
    function related(title, key, ids, linked) {
      if (!linked && !ids.length) return;
      const heading = node('h4', '', title);
      const isCast = key === 'people';
      if (linked) heading.append(action('关联', 'plus', () => picker.associations(stop, key), '', isCast ? '关联人物' : '关联情节'));
      content.append(heading);
      if (isCast) {
        for (const id of ids) {
          const actor = people.get(id);
          if (!actor) continue;
          const role = action(actor.name, 'person', () => update({ person: id, at: stop.id }), 'atlas-chip');
          role.title = [stop.personSources[id], actor.role, '查看人物足迹'].filter(Boolean).join(' · ');
          content.append(role);
        }
      } else for (const id of ids) {
        const beat = beats.get(id);
        if (!beat) continue;
        const note = node('div', 'atlas-note');
        note.append(node('strong', '', beat.name));
        if (beat.detail) note.append(node('p', '', beat.detail));
        content.append(note);
      }
    }
    related('关联人物', 'people', stop.people, true);
    related('本章其他人物', 'people', stop.chapterPeople, false);
    related('关联情节', 'beats', stop.beats, true);
    related('本章其他情节', 'beats', stop.chapterBeats, false);
    const chapter = book.chapters.find(c => c.id === stop.chapterId);
    if (chapter) content.append(action('打开章节 · ' + chapter.title, 'pen', () => openChapter(chapter), 'atlas-open-chapter'));
    const step = node('footer');
    const prev = action('上一条', 'arrow-left', () => go(path[at-1]));
    const next = action('下一条', 'arrow-right', () => go(path[at+1]));
    prev.disabled = !at; next.disabled = at === path.length - 1;
    step.append(prev, next);
    pane.replaceChildren(head, content, step);
    pane.hidden = false;
    pane.classList.toggle('atlas-pane-left', (layer.querySelector('[aria-current]')?.offsetLeft || 0) > layer.clientWidth * .5);
  }


  const zero = action('100%', '', () => { zoom = 1; dx = dy = 0; transform(); }, '', '还原地图');
  function transform() {
    const limitX = layer.clientWidth * zoom * .5, limitY = layer.clientHeight * zoom * .5;
    dx = Math.max(-limitX, Math.min(dx,limitX));
    dy = Math.max(-limitY, Math.min(dy,limitY));
    layer.style.transform = 'translate(' + dx + 'px,' + dy + 'px) scale(' + zoom + ')';
    zero.textContent = Math.round(zoom * 100) + '%';
  }
  function scale(delta) {
    zoom = Math.min(2, Math.max(.7, Math.round((zoom + delta)*10)/10));
    transform();
  }
  tools.append(action('', 'minus', () => scale(-.2), '', '缩小'), zero, action('', 'plus', () => scale(.2), '', '放大'));
  viewport.addEventListener('pointerdown', e => {
    if (e.target.closest('button') || e.button !== 0) return;
    closePane();
    drag = { x: e.clientX - dx, y: e.clientY - dy, id:e.pointerId };
    viewport.setPointerCapture(e.pointerId);
  });
  viewport.addEventListener('pointermove', e => {
    if (!drag || drag.id !== e.pointerId) return;
    dx = e.clientX - drag.x; dy = e.clientY - drag.y; transform();
  });
  viewport.addEventListener('lostpointercapture', () => { drag = null; });
  viewport.addEventListener('wheel', e => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    scale(e.deltaY > 0 ? -.1 : .1);
  }, { passive:false });
  if (person) {
    const targets = trace.length ? trace : chapterOnly;
    const text = trace.length ? trace.length + ' 次关联' : chapterOnly.length ? '仅有章内记录' : '暂未关联场景';
    legend.append(action(text, 'person', () => {
      if (targets.length) jumpWithin(targets, person.name + '的足迹');
      else if (!person.local) show('characters', person.id);
    }, '', '查看关联场景'));
    if (!person.local) legend.append(action('人物小传', 'arrow-up-right', () => show('characters', person.id)));
  } else {
    legend.append(node('span', 'atlas-written', '章节'), node('span', 'atlas-future', '规划'));
  }
  if (grouped) {
    if (!selected && volumes.length) {
      const select = node('select', 'atlas-period atlas-volume');
      select.setAttribute('aria-label', '按卷查看故事地图');
      select.append(new Option('全书地图', ''));
      volumes.forEach((v,i) => {
        const option = new Option('第' + (i+1) + '卷 · ' + v.title, v.id);
        option.disabled = !activeVolumes.has(v.id);
        select.append(option);
      });
      select.value = volume?.id || '';
      select.title = select.selectedOptions[0].textContent;
      select.addEventListener('change', () => update({volume:select.value, start:0, depth:0}));
      crumbs.append(select);
    }
    for (const [depth, part] of trail.entries()) {
      if (!selected && volumes.length && depth === 0 && trail.length === 1) continue;
      if (depth) crumbs.append(iconNode('chevron-right'));
      const item = action(depth === 0 && volume ? '整卷' : part.label, depth === 0 ? 'atlas' : '', () => selectRange(part,depth));
      if (part === current) item.setAttribute('aria-current', 'location');
      crumbs.append(item);
    }
    if (current.children.length) {
      const select = node('select', 'atlas-period');
      select.setAttribute('aria-label', '限定时间范围');
      select.append(new Option('按段查看', ''));
      current.children.forEach((part,i) => select.append(new Option(part.label, i)));
      select.addEventListener('change', () => {
        if (select.value) selectRange(current.children[Number(select.value)], trail.length);
      });
      crumbs.append(select);
    }
    if (unplaced.length) crumbs.append(action('待定位 ' + unplaced.length, 'pin', () => jumpWithin(unplaced, '待定位'), 'atlas-pending'));
    crumbs.scrollLeft = crumbs.scrollWidth;
  }
  footer.append(legend, pager, tools);
  function paginate() {
    pager.replaceChildren();
    if (hubs.length <= size) {
      pager.append(node('small', '', hubs.length + ' 个地标'));
      return;
    }
    const turn = dir => {
      index = (page + dir) * size;
      state.at = hubs[index].stops[0].id;
      closePane();
      zoom = 1; dx = dy = 0; draw();
    };
    const prev = action('', 'arrow-left', () => turn(-1), '', '上一组地标');
    const next = action('', 'arrow-right', () => turn(1), '', '下一组地标');
    prev.disabled = page === 0;
    next.disabled = page + 1 >= Math.ceil(hubs.length / size);
    pager.append(prev, node('small', '', (page * size + 1) + '–' + Math.min(hubs.length, (page+1)*size) + ' / ' + hubs.length), next);
  }

  function draw() {
    const width = viewport.clientWidth, height = viewport.clientHeight;
    if (!width || !height || !root.isConnected) return;
    size = width < 490 ? (height >= 440 ? 6 : 4) : width < 570 ? 6 : 8;
    page = Math.floor(index / size);
    const start = page * size;
    const visible = hubs.slice(start, start + size);
    const points = plotStops(visible.length, width, height);
    const graphic = svg('svg', { width, height, 'aria-hidden':'true', class:'atlas-lanes' });
    function curve(from, to, color, dash, bold) {
      const x = to.x - from.x, y = to.y - from.y;
      const bend = Math.abs(x) > Math.abs(y) ? [x * .48, 0] : [from.x < width / 2 ? -54 : 54, y * .44];
      const end = Math.abs(x) > Math.abs(y) ? [-bend[0], 0] : [bend[0], -bend[1]];
      const d = ['M',from.x,from.y,'C',from.x+bend[0],from.y+bend[1],to.x+end[0],to.y+end[1],to.x,to.y].join(' ');
      graphic.append(svg('path',{ d, fill:'none', stroke:'#fffcf0','stroke-width':6, opacity:.9 }),
        svg('path', { d, fill:'none',stroke:color,'stroke-width':bold ? 3.2 : 2.4,'stroke-dasharray':dash ? '6 6' : 'none', 'stroke-linecap':'round' }));
      const angle = Math.atan2(y,x)*180/Math.PI;
      const arrowX = (from.x+to.x)/2 + (bend[0]+end[0])*.375;
      const arrowY = (from.y+to.y)/2;
      graphic.append(svg('path',{ d:'M-6 -5 6 0-6 5-3 0Z',fill:color,stroke:color,transform:'translate('+arrowX+' '+arrowY+') rotate('+angle+')' }));
    }
    // Draw actual changes of location. Repeated mentions do not make loops
    // and the order in which hubs were first seen is not a travel itinerary.
    const directed = new Map();
    let last;
    for (const stop of person ? trace : path) {
      const hub = hubFor.get(stop);
      const to = hubIndex.get(hub) - start;
      if (hub && last !== undefined && last !== to && points[last] && points[to]) {
        const key = last + ':' + to;
        if (!directed.has(key)) directed.set(key, { from:last, to, plan:stop.source === 'plan' });
      }
      last = hub ? to : undefined;
    }
    for (const { from, to, plan } of directed.values()) {
      const reverse = directed.has(to + ':' + from);
      const shift = reverse ? (from < to ? -9 : 9) : 0;
      const offset = p => ({x:p.x + shift, y:p.y + shift});
      curve(offset(points[from]), offset(points[to]), person ? '#aa4e2d' : plan ? '#b1783c' : '#236b58', plan, !!person);
    }
    layer.replaceChildren(graphic);
    const cols = Math.min(visible.length, width < 490 ? 2 : visible.length <= 6 ? 3 : 4);
    layer.style.setProperty('--stop-width', Math.min(226, width / cols - 24) + 'px');
    layer.classList.toggle('tight-rows', height / Math.ceil(visible.length / cols) < 150);
    for (const [i,hub] of visible.entries()) {
      const { x,y } = points[i];
      const info = summary(hub);
      const stopNode = button('', 'atlas-stop');
      const isPlan = !hub.chapterCount;
      stopNode.dataset.stop = start+i;
      stopNode.dataset.source = isPlan ? 'plan' : 'chapter';
      stopNode.classList.toggle('faint', !!person && !info.hits);
      if (person && info.hits) stopNode.classList.add('on-trace');
      if (!pane.hidden && index === start+i && hubFor.has(path.find(s => s.id === state.at))) stopNode.setAttribute('aria-current', 'true');
      stopNode.style.left = x + 'px'; stopNode.style.top = y + 'px';
      const marker = svg('svg',{ viewBox:'0 0 120 70',class:'landmark','aria-hidden':'true' });
      marker.append(svg('use', {href:'/mazixiong/assets/landmarks.svg#' + landmark({place:hub.name, name:hub.scenes[0].name})}));
      const label = node('span','scene-label');
      label.append(iconNode(hub.sceneOnly ? 'scenery' : 'pin'), node('strong','',hub.name));
      const scenes = hub.scenes.filter(scene => scene.id !== 'unassigned');
      const count = hub.chapterCount ? hub.chapterCount + ' 章' : '规划';
      const subject = scenes.length > 1 ? scenes.length + ' 个场景' : !hub.sceneOnly && scenes[0]?.name !== hub.name ? scenes[0]?.name : '';
      const sub = node('span','stop-location', [subject,count].filter(Boolean).join(' · '));
      const credit = node('span','stop-people');
      const names = (info.people.length ? info.people : info.chapterPeople).map(id => people.get(id)?.name).filter(Boolean);
      const actors = names.length ? (info.people.length ? '' : '章内 · ') + names.slice(0,2).join('、') : '';
      const text = !person ? actors : info.hits ? info.hits + ' 次关联' : info.chapterHits ? '仅章内记录' : '';
      if (text) {
        credit.append(iconNode('people'), node('span','', text));
        if (!person && names.length > 2) credit.append(node('span','', '+'+(names.length-2)));
      }
      stopNode.title = [hub.name, sub.textContent, scenes.slice(0,5).map(s => s.name).join('、'),
        info.lines.slice(0,3).map(line => line.name).join(' · '), names.slice(0,6).join('、')].filter(Boolean).join('\n');
      stopNode.setAttribute('aria-label',[hub.name,sub.textContent,text].filter(Boolean).join('，'));
      stopNode.append(marker, label, sub, credit);
      stopNode.addEventListener('click', () => describeHub(hub));
      layer.append(stopNode);
    }
    if (!points.length) {
      const empty = node('div', 'atlas-blank');
      if (unplaced.length) {
        empty.append(node('h3','', '还没有关联地点或场景'), action('查看待定位记录', 'pin', () => jumpWithin(unplaced, '待定位'), 'primary-button'),
          action('添加场景', 'plus', () => editRecord('scenes')));
      } else {
        empty.append(node('h3','',selected ? '这条线的场景已移除' : '故事从哪里开始？'),
          action(selected ? '编辑故事线' : '添加第一个场景', 'plus', selected ? picker.linePicker : () => editRecord('scenes'), 'primary-button'));
      }
      layer.append(empty);
    }
    paginate();
    transform();
  }
  function escape(event) {
    if (event.key !== 'Escape' || document.querySelector('dialog[open]') || !root.clientWidth) return;
    if (!pane.hidden) closePane();
    else if (trail.length > 1) selectRange(trail.at(-2), trail.length - 2);
    else if (state.large) { state.large = false; toggleLarge(); }
  }
  document.addEventListener('keydown', escape);
  const observer = new ResizeObserver(draw);
  observer.observe(viewport);
  draw();
  if (state.locate && anchor?.id === state.locate) describe(anchor);
  return () => {
    observer.disconnect();
    document.removeEventListener('keydown', escape);
  };
}
