import { anchorMatches, canMarkPayoff, chapterHookMarks, hookQuoteLimit, markOverlaps } from './book-hooks.js';
import { button, iconNode, node } from './ui.js';

const $ = id => document.getElementById(id);
const highlights = globalThis.CSS?.highlights;

function textPositions(editor, draft) {
  const result = [];
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  let position = 0;
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (!text.length) continue;
    const start = draft.indexOf(text.data.replace(/\u00a0/g, ' '), position);
    if (start < 0) continue;
    position = start + text.length;
    result.push({ text, start, end: position });
  }
  return result;
}

function textOffset(positions, container, offset) {
  if (container.nodeType === Node.TEXT_NODE) {
    const position = positions.find(entry => entry.text === container);
    return position ? position.start + offset : null;
  }
  const boundary = new Range();
  boundary.setStart(container, offset);
  boundary.collapse(true);
  return positions.findLast(entry => boundary.comparePoint(entry.text, entry.text.length) <= 0)?.end || 0;
}

function rangeFor(positions, anchor) {
  const end = anchor.start + anchor.quote.length;
  const first = positions.find(entry => entry.end > anchor.start);
  const last = positions.findLast(entry => entry.start < end);
  if (!first || !last || first.start >= end || last.end <= anchor.start) return null;
  const range = new Range();
  range.setStart(first.text, Math.max(0, anchor.start - first.start));
  range.setEnd(last.text, Math.min(last.text.length, end - last.start));
  return range;
}

export function mountBookHooks({ getBook, getChapter, isWriter, isBusy, openChapter, onChange, toast }) {
  const editor = $('editor');
  const paper = $('paper-scroll');
  const markButton = $('mark-hook');
  const removeButton = $('remove-hook-mark');
  const dialog = $('hook-dialog');
  const target = $('hook-target');
  let selectionAnchor;
  let selectedMark;
  let editingAnchor;
  let focusedMark;
  let focusTimer;

  function updateSelection() {
    selectionAnchor = undefined;
    selectedMark = undefined;
    const chapter = getChapter();
    const selection = window.getSelection();
    if (chapter && isWriter() && !isBusy() && selection?.rangeCount && !dialog.open) {
      const range = selection.getRangeAt(0);
      if (editor.contains(range.startContainer) && editor.contains(range.endContainer)) {
        const positions = textPositions(editor, chapter.body);
        const start = textOffset(positions, range.startContainer, range.startOffset);
        const end = textOffset(positions, range.endContainer, range.endOffset);
        if (start !== null && end !== null) {
          const quote = chapter.body.slice(start, end).trim();
          if (quote) selectionAnchor = { chapterId: chapter.id, start: start + chapter.body.slice(start, end).indexOf(quote), quote };
          selectedMark = chapterHookMarks(getBook(), chapter.id).find(({ anchor }) => anchorMatches(chapter.body, anchor)
            && Math.max(start, end - 1) >= anchor.start && start < anchor.start + anchor.quote.length);
        }
      }
    }
    markButton.hidden = !selectionAnchor || Boolean(selectedMark);
    removeButton.hidden = !selectedMark;
    removeButton.textContent = selectedMark?.payoff ? '移除回收' : '移除钩子';
  }

  function refresh() {
    const chapter = getChapter();
    if (dialog.open && (!isWriter() || editingAnchor?.chapter !== chapter)) dialog.close();
    updateSelection();
    if (!highlights) return;
    const positions = chapter && isWriter() ? textPositions(editor, chapter.body) : [];
    const marks = positions.length ? chapterHookMarks(getBook(), chapter.id) : [];
    for (const [name, payoff] of [['leafdraft-hook', false], ['leafdraft-payoff', true]]) {
      const ranges = marks.filter(mark => mark.payoff === payoff && anchorMatches(chapter.body, mark.anchor))
        .map(mark => rangeFor(positions, mark.anchor)).filter(Boolean);
      highlights.set(name, new Highlight(...ranges));
    }
    highlights.delete('leafdraft-hook-focus');
    if (focusedMark && chapter && focusedMark.chapterId === chapter.id && isWriter() && anchorMatches(chapter.body, focusedMark)) {
      const range = rangeFor(positions, focusedMark);
      if (range) highlights.set('leafdraft-hook-focus', new Highlight(range));
    }
  }

  function jump(anchor) {
    const chapter = getBook().chapters.find(item => item.id === anchor.chapterId);
    if (!chapter) return;
    openChapter(chapter);
    if (!anchorMatches(chapter.body, anchor)) {
      toast('原文已改动，已打开所在章节。');
      return;
    }
    const range = rangeFor(textPositions(editor, chapter.body), anchor);
    if (!range) return;
    const rect = range.getBoundingClientRect();
    paper.scrollTop += rect.top - paper.getBoundingClientRect().top - paper.clientHeight * .33;
    focusedMark = anchor;
    refresh();
    clearTimeout(focusTimer);
    focusTimer = setTimeout(() => {
      focusedMark = undefined;
      highlights?.delete('leafdraft-hook-focus');
    }, 2200);
  }

  function remove(hook, payoff) {
    if (isBusy()) return;
    if (payoff) delete hook.payoff;
    else getBook().hooks = getBook().hooks.filter(item => item !== hook);
    onChange();
    toast(payoff ? '已移除回收标注，钩子恢复待回收。' : '已移除钩子标注。');
  }

  function updateFields() {
    const creating = target.value === '';
    $('hook-fields').hidden = !creating;
    $('hook-title').required = creating;
  }

  markButton.addEventListener('pointerdown', event => event.preventDefault());
  removeButton.addEventListener('pointerdown', event => event.preventDefault());
  markButton.addEventListener('click', () => {
    if (!selectionAnchor || isBusy()) return;
    if (selectionAnchor.quote.length > hookQuoteLimit) return toast('选一小段最能体现这处伏笔的原文。');
    const book = getBook();
    editingAnchor = { book, chapter: getChapter(), anchor: selectionAnchor };
    const pending = book.hooks.filter(hook => !hook.payoff && canMarkPayoff(book, hook, selectionAnchor));
    target.replaceChildren(new Option('新增钩子', ''), ...pending.map(hook => new Option(`回收 · ${hook.title}`, hook.id)));
    $('hook-title').value = selectionAnchor.quote.replace(/\s+/g, ' ').slice(0, 24);
    $('hook-note').value = '';
    $('hook-quote').textContent = selectionAnchor.quote;
    updateFields();
    dialog.showModal();
  });
  target.addEventListener('change', updateFields);
  removeButton.addEventListener('click', () => {
    if (selectedMark) remove(selectedMark.hook, selectedMark.payoff);
  });
  dialog.addEventListener('close', updateSelection);
  $('hook-form').addEventListener('submit', event => {
    event.preventDefault();
    if (!editingAnchor || isBusy()) return;
    const { book, chapter, anchor } = editingAnchor;
    if (book !== getBook() || chapter !== getChapter() || !anchorMatches(chapter.body, anchor) || markOverlaps(book, anchor)) {
      dialog.close();
      toast('原文或标注已更新，请重新选中文字。');
      return;
    }
    if (target.value) {
      const hook = book.hooks.find(item => item.id === target.value);
      if (!hook || hook.payoff || !canMarkPayoff(book, hook, anchor)) return;
      hook.payoff = anchor;
    } else {
      const title = $('hook-title').value.trim();
      if (!title) return $('hook-title').focus();
      book.hooks.push({ id: crypto.randomUUID(), title, note: $('hook-note').value.trim(), origin: anchor });
    }
    dialog.close();
    onChange();
  });
  document.addEventListener('selectionchange', updateSelection);

  function renderCards(host, entries) {
    const book = getBook();
    const sorted = entries || book.hooks;
    const list = node('div', 'book-hook-list');
    for (const hook of sorted) {
      const card = node('article', 'bible-card book-hook-card');
      card.dataset.recordId = hook.id;
      card.tabIndex = -1;
      const header = node('div', 'book-hook-heading');
      const payoffChapter = book.chapters.find(item => item.id === hook.payoff?.chapterId);
      const status = hook.payoff ? (payoffChapter && anchorMatches(payoffChapter.body, hook.payoff) ? '已回收' : '回收原文已改动') : '待回收';
      const removeHook = button('删除钩子', 'text-button');
      removeHook.addEventListener('click', () => remove(hook, false));
      header.append(node('h3', '', hook.title), node('small', '', status), removeHook);
      card.append(header);
      if (hook.note) card.append(node('p', 'book-hook-note', hook.note));
      for (const [anchor, label] of [[hook.origin, '埋下'], [hook.payoff, '回收']]) {
        if (!anchor) continue;
        const chapter = book.chapters.find(item => item.id === anchor.chapterId);
        const passage = node('div', 'book-hook-passage');
        const location = button(chapter?.title || '章节已移除', 'text-button book-hook-location');
        location.disabled = !chapter;
        location.append(iconNode('arrow-up-right'));
        location.addEventListener('click', () => jump(anchor));
        passage.append(node('span', 'book-hook-label', label), location);
        if (chapter && !anchorMatches(chapter.body, anchor)) passage.append(node('small', '', '原文已改动'));
        if (label === '回收') {
          const removePayoff = button('删除回收', 'text-button');
          removePayoff.addEventListener('click', () => remove(hook, true));
          passage.append(removePayoff);
        }
        passage.append(node('blockquote', '', anchor.quote));
        card.append(passage);
      }
      list.append(card);
    }
    if (!sorted.length) list.append(node('p', 'bible-empty', '选中正文并点「标记钩子」，就能在这里追踪伏笔和回收位置。'));
    host.append(list);
  }

  return { refresh, jump, renderCards };
}
