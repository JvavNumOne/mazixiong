import { button, node } from './ui.js';
import { graphEntries, graphKey, graphLabels } from './story-map-data.js';

const slots = {
  person: [[640, 315], [816, 193], [848, 465], [630, 511], [544, 150], [965, 318], [706, 631]],
  place: [[155, 242], [158, 463], [160, 110], [157, 594], [51, 352]],
  scene: [[365, 247], [368, 440], [355, 103], [368, 583], [510, 399]],
};
const palette = { edge: '#788680', selected: '#406d59', structure: '#aeb8b2' };
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function graphData(map) {
  const vertices = new Map();
  for (const entry of graphEntries(map)) {
    const key = graphKey(entry.kind, entry.item.id);
    vertices.set(key, { ...entry, key, point: map.positions[key] });
  }
  const occupied = [...vertices.values()].map(vertex => vertex.point).filter(Boolean);
  for (const vertex of vertices.values()) {
    if (vertex.point) continue;
    const initial = (slots[vertex.kind] || []).map(([x, y]) => ({ x, y }));
    const available = initial.find(point => occupied.every(other => distance(other, point) > 105));
    let point = available;
    for (let index = 0; !point; index++) {
      const candidate = { x: 100 + (index % 10) * 114, y: 70 + Math.floor(index / 10) * 114 };
      if (occupied.every(other => distance(other, candidate) > 105)) point = candidate;
    }
    vertex.point = point;
    map.positions[vertex.key] = point;
    occupied.push(point);
  }
  const edges = map.relations.map(item => ({
    id: item.id, item, from: vertices.get(graphKey(item.fromKind, item.from)), to: vertices.get(graphKey(item.toKind, item.to)),
  })).filter(edge => edge.from && edge.to && edge.from !== edge.to);
  for (const scene of map.scenes) {
    const location = vertices.get(graphKey('place', scene.location));
    if (!location) continue;
    const start = vertices.get(graphKey('scene', scene.id));
    edges.unshift({ id: `location:${scene.id}`, from: start, to: location, structural: true });
  }
  const grouped = new Map();
  for (const edge of edges) {
    const key = [edge.from.key, edge.to.key].sort().join('|');
    const group = grouped.get(key) || [];
    group.push(edge);
    grouped.set(key, group);
  }
  for (const group of grouped.values()) group.forEach((edge, index) => {
    const sign = edge.from.key < edge.to.key ? 1 : -1;
    edge.bend = (index - (group.length - 1) / 2) * 38 * sign;
  });
  return { vertices, edges };
}

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const opensEditor = event => event.detail === 0 || event.pointerType === 'touch' || event.sourceCapabilities?.firesTouchEvents;

export function createStoryCanvas(stage, handlers = {}) {
  const fullSize = Boolean(handlers.onNode);
  const canvas = stage.querySelector('canvas');
  const context = canvas.getContext('2d');
  const nodes = stage.querySelector('.graph-node-layer');
  const labels = stage.querySelector('.graph-edge-layer');
  const empty = stage.querySelector('.graph-empty');
  let graph = { vertices: new Map(), edges: [] };
  let camera = { x: 0, y: 0, scale: 1 };
  let width = 0;
  let height = 0;
  let pixelRatio = 1;
  let freeCamera = false;
  let focusedKind = 'person';
  let activeScene = '';
  let rounded = false;
  let selection = {};
  let gesture;
  let linkDrag;
  let keyboardFrom;
  let skipClick = false;

  function project(point) {
    return { x: camera.x + point.x * camera.scale, y: camera.y + point.y * camera.scale };
  }

  function nodeExtents(vertex) {
    const size = fullSize ? clamp(34 * Math.sqrt(camera.scale), 22, 46) : graph.vertices.size > 12 ? 15 : 22;
    if (rounded) return { x: size, y: size };
    return { x: size * 1.2, y: Math.max(12, size * .64) };
  }

  function centerBounds() {
    const points = [...graph.vertices.values()].map(vertex => vertex.point);
    if (!points.length) return { x: width / 2, y: height / 2, scale: 1 };
    const minX = Math.min(...points.map(point => point.x));
    const maxX = Math.max(...points.map(point => point.x));
    const minY = Math.min(...points.map(point => point.y));
    const maxY = Math.max(...points.map(point => point.y));
    const pad = fullSize ? 125 : 82;
    const scale = Math.max(.09, Math.min((width - pad) / Math.max(1, maxX - minX), (height - pad) / Math.max(1, maxY - minY), fullSize ? 1.25 : .75));
    return { x: (width - (minX + maxX) * scale) / 2, y: (height - (minY + maxY) * scale) / 2, scale };
  }

  function moveElement(element, point) {
    element.style.left = `${point.x}px`;
    element.style.top = `${point.y}px`;
  }

  function edgePath(a, b, from, to, bend = 0, dragging = false) {
    const length = distance(a, b);
    if (length < 1) return null;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const direction = Math.abs(dx) >= Math.abs(dy) ? { x: Math.sign(dx), y: 0 } : { x: 0, y: Math.sign(dy) };
    const startDirection = dragging ? { x: 1, y: 0 } : direction;
    const fromExtent = nodeExtents(from);
    const toExtent = to && nodeExtents(to);
    const aRadius = Math.min((startDirection.x ? fromExtent.x : fromExtent.y) + 1, length * .36);
    const bRadius = toExtent ? Math.min((direction.x ? toExtent.x : toExtent.y) + 4, length * .36) : 0;
    const start = { x: a.x + startDirection.x * aRadius, y: a.y + startDirection.y * aRadius };
    const end = { x: b.x - direction.x * bRadius, y: b.y - direction.y * bRadius };
    const arm = clamp(distance(start, end) * .34, 12, 120);
    const offset = { x: -dy / length * bend, y: dx / length * bend };
    const control1 = { x: start.x + arm * startDirection.x + offset.x, y: start.y + arm * startDirection.y + offset.y };
    const control2 = { x: end.x - arm * direction.x + offset.x, y: end.y - arm * direction.y + offset.y };
    const mid = { x: (start.x + 3 * control1.x + 3 * control2.x + end.x) / 8, y: (start.y + 3 * control1.y + 3 * control2.y + end.y) / 8 };
    return { start, end, control1, control2, mid };
  }

  function drawPath(path, { color, width, dotted = false, arrow = false }) {
    const { start, end, control1, control2 } = path;
    context.strokeStyle = color;
    context.lineWidth = width;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.setLineDash(dotted ? [2, 4] : []);
    context.beginPath();
    context.moveTo(start.x, start.y);
    context.bezierCurveTo(control1.x, control1.y, control2.x, control2.y, end.x, end.y);
    context.stroke();
    if (!arrow) return;
    const angle = Math.atan2(end.y - control2.y, end.x - control2.x);
    const size = fullSize ? 7 : 5;
    context.beginPath();
    context.moveTo(end.x - size * Math.cos(angle - .49), end.y - size * Math.sin(angle - .49));
    context.lineTo(end.x, end.y);
    context.lineTo(end.x - size * Math.cos(angle + .49), end.y - size * Math.sin(angle + .49));
    context.stroke();
  }

  function paint() {
    if (!width || !height) return;
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.clearRect(0, 0, width, height);
    for (const edge of graph.edges) {
      const path = edgePath(project(edge.from.point), project(edge.to.point), edge.from, edge.to, edge.bend * clamp(camera.scale, .55, 1.35));
      if (edge.element) edge.element.hidden = !path;
      if (!path) continue;
      const selected = selection.edge === edge.id;
      drawPath(path, { color: selected ? palette.selected : edge.structural ? palette.structure : palette.edge, width: selected ? 2 : fullSize ? 1.35 : 1.1, dotted: edge.structural, arrow: !edge.structural });
      if (edge.element) {
        moveElement(edge.element, path.mid);
        edge.element.classList.toggle('is-selected', selected);
      }
    }
    if (linkDrag) {
      const to = linkDrag.to;
      const path = edgePath(project(linkDrag.from.point), to ? project(to.point) : linkDrag.point, linkDrag.from, to, 0, true);
      if (path) drawPath(path, { color: palette.selected, width: 1.8, arrow: Boolean(to) });
    }
    for (const vertex of graph.vertices.values()) {
      const element = vertex.element;
      moveElement(element, project(vertex.point));
      const extents = nodeExtents(vertex);
      element.style.setProperty('--node-width', `${extents.x * 2}px`);
      element.style.setProperty('--node-height', `${extents.y * 2}px`);
      element.style.setProperty('--node-font', `${clamp(extents.x / 2.45, 9, 14)}px`);
      element.classList.toggle('is-selected', selection.vertex === vertex.key || keyboardFrom === vertex || linkDrag?.from === vertex);
      element.classList.toggle('is-link-target', linkDrag?.to === vertex);
      element.classList.toggle('is-muted', !fullSize && focusedKind !== (vertex.group?.id || vertex.kind));
      element.classList.toggle('is-current', vertex.kind === 'scene' && vertex.item.id === activeScene);
    }
  }

  function fit() {
    if (!width || !height) return;
    camera = centerBounds();
    freeCamera = false;
    handlers.onZoom?.(camera.scale);
    paint();
  }

  function resize() {
    const previousWidth = width;
    const previousHeight = height;
    width = stage.clientWidth;
    height = stage.clientHeight;
    if (!width || !height) return;
    pixelRatio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    if (!freeCamera) fit();
    else {
      camera.x += (width - previousWidth) / 2;
      camera.y += (height - previousHeight) / 2;
      paint();
    }
  }

  function updateVertex(vertex) {
    const kind = vertex.group?.name || graphLabels[vertex.kind];
    const label = vertex.item.name.trim() || `新${kind}`;
    vertex.face.firstElementChild.textContent = label;
    // A role disambiguates two characters with the same name during lookup.
    const title = rounded && vertex.item.role?.trim() ? `${label} · ${vertex.item.role.trim()}` : label;
    vertex.face.title = title;
    vertex.face.setAttribute('aria-label', `${kind} ${label}`);
    if (title !== label) vertex.face.setAttribute('aria-description', vertex.item.role);
    else vertex.face.removeAttribute('aria-description');
    vertex.port.setAttribute('aria-label', `从${label}连线`);
  }

  function updateEdge(edge) {
    if (!edge.element) return;
    const label = edge.item.label.trim();
    edge.element.textContent = label || (fullSize ? '填写关系' : '未标注');
    edge.element.title = label;
    edge.element.setAttribute('aria-label', `连线 ${label || '未命名关系'}`);
  }

  function setMap(map, { kind = 'person', reset = false, round = false, centers } = {}) {
    focusedKind = kind;
    activeScene = map.activeScene;
    rounded = round;
    stage.classList.toggle('graph-round', rounded);
    graph = graphData(map);
    keyboardFrom = undefined;
    for (const vertex of graph.vertices.values()) {
      const element = node('div', 'graph-node');
      if (centers?.has(vertex.item.id)) element.classList.add('cast-center');
      element.dataset.kind = vertex.kind;
      element.dataset.vertex = vertex.key;
      const face = button('', 'graph-node-face');
      face.append(node('span', 'graph-node-name'));
      const port = button('', 'graph-port');
      port.title = '拖动加号连线';
      face.addEventListener('click', event => {
        if (keyboardFrom && event.detail === 0) {
          if (keyboardFrom === vertex) return;
          const source = keyboardFrom;
          keyboardFrom = undefined;
          handlers.onConnect(source, vertex);
        } else if (handlers.onEditNode && opensEditor(event)) handlers.onEditNode(vertex);
        else handlers.onNode?.(vertex);
      });
      if (handlers.onEditNode) face.addEventListener('dblclick', () => handlers.onEditNode(vertex));
      port.addEventListener('click', event => {
        if (event.detail !== 0) return;
        keyboardFrom = vertex;
        handlers.onGuide?.('已选起点，聚焦另一个节点并按回车连线。');
        paint();
      });
      element.append(face, port);
      vertex.element = element;
      vertex.face = face;
      vertex.port = port;
      updateVertex(vertex);
    }
    for (const edge of graph.edges) {
      if (edge.structural) continue;
      edge.element = button('', 'graph-edge-label');
      edge.element.addEventListener('click', event => {
        if (handlers.onEditEdge && opensEditor(event)) handlers.onEditEdge(edge);
        else handlers.onEdge?.(edge);
      });
      if (handlers.onEditEdge) edge.element.addEventListener('dblclick', () => handlers.onEditEdge(edge));
      updateEdge(edge);
    }
    nodes.replaceChildren(...[...graph.vertices.values()].map(vertex => vertex.element));
    labels.replaceChildren(...graph.edges.flatMap(edge => edge.element ? [edge.element] : []));
    empty.hidden = graph.vertices.size > 0;
    empty.textContent = handlers.emptyText?.() || (fullSize ? '从一个人物、地点或场景开始' : '本章还没有节点');
    if (reset) fit();
    else paint();
  }

  function zoom(factor, point = { x: width / 2, y: height / 2 }) {
    const scale = clamp(camera.scale * factor, .09, 2.5);
    const ratio = scale / camera.scale;
    camera = { scale, x: point.x + (camera.x - point.x) * ratio, y: point.y + (camera.y - point.y) * ratio };
    freeCamera = true;
    handlers.onZoom?.(scale);
    paint();
  }

  function reveal(key) {
    const vertex = graph.vertices.get(key);
    if (!vertex) return;
    const point = project(vertex.point);
    if (point.x > 70 && point.x < width - 70 && point.y > 60 && point.y < height - 60) return;
    camera.x += width / 2 - point.x;
    camera.y += height / 2 - point.y;
    freeCamera = true;
    paint();
  }

  function setSelection(next) {
    selection = next;
    paint();
  }

  if (fullSize) {
    stage.addEventListener('wheel', event => {
      event.preventDefault();
      const bounds = stage.getBoundingClientRect();
      zoom(Math.exp(-clamp(event.deltaY, -120, 120) * .003), { x: event.clientX - bounds.left, y: event.clientY - bounds.top });
    }, { passive: false });
  }
  function trace(event) {
    const bounds = stage.getBoundingClientRect();
    const point = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    let to;
    let closest = Infinity;
    if (point.x >= 0 && point.x <= bounds.width && point.y >= 0 && point.y <= bounds.height) for (const vertex of graph.vertices.values()) {
      if (vertex === linkDrag.from) continue;
      const center = project(vertex.point);
      const extents = nodeExtents(vertex);
      const length = distance(center, point);
      if (Math.abs(center.x - point.x) > extents.x + 8 || Math.abs(center.y - point.y) > extents.y + 8 || length >= closest) continue;
      to = vertex;
      closest = length;
    }
    Object.assign(linkDrag, { point, to });
  }

  stage.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary) return;
      skipClick = false;
      if (event.target.closest('.graph-edge-label')) return;
      const vertex = graph.vertices.get(event.target.closest('.graph-node')?.dataset.vertex);
      keyboardFrom = undefined;
      if (vertex && event.target.closest('.graph-port')) {
        event.preventDefault();
        linkDrag = { id: event.pointerId, from: vertex };
        stage.setPointerCapture(event.pointerId);
        stage.dataset.connecting = 'true';
        trace(event);
        paint();
        return;
      }
      if (!vertex && !fullSize) return;
      gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, vertex, anchor: { ...(vertex ? vertex.point : camera) }, moved: false };
  });
  stage.addEventListener('pointermove', event => {
      if (linkDrag?.id === event.pointerId) {
        trace(event);
        paint();
        return;
      }
      if (!gesture || event.pointerId !== gesture.id) return;
      const dx = event.clientX - gesture.x;
      const dy = event.clientY - gesture.y;
      if (!gesture.moved && Math.hypot(dx, dy) < 5) return;
      if (!gesture.moved) {
        gesture.moved = true;
        stage.setPointerCapture(event.pointerId);
        stage.dataset.dragging = 'true';
      }
      freeCamera = true;
      if (gesture.vertex) {
        gesture.vertex.point.x = gesture.anchor.x + dx / camera.scale;
        gesture.vertex.point.y = gesture.anchor.y + dy / camera.scale;
      } else {
        camera.x = gesture.anchor.x + dx;
        camera.y = gesture.anchor.y + dy;
      }
      paint();
  });
  function finishGesture() {
      if (!gesture) return;
      if (gesture.moved) {
        skipClick = true;
        if (gesture.vertex) handlers.onMove?.(gesture.vertex);
      }
      gesture = null;
      delete stage.dataset.dragging;
  }
  for (const eventName of ['pointerup', 'pointercancel', 'pointerleave']) {
      stage.addEventListener(eventName, event => {
        if (linkDrag?.id === event.pointerId && eventName !== 'pointerleave') {
          if (eventName === 'pointerup') trace(event);
          const { from, to } = linkDrag;
          linkDrag = undefined;
          delete stage.dataset.connecting;
          skipClick = true;
          if (to && eventName === 'pointerup') handlers.onConnect(from, to);
          paint();
        }
        if (eventName !== 'pointerleave' || !gesture?.moved) finishGesture();
      });
  }
  stage.addEventListener('click', event => {
      if (skipClick) {
        skipClick = false;
        event.stopPropagation();
        return;
      }
      if (!event.target.closest('.graph-node, .graph-edge-label')) handlers.onBlank?.();
  }, true);
  stage.addEventListener('keydown', event => {
    if (!keyboardFrom || event.key !== 'Escape') return;
    keyboardFrom = undefined;
    event.preventDefault();
    paint();
  });
  new ResizeObserver(resize).observe(stage);
  return {
    setMap, setSelection, fit, reveal, zoom, resize,
    refreshVertex: key => { const vertex = graph.vertices.get(key); if (vertex) updateVertex(vertex); },
    refreshEdge: id => { const edge = graph.edges.find(item => item.id === id); if (edge) updateEdge(edge); },
  };
}
