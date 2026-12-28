import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createApi } from '../apps/api.mjs';
import { openDatabase, migrate, transaction } from '../apps/database.mjs';
import { makeBook, makeChapter } from '../public/library-data.js';

const options = { skip: !process.env.TEST_DATABASE_URL, timeout: 30000 };
const ending = '林照在最后一封信上盖了戳。';
const draft = '信箱的底板透着一线光。'.repeat(85) + ending;
const rejected = '林照取出作废的印章盖了戳。';
const suggestion = '换用新印章';
const plot = '动作落点';
const coverage = { beatEvidence: [{ beat: 1, quote: ending }], endingEvidence: ending, endingVerified: true };
const bookPlan = { stage: 1, ending, arcs: [{ name: '封缄', goal: '寄信', exit: ending }] };

async function reachQuota(t, { correction = false } = {}) {
  const pool = openDatabase(process.env.TEST_DATABASE_URL);
  t.after(() => pool.end());
  await migrate(pool, { vector: false });
  const jobs = [], calls = [];
  const queue = { send: async (name, data, opts) => {
    if (name === 'writing') jobs.push({ data, startAfter: opts.startAfter });
  } };
  const env = { APP_ORIGIN: 'http://localhost:5173', LEAFDRAFT_DAILY_MODEL_STEPS: correction ? '3' : '2' };
  async function invoke(action, input, { onPacket }) {
    calls.push({ action, input: structuredClone(input) });
    if (action === 'auto-chapter') {
      if (input.completed) return { plan: { action: 'finish', finishEvidence: ending }, coverage };
      return { plan: { action: 'current', title: '封缄', goal: '寄信', cast: ['林照'],
        beats: ['盖戳'], ending, bookPlan, plotPlan: [{ beat: 1, terms: [plot], reason: '把选择写在盖戳的动作里' }] } };
    }
    if (action === 'generate') {
      await onPacket({ phase: 'writing', plan: { goal: '盖戳', plotTerms: [plot], closesChapter: true } });
      await onPacket({ text: correction && !input.repair ? rejected : draft });
      await onPacket({ done: true });
    }
    if (action === 'review' && input.segment === rejected) return { review: {
      summary: '错误用印', issues: [{ problem: '印章早已失效', evidence: rejected, suggestion }], chapterComplete: false,
    } };
    if (action === 'review') return { review: { summary: '信已盖戳', issues: [], chapterComplete: true, coverage } };
  }
  const { app, writing } = createApi({ pool, env, queue, storage: null, modelOptions: { invoke, demo: false } });
  t.after(() => app.close());
  const headers = { origin: env.APP_ORIGIN };
  const call = async (path, payload, status = 200) => {
    const response = await app.inject({ method: payload ? 'POST' : 'GET', url: '/api/v1/' + path, headers,
      ...(payload && { payload }) });
    assert.equal(response.statusCode, status, response.body);
    return response.json();
  };
  const { accessToken } = await call('auth/register', { username: 'quota_' + randomUUID().slice(0, 8), password: randomUUID() }, 201);
  headers.authorization = 'Bearer ' + accessToken;
  const book = makeBook({ title: '最后一封信', characters: [{ name: '林照', role: '邮差' }] });
  book.useKnowledge = false;
  const chapter = makeChapter('封缄', book, new Set());
  book.chapters.push(chapter);
  await call('imports', { format: 'leafdraft-workspace-v1', library: { sourceBook: book.id, books: [book] }, sources: [] });
  const run = await call('writing-runs', {
    operationId: randomUUID(), bookId: book.id, chapterId: chapter.id,
    expectedRevision: 1, expectedBookRevision: 1, kind: 'auto', wholeBook: true, targetWords: 1000, input: {},
  });
  const path = 'writing-runs/' + run.id;
  const status = () => call(path);
  const load = async () => (await call('library')).books[0];
  const actions = () => calls.map(item => item.action);
  async function processJob() {
    assert.equal(jobs.length, 1);
    const job = jobs.shift();
    await writing.process(job.data);
    return job;
  }
  const { data: { workspace } } = await processJob();
  assert.equal((await status()).state, 'running');
  const planned = await load();
  assert.equal(planned.bookPlan.targetWords, 1000);
  assert.equal(planned.bookPlan.finished, false);
  const generation = await processJob();
  const waiting = await status();
  assert.equal(waiting.state, 'queued');
  assert.equal(waiting.checkpoint.waiting, undefined);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].startAfter.toISOString(), waiting.checkpoint.resumeAt);
  assert.ok(jobs[0].startAfter.getTime() - Date.now() > 23 * 3600 * 1000);
  const expected = correction ? ['auto-chapter', 'generate', 'review'] : ['auto-chapter', 'generate'];
  assert.deepEqual(actions(), expected);
  const schedule = (await call('books/' + book.id + '/runs')).runs[0];
  assert.equal(schedule.checkpoint.resumeAt, waiting.checkpoint.resumeAt);
  assert.equal(schedule.checkpoint.waiting, undefined);
  assert.deepEqual(await load(), planned);
  // Replayed old jobs and premature delivery of the delayed job do nothing.
  await writing.process(generation.data);
  await writing.process(jobs[0].data);
  assert.equal(jobs.length, 1);
  assert.deepEqual(actions(), expected);
  // Only this test workspace is advanced through the quota window.
  const resetWindow = () => transaction(pool, workspace, async client => {
    await client.query("UPDATE usage_events SET created_at=now()-interval '25 hours' WHERE workspace_id=$1 AND run_id=$2",
      [workspace, run.id]);
    await client.query("UPDATE writing_runs SET checkpoint=checkpoint - 'resumeAt' WHERE workspace_id=$1 AND id=$2",
      [workspace, run.id]);
  });
  return { jobs, calls, actions, processJob, resetWindow, status, load, planned,
    pause: () => call(path + '/pause', { operationId: randomUUID(), visible: 0 }) };
}

test('quota between generation and review defers the exact draft, resumes once and completes with evidence', options, async t => {
  const task = await reachQuota(t);
  await task.resetWindow();
  await task.processJob();
  assert.deepEqual(task.actions(), ['auto-chapter', 'generate', 'review']);
  assert.equal(task.calls[2].input.segment, draft);
  assert.deepEqual(task.calls[2].input.plots, [plot]);
  const result = await task.status();
  assert.equal(result.state, 'running');
  assert.equal(result.checkpoint.resumeAt, undefined);
  assert.equal(result.checkpoint.waiting, undefined);
  const finalJob = await task.processJob();
  const final = await task.status();
  assert.equal(final.state, 'complete');
  assert.equal(final.checkpoint.completedBook, true);
  const saved = await task.load();
  assert.equal(saved.bookPlan.finished, true);
  assert.equal(saved.bookPlan.completed[0].quote, ending);
  assert.equal(saved.chapters[0].body, draft);
  assert.equal(saved.chapters[0].plotHistory.length, 1);
  task.jobs.push(finalJob);
  await task.processJob();
  assert.equal(finalJob.data.id, final.id);
  assert.deepEqual(task.actions(), ['auto-chapter', 'generate', 'review', 'auto-chapter']);
  assert.equal(task.jobs.length, 0);
});

test('pausing during the quota wait suppresses scheduled review and leaves the draft unpublished', options, async t => {
  const task = await reachQuota(t);
  assert.equal((await task.pause()).state, 'paused');
  await task.resetWindow();
  await task.processJob();
  assert.deepEqual(task.actions(), ['auto-chapter', 'generate']);
  assert.equal((await task.status()).state, 'paused');
  assert.deepEqual(await task.load(), task.planned);
  assert.equal(task.jobs.length, 0);
});

test('quota before a rewrite preserves the specific correction and never publishes the rejected passage', options, async t => {
  const task = await reachQuota(t, { correction: true });
  await task.resetWindow();
  await task.processJob();
  assert.deepEqual(task.actions(), ['auto-chapter', 'generate', 'review', 'generate', 'review']);
  const retry = task.calls[3].input;
  assert.ok(retry.repair.includes(rejected));
  assert.ok(retry.repair.includes(suggestion));
  assert.equal(retry.suggestedPlan.goal, '盖戳');
  assert.equal(task.calls[4].input.segment, draft);
  await task.processJob();
  const final = await task.status();
  assert.equal(final.state, 'complete');
  assert.equal(final.checkpoint.revisions, 1);
  assert.equal(final.checkpoint.waiting, undefined);
  const saved = await task.load();
  assert.equal(saved.chapters[0].body, draft);
  assert.equal(saved.chapters[0].plotHistory.length, 1);
  assert.equal(saved.bookPlan.finished, true);
  assert.equal(task.jobs.length, 0);
});
