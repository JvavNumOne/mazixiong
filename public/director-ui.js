import { button, iconNode, node } from './ui.js';
import { displayPlots, validPlotHistory } from './plot-direction.js';
import { uniqueOccurrence } from './book-hooks.js';
import { readBeatEvidence, readChapterOutline, outlineKey } from './story-continuity.js';

const $ = id => document.getElementById(id);

function setupWholeBook() {
  const whole = $('auto-write-whole');
  const setMode = () => {
    $('whole-book-limits').hidden = !whole.checked;
    $('section-limits').hidden = whole.checked;
    $('auto-write-target').disabled = !whole.checked;
    $('auto-write-chapters').disabled = $('auto-write-characters').disabled = whole.checked;
  };
  whole.addEventListener('change', setMode);
  setMode();
}

export function mountDirector({ chapter, getBook, queueSave, toast, isBusy, jump, characterCount }) {
  setupWholeBook();
  const trail = $('plot-trail');
  let current;
  const selectedTerms = () => displayPlots(chapter()).plots;
  const counts = new WeakMap();
  function countChapter(item) {
    let saved = counts.get(item);
    if (!saved || saved.body !== item.body) {
      saved = { body: item.body, count: characterCount(item.body) };
      counts.set(item, saved);
    }
    return saved.count;
  }
  // The worker already knows the book length. Only count locally if an
  // author opens the tracker outside a running session.
  function showProgress() {
    const tracker = $('plot-book-progress');
    if (!tracker || !trail.open) return;
    const target = Number(tracker.dataset.target);
    const written = tracker.dataset.written ? Number(tracker.dataset.written)
      : getBook().chapters.reduce((sum, item) => sum + countChapter(item), 0);
    const meter = node('progress');
    meter.max = target;
    meter.value = written;
    meter.setAttribute('aria-label', '全书篇幅进度');
    tracker.replaceChildren(node('span', '', '全书 ' + written.toLocaleString('zh-CN') + ' / ' + target.toLocaleString('zh-CN') + ' 字'), meter);
  }
  trail.addEventListener('toggle', showProgress);
  let updateTimer;
  $('editor').addEventListener('input', () => {
    const edited = chapter();
    clearTimeout(updateTimer);
    updateTimer = setTimeout(() => {
      if (edited === chapter() && !isBusy()) renderPlotTags();
    }, 280);
  });
  document.addEventListener('click', event => {
    if (!isBusy() || !event.target.closest('[data-view-target="ideas"]')) return;
    event.stopPropagation();
    toast('请先暂停写作，再打开脑洞词库。');
  }, true);

  function togglePlot(term, action = 'toggle') {
    if (isBusy()) return toast('请先暂停写作，再调整情节指引。');
    const item = chapter();
    const blocked = new Set(item.blockedPlots || []);
    if (action === 'restore') blocked.delete(term);
    else if (action === 'remove' || (action === 'toggle' && selectedTerms().includes(term))) {
      item.plots = item.plots.filter(plot => plot !== term);
      blocked.add(term);
    } else {
      if (item.plots.length >= 12) return toast('本节最多可选 12 个情节词。');
      if (!item.plots.includes(term)) item.plots.push(term);
      blocked.delete(term);
    }
    item.blockedPlots = [...blocked];
    renderPlotTags();
    queueSave();
  }

  function chip(label, auto) {
    const tag = node('span', 'plot-chip' + (auto ? ' ai-plot-chip' : ''));
    if (auto) {
      const pin = button('', 'pin-plot');
      pin.setAttribute('aria-label', pin.title = '将「' + label + '」固定为本章手选词');
      pin.append(node('small', '', 'AI'), node('span', '', label));
      pin.addEventListener('click', () => togglePlot(label, 'pin'));
      tag.append(pin);
    } else {
      tag.append(node('span', '', label));
      tag.title = '手选词 · 本章持续使用';
    }
    const remove = button('', 'remove-plot');
    remove.setAttribute('aria-label', '移除情节「' + label + '」');
    remove.title = '本章不再自动选用';
    remove.append(iconNode('x'));
    remove.addEventListener('click', () => togglePlot(label, 'remove'));
    tag.append(remove);
    return tag;
  }

  function renderPlotTags(live, progress = {}) {
    const item = chapter();
    if (!item) return;
    if (current !== item) trail.open = false;
    current = item;
    const selection = live || displayPlots(item);
    const { auto, manual, plots, reason } = selection;
    const chips = () => [...manual.map(label => chip(label, false)), ...auto.map(label => chip(label, true))];
    $('tag-count').textContent = progress.phase || [manual.length && '手选 ' + manual.length, auto.length && 'AI ' + auto.length].filter(Boolean).join(' · ') || '待规划';
    const add = button('', 'add-plot');
    add.dataset.viewTarget = 'ideas';
    add.setAttribute('aria-label', add.title = '添加情节');
    add.append(iconNode('plus'));
    const tags = $('plot-tags');
    tags.replaceChildren(...chips(), add);
    if (!plots.length) tags.append(node('span', 'plot-idle', live || validPlotHistory(item).at(-1)?.end === item.body.length
      ? '本节未选词，按情节推进' : '写作时由 AI 选词，也可手动指定'));
    $('picked-ideas').replaceChildren(node('span', '', plots.length ? '已选情节' : '点击一个情节词，为本节添加指引'), ...chips());
    for (const term of $('idea-field').querySelectorAll('button[data-plot]')) {
      const selected = plots.includes(term.dataset.plot);
      if (term.getAttribute('aria-pressed') === String(selected)) continue;
      term.setAttribute('aria-pressed', selected);
      const face = term.firstElementChild;
      face.replaceChild(iconNode(selected ? 'check' : 'plus'), face.firstChild);
    }
    const notes = $('plot-notes');
    notes.replaceChildren();
    if (auto.length && reason) notes.append(node('p', 'plot-reason', reason));
    const body = $('plot-trail-body');
    const preserveArcs = trail.open && body.querySelector('.book-arcs')?.open;
    body.replaceChildren();
    const outline = readChapterOutline(item.autoOutline);
    const history = validPlotHistory(item);
    const plan = getBook().bookPlan;
    const review = item.writingReview;
    const verified = review && !review.stalePlan && !review.result?.issues?.length && review.length === item.body.length
      && (!review.outlineKey || !outline || review.outlineKey === outlineKey(outline));
    const target = progress.targetCharacters || plan?.targetWords;
    if (target > 0) {
      const tracker = node('div');
      tracker.id = 'plot-book-progress';
      tracker.dataset.target = target;
      if (Number.isFinite(progress.writtenCharacters)) tracker.dataset.written = progress.writtenCharacters;
      body.append(tracker);
      showProgress();
    } else if (progress.characters) {
      body.append(node('p', '', '本次新增 ' + progress.characters.toLocaleString('zh-CN') + ' 字' +
        (progress.chapters ? ' · 完成 ' + progress.chapters + ' 章' : '')));
    }
    if (live?.goal && live.goal !== reason) body.append(node('h4', '', '本节目标'), node('p', '', live.goal));
    if (outline?.goal) {
      const beats = outline.beats;
      const completed = new Set(verified ? readBeatEvidence(review.result?.coverage?.beatEvidence, outline, item.body).map(entry => entry.beat) : []);
      body.append(node('h4', '', '本章目标' + (beats.length ? ' · ' + completed.size + ' / ' + beats.length : '')), node('p', '', outline.goal));
      if (outline.reward) body.append(node('h4', '', '读者期待'), node('p', '', outline.reward));
      for (const [index, beat] of beats.entries()) {
        const label = node('p', 'director-beat');
        label.append(completed.has(index + 1) ? iconNode('check') : node('span', '', index + 1), node('span', '', beat));
        body.append(label);
      }
    }
    if (Array.isArray(plan?.arcs) && plan.arcs.length) {
      const details = node('details', 'book-arcs');
      details.open = Boolean(preserveArcs);
      const stage = plan.stage || 1;
      const title = node('summary');
      title.append(iconNode('book'), node('span', '', '全书规划 · ' + (plan.finished ? '已完结' : stage + ' / ' + plan.arcs.length)), iconNode('chevron-down'));
      details.append(title);
      for (const [i, arc] of plan.arcs.entries()) {
        const entry = node('section', i + 1 === stage && !plan.finished ? 'current-arc' : '');
        entry.append(node('h4', '', (i + 1) + ' · ' + arc.name + (i + 1 === stage && !plan.finished ? ' · 当前' : '')), node('p', '', arc.goal));
        if (arc.exit) entry.append(node('p', '', '阶段落点 · ' + arc.exit));
        details.append(entry);
      }
      if (plan.ending) details.append(node('h4', '', '预定结局'), node('p', '', plan.ending));
      body.append(details);
    }
    if (history.length) {
      body.append(node('h4', '', '本章已写 · ' + history.length + ' 节'));
      for (const [i, entry] of [...history].reverse().entries()) {
        const row = button('', 'plot-section-link');
        const summary = node('span');
        summary.append(node('strong', '', '第 ' + (history.length - i) + ' 节'), iconNode('arrow-up-right'));
        row.append(summary);
        if (entry.plots?.length) row.append(node('span', 'trail-terms', entry.plots.join(' · ')));
        if (entry.goal) row.append(node('span', '', entry.goal));
        if (entry.reason && entry.reason !== entry.goal) row.append(node('span', 'trail-reason', entry.reason));
        row.addEventListener('click', () => {
          if (isBusy()) return toast('请先暂停写作，再定位原文。');
          const quote = entry.quote;
          const start = quote && item.body.startsWith(quote, entry.start) ? entry.start : uniqueOccurrence(item.body, quote);
          if (start < 0) return toast('原文有改动，无法定位这一节。');
          jump({ chapterId: item.id, start, quote });
        });
        body.append(row);
      }
    }
    if (item.blockedPlots?.length) {
      body.append(node('h4', '', '本章停用 · 点击允许 AI 再选'));
      for (const term of item.blockedPlots) {
        const restore = button(term, 'restore-plot');
        restore.append(iconNode('refresh'));
        restore.addEventListener('click', () => togglePlot(term, 'restore'));
        body.append(restore);
      }
    }
    $('plot-trail-title').textContent = '创作轨迹' + (history.length ? ' · ' + history.length + ' 节' : '') + (verified && review.result?.chapterComplete ? ' · 本章已完成' : '');
    trail.hidden = !body.childElementCount;
  }

  return { renderPlotTags, togglePlot, selectedTerms };
}
