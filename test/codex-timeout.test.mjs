import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { HttpError, openDatabase, migrate, transaction } from '../apps/database.mjs';
import { readChapter, syncLibrary } from '../apps/library.mjs';
import { writingService } from '../apps/writing.mjs';

const options = { skip: !process.env.TEST_DATABASE_URL, timeout: 30_000 };
const ending = '陆沉左手一按，剑锋入鞘。';
const outline = { action: 'current', title: '钉影', goal: '破术', beats: ['收剑'], ending,
  bookPlan: { stage: 1, ending, arcs: [{ name: '试剑', goal: '破术', exit: ending }] } };
const planned = () => ({ plan: structuredClone(outline) });
const planTimeout = () => { throw new HttpError(502, '章节规划超时，已保留草稿。'); };
const draft = async (_, { onPacket }) => {
  await onPacket({ plan: { goal: '收剑' } });
  await onPacket({ text: ending });
  await onPacket({ done: true });
};

async function fixture(t, responses, { codex = true, wholeBook = true } = {}) {
  const pool = openDatabase(process.env.TEST_DATABASE_URL);
  t.after(() => pool.end());
  await migrate(pool, { vector: false });
  const workspace = randomUUID();
  const inside = fn => transaction(pool, workspace, fn);
  await inside(async c => {
    await c.query('INSERT INTO users(id,identity) VALUES ($1,$2)', [workspace, workspace]);
    await c.query('INSERT INTO workspaces(id,user_id) VALUES ($1,$1)', [workspace]);
  });
  const chapter = { id: 'c', bookId: 'b', position: 0, expectedRevision: 0, data: { title: '钉影' }, body: '' };
  await syncLibrary(pool, workspace, { operationId: randomUUID(),
    books: [{ id: 'b', position: 0, expectedRevision: 0, data: { title: '试剑' } }], chapters: [chapter] });
  const jobs = [], calls = [];
  const queue = { send: async (_, data, opts) => jobs.push({ data, startAfter: opts.startAfter }) };
  const models = {
    select: async () => ({ status: { mode: 'live', codex } }),
    prepare: async (_, action) => async (input, params) => {
      calls.push({ action, input: structuredClone(input) });
      return responses.shift()(input, params);
    },
  };
  const writer = writingService(pool, queue, { retrieve: async () => [] }, { models });
  const { id } = await writer.start(workspace, {
    operationId: randomUUID(), bookId: 'b', chapterId: 'c', kind: 'auto',
    expectedRevision: 1, expectedBookRevision: 1, wholeBook, targetWords: 1000,
    input: { modelStatus: { codex: true } }, // server selection must win
  });
  const next = async () => {
    assert.equal(jobs.length, 1);
    const job = jobs.shift();
    await writer.process(job.data);
    return inside(async c => (await c.query(`SELECT state,checkpoint,packet FROM writing_runs r
      JOIN writing_events e ON r.id=e.run_id AND r.sequence=e.sequence AND r.workspace_id=e.workspace_id
      WHERE r.workspace_id=$1 AND r.id=$2`, [workspace, id])).rows[0]);
  };
  // Advance only this test task's retry timestamp.
  const due = () => inside(c => c.query("UPDATE writing_runs SET checkpoint=checkpoint-'retryAt' WHERE workspace_id=$1 AND id=$2", [workspace, id]));
  return { id, next, due, jobs, calls, replay: job => writer.process(job.data),
    saved: () => inside(c => readChapter(c, workspace, 'b', 'c')),
    pause: () => writer.settle(workspace, id, { visible: 0, operationId: randomUUID() }, true),
    edit: () => syncLibrary(pool, workspace, { operationId: randomUUID(), books: [],
      chapters: [{ ...chapter, expectedRevision: 1, body: '作者新写的正文。' }] }),
  };
}

test('whole-book Codex retries a timed out step twice in the same run and ignores stale jobs', options, async t => {
  const task = await fixture(t, [planTimeout, planTimeout, planTimeout]);
  const original = task.jobs[0];
  for (const attempt of [1, 2]) {
    const since = Date.now();
    const { state, checkpoint, packet } = await task.next();
    assert.equal(state, 'queued');
    assert.deepEqual(packet, { phase: 'retrying', retryAt: checkpoint.retryAt, timeoutRetries: attempt });
    assert.equal(checkpoint.resumeAt, undefined);
    const job = task.jobs[0];
    assert.equal(job.data.id, task.id);
    assert.equal(job.data.generation, attempt);
    assert.equal(job.startAfter.toISOString(), checkpoint.retryAt);
    assert.ok(job.startAfter.getTime() >= since + (attempt === 1 ? 15_000 : 45_000));
    await task.replay(original);
    await task.replay(job);
    assert.equal(task.calls.length, attempt);
    await task.due();
  }
  const final = await task.next();
  assert.equal(final.state, 'failed');
  assert.equal(final.checkpoint.retryAt, undefined);
  assert.equal(task.jobs.length, 0);
  assert.equal((await task.saved()).body, '');
});

test('successful steps reset retries and a review timeout reuses the candidate exactly once', options, async t => {
  const task = await fixture(t, [planTimeout, planned, draft,
    () => { throw new HttpError(502, '本节核对超时，已保留正文。'); },
    () => ({ review: { chapterComplete: false, issues: [], summary: '收剑' } }),
  ]);
  await task.next();
  await task.due();
  assert.equal((await task.next()).checkpoint.timeoutRetries, undefined);
  const waiting = await task.next();
  assert.equal(waiting.checkpoint.timeoutRetries, 1);
  assert.equal(waiting.checkpoint.waiting.text, ending);
  assert.equal((await task.saved()).body, '');
  await task.due();
  const resumed = await task.next();
  assert.equal(resumed.state, 'running');
  assert.equal(resumed.checkpoint.timeoutRetries, undefined);
  assert.equal(resumed.checkpoint.waiting, undefined);
  assert.deepEqual(task.calls.map(c => c.action), ['auto-chapter', 'auto-chapter', 'generate', 'review', 'review']);
  assert.equal(task.calls.at(-1).input.segment, ending);
  assert.equal((await task.saved()).body, ending);
});

test('a timed out rewrite keeps the editor feedback and cannot bypass review', options, async t => {
  const issue = { problem: '伤侧有误', evidence: ending, suggestion: '改为右手' };
  const reject = () => ({ review: { chapterComplete: false, issues: [issue] } });
  const task = await fixture(t, [planned, draft, reject,
    async (_, { onPacket }) => { await onPacket({ message: '模型响应超时。' }); },
    draft, reject,
  ]);
  await task.next();
  assert.equal((await task.next()).state, 'queued');
  await task.due();
  const result = await task.next();
  assert.match(task.calls.at(-2).input.repair, /改为右手/);
  assert.equal(result.state, 'paused');
  assert.deepEqual(result.packet.review.issues, [issue]);
  assert.equal((await task.saved()).body, '');
  assert.equal(task.jobs.length, 0);
});

test('a pause or an edit during backoff prevents a late retry from writing', options, async t => {
  for (const pause of [true, false]) {
    const task = await fixture(t, [planTimeout, planned]);
    await task.next();
    if (pause) await task.pause();
    else await task.edit();
    await task.due();
    assert.equal((await task.next()).state, pause ? 'paused' : 'conflict');
    assert.equal(task.calls.length, 1);
    assert.equal((await task.saved()).body, pause ? '' : '作者新写的正文。');
    assert.equal(task.jobs.length, 0);
  }
});

test('never auto-retry API models, chapter batches or unrelated errors', options, async t => {
  for (const settings of [{ codex: false }, { wholeBook: false }, { unrelated: true }]) {
    const failure = settings.unrelated ? () => { throw new HttpError(502, '模型登录已失效。'); } : planTimeout;
    const task = await fixture(t, [failure], settings);
    assert.equal((await task.next()).state, 'failed');
    assert.equal(task.jobs.length, 0);
  }
});
