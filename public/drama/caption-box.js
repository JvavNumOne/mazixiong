import { paintFilmCaption } from './film-caption.js';
export const captionPresets = [
  ['film', '电影白'],
  ['ink', '水墨金'],
  ['night', '夜幕黑底'],
  ['spring', '青瓷'],
  ['peach', '樱粉'],
  ['punch', '醒目黄'],
];
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
export function frameBox(w, h, aspect) {
  const width = Math.min(w, h * aspect),
    height = width / aspect;
  return { width, height, left: (w - width) / 2, top: (h - height) / 2 };
}
export function captionConfig(e) {
  return {
    style: captionPresets.some(([key]) => key === e.captionStyle) ? e.captionStyle : 'film',
    width: clamp(e.captionWidth ?? 86, 45, 96),
    size: clamp(e.captionSize ?? 100, 60, 160),
    bottom: clamp(e.captionBottom ?? (e.pos ? 21 : 10), 3, 80),
  };
}
export function captionBox(screen, box, edit, finish, format) {
  const plane = document.createElement('div'),
    text = document.createElement('span');
  plane.className = 'capPlane';
  for (const edge of ['left', 'right']) {
    const handle = document.createElement('i');
    handle.className = 'capHandle ' + edge;
    handle.dataset.edge = edge;
    box.append(handle);
  }
  box.append(text);
  const canvas = format ? document.createElement('canvas') : null;
  if (canvas) {
    canvas.className = 'filmCaption';
    canvas.setAttribute('aria-hidden', 'true');
    plane.append(canvas);
    screen.classList.add('filmScreen');
    text.className = 'filmAccessibleText';
  }
  plane.append(box);
  screen.append(plane);
  let last = '',
    state,
    drag;
  function layout() {
    if (!state || !screen.isConnected) return;
    const { style, width, size, bottom } = state.settings;
    const v = screen.querySelector('video');
    const aspect = format
      ? format.width / format.height
      : v?.videoWidth && v?.videoHeight
        ? v.videoWidth / v.videoHeight
        : state.ratio
          ? 16 / 9
          : 9 / 16;
    const r = frameBox(screen.clientWidth, screen.clientHeight, aspect);
    const key = [r.width, r.height, r.left, r.top, style, width, size, bottom, state.line, state.editable].join('|');
    if (key === last || !r.width) return;
    last = key;
    for (const field of Object.keys(r)) plane.style[field] = r[field] + 'px';
    if (format) {
      screen.style.setProperty('--filmW', r.width + 'px');
      screen.style.setProperty('--filmH', r.height + 'px');
    }
    box.className = 'subtitle capText cap-' + style + (state.editable ? ' editing' : '');
    box.hidden = !state.line && !state.editable;
    box.style.width = width + '%';
    box.style.bottom = bottom + '%';
    text.textContent = state.line;
    box.title = state.editable ? '上下拖动调整位置，拖动两侧调整宽度' : '';
    if (canvas) {
      canvas.hidden = !state.line;
      if (box.hidden) return;
      const metrics = paintFilmCaption(canvas, format, state.settings, state.line);
      box.style.height = metrics.height * 100 + '%';
      box.style.bottom = metrics.bottom * 100 + '%';
      box.style.padding = '0';
      return;
    }
    let font = (Math.min(r.height * 0.063, r.width * 0.064) * size) / 100;
    // Keep hard line breaks, long unbroken strings and multiple wrapped lines inside the image.
    box.style.fontSize = font + 'px';
    while (font > 4 && (box.offsetHeight > r.height * 0.92 || box.scrollWidth > box.clientWidth + 1)) {
      font *= 0.93;
      box.style.fontSize = font + 'px';
    }
    const high = Math.max(0.02, 0.98 - box.offsetHeight / r.height);
    box.style.bottom = Math.min(high, bottom / 100) * 100 + '%';
  }
  const observer = new ResizeObserver(layout);
  observer.observe(screen);
  screen.addEventListener('loadedmetadata', layout, true);
  box.onpointerdown = (evt) => {
    if (!state?.editable || evt.button !== 0 || !evt.isPrimary) return;
    evt.preventDefault();
    box.setPointerCapture(evt.pointerId);
    drag = { id: evt.pointerId, x: evt.clientX, y: evt.clientY, edge: evt.target.dataset.edge, ...state.settings };
  };
  box.onpointermove = (evt) => {
    if (!drag || evt.pointerId !== drag.id) return;
    const dx = evt.clientX - drag.x,
      dy = evt.clientY - drag.y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 2 && !drag.changed) return;
    const first = !drag.changed;
    drag.changed = true;
    if (drag.edge)
      edit(
        'captionWidth',
        Math.round(clamp(drag.width + ((drag.edge === 'left' ? -1 : 1) * 200 * dx) / plane.clientWidth, 45, 96)),
        first,
      );
    else edit('captionBottom', Math.round(clamp(drag.bottom - (100 * dy) / plane.clientHeight, 3, 80)), first);
  };
  box.onlostpointercapture = () => {
    const update = drag?.changed;
    drag = null;
    if (update) finish();
  };
  screen.paintCaption = (e, line, ratio, editable) => {
    state = { settings: captionConfig(e), line, ratio, editable };
    layout();
  };
  screen.cleanCaption = () => observer.disconnect();
}
