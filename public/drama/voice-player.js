import { icon } from './icons.js';
import { mediaBlob } from './comfy.js';
import { decodeSample } from './voice-editor.js';

// Sample the same recording the user hears. Bound the work for long uploads.
export function envelope(samples, count = 96) {
  const heights = [];
  const stride = Math.max(1, Math.floor(samples.length / count / 2048));
  for (let k = 0; k < count; k++) {
    const end = Math.floor(((k + 1) * samples.length) / count);
    let peak = 0;
    for (let i = Math.floor((k * samples.length) / count); i < end; i += stride)
      peak = Math.max(peak, Math.abs(samples[i]));
    heights.push(peak);
  }
  const scale = Math.max(0.01, ...heights);
  return heights.map((v) => Math.round(2 + 32 * Math.sqrt(v / scale)));
}

const stamp = (time) => {
  const ticks = Math.floor(time * 10);
  return Math.floor(ticks / 600) + ':' + String(Math.floor(ticks / 10) % 60).padStart(2, '0') + '.' + (ticks % 10);
};

function element(tag, cls, ...children) {
  const el = document.createElement(tag);
  el.className = cls;
  el.append(...children);
  return el;
}

function slider(label, cls, max, value) {
  const input = element('input', cls);
  Object.assign(input, { type: 'range', min: 0, max, step: 0.01, value });
  input.setAttribute('aria-label', label);
  return input;
}

function tool(button, symbol, label) {
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.replaceChildren(icon(symbol));
}

export function samplePlayer(audio, title, action) {
  const video = audio.tagName === 'VIDEO';
  audio.hidden = !video;
  audio.controls = false;
  audio.preload = 'metadata';
  const label = element('strong', '', title);
  const detail = element('span', 'sampleDetail');
  const header = element('div', 'sampleHead', icon('audio-lines'), label, detail);
  if (action) header.append(action);
  const play = element('button', 'samplePlay');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  const svg = document.createElementNS(path.namespaceURI, 'svg');
  svg.setAttribute('viewBox', '0 0 384 38');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.append(path);
  const played = svg.cloneNode(true);
  const seek = slider('试听进度', 'sampleSeek', 1, 0);
  const track = element('div', 'sampleTrack', svg, played, seek);
  const now = element('span', '', stamp(0));
  const length = element('span', '', '–:––');
  const time = element('div', 'sampleTime', now, ' / ', length);
  const mute = element('button', 'sampleMute');
  const gain = slider('试听音量', 'sampleGain', 1, 1);
  const volume = element('div', 'sampleVolume', mute, gain);
  const error = element('small', 'sampleFault');
  error.setAttribute('role', 'status');
  const body = element('div', 'sampleBody', play, track, time, volume);
  const frame = element('div', 'sampleDeck', audio, header, body, error);
  frame.setAttribute('role', 'group');
  frame.setAttribute('aria-label', title);
  let request, url, animation;
  const duration = () => (Number.isFinite(audio.duration) ? audio.duration : 0);
  function progress() {
    const total = duration();
    const at = Math.min(audio.currentTime, total);
    seek.disabled = !total || play.disabled;
    if (Number(seek.max) !== (total || 1)) seek.max = total || 1;
    seek.value = at;
    track.style.setProperty('--point', (total ? (at / total) * 100 : 0) + '%');
    const current = stamp(at);
    const end = total ? stamp(total) : '–:––';
    if (now.textContent !== current || length.textContent !== end) {
      now.textContent = current;
      length.textContent = end;
      seek.setAttribute('aria-valuetext', current + ' / ' + end);
    }
  }
  function tick() {
    progress();
    if (!audio.paused && frame.isConnected) animation = requestAnimationFrame(tick);
  }
  function state() {
    cancelAnimationFrame(animation);
    const on = !audio.paused;
    frame.classList.toggle('isPlaying', on);
    tool(play, on ? 'pause' : audio.ended ? 'rotate-ccw' : 'play', on ? '暂停试听' : audio.ended ? '重新试听' : '播放试听');
    tick();
  }
  function level() {
    const silent = audio.muted || audio.volume === 0;
    tool(mute, silent ? 'volume-x' : 'volume-2', silent ? '取消静音' : '静音');
    gain.value = silent ? 0 : audio.volume;
    gain.style.setProperty('--level', Number(gain.value) * 100 + '%');
    gain.setAttribute('aria-valuetext', Math.round(Number(gain.value) * 100) + '%');
  }
  function start() {
    error.textContent = '';
    audio.play().catch((e) => {
      if (e.name !== 'AbortError') error.textContent = '未能播放样音，请检查音频文件后再试。';
    });
  }
  const toggle = () => (audio.paused ? start() : audio.pause());
  play.onclick = toggle;
  if (video) {
    audio.onclick = toggle;
    if (document.fullscreenEnabled || audio.webkitEnterFullscreen) {
      const expand = element('button', 'textBtn', '全屏');
      expand.type = 'button';
      expand.onclick = () => {
        if (document.fullscreenElement === frame) document.exitFullscreen();
        else if (document.fullscreenEnabled) frame.requestFullscreen().catch(() => {});
        else audio.webkitEnterFullscreen();
      };
      frame.onfullscreenchange = () => {
        expand.textContent = document.fullscreenElement === frame ? '退出全屏' : '全屏';
      };
      header.append(expand);
    }
  }
  mute.onclick = () => {
    if (!audio.volume) {
      audio.volume = 1;
      audio.muted = false;
    } else audio.muted = !audio.muted;
  };
  gain.oninput = () => {
    audio.volume = gain.valueAsNumber;
    audio.muted = !audio.volume;
  };
  seek.oninput = () => {
    audio.currentTime = seek.valueAsNumber;
    progress();
  };
  for (const event of ['pause', 'play', 'ended', 'emptied']) audio.addEventListener(event, state);
  for (const event of ['durationchange', 'seeked', 'loadedmetadata']) audio.addEventListener(event, progress);
  audio.addEventListener('volumechange', level);
  audio.addEventListener('error', () => { error.textContent = '这条样音无法播放，请检查音频文件。'; });
  function draw(samples) {
    const shape = envelope(samples).map((h, i) => 'M' + (i * 4 + 2) + ' ' + (19 - h / 2) + 'v' + h).join('');
    path.setAttribute('d', shape);
    played.firstChild.setAttribute('d', shape);
    track.classList.add('hasWave');
  }
  // Only saved samples own an object URL here. The trim dialog owns its
  // temporary selections and supplies the already decoded PCM directly.
  function release() {
    request?.abort();
    audio.pause();
    cancelAnimationFrame(animation);
    if (url) URL.revokeObjectURL(url);
    url = undefined;
  }
  async function load(version, caption, autoplay) {
    release();
    const { signal } = (request = new AbortController());
    label.textContent = caption;
    detail.title = detail.textContent = version.label || version.source || '';
    error.textContent = '';
    play.disabled = seek.disabled = true;
    play.onclick = toggle;
    track.classList.remove('hasWave');
    track.style.setProperty('--point', '0%');
    now.textContent = stamp(0);
    length.textContent = stamp(version.seconds || 0);
    try {
      const blob = await mediaBlob(version.file, signal);
      signal.throwIfAborted();
      audio.src = url = URL.createObjectURL(blob);
      play.disabled = false;
      if (autoplay && frame.isConnected && !document.querySelector('dialog[open]')) start();
      // A browser may be able to play a file without Web Audio decoding it.
      // In that case keep the plain seek bar fully usable.
      const samples = await decodeSample(blob, signal).catch(() => null);
      if (samples && !signal.aborted) draw(samples);
    } catch {
      if (signal.aborted) return;
      error.textContent = '样音加载失败，点击播放可重试。';
      play.disabled = false;
      play.onclick = () => load(version, caption, true);
    }
  }
  frame.release = release;
  state();
  level();
  return { frame, draw, load };
}
