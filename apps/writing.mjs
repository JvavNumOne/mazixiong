import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { digest, HttpError, idempotent, json, object, requireId, transaction } from './database.mjs';
import { readChapter, saveBook, saveChapter } from './library.mjs';
import { automaticContext, auditCandidate } from '../public/automatic-context.js';
import { mergeLedger } from '../public/story-ledger.js';
import { readWritingBook, loadLedgerSources, verifyWritingSources } from './writing-library.mjs';
import { enqueue, queues } from './queue.mjs';
import { workspaceModels, modelStatus } from './model.mjs';
import { emptyStoryMap, prepareStoryMap, writingMapFor } from '../public/story-map-data.js';
import { bookContextFor, recentStageFor } from '../public/story-context.js';
import { applyEvolution, canResumeOutline, pendingProposals, stageChapter } from '../public/story-evolution.js';
import { plotContext, recordSection, selectDirection, stageBeats, updateBeats } from '../public/story-tools.js';
import { bookDirection, stageBookPlan, stageCheck, finishCheck } from '../public/book-direction.js';
import { volumeProgress } from '../public/volume-data.js';
import { makeChapter, named } from '../public/library-data.js';
import { applyReviewedHooks, hooksForWriting } from '../public/book-hooks.js';
import { mergeStoryNotes, outlineKey, readBeatEvidence, readChapterOutline, selectStoryArchive } from '../public/story-continuity.js';
import { chapterSectionLimit } from '../public/writing-intent.js';
import { normalizeWritingQuality } from '../public/writing-quality.js';

const terminal = new Set(['complete', 'paused', 'failed', 'conflict']);
const count = value => value.replace(/[^\p{L}\p{N}]/gu, '').length;
const uid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bounded = (value, maximum) => typeof value === 'string' ? value.slice(0, maximum) : '';

// These are the timeout responses from the chapter planner, generation
// stream and reviewer. Never retry provider errors or user cancellations.
const localTimeouts = new Set([
  '章节规划超时，已保留草稿。', '小节规划超时，可以重试。', '场景审校超时，可以重试。',
  '模型响应超时。', '本节核对超时，已保留正文。',
]);
const retryDelays = [15_000, 45_000];
function timeoutDelay(row, error) {
  if (row.kind !== 'auto' || !row.input.targetWords || row.input.modelStatus?.codex !== true ||
      (error.statusCode && error.statusCode !== 502) || !localTimeouts.has(error.message)) return 0;
  return retryDelays[row.checkpoint.timeoutRetries || 0] || 0;
}

// Reviewers sometimes quote both passages in the same field. Only the new
// passage can justify retrying. An unmatched issue still blocks the commit.
export function canRepairIssue(issue, text) {
  const evidence = bounded(issue?.evidence, 220).trim();
  if (!bounded(issue?.suggestion, 160).trim() || !evidence) return false;
  if (text.includes(evidence)) return true;
  const match = evidence.match(/(?:新增正文|新增文字|新增段落|本节|候选正文|候选段落)\s*(?:却|又|则)?(?:写成|写道|写了|写|为|是)?[：:\s]*(?:“([^”\n]+)”|「([^」\n]+)」|『([^』\n]+)』|"([^"\n]+)")/u);
  const quote = match?.slice(1).find(Boolean)?.trim();
  return Boolean(quote && quote.length >= 6 && text.includes(quote));
}

function settingsDigest(input) {
  const settings = [input.title, input.chapter, input.storyMap, input.bookPremise, input.bookBeats, input.plotContext?.plots || input.plots];
  if (input.plotContext?.blockedPlots.length) settings.push(input.plotContext.blockedPlots);
  if (input.hooks?.length) settings.push(input.hooks);
  if (input.writingQuality !== 'quick') settings.push(input.writingQuality);
  return digest(json(settings));
}
function checkpointFor(chapter) {
  const review = chapter.writingReview;
  return review && review.length <= chapter.body.length && digest(chapter.body.slice(0, review.length)) === review.digest ? review : null;
}
function outlineText(outline) {
  if (!outline) return '';
  return [outline.goal, ...outline.beats, outline.turn, `章末 · ${outline.ending}`].filter(Boolean).join('\n');
}
function runId(value) {
  if (!uid.test(value)) throw new HttpError(400, '任务编号无效。');
  return value;
}
export function appendVisible(base, text, demo = false) {
  if (!text) return base;
  let separator = '';
  if (base.trim()) {
    if (/[。！？.!?…」』”’）)]\s*$/.test(base) || base.endsWith('\n')) {
      separator = base.endsWith('\n\n') ? '' : base.endsWith('\n') ? '\n' : '\n\n';
    } else if (demo) separator = '……\n\n';
  }
  return base + separator + (separator ? text.trimStart() : text);
}

export function writingService(pool, queue, knowledge, options = {}) {
  const models = options.models || workspaceModels(pool, options);
  const isDemo = row => (row.input.modelStatus || modelStatus).mode === 'demo';

  async function inside(workspace, id, fn) {
    return transaction(pool, workspace, async client => {
      const row = (await client.query('SELECT * FROM writing_runs WHERE workspace_id=$1 AND id=$2 FOR UPDATE', [workspace, id])).rows[0];
      if (!row) throw new HttpError(404, '找不到此创作任务。');
      return fn(client, row);
    });
  }

  async function event(client, row, packet, state = row.state) {
    const sequence = row.sequence + 1;
    await client.query(`UPDATE writing_runs SET sequence=$3,state=$4,draft=$5,
      updated_at=now() WHERE workspace_id=$1 AND id=$2`,
    [row.workspace_id, row.id, sequence, state, row.draft + (packet.text || '')]);
    await client.query('INSERT INTO writing_events(workspace_id,run_id,sequence,packet) VALUES($1,$2,$3,$4)',
      [row.workspace_id, row.id, sequence, json(packet)]);
  }

  async function runModel(row, action, input, parameters) {
    const invoke = await models.prepare(row.workspace_id, action, row);
    return invoke(input, parameters);
  }

  function recall(row, book, chapter, direction, focus) {
    return automaticContext(book, chapter, direction, focus, selected => {
      if (!selected.some(({ i }) => !book.chapters[i].body && book.chapters[i]._hasText)) return;
      return transaction(pool, row.workspace_id, client => loadLedgerSources(client, row.workspace_id, book, selected));
    });
  }

  async function context(row, supplied) {
    const query = [row.input.instruction, supplied.companionDirection, supplied.chapterDirection].filter(Boolean).join(' ');
    const book = await transaction(pool, row.workspace_id, client =>
      readWritingBook(client, row.workspace_id, row.book_id, row.chapter_id, query, row.kind === 'auto'));
    const index = book?.chapters.findIndex(item => item.id === row.chapter_id);
    const chapter = book?.chapters[index];
    if (!chapter || chapter._revision !== row.base_revision || book._revision !== row.book_revision) {
      throw new HttpError(409, '章节正文或设定已更新，本轮已暂停。');
    }
    book.hooks ||= [];
    book.bible ||= emptyStoryMap();
    prepareStoryMap(book.bible);
    chapter.map ||= emptyStoryMap();
    prepareStoryMap(chapter.map);
    const map = writingMapFor(book, chapter);
    const previous = book.chapters[index - 1]?.body.slice(-3400) || '';
    const checkpoint = checkpointFor(chapter);
    const outline = readChapterOutline(chapter.autoOutline);
    const coverage = outline && checkpoint?.outlineKey === outlineKey(outline) && !checkpoint.stalePlan
      ? checkpoint.result?.coverage : null;
    const automatic = row.kind === 'auto';
    const proposals = automatic && pendingProposals(book, chapter);
    const focus = [query, outlineText(outline), automatic && Object.values(proposals).flat().map(item => item.name).join(' ')]
      .filter(Boolean).join(' ');
    const bookMap = bookContextFor(book, chapter, focus);
    const written = book.chapters.slice(0, index + 1).reduce((sum, entry) => sum + (entry._characterCount ?? count(entry.body)), 0);
    const direction = automatic && bookDirection(book, chapter, row.input.targetWords || 0, written);
    const history = automatic && await recall(row, book, chapter, direction, focus);
    const input = {
      ...history,
      title: book.title, chapter: chapter.title, bookPremise: book.premise, bookBeats: named(bookMap.beats),
      draft: chapter.body.slice(-14000), previous, instruction: bounded(supplied.instruction, 2500),
      companionDirection: bounded(supplied.companionDirection, 320), history: Array.isArray(supplied.history) ? supplied.history.slice(-12) : [],
      chapterSection: supplied.chapterSection, chapterDirection: bounded(supplied.chapterDirection, 2500),
      writingQuality: row.input.quality, storyMap: map, bookMap, automatic,
      bookDirection: automatic ? direction.prompt : volumeProgress(book, chapter)?.prompt,
      ...(automatic && { proposals, recentStage: recentStageFor(book, chapter) }),
      knowledge: book.useKnowledge !== false, plotContext: plotContext(chapter, book.chapters[index - 1]),
      plots: chapter.plots || [], hooks: hooksForWriting(book, chapter),
      storyArchive: selectStoryArchive(book.chapters, index, book.chapters.map(checkpointFor),
        [...map.characters.map(person => person.name), ...map.locations.map(place => place.name), map.activeScene?.name],
        [focus, chapter.title, chapter.body.slice(-650)].filter(Boolean).join(' ')),
      memory: checkpoint?.result, chapterOutline: outline,
      beatEvidence: row.checkpoint.initialBeatEvidence ?? coverage?.beatEvidence ?? [],
    };
    if ((!automatic || input.chapterSection > 1) && !input.instruction && !input.companionDirection && checkpoint?.length === chapter.body.length &&
        checkpoint.settings === settingsDigest(input) && (!outline || checkpoint.outlineKey === outlineKey(outline)) &&
        !checkpoint.stalePlan && !checkpoint.result?.chapterComplete && !checkpoint.result?.issues?.length) input.suggestedPlan = checkpoint.result?.next;
    return { book, index, chapter, input, prior: checkpoint, direction, written,
      verifiedEnding: checkpoint?.length === chapter.body.length ? coverage?.endingEvidence : '' };
  }

  async function references(row, context, step, signal, goal = '') {
    const { book, chapter, input } = context;
    const options = {
      enabled: book.useKnowledge !== false,
      query: [book.genre, goal, input.plotReason, input.instruction || input.companionDirection || input.chapterDirection,
        input.storyMap.activeScene?.name, ...input.storyMap.characters.map(person => person.name), ...input.plots, chapter.body.slice(-300)]
        .filter(Boolean).join(' '),
      plots: input.plots, preferred: book.referenceIds || [],
    };
    const key = json(options);
    if (context.referenceQuery === key && input.references) return input.references;
    const refs = await knowledge.retrieve(row.workspace_id, row.book_id, options, signal);
    context.referenceQuery = key;
    input.references = refs;
    await inside(row.workspace_id, row.id, async (client, current) => {
      if (current.state !== 'running') return;
      await client.query(`INSERT INTO retrieval_runs(workspace_id,run_id,step,evidence) VALUES($1,$2,$3,$4)
        ON CONFLICT (workspace_id,run_id,step) DO UPDATE SET evidence=excluded.evidence`, [row.workspace_id, row.id, step, json(refs)]);
      await event(client, current, { references: refs, knowledge: book.useKnowledge !== false, chapterId: chapter.id });
    });
    return refs;
  }

  // Resolve the final selection inside generation, after intent routing and
  // before any prose is requested. The retriever and writer see the same tags.
  function beforeWrite(row, snapshot, step, signal) {
    return async (selection, plan) => {
      signal.throwIfAborted();
      const { input, chapter } = snapshot;
      input.plots = selection.plots;
      input.plotReason = selection.reason;
      if (row.kind === 'auto') {
        await inside(row.workspace_id, row.id, (client, current) => {
          if (current.state !== 'running' || current.checkpoint.generation !== row.checkpoint.generation) {
            throw new HttpError(409, '这次创作已暂停。');
          }
          return event(client, current, { chapterId: chapter.id, plotDirection: selection, goal: plan.goal, phase: 'writing' });
        });
      }
      return references(row, snapshot, step, signal, plan.goal);
    };
  }

  async function single(row, signal) {
    const snapshot = await context(row, row.input);
    await references(row, snapshot, 0, signal);
    let buffered = '';
    const flush = async () => {
      if (!buffered) return;
      const text = buffered;
      buffered = '';
      await inside(row.workspace_id, row.id, (client, current) => current.state === 'running' && event(client, current, { text }));
    };
    await runModel(row, 'generate', snapshot.input, {
      signal, beforeWrite: beforeWrite(row, snapshot, 0, signal),
      async onPacket(packet) {
        if (packet.text) {
          buffered += packet.text;
          if (buffered.length >= 32) await flush();
          return;
        }
        await flush();
        await inside(row.workspace_id, row.id, (client, current) => {
          if (current.state !== 'running') return;
          const needsCommit = packet.done && (current.draft || packet.revision);
          const state = packet.message ? 'failed' : packet.done ? needsCommit ? 'awaiting_commit' : 'complete' : current.state;
          return event(client, current, packet, state);
        });
      },
    });
    await flush();
    await inside(row.workspace_id, row.id, (client, current) => current.state === 'running' &&
      event(client, current, { message: '模型流提前结束，可保留已显示的正文。' }, 'failed'));
  }

  async function commitAutomatic(row, snapshot, text, result, step, plan, selection, revised) {
    return inside(row.workspace_id, row.id, async (client, task) => {
      if (task.state !== 'running' || task.checkpoint.generation !== row.checkpoint.generation) return null;
      const { chapter, book, input } = snapshot;
      const { review, hookChanges, evolution } = result;
      const bookRow = (await client.query('SELECT revision FROM books WHERE workspace_id=$1 AND id=$2 FOR UPDATE', [row.workspace_id, book.id])).rows[0];
      if (bookRow?.revision !== task.book_revision) throw new HttpError(409, '全书设定已更新，自动创作已暂停。');
      await verifyWritingSources(client, row.workspace_id, snapshot);
      const full = appendVisible(chapter.body, text, isDemo(row));
      const updated = { ...chapter, body: full };
      const body = chapter.body;
      const changedHooks = applyReviewedHooks(book, updated, body.length, full.length, hookChanges);
      const changes = applyEvolution(book, updated, body.length, full.length, evolution);
      recordSection(updated, selection, input, plan, body.length, full.length, review);
      const { id, _revision, _position, _hasText, _characterCount, body: savedBody, ...data } = updated;
      // Hash the saved chapter map. The next planning pass should see exactly
      // the people, scene and relationships that the review just established.
      input.storyMap = writingMapFor(book, updated);
      chapter.body = full;
      input.hooks = hooksForWriting(book, chapter);
      review.ledger = mergeLedger(input.memory?.ledger, review.ledger, full);
      review.storyNotes = mergeStoryNotes(input.memory?.storyNotes, review.storyNotes);
      data.writingReview = {
        length: full.length, digest: digest(full), settings: settingsDigest(input), result: review,
        outlineKey: input.chapterOutline ? outlineKey(input.chapterOutline) : '',
      };
      let bookRevision = task.book_revision;
      if (changedHooks || changes) {
        const { id: bookId, _position: position, _revision: expectedRevision, chapters, ...bookData } = book;
        bookRevision = (await saveBook(client, row.workspace_id, { id: bookId, position, expectedRevision, data: bookData })).revision;
      }
      const saved = await saveChapter(client, row.workspace_id, {
        id, bookId: book.id, position: _position, expectedRevision: task.base_revision, body: full, data,
      }, 'ai');
      const added = count(full) - count(body);
      const checkpoint = { ...task.checkpoint, generation: (task.checkpoint.generation || 0) + 1, step: step + 1, chapters: (task.checkpoint.chapters || 0) + Number(review.chapterComplete),
        characters: (task.checkpoint.characters || 0) + added, section: review.chapterComplete ? 1 : (task.checkpoint.section || 1) + 1,
        needsNext: review.chapterComplete };
      delete checkpoint.initialBeatEvidence;
      delete checkpoint.waiting;
      delete checkpoint.resumeAt;
      delete checkpoint.timeoutRetries;
      checkpoint.written = snapshot.written + added;
      checkpoint.revisions = (checkpoint.revisions || 0) + Number(revised);
      const whole = !!row.input.targetWords;
      const capped = whole ? checkpoint.written >= row.input.maxChars || checkpoint.chapters >= row.input.maxChapters
        : checkpoint.chapters >= row.input.maxChapters || checkpoint.characters >= row.input.maxChars;
      const state = capped && !(whole && review.chapterComplete) ? (whole ? 'paused' : 'complete') : 'running';
      await client.query(`UPDATE writing_runs SET base_revision=$3,book_revision=$4,checkpoint=$5
        WHERE workspace_id=$1 AND id=$2`, [row.workspace_id, row.id, saved.revision, bookRevision, json(checkpoint)]);
      await event(client, task, { chapterSaved: id, review, progress: checkpoint, changes, revised,
        ...(whole && state === 'paused' && { message: '已到本次创作安全上限，正文已保存。请检查全书进度与收束安排。' }) }, state);
      if (state === 'running') await enqueue(queue, client, queues.writing, { workspace: row.workspace_id, id: row.id, generation: checkpoint.generation });
      return { ...task, base_revision: saved.revision, book_revision: bookRevision, checkpoint, state };
    });
  }

  async function advance(row, snapshot, plan, coverage) {
    return inside(row.workspace_id, row.id, async (client, task) => {
      if (task.state !== 'running' || task.checkpoint.generation !== row.checkpoint.generation) return null;
      const { book, chapter, index } = snapshot;
      const bookRow = (await client.query('SELECT revision FROM books WHERE workspace_id=$1 AND id=$2 FOR UPDATE', [row.workspace_id, book.id])).rows[0];
      if (bookRow?.revision !== row.book_revision) throw new HttpError(409, '全书设定已更新。');
      await verifyWritingSources(client, row.workspace_id, snapshot);
      const locked = await readChapter(client, row.workspace_id, book.id, chapter.id, true);
      if (locked.revision !== row.base_revision) throw new HttpError(409, '正在写的章节有新修改。');
      let next = plan.action === 'next' ? book.chapters[index + 1] : chapter;
      if (plan.action === 'next' && (next?._hasText || next?.body.trim())) throw new HttpError(409, '下一章已有正文，自动创作已暂停。');
      if (!next) {
        // A manual chapter may have been added while the model was planning.
        // Chapter-only syncs take the book lock but do not bump its revision.
        const added = await client.query('SELECT 1 FROM chapters WHERE workspace_id=$1 AND book_id=$2 AND position>$3 LIMIT 1',
          [row.workspace_id, book.id, locked.position]);
        if (added.rowCount) throw new HttpError(409, '规划期间已新增章节，请同步目录后从最新章节接着创作。');
        next = { ...makeChapter(plan.title, book, new Set()), _position: chapter._position + 1, _revision: 0 };
        book.chapters.push(next);
      }
      // advance() is called only after stageCheck validated both the exit
      // evidence and the planned volume of any existing blank chapter.
      if (snapshot.direction.volumeCount && plan.action === 'next') {
        next.volumeId = snapshot.direction.volumeIds[plan.bookPlan.stage - 1];
      }
      const keepOutline = next === chapter && canResumeOutline(chapter, snapshot.prior, row.input.instruction);
      let bookRevision = task.book_revision;
      if (stageBookPlan(book, plan, snapshot.direction)) {
        const { id, _position: position, _revision: expectedRevision, chapters, ...data } = book;
        bookRevision = (await saveBook(client, row.workspace_id, { id, position, expectedRevision, data })).revision;
      }
      stageChapter(book, next, plan, row.input.instruction, keepOutline);
      stageBeats(next, plan, keepOutline);
      if (keepOutline) updateBeats(next, coverage?.beatEvidence ?? snapshot.input.beatEvidence);
      const { id, _position, _revision, _hasText, _characterCount, body, ...data } = next;
      const saved = await saveChapter(client, row.workspace_id, {
        id, bookId: book.id, position: _position, expectedRevision: _revision, body, data,
      });
      const checkpoint = { ...task.checkpoint, generation: (task.checkpoint.generation || 0) + 1, needsNext: false, section: 1, planned: true };
      checkpoint.initialBeatEvidence = keepOutline
        ? readBeatEvidence(coverage?.beatEvidence ?? snapshot.input.beatEvidence, next.autoOutline, body) : [];
      delete checkpoint.resumeAt;
      delete checkpoint.timeoutRetries;
      if (row.input.targetWords) checkpoint.targetWords = row.input.targetWords;
      await client.query('UPDATE writing_runs SET chapter_id=$3,base_revision=$4,checkpoint=$5,book_revision=$6 WHERE workspace_id=$1 AND id=$2',
        [row.workspace_id, row.id, saved.id, saved.revision, json(checkpoint), bookRevision]);
      const plotDirection = selectDirection({
        plotContext: plotContext(next, book.chapters[book.chapters.indexOf(next) - 1]),
        chapterOutline: readChapterOutline(next.autoOutline), chapterSection: 1,
        beatEvidence: checkpoint.initialBeatEvidence, authorDirection: next.autoOutline?.authorDirection || row.input.instruction,
      });
      await event(client, task, { chapterPlanned: saved.id, title: data.title, plotDirection });
      await enqueue(queue, client, queues.writing, { workspace: row.workspace_id, id: row.id, generation: checkpoint.generation });
      return { ...task, chapter_id: saved.id, base_revision: saved.revision, checkpoint };
    });
  }

  async function automatic(row, signal) {
    signal.throwIfAborted();
    const { checkpoint } = row;
    const step = checkpoint.step || 0;
    const snapshot = await context(row, { chapterSection: checkpoint.section || 1 });
    const { book, chapter, index, input } = snapshot;
    if (book.chapters.slice(index + 1).some(item => item._hasText || item.body.trim())) throw new HttpError(409, '后续章节已有正文，请从最新一章接着创作。');
    if (!checkpoint.planned || checkpoint.needsNext) {
      const nextChapter = book.chapters[index + 1];
      if (nextChapter?.map) prepareStoryMap(nextChapter.map);
      const result = await runModel(row, 'auto-chapter', {
        ...input, instruction: row.input.instruction, completed: Boolean(checkpoint.needsNext ||
          (snapshot.prior?.length === chapter.body.length && !snapshot.prior.stalePlan && input.memory?.chapterComplete)),
        verifiedEnding: snapshot.verifiedEnding, chapterDirection: outlineText(input.chapterOutline),
        writtenCharacters: snapshot.written, targetWords: row.input.targetWords,
        volumeCount: snapshot.direction.volumeCount, bookDirection: snapshot.direction.planner || input.bookDirection,
        next: nextChapter && { title: nextChapter.title, storyMap: writingMapFor(book, nextChapter) },
      }, { signal });
      const plan = result?.plan;
      if (!plan || plan.action === 'pause' || (checkpoint.needsNext && plan.action === 'current')) {
        await inside(row.workspace_id, row.id, (client, current) => current.state === 'running' &&
          event(client, current, { message: plan?.reason || '缺少可执行的章节计划。' }, 'paused'));
        return;
      }
      if (result.coverage) plan.coverage = result.coverage;
      const finish = plan.action === 'finish';
      const decision = (finish ? finishCheck : stageCheck)(book, chapter, plan, snapshot.direction);
      if (!decision.ok || (row.input.targetWords && !finish &&
          (snapshot.written >= row.input.maxChars || checkpoint.chapters >= row.input.maxChapters))) {
        return inside(row.workspace_id, row.id, (client, current) => current.state === 'running' &&
          event(client, current, { message: decision.reason || '到达安全上限，尚未核实全书收束。请查看阶段目标。' }, 'paused'));
      }
      if (finish) {
        await inside(row.workspace_id, row.id, async (client, current) => {
          if (current.state !== 'running' || current.checkpoint.generation !== row.checkpoint.generation) return;
          const revision = (await client.query('SELECT revision FROM books WHERE workspace_id=$1 AND id=$2 FOR UPDATE',
            [row.workspace_id, book.id])).rows[0]?.revision;
          const locked = await readChapter(client, row.workspace_id, book.id, chapter.id, true);
          if (locked.revision !== current.base_revision || revision !== current.book_revision) throw new HttpError(409, '完结检查时书稿已变化，请重新核对。');
          await verifyWritingSources(client, row.workspace_id, snapshot);
          let bookRevision = current.book_revision;
          if (stageBookPlan(book, plan, snapshot.direction)) {
            const { id, _position: position, _revision: expectedRevision, chapters, ...data } = book;
            bookRevision = (await saveBook(client, row.workspace_id, { id, position, expectedRevision, data })).revision;
          }
          await client.query("UPDATE writing_runs SET book_revision=$3,checkpoint=(checkpoint - 'resumeAt' - 'timeoutRetries') || $4::jsonb WHERE workspace_id=$1 AND id=$2",
            [row.workspace_id, row.id, bookRevision, json({ completedBook: true, written: snapshot.written })]);
          await event(client, current, { chapterSaved: chapter.id, completedBook: true }, 'complete');
        });
        return;
      }
      await advance(row, snapshot, plan, result.coverage);
      return;
    }
    if (input.chapterSection > chapterSectionLimit) throw new HttpError(409, '已经达到本章的小节上限，等待作者确认收束点。');
    input.authorDirection = chapter.autoOutline?.authorDirection || row.input.instruction;
    input.chapterDirection = [outlineText(input.chapterOutline), input.authorDirection].filter(Boolean).join('\n');
    let waiting = checkpoint.waiting;
    let revised = !!waiting?.revised;
    if (waiting?.repair) {
      input.suggestedPlan = waiting.plan;
      input.repair = waiting.repair;
      waiting = null;
    }
    for (;;) {
      signal.throwIfAborted();
      let { text = '', plan, selection } = waiting || {};
      if (!waiting) {
        selection = selectDirection(input);
        input.plots = selection.plots;
        input.plotReason = selection.reason;
        await references(row, snapshot, step, signal, input.suggestedPlan?.goal);
        let done = false;
        try {
          await runModel(row, 'generate', input, {
            signal, beforeWrite: beforeWrite(row, snapshot, step, signal),
            async onPacket(packet) {
              if (packet.message) throw new Error(packet.message);
              if (packet.plan) {
                plan = packet.plan;
                selection = packet.plotDirection || selectDirection(input, plan);
              }
              if (packet.text) text += packet.text;
              if (packet.done) done = true;
            },
          });
        } catch (error) {
          if (input.repair && (error.details?.quotaReset || timeoutDelay(row, error))) {
            error.pending = { repair: input.repair, plan: input.suggestedPlan, revised: true };
          }
          throw error;
        }
        if (!done || !text.trim() || !plan) throw new Error('本节未产生可核对的正文。');
      }
      input.plots = selection.plots;
      input.plotReason = selection.reason;
      if (waiting) input.references = waiting.references;
      signal.throwIfAborted();
      await inside(row.workspace_id, row.id, (client, current) => {
        if (current.state !== 'running' || current.checkpoint.generation !== row.checkpoint.generation) throw new HttpError(409, '创作已暂停。');
        return event(client, current, { phase: 'reviewing', chapterId: chapter.id, goal: plan.goal, plotDirection: selection });
      });
      // A draft can mention an object, old incident or character that the
      // outline never named. Re-rank after generation, including on resume.
      Object.assign(input, await recall(row, book, chapter, snapshot.direction,
        [text, plan.goal, input.chapterDirection].join('\n')));
      signal.throwIfAborted();
      let result;
      try {
        result = await runModel(row, 'review', { ...input, repair: '', references: [], plan, segment: text }, { signal });
      } catch (error) {
        if (error.details?.quotaReset || timeoutDelay(row, error)) {
          error.pending = { text, plan, selection, revised, references: input.references };
        }
        throw error;
      }
      if (!result?.review || !Array.isArray(result.review.issues)) throw new Error('没有收到小节核对结果。');
      auditCandidate(book.chapters, index, text, result);
      const { issues } = result.review;
      // Only a grounded, actionable flaw may trigger a fresh draft. Keep the
      // earlier manuscript and graph untouched until the second pass succeeds.
      const polish = result.polish;
      const fix = issues.find(issue => canRepairIssue(issue, text));
      const reason = fix ? [fix.problem, fix.evidence, fix.suggestion].join('\n')
        : !issues.length && polish?.instruction && text.includes(polish.quote) && polish.quote?.length >= 6
          ? [polish.quote, polish.instruction].join('\n') : '';
      if (!revised && reason && (row.input.targetWords || input.writingQuality !== 'quick' || fix)) {
        revised = true;
        waiting = null;
        input.suggestedPlan = plan;
        input.repair = ['待修改的候选（尚未写入正文）', text.slice(-2400), '编辑意见', reason.slice(0, 440)].join('\n');
        await inside(row.workspace_id, row.id, (client, current) => current.state === 'running' &&
          event(client, current, { phase: 'rewriting', chapterId: chapter.id, goal: plan.goal, plotDirection: selection }));
        continue;
      }
      if (issues.length) {
        const message = [
          '衔接核对未通过，本节已存为候选，未写入正文。',
          ...issues.map(issue => typeof issue === 'string' ? issue : [issue?.problem, issue?.suggestion].filter(Boolean).join(' ')),
          '点「自动创作」，在「创作方向」里说明正确情节，再点「开始创作」即可从已保存处接写。',
        ].filter(Boolean).join('\n');
        await inside(row.workspace_id, row.id, (client, current) => current.state === 'running' &&
          current.checkpoint.generation === row.checkpoint.generation &&
          event(client, current, { text, review: result.review, message }, 'paused'));
        return;
      }
      await commitAutomatic(row, snapshot, text, result, step, plan, selection, revised);
      return;
    }
  }

  async function process({ workspace, id, generation = 0 }, jobSignal) {
    const row = await inside(workspace, id, async (client, current) => {
      const scheduled = current.checkpoint.resumeAt || current.checkpoint.retryAt;
      if (!['queued', 'running'].includes(current.state) || (current.checkpoint.generation || 0) !== generation ||
          (scheduled && Date.parse(scheduled) > Date.now() + 1000)) return null;
      if (current.checkpoint.retryAt) {
        await client.query("UPDATE writing_runs SET checkpoint=checkpoint - 'retryAt' WHERE workspace_id=$1 AND id=$2", [workspace, id]);
        delete current.checkpoint.retryAt;
      }
      if (current.kind === 'segment' && current.state === 'running' && current.draft) {
        await event(client, current, { message: '生成进程中断，已保留本节候选稿。' }, 'awaiting_commit');
        return null;
      }
      await event(client, current, { started: true, ...(current.input.modelStatus || modelStatus) }, 'running');
      return { ...current, state: 'running' };
    });
    if (!row) return;
    const control = new AbortController();
    const signal = jobSignal ? AbortSignal.any([control.signal, jobSignal]) : control.signal;
    let polling = false;
    const watch = setInterval(async () => {
      if (polling) return;
      polling = true;
      try {
        const running = await inside(workspace, id, (_client, current) => current.state === 'running');
        if (!running) control.abort();
      } catch { control.abort(); }
      finally { polling = false; }
    }, 800);
    try {
      if (row.kind === 'auto') await automatic(row, signal);
      else await single(row, signal);
    } catch (error) {
      if (jobSignal?.aborted && !control.signal.aborted) throw error;
      await inside(workspace, id, async (client, current) => {
        if (current.state !== 'running' || (current.checkpoint.generation || 0) !== generation) return;
        if (row.kind === 'auto' && row.input.targetWords && error.details?.quotaReset) {
          const resumeAt = error.details.quotaReset;
          const checkpoint = { ...current.checkpoint, generation: generation + 1, resumeAt, waiting: error.pending };
          await client.query('UPDATE writing_runs SET checkpoint=$3 WHERE workspace_id=$1 AND id=$2', [workspace, id, json(checkpoint)]);
          await event(client, current, { resumeAt, phase: 'scheduled' }, 'queued');
          await enqueue(queue, client, queues.writing, { workspace, id, generation: checkpoint.generation }, new Date(resumeAt));
          return;
        }
        const wait = !signal.aborted && timeoutDelay(current, error);
        if (wait) {
          const retryAt = new Date(Date.now() + wait);
          const timeoutRetries = (current.checkpoint.timeoutRetries || 0) + 1;
          const checkpoint = { ...current.checkpoint, generation: generation + 1, retryAt, timeoutRetries, waiting: error.pending };
          await client.query('UPDATE writing_runs SET checkpoint=$3 WHERE workspace_id=$1 AND id=$2', [workspace, id, json(checkpoint)]);
          await event(client, current, { phase: 'retrying', retryAt, timeoutRetries }, 'queued');
          await enqueue(queue, client, queues.writing, { workspace, id, generation: checkpoint.generation }, retryAt);
          return;
        }
        const message = error instanceof HttpError || /^模型|本节/.test(error.message) ? error.message : '创作任务执行失败，已保存的正文可以继续编辑。';
        await client.query('UPDATE writing_runs SET error=$3 WHERE workspace_id=$1 AND id=$2', [workspace, id, message]);
        await event(client, current, { message }, error.statusCode === 409 ? 'conflict' : 'failed');
      });
    } finally {
      clearInterval(watch);
    }
  }

  function start(workspace, value) {
    if (!object(value) || !['segment', 'auto'].includes(value.kind)) throw new HttpError(400, '创作任务格式无效。');
    return transaction(pool, workspace, async client => {
      const book = requireId(value.bookId);
      const chapter = requireId(value.chapterId);
      const scope = [workspace, book];
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`${workspace}/${book}`]);
      return idempotent(client, workspace, 'writing', value.operationId, value, async () => {
        const selection = await models.select(client, workspace);
        await client.query(`UPDATE writing_runs SET state='paused',error='上次生成等待确认超时'
          WHERE workspace_id=$1 AND book_id=$2 AND state='awaiting_commit' AND updated_at<now()-interval '45 minutes'`, scope);
        const current = await readChapter(client, workspace, book, chapter);
        const bookRow = (await client.query('SELECT revision FROM books WHERE workspace_id=$1 AND id=$2', scope)).rows[0];
        if (current.revision !== value.expectedRevision || bookRow.revision !== value.expectedBookRevision) throw new HttpError(409, '请先同步当前正文和全书设定。');
        const running = (await client.query(`SELECT id FROM writing_runs WHERE workspace_id=$1 AND book_id=$2
          AND state IN ('queued','running','awaiting_commit')`, scope)).rows[0];
        if (running) throw new HttpError(409, '这本书已有创作任务。', { runId: running.id });
        const id = randomUUID();
        const whole = value.kind === 'auto' && value.wholeBook === true;
        const targetWords = whole ? value.targetWords : 0;
        if (whole && (!Number.isSafeInteger(targetWords) || targetWords < 1000 || targetWords > 10_000_000)) {
          throw new HttpError(400, '全书字数目标需在 1,000 到 10,000,000 字之间。');
        }
        const input = {
          modelRevision: selection.revision, modelStatus: selection.status,
          instruction: bounded(value.input?.instruction, 2500), companionDirection: bounded(value.input?.companionDirection, 320),
          chapterSection: Number.isInteger(value.input?.chapterSection) ? Math.max(0, Math.min(chapterSectionLimit, value.input.chapterSection)) : 0,
          chapterDirection: bounded(value.input?.chapterDirection, 2500),
          history: (Array.isArray(value.input?.history) ? value.input.history : []).slice(-12).flatMap(item =>
            ['user','assistant'].includes(item?.role) ? [{ role: item.role, content: bounded(item.content, 1200) }] : []),
          quality: normalizeWritingQuality(value.input?.writingQuality),
          targetWords,
          maxChapters: whole ? Math.min(10000, Math.max(4, Math.ceil(targetWords / 600))) :
            Math.max(1, Math.min(Number.parseInt(value.maxChapters, 10) || 2, 12)),
          maxChars: whole ? Math.ceil(targetWords * 1.2) :
            Math.max(300, Math.min(Number.parseInt(value.maxChars, 10) || 12000, 60000)),
        };
        await client.query(`INSERT INTO writing_runs(workspace_id,id,book_id,chapter_id,base_revision,book_revision,kind,input) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
          [workspace, id, book, chapter, current.revision, bookRow.revision, value.kind, json(input)]);
        await enqueue(queue, client, queues.writing, { workspace, id });
        return { id, status: 'queued' };
      });
    });
  }

  function settle(workspace, id, value, pause) {
    return inside(workspace, id, (client, task) => idempotent(client, workspace, `settle-${id}`, value.operationId, { value, pause }, async () => {
      const visible = value.visible || 0;
      if (!Number.isInteger(visible) || visible < 0 || visible > task.draft.length ||
          (visible > 0 && visible < task.draft.length && /[\uD800-\uDBFF]/u.test(task.draft[visible - 1]))) {
        throw new HttpError(400, '书页显示位置无效。');
      }
      if (task.kind === 'segment' && !pause && task.state !== 'awaiting_commit' && task.state !== 'complete') throw new HttpError(409, '本节还未出完。');
      if (task.kind === 'auto' && !pause) throw new HttpError(400, '后台任务由审校后自动保存。');
      if (task.state === 'complete' || task.state === 'paused' || task.state === 'conflict') return { state: task.state };
      let saved;
      if (task.kind === 'segment' && visible) {
        const current = await readChapter(client, workspace, task.book_id, task.chapter_id, true);
        if (current.revision !== task.base_revision) throw new HttpError(409, '正文已变更，候选稿仍保存在本轮任务。');
        const body = appendVisible(current.body, task.draft.slice(0, visible), isDemo(task));
        saved = await saveChapter(client, workspace, {
          id: current.id, bookId: current.book_id, position: current.position, expectedRevision: current.revision, body, data: current.data,
        }, 'ai');
        saved.body = body;
      }
      const state = pause ? 'paused' : 'complete';
      await event(client, task, { confirmed: visible, state }, state);
      return { state, saved };
    }));
  }

  function routes(app) {
    app.post('/api/v1/writing-runs', request => start(request.user.workspace, request.body));
    app.get('/api/v1/books/:book/runs', async request => transaction(pool, request.user.workspace, async client => {
      const { rows } = await client.query(`SELECT id,chapter_id AS "chapterId",state,kind,sequence,checkpoint - 'waiting' AS checkpoint,error FROM writing_runs
        WHERE workspace_id=$1 AND book_id=$2 ORDER BY updated_at DESC LIMIT 8`, [request.user.workspace, requireId(request.params.book)]);
      return { runs: rows };
    }));
    app.get('/api/v1/writing-runs/:id', request => inside(request.user.workspace, runId(request.params.id), (_client, row) => {
      const { waiting, ...checkpoint } = row.checkpoint;
      return {
        id: row.id, bookId: row.book_id, chapterId: row.chapter_id, kind: row.kind, state: row.state, checkpoint, error: row.error,
        candidate: ['paused','awaiting_commit','failed','conflict'].includes(row.state) ? row.draft : undefined,
      };
    }));
    app.post('/api/v1/writing-runs/:id/pause', request => settle(request.user.workspace, runId(request.params.id), request.body, true));
    app.post('/api/v1/writing-runs/:id/commit', request => settle(request.user.workspace, runId(request.params.id), request.body, false));
    app.get('/api/v1/writing-runs/:id/events', async (request, reply) => {
      const workspace = request.user.workspace;
      const id = runId(request.params.id);
      await inside(workspace, id, () => null);
      const raw = reply.raw;
      const control = new AbortController();
      const { signal } = control;
      raw.on('close', () => control.abort());
      let cursor = Math.max(0, Number.parseInt(request.headers['last-event-id'] || request.query.after, 10) || 0);
      reply.hijack();
      raw.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      raw.write(': connected\n\n');
      let heartbeat = Date.now();
      try {
        while (!signal.aborted) {
          const { state, rows, scheduled } = await transaction(pool, workspace, async client => {
            const { rows } = await client.query(`SELECT sequence,packet FROM writing_events WHERE workspace_id=$1 AND run_id=$2
              AND sequence>$3 ORDER BY sequence LIMIT 100`, [workspace, id, cursor]);
            const task = (await client.query(`SELECT state,sequence,checkpoint->>'resumeAt' AS resume FROM writing_runs WHERE workspace_id=$1 AND id=$2`, [workspace, id])).rows[0];
            return { state: task && task.sequence <= (rows.at(-1)?.sequence || cursor) ? task.state : 'running', rows,
              scheduled: task?.state === 'queued' && task.resume };
          });
          for (const row of rows) {
            cursor = row.sequence;
            if (!raw.write(`id: ${cursor}\ndata: ${json(row.packet)}\n\n`)) await once(raw, 'drain', { signal });
          }
          if (terminal.has(state) || state === 'awaiting_commit') break;
          if (Date.now() - heartbeat > 12000) { raw.write(': heartbeat\n\n'); heartbeat = Date.now(); }
          await delay(rows.length ? 25 : scheduled ? 4000 : 400, undefined, { signal });
        }
      } catch {
        if (!signal.aborted) raw.write(`data: ${json({ message: '事件连接中断，可尝试重新连接。' })}\n\n`);
      } finally {
        if (!raw.destroyed) raw.end();
      }
    });
  }

  return { routes, process, start, settle };
}
