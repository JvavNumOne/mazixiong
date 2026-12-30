import { uniqueOccurrence } from './book-hooks.js';
import { missingBeats, outlineKey, readBeatEvidence, readChapterOutline } from './story-continuity.js';
import { maxVolumes, volumeFor, volumeProgress, volumeTarget } from './volume-data.js';

const string = { type: 'string' };
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
export const bookPlanSchema = object({
  ending: string,
  arcs: { type: 'array', items: object({ name: string, goal: string, exit: string }) },
  stage: { type: 'integer' },
});

const maxArcs = 8;
const text = (s, length) => typeof s === 'string' ? s.trim().slice(0, length) : '';
const count = n => Number.isSafeInteger(n) && n > 0 ? n : 0;
const yes = { ok: true, reason: '' };
const no = reason => ({ ok: false, reason });

// The model can propose a plan or point at a stage of the saved plan. It
// cannot author a completion log, change the word target, or set "finished".
export function readBookPlan(value, volumeCount = 0) {
  const stage = count(value?.stage);
  const limit = count(volumeCount) && volumeCount <= maxVolumes ? volumeCount : maxArcs;
  if (!stage || stage > limit || !Array.isArray(value.arcs) || value.arcs.length > limit) return null;
  const ending = text(value.ending, 180);
  const arcs = value.arcs.map(arc => ({
    name: text(arc?.name, 28), goal: text(arc?.goal, 110), exit: text(arc?.exit, 110),
  }));
  if (arcs.length || ending) {
    if (!ending || stage > arcs.length || arcs.some(arc => !arc.name || !arc.goal || !arc.exit)) return null;
    if (new Set(arcs.map(arc => arc.name)).size !== arcs.length) return null;
  }
  return { ending, arcs, stage };
}

export const chapterDirectorPrompt = `作者选择了写到全书完结。分清已写事实与将来安排。全书总字数含已有稿件，篇幅用于分配重要场面和后果，勿重演已写的事。
第一次规划时，把全书脉络、作者限制和现有正文接起来。bookPlan.ending 写清主线最终结果、人物选择的代价和最后一个可见动作。bookPlan.arcs 从眼下尚未解决的事开始，短篇或接近完结可只需一段，长篇按转折安排三至八段。每段 name 简明且不重名，goal 写谁要改变什么，exit 写什么事件出现才算兑现。人物的选择要改变下一阶段能做的事。bookPlan.stage 从 1 开始。
已有全书阶段计划后，bookPlan.ending 留空、bookPlan.arcs 返回空数组，bookPlan.stage 填本次要写的阶段编号。当前章或下一章的顶层 ending 仍要写出本章具体落点。不要重排或改写全书主线。
每章推进当前阶段的因果。允许角色真正赢得成果、享受成果，也允许休整和关系变化。关键转折要让人物动用先前积累，改变后续选择，不要每章都靠受伤、牺牲或新增阻碍延迟兑现。核对最近的行动与结果，换人重演同一冲突时应改变筹码、视角或后果。只在 action=next 且本章已兑现阶段目标时才把 stage 增加 1，并用 stageEvidence 逐字引用本章中足以证明阶段完成的唯一连续原文 6 至 200 字。其余情况 stageEvidence 留空。
在最后阶段检查主线、重要关系、待兑现的承诺与伏笔。收束关键后果，保留有意的留白。所有阶段和章纲均已兑现且最后一幕落在正文时才选 finish，stage 保持最后阶段，finishEvidence 逐字引用当前章末尾 650 字内证明终局的唯一连续原文 6 至 200 字。其他动作 finishEvidence 留空。到达目标字数仍有关键戏未写要集中收束，若结局已写下且明显短于目标则暂停说明，勿凑字或另起冲突。`;

export const volumeDirectorPrompt = `全书已按作者卷纲划分阶段。卷号就是 bookPlan.stage，从 1 开始。bookPlan.arcs 必须返回空数组、bookPlan.ending 留空，禁止另拟阶段。顶层 ending 只写当前计划章节的具体落点。写到本章的自然收束就停，保留本卷尚未兑现的目标。
默认 bookPlan.stage 保持当前卷号，stageEvidence 留空。只在 action=next、本章必写事件与章末均已兑现，且本卷收束事件已确实写入本章正文时，才将 stage 增加 1。必须用 stageEvidence 逐字引用能证明本卷收束的本章唯一连续原文 6 至 200 字，然后给下一卷首章做计划。篇幅进度只用于分配戏份，不以达到字数或换章为由换卷。
后卷提示只在转卷规划时使用。最后一卷也要逐章推进，所有承诺与主线结局兑现后才能 action=finish，并用 finishEvidence 逐字引用本章末尾 650 字内证明终局的唯一连续原文 6 至 200 字，stage 保持最后卷。其余动作 finishEvidence 留空。`;

const savedPlan = book => {
  if (book.bookPlan?.volumeIds) return null;
  const plan = readBookPlan(book.bookPlan);
  return plan?.arcs.length ? plan : null;
};

export function bookDirection(book, chapter, targetWords, writtenWords) {
  const volume = volumeProgress(book, chapter);
  const target = count(targetWords) || (volume ? volumeTarget(book) || count(book.bookPlan?.targetWords) : 0);
  const written = count(writtenWords);
  const plan = target && savedPlan(book);
  const direction = {
    whole: !!count(targetWords), targetWords: target, writtenWords: written, chapterId: chapter.id,
    progress: target ? written / target : 0,
    stage: plan?.stage || 1, arcs: plan?.arcs || [], ending: plan?.ending || '', prompt: '',
  };
  if (volume) {
    // The author owns the outline. Each stage is keyed by its volume id,
    // never recovered by matching edited titles or trusting model-provided ids.
    const { volumes } = book;
    const { stage } = volume;
    const arcs = volumes.map(v => ({
      name: text(v.title, 28), goal: text(v.goal, 110), exit: text(v.ending, 110),
    }));
    const next = arcs[stage];
    const blank = book.chapters[book.chapters.indexOf(chapter) + 1];
    const prepared = volumeFor(book, blank);
    const prompt = [
      target && `全书目标约 ${target} 字，连同旧稿已写 ${written} 字。`,
      volume.prompt,
      book.bookPlan?.finished && '这部书已有完结记录，请先核对结局。',
    ].filter(Boolean).join('\n');
    // Future goals go to the chapter planner only, never into the prose request.
    const planner = [prompt,
      next ? `仅在本卷已兑现时规划下一卷《${next.name}》。下一卷目标　${next.goal || '承接上卷后果'}` : '当前已经是末卷。',
      prepared && `作者已将空白下一章编入第 ${volumes.indexOf(prepared) + 1} 卷，须尊重归卷。`,
    ].filter(Boolean).join('\n');
    return { ...direction, volumeCount: volumes.length, volumeIds: volumes.map(v => v.id), stage,
      arcs, ending: arcs.at(-1).exit || arcs.at(-1).goal, prompt, planner };
  }
  if (!target) return direction;
  const remaining = Math.max(0, target - written);
  const lines = [`全书目标约 ${target} 字，连同旧稿已写 ${written} 字，还余约 ${remaining} 字。`];
  if (!plan) {
    lines.push('全书阶段尚未规划。基于现有正文安排余下的主线与结局，不重写已完成的部分。');
  } else {
    const { stage, arcs, ending } = plan;
    lines.push(`当前阶段 ${stage} / ${arcs.length}。以下是写作计划，未写出的事件不能当作人物已知的事实。`);
    for (const [index, arc] of arcs.entries()) {
      const status = index + 1 === stage ? '当前' : index + 1 < stage ? '已过' : '后续';
      lines.push(`${index + 1} · ${status} · ${arc.name}　目标 ${arc.goal}　完成条件 ${arc.exit}`);
    }
    lines.push('预计终局　' + ending);
    const last = book.bookPlan.completed?.at?.(-1);
    if (last?.quote) lines.push(`上一次阶段兑现原句　「${text(last.quote, 160)}」`);
    if (book.bookPlan.finished) lines.push('这部书已有完结记录。复核结局，未获修改指示不要接写新故事。');
    else if (direction.progress >= 0.9) lines.push('临近目标篇幅。优先完成剩余承诺和转折，勿新开支线。');
    else if (stage === arcs.length) lines.push('本阶段走向结局。先把关键抉择及后果写实，避免突然收尾。');
  }
  direction.prompt = lines.join('\n');
  return direction;
}

function evidence(chapter, value, atEnd = false) {
  const quote = typeof value === 'string' ? value.trim() : '';
  if (quote.length < 6 || quote.length > 200) return null;
  const start = uniqueOccurrence(chapter.body, quote);
  if (start < 0 || (atEnd && start < chapter.body.trimEnd().length - 650)) return null;
  return { chapterId: chapter.id, start, quote };
}

function chapterCheck(chapter, plan) {
  const outline = readChapterOutline(chapter.autoOutline);
  if (!outline) return yes;
  const review = chapter.writingReview;
  const fresh = !review?.stalePlan && (!review?.outlineKey || review.outlineKey === outlineKey(outline)) &&
    (review?.length === undefined || review.length === chapter.body.length) && !review?.result?.issues?.length;
  const coverage = plan.coverage || (fresh && review?.result?.coverage);
  const checked = readBeatEvidence(coverage?.beatEvidence, outline, chapter.body);
  if (missingBeats(outline, checked).length) return no('本章仍有未核实的必写情节，请先核对章纲。');
  const ending = text(coverage?.endingEvidence, 240);
  if (coverage?.endingVerified === false || ending.length < 6 || !chapter.body.trimEnd().slice(-650).includes(ending)) return no('本章的收束动作还缺少章末原文依据。');
  return yes;
}

// A partial Worker snapshot contains empty placeholders for distant chapters.
// Validate earlier quotes when the body is loaded, never treat a placeholder
// as a deleted chapter. Stage numbers must form a chronological prefix.
function historyCheck(book, chapter, saved) {
  if (!saved || saved.stage === 1) return yes;
  const chapters = book.chapters;
  let previous = -1;
  const current = chapters.findIndex(item => item.id === chapter.id);
  for (let i = 1; i < saved.stage; i++) {
    const record = book.bookPlan.completed?.[i - 1];
    const source = chapters.findIndex(item => item.id === record?.chapterId);
    const entry = chapters[source];
    if (record?.stage !== i || !record.quote || source <= previous || source >= current ||
        ((!entry._hasText || entry.body) && !evidence(entry, record.quote))) {
      return no(`第 ${i} 阶段的兑现记录与章节不符，请核对对应原文。`);
    }
    previous = source;
  }
  return yes;
}

// Hand-grouped backlist chapters need no fabricated transition evidence.
// Verify the recorded boundaries of automatically opened volumes instead.
function volumeHistory(book, chapter, direction) {
  const order = new Map(book.chapters.map((entry, i) => [entry.id, i]));
  const completed = book.bookPlan?.completed;
  if (!Array.isArray(completed)) return yes;
  for (const record of completed) {
    if (!record.volumeId) continue;
    const index = direction.volumeIds.indexOf(record.volumeId);
    if (index < 0 || index >= direction.stage - 1) continue;
    const source = book.chapters[order.get(record.chapterId)];
    if (!source || source.volumeId !== record.volumeId || order.get(source.id) >= order.get(chapter.id) ||
        (!source._hasText || source.body) && !evidence(source, record.quote)) {
      return no(`第 ${index + 1} 卷原收束依据已变化，请先核对转卷位置。`);
    }
  }
  return yes;
}

function checkVolume(book, chapter, plan, direction) {
  const { volumeIds, volumeCount, stage } = direction;
  if (volumeCount > maxVolumes || book.volumes?.length !== volumeCount ||
      volumeIds.some((id, i) => book.volumes[i].id !== id) || chapter.volumeId !== volumeIds[stage - 1]) {
    return no('分卷安排已改变，请重新规划本章。');
  }
  const pointer = readBookPlan(plan?.bookPlan, volumeCount);
  if (!pointer) return no('未取得有效卷号，请重新规划本章。');
  if (book.bookPlan?.finished && plan.action !== 'finish') return no('本书已有完结记录，请先核对最后一章。');
  const history = volumeHistory(book, chapter, direction);
  if (!history.ok) return history;
  if (plan.action === 'next') {
    const prepared = book.chapters[book.chapters.indexOf(chapter) + 1];
    if (prepared?.volumeId && prepared.volumeId !== volumeIds[pointer.stage - 1]) {
      return no('下一章的预设分卷与计划不符，请核对本卷收束和章节归属。');
    }
  }
  if (pointer.stage === stage) return yes;
  if (plan.action !== 'next' || pointer.stage !== stage + 1) return no(`当前是第 ${stage} 卷，不能跳卷。`);
  if (!evidence(chapter, plan.stageEvidence)) return no('转卷需要能在本章唯一定位的卷末原文。');
  return chapterCheck(chapter, plan);
}

export function stageCheck(book, chapter, plan, direction) {
  if (!direction?.whole && !direction?.volumeCount) return yes;
  if (!chapter || chapter.id !== direction.chapterId) return no('当前章已经变化，请重新规划。');
  if (direction.volumeCount) return checkVolume(book, chapter, plan, direction);
  const saved = savedPlan(book);
  const proposed = readBookPlan(plan?.bookPlan);
  if (!saved && (!proposed?.arcs.length || proposed.stage !== 1)) {
    return no('需要从第一阶段开始的全书计划，包含每段目标、完成条件和终局。请重新规划。');
  }
  if (plan?.bookPlan && !proposed) return no('本轮返回的阶段计划不完整，请重新规划。');
  if (!saved) return yes;
  if (book.bookPlan.finished && plan.action !== 'finish') return no('本书已有完结记录，请先核对最后一章。');
  const history = historyCheck(book, chapter, saved);
  if (!history.ok) return history;
  if (!proposed || proposed.stage === saved.stage) return yes;
  if (plan.action !== 'next' || proposed.stage !== saved.stage + 1 || proposed.stage > saved.arcs.length) {
    return no(`当前为第 ${saved.stage} 阶段，需逐段兑现后再推进。`);
  }
  if (!evidence(chapter, plan.stageEvidence)) return no('这次阶段转折缺少可在本章唯一定位的原文，请核对后再推进。');
  return chapterCheck(chapter, plan);
}

export function finishCheck(book, chapter, plan, direction) {
  if (!direction?.whole && !direction?.volumeCount) return yes;
  if (plan?.action !== 'finish') return no('还没有全书完结判断。');
  const check = stageCheck(book, chapter, plan, direction);
  if (!check.ok) return check;
  const active = direction.volumeCount ? direction : savedPlan(book) || readBookPlan(plan.bookPlan);
  if (active.stage !== active.arcs.length) return no('后续阶段还没有兑现，暂时不能标记全书完结。');
  if (!evidence(chapter, plan.finishEvidence, true)) return no('缺少在最后一章末尾能唯一定位的全书收束原句。');
  const closed = chapterCheck(chapter, plan);
  if (!closed.ok) return closed;
  if (direction.writtenWords < direction.targetWords * 0.7) {
    return no(`已有结尾，但全书只有 ${direction.writtenWords} 字，明显短于目标的 ${direction.targetWords} 字。请确认篇幅与结局后再继续。`);
  }
  return yes;
}

// Advance at most once in the same transaction as the corresponding chapter.
export function stageBookPlan(book, plan, direction) {
  if ((!direction?.whole && !direction?.volumeCount) || !['current', 'next', 'finish'].includes(plan?.action)) return false;
  const chapter = book.chapters.find(item => item.id === direction.chapterId);
  const finish = plan.action === 'finish';
  if (!(finish ? finishCheck : stageCheck)(book, chapter, plan, direction).ok) return false;
  if (direction.volumeCount) {
    const { arcs, ending, targetWords, volumeIds, stage: current, whole } = direction;
    const stage = plan.bookPlan.stage;
    const saved = book.bookPlan;
    const completed = (Array.isArray(saved?.completed) ? saved.completed : [])
      .filter(record => record.volumeId && volumeIds.includes(record.volumeId) && volumeIds.indexOf(record.volumeId) < current - 1);
    if (finish || stage > current) {
      completed.push({ stage: current, volumeId: chapter.volumeId,
        ...evidence(chapter, finish ? plan.finishEvidence : plan.stageEvidence, finish) });
    }
    if (!finish && !saved?.finished && saved?.stage === stage && saved.targetWords === targetWords && saved.whole === whole &&
        volumeIds.length === saved.volumeIds?.length && volumeIds.every((id, i) => id === saved.volumeIds[i] &&
          ['name','goal','exit'].every(key => saved.arcs?.[i]?.[key] === arcs[i][key]))) return false;
    book.bookPlan = { volumeIds, arcs, ending, stage, targetWords, whole, completed, finished: finish };
    return true;
  }
  const saved = savedPlan(book);
  const proposed = readBookPlan(plan.bookPlan);
  const active = saved || proposed;
  const stage = proposed?.stage || active.stage;
  const completed = saved && Array.isArray(book.bookPlan.completed) ? book.bookPlan.completed.slice(0, active.stage - 1) : [];
  if (finish || stage > active.stage) {
    const record = evidence(chapter, finish ? plan.finishEvidence : plan.stageEvidence, finish);
    completed.push({ stage: active.stage, ...record });
  }
  // PostgreSQL jsonb may reorder object fields. Avoid rewriting the book on
  // every new chapter when nothing about the plan or its progress changed.
  if (saved && saved.stage === stage && book.bookPlan.targetWords === direction.targetWords && book.bookPlan.finished === finish) {
    const before = book.bookPlan.completed?.at?.(-1);
    const after = completed.at(-1);
    if (!finish || (before?.chapterId === after.chapterId && before?.quote === after.quote && before?.start === after.start)) return false;
  }
  book.bookPlan = { ...active, stage, targetWords: direction.targetWords, completed, finished: finish };
  return true;
}
