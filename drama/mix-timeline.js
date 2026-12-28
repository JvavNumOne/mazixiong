import { icon } from './icons.js';

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const q = (v) => Math.round(v * 1000) / 1000;
export function timeText(t) {
  const n = Math.round(Math.max(0, t) * 100);
  return (
    String(Math.floor(n / 6000)).padStart(2, '0') +
    ':' +
    String(Math.floor(n / 100) % 60).padStart(2, '0') +
    '.' +
    String(n % 100).padStart(2, '0')
  );
}
export function timeAt(x, left, width, total) {
  return q(clamp((x - left) / width, 0, 1) * total);
}
export function editInterval(clip, mode, delta, points, tolerance) {
  const { start, length, min = 0, max, offset = 0, sourceLength = Infinity } = clip;
  const end = start + length;
  const smallest = Math.min(clip.minLength || 0.05, length);
  const candidates = mode === 'left' ? [start] : mode === 'right' ? [end] : [start, end];
  let closest = tolerance,
    adjust = 0;
  for (const edge of candidates)
    for (const point of points) {
      const diff = point - edge - delta;
      if (Math.abs(diff) < closest) {
        adjust = diff;
        closest = Math.abs(diff);
      }
    }
  delta += adjust;
  if (mode === 'left') {
    const a = clamp(start + delta, Math.max(min, clip.trimSource ? start - offset : min), end - smallest);
    return { start: q(a), length: q(end - a), offset: clip.trimSource ? q(Math.max(0, offset + a - start)) : offset };
  }
  if (mode === 'right')
    return { start, length: q(clamp(length + delta, smallest, Math.min(max - start, sourceLength - offset))), offset };
  const stretch = clip.loop && end >= max - 0.001;
  const startAt = q(clamp(start + delta, min, Math.max(min, max - (stretch ? smallest : length))));
  return { start: startAt, length: stretch ? q(max - startAt) : length, offset };
}
export function lanesFor(clips) {
  const lanes = [];
  for (const clip of [...clips].sort((a, b) => a.start - b.start)) {
    const lane = lanes.find((items) => items.at(-1).start + items.at(-1).length <= clip.start + 0.001);
    if (lane) lane.push(clip);
    else lanes.push([clip]);
  }
  return lanes.length ? lanes : [[]];
}

function el(tag, cls, text) {
  const x = document.createElement(tag);
  x.className = cls;
  if (text != null) x.textContent = text;
  return x;
}
function control(label, fn, symbol, text) {
  const btn = el('button', 'cutButton');
  btn.type = 'button';
  btn.title = label;
  btn.setAttribute('aria-label', label);
  if (symbol) btn.append(icon(symbol));
  if (text) btn.append(text);
  btn.onclick = fn;
  return btn;
}

// Decode a poster from the selected local take. Do not open an entire episode
// of decoders at once or re-request a video whenever a cue is selected.
const posters = new Map();
let work = Promise.resolve();
export function poster(clip, button) {
  if (!clip.url) return;
  const url = clip.url;
  function draw(data) {
    if (data) button.style.backgroundImage = 'linear-gradient(90deg,#09071596,#09071513),url(' + data + ')';
  }
  if (posters.has(url)) return draw(posters.get(url));
  work = work.then(
    () =>
      new Promise((resolve) => {
        if (!button.isConnected) return resolve();
        if (posters.has(url)) {
          draw(posters.get(url));
          return resolve();
        }
        const v = document.createElement('video');
        const timeout = setTimeout(finish, 4000);
        function finish() {
          clearTimeout(timeout);
          v.onseeked = v.onerror = v.onloadedmetadata = null;
          v.removeAttribute('src');
          v.load();
          resolve();
        }
        v.muted = true;
        v.playsInline = true;
        v.preload = 'metadata';
        v.onloadedmetadata = () => {
          v.currentTime = Math.min(0.45, v.duration / 2);
        };
        v.onerror = finish;
        v.onseeked = () => {
          try {
            const c = document.createElement('canvas');
            c.width = 128;
            c.height = 92;
            const w = v.videoWidth,
              h = v.videoHeight,
              scale = Math.max(128 / w, 92 / h);
            c.getContext('2d').drawImage(v, (128 - w * scale) / 2, (92 - h * scale) * 0.36, w * scale, h * scale);
            const data = c.toDataURL('image/jpeg', 0.74);
            draw(data);
            posters.set(url, data);
            if (posters.size > 100) posters.delete(posters.keys().next().value);
          } catch {
            // The player can still be used when the browser cannot take a poster.
          } finally {
            finish();
          }
        };
        v.src = url;
      }),
  );
}
function drawWave(b, c) {
  const cv = el('canvas', 'cutPeaks');
  const count = 640;
  cv.width = count * 3;
  cv.height = 52;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = 'white';
  for (let i = 0; i < count; i++) {
    const at = (c.offset || 0) + (i / count) * c.length;
    const t = c.loop ? (c.offset || 0) + ((at - (c.offset || 0)) % (c.seconds - (c.offset || 0))) : at;
    const h = Math.max(2, (c.peaks[Math.floor((t / c.seconds) * c.peaks.length)] || 0) * 0.48);
    ctx.fillRect(i * 3, (52 - h) / 2, 2, h);
  }
  b.append(cv);
}
export function timelinePanel({ rows, session, total, time, halt, seek, commit, play, toggle, history, marks }) {
  const root = el('section', 'cutPanel');
  const head = el('div', 'cutHead'),
    left = el('div', 'cutActions'),
    right = el('div', 'cutActions');
  const undo = control('撤销上一次混音编辑', () => history(-1), 'undo-2');
  const redo = control('恢复上一次混音编辑', () => history(1), 'undo-2');
  redo.classList.add('cutRedo');
  undo.disabled = !session.undo.length;
  redo.disabled = !session.redo.length;
  const back = control('后退一帧（←）', () => jump(-1 / 24), 'chevron-left');
  const togglePlay = control('播放或暂停（空格）', play, 'play');
  togglePlay.classList.add('cutPlay');
  const next = control('前进一帧（→）', () => jump(1 / 24), 'chevron-right');
  const stamp = el('output', 'cutStamp', timeText(time()));
  function jump(delta) {
    halt();
    const t = clamp(time() + delta, 0, total);
    seek(t);
    commit(t);
  }
  left.append(
    el('h3', '', '整集时间线'),
    back,
    togglePlay,
    next,
    stamp,
    el('span', 'cutTotal', '/ ' + timeText(total).slice(0, 5)),
  );
  const snap = control(
    '拖动吸附到分段边界、字幕或播放头',
    () => {
      session.snap = !session.snap;
      snap.setAttribute('aria-pressed', session.snap);
    },
    'combine',
    '吸附',
  );
  snap.setAttribute('aria-pressed', session.snap);
  const fit = control('显示整集', () => zoomTo(1), 'scan-eye', '全览');
  const zoom = el('input', 'cutZoom');
  Object.assign(zoom, { type: 'range', min: 1, max: 20, step: 0.25, value: session.zoom });
  zoom.setAttribute('aria-label', '时间线缩放');
  const minus = control('缩小时间线', () => zoomTo(session.zoom / 1.5), null, '−');
  const plus = control('放大时间线', () => zoomTo(session.zoom * 1.5), null, '+');
  right.append(undo, redo, snap, minus, zoom, plus, fit);
  head.append(left, right);
  const main = el('div', 'cutMain'),
    labels = el('div', 'cutNames'),
    scroll = el('div', 'cutScroll'),
    strip = el('div', 'cutStrip');
  const ruler = el('div', 'cutRuler'),
    cursor = el('div', 'cutCursor'),
    hover = el('div', 'cutHover'),
    tip = el('span', '');
  hover.append(tip);
  labels.append(el('span', 'cutUnit', '分 : 秒'));
  strip.append(ruler);
  const blocks = new Map();
  function position(b, c) {
    b.style.left = (c.start / total) * 100 + '%';
    b.style.width = 'max(4px, calc(' + (c.length / total) * 100 + '% - 2px))';
  }
  for (const row of rows) {
    const label =
      row.mute == null
        ? el('span', '', row.name)
        : control(
            (row.muted ? '恢复' : row.mute === 1 ? '隐藏' : '静音') + row.name + '轨',
            () => toggle(row.mute),
            row.muted ? 'volume-x' : row.mute === 1 ? 'eye' : 'volume-2',
            row.name,
          );
    if (row.muted) label.classList.add('isMuted');
    const lane = el('div', 'cutLane ' + row.kind + (row.muted ? ' isMuted' : ''));
    if (row.kind === 'picture') label.classList.add('tall');
    if (!row.clips.length) lane.append(el('span', 'cutEmpty', row.empty || ''));
    for (const c of row.clips) {
      const b = el('button', 'cutPiece');
      b.type = 'button';
      b.dataset.kind = row.kind;
      b.dataset.id = c.id;
      b.title = c.name + ' · ' + timeText(c.start) + ' — ' + timeText(c.start + c.length);
      b.setAttribute('aria-label', row.name + ' ' + b.title);
      b.setAttribute('aria-pressed', !!c.selected);
      position(b, c);
      if (c.url) poster(c, b);
      if (c.peaks) drawWave(b, c);
      if (c.warning) b.classList.add('ccNeedsReview');
      if (c.locked) b.classList.add('ccLocked');
      b.append(el('span', 'cutName', c.name));
      if (c.editable) {
        b.classList.add('movable');
        for (const edge of ['left', 'right']) {
          const h = el('i', 'cutTrim ' + edge);
          h.dataset.edge = edge;
          b.append(h);
        }
      }
      b.onclick = (evt) => {
        if (evt.detail === 0) {
          halt();
          seek(c.start);
          commit(c.start, c);
        }
      };
      blocks.set(b, c);
      lane.append(b);
    }
    labels.append(label);
    strip.append(lane);
  }
  strip.append(hover, cursor);
  scroll.append(strip);
  main.append(labels, scroll);
  const tips = el('div', 'cutTips', '点击定位 · 拖动标尺浏览 · 拖动字幕或音效移动，拉两端裁剪');
  const restart = control('从头预览整集', () => play(true), 'circle-play', '整集预览');
  tips.append(restart);
  const overview = el('div', 'cutOverview');
  const viewport = el('div', 'cutViewport'),
    pin = el('i', 'cutPin');
  const map = el('div', 'cutMap');
  map.title = '拖动快速定位整集 · 高亮区为当前视野';
  overview.append(el('span', '', '整集定位'), map);
  for (const t of marks.slice(1, -1)) {
    const marker = el('i', 'cutBreak');
    marker.style.left = (t / total) * 100 + '%';
    map.append(marker);
  }
  map.append(viewport, pin);
  const mapPosition = () => {
    viewport.style.left = (scroll.scrollLeft / Math.max(1, strip.offsetWidth)) * 100 + '%';
    viewport.style.width = 100 / session.zoom + '%';
  };
  let scrubbing = false;
  function navigate(evt) {
    const r = map.getBoundingClientRect();
    const t = timeAt(evt.clientX, r.left, r.width, total);
    scroll.scrollLeft = (t / total) * strip.offsetWidth - scroll.clientWidth / 2;
    session.left = scroll.scrollLeft;
    mapPosition();
    seek(t);
  }
  map.onpointerdown = (evt) => {
    if (evt.button !== 0 || !evt.isPrimary) return;
    scrubbing = true;
    map.setPointerCapture(evt.pointerId);
    navigate(evt);
  };
  map.onpointermove = (evt) => {
    if (scrubbing && map.hasPointerCapture(evt.pointerId)) navigate(evt);
  };
  map.onpointerup = (evt) => {
    if (!scrubbing) return;
    navigate(evt);
    scrubbing = false;
    commit(time());
  };
  map.onlostpointercapture = () => {
    scrubbing = false;
  };
  root.append(head, main, overview, tips);
  function grid() {
    mapPosition();
    const width = strip.clientWidth;
    const step = [0.25, 0.5, 1, 2, 5, 10, 15, 20, 30, 60, 120, 300].find((n) => (width * n) / total >= 64) || 600;
    ruler.replaceChildren();
    for (let a = 0; a < total; a += step) {
      const tick = el('span', '', timeText(a).slice(0, step < 1 ? 8 : 5));
      tick.style.left = (a / total) * 100 + '%';
      ruler.append(tick);
    }
    ruler.style.setProperty('--ticks', (step * width) / total / 5 + 'px');
  }
  function zoomTo(z, anchor = time(), x) {
    const before = x ?? clamp((anchor / total) * strip.clientWidth - scroll.scrollLeft, 20, scroll.clientWidth - 20);
    session.zoom = clamp(Math.round(z * 4) / 4, 1, 20);
    zoom.value = session.zoom;
    zoom.title = session.zoom + '×';
    strip.style.width = session.zoom * 100 + '%';
    scroll.scrollLeft = (anchor / total) * strip.clientWidth - before;
    session.left = scroll.scrollLeft;
    grid();
  }
  zoom.oninput = () => zoomTo(+zoom.value);
  scroll.onscroll = () => {
    mapPosition();
    session.left = scroll.scrollLeft;
  };
  scroll.addEventListener(
    'wheel',
    (evt) => {
      if (evt.ctrlKey || evt.metaKey) {
        evt.preventDefault();
        zoomTo(
          session.zoom * (evt.deltaY > 0 ? 0.8 : 1.25),
          at(evt),
          evt.clientX - scroll.getBoundingClientRect().left,
        );
      }
    },
    { passive: false },
  );
  function at(evt) {
    const r = strip.getBoundingClientRect();
    return timeAt(evt.clientX, r.left, r.width, total);
  }
  let drag;
  strip.onpointerdown = (evt) => {
    if (evt.button !== 0 || !evt.isPrimary) return;
    const b = evt.target.closest('.cutPiece');
    const clip = blocks.get(b);
    const t = at(evt);
    drag = { b, clip, mode: evt.target.dataset.edge || 'move', x: evt.clientX, t, before: time(), id: evt.pointerId };
    strip.setPointerCapture(evt.pointerId);
    halt();
    strip.classList.add('dragging');
    if (!clip?.editable) seek(t);
  };
  strip.onpointermove = (evt) => {
    const t = at(evt);
    if (!drag) {
      hover.style.left = (t / total) * 100 + '%';
      tip.textContent = timeText(t);
      tip.style.transform = evt.clientX > scroll.getBoundingClientRect().right - 80 ? 'translateX(-100%)' : '';
      return;
    }
    if (evt.pointerId !== drag.id) return;
    const r = scroll.getBoundingClientRect();
    if (evt.clientX > r.right - 10) scroll.scrollLeft += 12;
    if (evt.clientX < r.left + 10) scroll.scrollLeft -= 12;
    const { clip, b, mode, before } = drag;
    if (!clip?.editable) {
      seek(t);
      return;
    }
    if (!drag.update && Math.abs(evt.clientX - drag.x) < 4) return;
    const points = [
      ...marks,
      before,
      ...Array.from(blocks.values())
        .filter((x) => x !== clip)
        .flatMap((x) => [x.start, x.start + x.length]),
    ];
    const patch = editInterval(
      clip,
      mode,
      t - drag.t,
      points,
      session.snap && !evt.altKey ? Math.min(0.3, (7 * total) / strip.clientWidth) : 0,
    );
    drag.update = patch;
    b.classList.add('dragging');
    position(b, patch);
    seek(mode === 'right' ? patch.start + patch.length - 0.001 : patch.start, clip);
  };
  strip.onpointerup = (evt) => {
    if (!drag || drag.id !== evt.pointerId) return;
    const { clip, update } = drag;
    const t = update ? update.start : at(evt);
    session.left = scroll.scrollLeft;
    drag = null;
    strip.classList.remove('dragging');
    commit(t, clip, update);
  };
  strip.onlostpointercapture = () => {
    if (!drag) return;
    if (drag.clip) position(drag.b, drag.clip);
    drag.b?.classList.remove('dragging');
    strip.classList.remove('dragging');
    seek(drag.before);
    drag = null;
  };
  root.sync = (t, playing, follow) => {
    stamp.textContent = timeText(t);
    pin.style.left = (t / total) * 100 + '%';
    cursor.style.left = 'clamp(0px,' + (t / total) * 100 + '%,calc(100% - 2px))';
    if (togglePlay.dataset.play !== String(playing)) {
      togglePlay.dataset.play = String(playing);
      togglePlay.replaceChildren(icon(playing ? 'pause' : 'play'));
    }
    if (follow && !drag && !scrubbing) {
      const px = (t / total) * strip.clientWidth;
      if (px < scroll.scrollLeft || px > scroll.scrollLeft + scroll.clientWidth - 2)
        scroll.scrollLeft = px - scroll.clientWidth * 0.25;
    }
  };
  strip.style.width = session.zoom * 100 + '%';
  root.attach = () => {
    scroll.scrollLeft = session.left;
    grid();
    const ro = new ResizeObserver(grid);
    ro.observe(scroll);
    return () => ro.disconnect();
  };
  return root;
}
