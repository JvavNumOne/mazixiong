import { iconNode, node } from './ui.js';
import { mountCompanionPosition } from './companion-position.js';
import { streamPackets } from './stream-packets.js';

const messageLimit = 24;
const confirmsWriting = /^(?:可以|好|好的|确认|开始续写|确认并续写|按这个写|就按这个写|就这么写|可以开始续写|(?:可以|好)[，, ]*(?:按这个写|开始续写))[。！!]*$/;

export function mountBookCompanion({ getChapter, contextFor, beforeOpen, queueSave, onConfirmWriting }) {
  const get = id => document.getElementById(id);
  const lane = get('companion-lane');
  const anchor = get('companion-anchor');
  const pageDeck = lane.parentElement;
  const trigger = get('companion-trigger');
  const figure = trigger.querySelector('.companion-figure');
  const panel = get('companion-panel');
  const thread = get('companion-thread');
  const form = get('companion-form');
  const input = get('companion-input');
  const send = get('companion-send');
  const status = get('companion-status');
  let pending;
  mountCompanionPosition({ page: pageDeck, anchor, trigger });

  const isOpen = () => panel.matches(':popover-open');
  const messages = item => item?.companionMessages || [];

  function position() {
    if (!isOpen()) return;
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft || 0;
    const top = viewport?.offsetTop || 0;
    const width = viewport?.width || innerWidth;
    const height = viewport?.height || innerHeight;
    const anchor = trigger.getBoundingClientRect();
    const page = pageDeck.getBoundingClientRect();
    const animal = figure.getBoundingClientRect();
    const roomAbove = anchor.top - Math.max(top + 10, page.top + 8) - 9;
    const maxHeight = roomAbove >= 250 ? Math.min(height - 20, roomAbove) : height - 20;
    panel.style.setProperty('--companion-viewport', `${Math.max(145, maxHeight)}px`);
    const pageLeft = Math.max(left + 10, page.left + 8);
    const pageRight = Math.min(left + width - 10, page.right - 8);
    const fitsPage = pageRight - pageLeft >= panel.offsetWidth;
    const xMin = fitsPage ? pageLeft : left + 10;
    const xMax = (fitsPage ? pageRight : left + width - 10) - panel.offsetWidth;
    const x = Math.max(xMin, Math.min(xMax, anchor.right - panel.offsetWidth));
    const y = Math.max(top + 10, Math.min(top + height - panel.offsetHeight - 10, anchor.top - panel.offsetHeight - 9));
    const tip = Math.max(18, Math.min(panel.offsetWidth - 18, animal.left + animal.width / 2 - x));
    panel.style.left = `${x}px`;
    panel.style.top = `${y}px`;
    panel.style.setProperty('--companion-tip', `${tip}px`);
    panel.dataset.pointsToCompanion = y + panel.offsetHeight <= anchor.top - 4;
  }

  function notice(text = '', error = false) {
    status.hidden = !text;
    status.textContent = text;
    status.dataset.error = error;
  }

  function offerFor(item) {
    const last = messages(item).at(-1);
    return last?.role === 'assistant' && last.direction && !last.used ? last : null;
  }

  function render() {
    const item = getChapter();
    const saved = messages(item);
    const active = pending?.chapter === item ? pending : null;
    const threadMessages = active ? [...saved, { role: 'user', text: active.question }] : saved;
    get('companion-title').textContent = item?.title || '写作对话';
    get('companion-chapter').textContent = '本地演示';
    get('companion-chapter').hidden = saved.at(-1)?.mode !== 'demo';
    get('companion-welcome').hidden = threadMessages.length > 0;
    get('companion-messages').replaceChildren(...threadMessages.map(message => {
      const bubble = node('p', 'companion-message', message.text);
      bubble.dataset.role = message.role;
      return bubble;
    }));
    if (active) {
      const bubble = node('p', 'companion-message companion-typing');
      bubble.dataset.role = 'assistant';
      bubble.setAttribute('aria-hidden', 'true');
      bubble.hidden = !active.shown;
      active.bubble = bubble;
      bubble.textContent = active.shown;
      get('companion-messages').append(bubble);
    }
    const offer = active ? null : offerFor(item);
    get('companion-offer').hidden = !offer;
    get('companion-direction').textContent = offer?.direction || '';
    input.disabled = Boolean(active);
    send.replaceChildren(iconNode(active ? 'pause' : 'arrow-up'));
    send.setAttribute('aria-label', active ? '停止回答' : '发送');
    send.title = active ? '停止回答' : '发送';
    thread.scrollTop = thread.scrollHeight;
    position();
  }

  function confirmWriting() {
    const item = getChapter();
    const offer = offerFor(item);
    if (!offer || pending) return;
    if (!onConfirmWriting(offer.direction)) {
      notice('正在续写。暂停后，再确认这条思路。', true);
      return;
    }
    offer.used = true;
    input.value = '';
    queueSave();
    panel.hidePopover();
  }

  function finish(request, stopped = false, restoreQuestion = true) {
    if (pending !== request) return;
    clearInterval(request.timer);
    pending = undefined;
    const { chapter: item, question } = request;
    const result = stopped ? null : request.result;
    const reply = result?.reply || request.shown.trim();
    if (reply) {
      item.companionMessages = [...messages(item), { role: 'user', text: question }, {
        role: 'assistant', text: reply, direction: result?.direction || '', mode: result?.mode || request.mode,
      }].slice(-messageLimit);
      queueSave();
    }
    if (getChapter() !== item) return;
    if (!reply && restoreQuestion) input.value = question;
    notice(stopped ? '已停止回答。' : request.error, Boolean(request.error && !stopped));
    render();
    if (isOpen()) input.focus({ preventScroll: true });
  }

  function cancel(restoreQuestion) {
    if (!pending) return;
    const request = pending;
    request.controller.abort();
    finish(request, true, restoreQuestion);
  }

  function queueText(request, text) {
    request.received += text;
    request.characters.push(...Array.from(text));
  }

  function tick(request) {
    const character = request.characters.shift();
    if (character) {
      const nearEnd = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 42;
      if (!request.shown) notice();
      request.shown += character;
      request.bubble.hidden = false;
      request.bubble.textContent = request.shown;
      if (nearEnd) thread.scrollTop = thread.scrollHeight;
    }
    if (request.done && !request.characters.length) finish(request);
  }

  async function ask(question) {
    const item = getChapter();
    if (!item || !question || pending) return;
    if (offerFor(item) && confirmsWriting.test(question)) {
      confirmWriting();
      return;
    }
    const chat = messages(item);
    const request = { chapter: item, question, controller: new AbortController(), characters: [], received: '', shown: '' };
    pending = request;
    input.value = '';
    notice('正在想…');
    render();
    request.timer = setInterval(() => tick(request), 33);
    const { signal } = request.controller;

    try {
      const response = await fetch('/api/companion', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' }, signal,
        body: JSON.stringify({ ...contextFor(item, question), question, history: chat.slice(-10) }),
      });
      let result;
      if (response.ok && response.body && response.headers.get('content-type')?.includes('application/x-ndjson')) {
        for await (const packet of streamPackets(response.body)) {
          if (pending !== request) return;
          if (typeof packet.mode === 'string') request.mode = packet.mode;
          if (typeof packet.text === 'string') queueText(request, packet.text);
          if (packet.message) throw new Error(packet.message);
          if (packet.done) result = packet;
        }
      } else {
        result = await response.json();
      }
      if (pending !== request || getChapter() !== item) return;
      if (!response.ok || typeof result?.reply !== 'string' || !result.reply.trim()) {
        throw new Error(result?.message || '暂时没有收到完整建议，请重试。');
      }
      request.result = {
        reply: result.reply,
        direction: typeof result.direction === 'string' ? result.direction : '',
        mode: result.mode,
      };
      if (result.reply.startsWith(request.received)) queueText(request, result.reply.slice(request.received.length));
    } catch (error) {
      if (pending !== request) return;
      request.error = error instanceof TypeError || error instanceof SyntaxError ? '回答中断了，可以再试一次。' : (error.message || '暂时没有回答。');
    } finally {
      request.done = true;
    }
  }

  panel.addEventListener('beforetoggle', event => {
    const opening = event.newState === 'open';
    lane.dataset.open = opening;
    trigger.setAttribute('aria-expanded', opening);
    if (opening) {
      beforeOpen();
      render();
    }
  });
  panel.addEventListener('toggle', () => {
    if (!isOpen()) return;
    position();
    thread.scrollTop = thread.scrollHeight;
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (pending) cancel(true);
    else ask(input.value.trim());
  });
  input.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    form.requestSubmit();
  });
  get('companion-starters').addEventListener('click', event => {
    const question = event.target.closest('[data-question]')?.dataset.question;
    if (question) ask(question);
  });
  get('companion-confirm').addEventListener('click', confirmWriting);
  window.addEventListener('resize', position);
  window.visualViewport?.addEventListener('resize', position);
  new ResizeObserver(position).observe(panel);

  return {
    leaveChapter() {
      cancel(false);
      if (isOpen()) panel.hidePopover();
      input.value = '';
      notice();
    },
  };
}
