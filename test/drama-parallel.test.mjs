import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { runJob, planJob } from '../apps/drama-runner.mjs';
import { dramaTask, verifyDrama } from '../apps/drama.mjs';
import { tracker, taskPlan } from '../public/drama/adaptation.js';
import { restoreAnalysis, exportAnalysis } from '../public/drama/production.js';

const source = { title: '断桥', genre: '悬疑', world: '山城' };
function makeRow(n = 8) {
  const ids = Array.from({ length: n }, (_, i) => i),
    selected = ids.map((i) => ({
      id: i,
      title: '章' + (i + 1),
      body: '开头' + (i + 1) + '。' + '文'.repeat(5500) + '。结尾' + (i + 1),
    }));
  const project = {
    schema: 2,
    ep: 0,
    index: 0,
    ids,
    episodes: ids.map(() => ({ plan: [], mod: {}, flags: [], use: [] })),
    images: [],
    arm: [],
    ratio: 0,
    rules: '忠于原文',
    style: '电影',
    avoid: '水印',
    promptRules: '逐秒',
  };
  return { project, snapshot: { order: ids, selected }, workspace_id: 'owner' };
}
function result(number) {
  return {
    summary: '剧情' + number,
    chapters: [{ number, synopsis: '经过' + number, seconds: 40 }],
    characters: [
      {
        name: '阿青',
        identity: '眉心痣',
        looks: [{ period: number % 2 ? '少年' : '成年', description: number % 2 ? '白衣' : '蓝衣', episodes: [number] }],
      },
    ],
    scenes: [{ name: '断桥', description: '桥头有松', episodes: [number] }],
  };
}
const packet = (data) => ({ result: data, model: '测试' });
const model = { select: async () => ({ status: { mode: 'live', model: '测试' }, revision: 'fixed' }) };
async function schedule(row, concurrency, action = 'extract') {
  Object.assign(row, await planJob(null, model, {}, row.workspace_id, row, { action, source, concurrency }));
}
async function execute(row, invoke, afterSave) {
  const models = {
    prepare: async (ws, action, { input }) => {
      assert.equal(ws, 'owner');
      assert.equal(input.modelRevision, 'fixed');
      return ({ kind, input }) => invoke(kind, input);
    },
  };
  let last;
  await runJob(structuredClone(row), {
    models,
    signal: new AbortController().signal,
    update: async (progress, state, done) => {
      row.progress = structuredClone(progress);
      if (state) row.project = structuredClone(state);
      if (last != null) assert(progress.completed >= last);
      last = progress.completed;
      if (state) await afterSave?.(row, done);
    },
  });
}
function unify(input) {
  const data = structuredClone(input.analyses[0]);
  data.aliases = { characters: [], looks: [], scenes: [] };
  return packet(data);
}

test('large reductions fit the prompt without truncating stored assets, rules or episode links', async () => {
  const { signatureFor } = await import('../public/drama/production.js');
  for (const width of [1, 4]) {
    const row = makeRow(3);
    const cache = {};
    for (let i = 0; i < 3; i++) {
      const data = result(i + 1);
      data.characters[0].identity = '身份'.repeat(3000);
      data.characters[0].looks[0].description = '细节'.repeat(3000);
      data.scenes = Array.from({ length: 90 }, (_, j) => ({
        name: '院落' + j,
        description: '天光'.repeat(120) + '门向东',
        episodes: [i + 1],
      }));
      cache['part' + i] = packet(data);
    }
    row.project.pending = { cache, signature: signatureFor(row.project, source) };
    await schedule(row, width);
    await execute(row, async (kind, input) => {
      assert.equal(kind, 'unify');
      const def = dramaTask({ kind, input });
      assert(def.prompt.length <= 115000);
      assert(input.compact && input.resolveNames);
      assert.equal(input.requirements.promptRules, '逐秒');
      assert.deepEqual(
        input.analyses.map((p) => p.summary),
        ['剧情1', '剧情2', '剧情3'],
      );
      assert.throws(() => dramaTask({ kind, input: { ...input, analyses: [{ characters: [], scenes: [null] }] } }));
      const output = { summary: '全剧', aliases: { characters: [], looks: [], scenes: [{ from: '院落89', to: '院落0' }] } };
      assert.throws(() =>
        verifyDrama(kind, input, { ...output, aliases: { ...output.aliases, scenes: [{ from: '未知', to: '院落0' }] } }),
      );
      return packet(verifyDrama(kind, input, output));
    });
    const bible = row.project.bible;
    assert.equal(bible.scenes.length, 89);
    assert.deepEqual(bible.scenes[0].episodes, [1, 2, 3]);
    assert(bible.scenes.every((s) => s.description.endsWith('门向东')));
    assert.equal(bible.characters[0].identity.length, 6000);
    assert.equal(bible.characters[0].looks[0].description.length, 6000);
    assert.deepEqual(bible.characters[0].looks[0].episodes, [1, 3]);
  }
});

test('parallel read windows share the original anchor, reduce in story order and serialize immediate checkpoints', async () => {
  const row = makeRow();
  await schedule(row, 3);
  const batches = [],
    merges = [],
    commits = [];
  let active = 0,
    peak = 0,
    writing = false;
  const seen = async (kind, input) => {
    active++;
    peak = Math.max(peak, active);
    try {
      assert.equal(input.requirements.rules, '忠于原文');
      if (kind === 'analyze') {
        const n = input.chapters[0].number;
        batches.push(n);
        if (n === 1) assert.equal(input.prior, null);
        if (n >= 2 && n <= 4) {
          assert.equal(input.prior.summary, '剧情1');
          assert.equal(input.continuity.through, 1);
          assert(input.continuity.previous.ending.endsWith('结尾' + (n - 1)));
          assert(input.continuity.next.opening.startsWith('开头' + (n + 1)));
          assert.equal(input.continuity.references[0].look, '白衣');
          assert.equal(input.continuity.references[1].layout, '桥头有松');
        }
        if (n === 5) {
          assert.equal(input.prior.summary, '剧情4');
          assert.equal(commits.length, 4);
        }
        await sleep(n === 2 ? 30 : n === 3 ? 15 : 1);
        return packet(result(n));
      }
      assert.equal(kind, 'unify');
      assert.equal(batches.length, 8);
      merges.push(input.analyses.map((a) => a.summary));
      await sleep(2);
      return unify(input);
    } finally {
      active--;
    }
  };
  await execute(row, seen, async ({ project, progress }, done) => {
    assert(!writing);
    writing = true;
    await sleep(1);
    if (!done && progress.completed) {
      assert.equal(Object.keys(project.pending.cache).length, progress.completed);
      commits.push(Object.keys(project.pending.cache).at(-1));
    }
    writing = false;
  });
  assert.equal(peak, 3);
  assert.deepEqual(commits.slice(0, 4), ['part0', 'part3', 'part2', 'part1']);
  assert.deepEqual(merges, [
    ['剧情1', '剧情2', '剧情3'],
    ['剧情4', '剧情5', '剧情6'],
    ['剧情7', '剧情8'],
    ['剧情1', '剧情4', '剧情7'],
  ]);
  assert.equal(row.progress.completed, 12);
  assert.equal(row.progress.inFlight, 0);
  assert.equal(row.project.bible.chapters[8].synopsis, '经过8');
  assert.deepEqual(
    row.project.bible.characters[0].looks.map((l) => l.episodes),
    [
      [1, 3, 5, 7],
      [2, 4, 6, 8],
    ],
  );
  assert.deepEqual(row.project.bible.scenes[0].episodes, [1, 2, 3, 4, 5, 6, 7, 8]);
});

test('failure drains siblings, exported sparse checkpoints survive import and retry fills only missing calls', async () => {
  const row = makeRow(6);
  await schedule(row, 3);
  const attempts = [];
  let first = true;
  const invoke = async (kind, input) => {
    if (kind === 'unify') return unify(input);
    const n = input.chapters[0].number;
    attempts.push(n);
    if (n === 2 && first) {
      first = false;
      throw new Error('模型限速');
    }
    await sleep(3);
    return packet(result(n));
  };
  await assert.rejects(execute(row, invoke), /模型限速/);
  assert.deepEqual(attempts, [1, 2, 3, 4]);
  assert.deepEqual(Object.keys(row.project.pending.cache), ['part0', 'part2', 'part3']);
  assert.equal(row.progress.completed, 3);
  const project = { ...source, chapterText: row.snapshot.selected.map((c) => c.body) };
  const other = makeRow(6).project;
  await restoreAnalysis(await exportAnalysis(row.project, project), other, project);
  assert.deepEqual(other.pending, row.project.pending);
  row.project = other;
  await execute(row, invoke);
  assert.deepEqual(attempts, [1, 2, 3, 4, 2, 5, 6]);
  assert.equal(row.progress.completed, row.progress.total);
});

test('parts of one long chapter cannot race, even with four slots', async () => {
  const row = makeRow(2);
  row.snapshot.selected[0].body = '甲'.repeat(23000);
  await schedule(row, 4);
  let completed = 0;
  await execute(row, async (kind, input) => {
    if (kind === 'unify') return unify(input);
    if (input.chapters[0].continued) assert(input.prior && completed > 0);
    const i = ++completed;
    if (i > 1) assert.equal(input.prior.summary, '片' + (i - 1));
    return packet({
      ...result(1),
      summary: '片' + i,
      chapters: input.chapters.map((c) => ({ number: c.number, synopsis: '片' + i, seconds: 40 })),
    });
  });
  assert.equal(row.project.bible.chapters[1].synopsis, '片1\n片2\n片3');
});

test('parallel reductions reconcile explicit aliases without reintroducing duplicates or collapsing different periods', async () => {
  const row = makeRow(2);
  await schedule(row, 3);
  const parts = [result(1), result(2)];
  parts[1].characters[0].name = '小青';
  parts[1].characters[0].looks.push({ period: '年少', description: '白衣', episodes: [2] });
  parts[1].scenes[0].name = '桥头';
  const aliases = {
    characters: [{ from: '小青', to: '阿青' }],
    looks: [{ character: '阿青', from: '年少', to: '少年' }],
    scenes: [{ from: '桥头', to: '断桥' }],
  };
  await execute(row, async (kind, input) => {
    if (kind === 'analyze') return packet(parts[input.chapters[0].number - 1]);
    assert(dramaTask({ kind, input }).schema.required.includes('aliases'));
    const output = { summary: '风暴前的平静', aliases };
    const bad = structuredClone(output);
    bad.aliases.scenes[0].to = '新地点';
    assert.throws(() => verifyDrama(kind, input, bad), /别名/);
    return packet(verifyDrama(kind, input, output));
  });
  const { characters, scenes } = row.project.bible;
  assert.equal(characters.length, 1);
  assert.deepEqual(
    characters[0].looks.map((a) => a.period),
    ['少年', '成年'],
  );
  assert.deepEqual(characters[0].looks[0].episodes, [1, 2]);
  assert.equal(scenes.length, 1);
  assert.deepEqual(scenes[0].episodes, [1, 2]);
  assert.throws(
    () => verifyDrama('analyze', { batchOnly: true, chapters: [{ number: 1 }] }, { ...result(1), scenes: result(3).scenes }),
    /出场章节/,
  );
});

test('concurrency is bounded and pinned, estimates count barriers and per-episode prompt windows', async () => {
  const row = makeRow(32);
  for (const value of [0, -1, 1.5, '3', 5, null]) await assert.rejects(schedule(row, value), /并发数/);
  await schedule(row, undefined);
  assert.equal(row.spec.concurrency, 1);
  assert.equal(row.progress.eta, 32 * 135 + 17 * 100);
  await schedule(row, 4);
  assert.equal(row.progress.total, 49);
  assert.equal(row.progress.eta, 9 * 135 + (3 + 1 + 1 + 1) * 100);
  assert.equal(row.spec.concurrency, 4);
  const s = makeRow(2).project;
  s.bible = { chapters: { 1: { seconds: 120 }, 2: { seconds: 30 } } };
  s.withPrompts = true;
  const v = tracker(
    taskPlan('batchRun', s, {}, () => 15, 3),
    {},
    () => 0,
  );
  assert.equal(v.view().eta, 2 * 85 + 2 * 90);
  v.adjust(0, 4);
  assert.equal(v.view().eta, 2 * 85 + 3 * 90);
});

test('video prompt groups use one immutable storyboard and join on shot number; scripts use the prior actual ending', async () => {
  const row = makeRow(2);
  const s = row.project;
  s.locked = true;
  s.withPrompts = true;
  s.bible = { ...result(1), chapters: { 1: { synopsis: '前', seconds: 90 }, 2: { synopsis: '后', seconds: 90 } } };
  s.bible.scenes[0].episodes = [1, 2];
  s.bible.characters[0].looks[0].episodes = [1, 2];
  s.descriptions = ['白衣', '松树'];
  await schedule(row, 3, 'batchRun');
  let active = 0,
    peak = 0;
  const episodes = [];
  await execute(row, async (kind, input) => {
    if (kind === 'script') {
      episodes.push(input.number);
      assert.equal(input.segmentSeconds, undefined);
      assert.equal(active, 0);
      if (input.number === 2) assert.equal(input.previous.ending, '结尾9');
      return packet({
        segments: Array.from({ length: 9 }, (_, k) => ({
          seconds: 10,
          through: input.sources.length,
          action: '镜头' + k,
          scene: 2,
          cast: [1],
          opening: '开头' + (k + 1),
          ending: '结尾' + (k + 1),
          connection: '连续',
        })),
      });
    }
    active++;
    peak = Math.max(peak, active);
    assert.equal(input.context.length, 9);
    assert.equal(input.context[3].ending, '结尾4');
    assert.deepEqual(input.context[4].assets, ['阿青 · 少年', '断桥']);
    assert.equal(input.shots[0].assets[1].description, '松树');
    await sleep(input.shots[0].number === 1 ? 15 : 1);
    active--;
    return packet({ prompts: input.shots.map((q) => ({ number: q.number, prompt: '镜头' + q.number })).reverse() });
  });
  assert.equal(peak, 3);
  assert.deepEqual(episodes, [1, 2]);
  assert.equal(row.progress.total, 8);
  assert.equal(row.progress.completed, 8);
  assert.equal(row.project.episodes[1].mod[8].aiPrompt, '镜头9');
});

test('a legacy 43/49 job switches to two slots without changing any old read or reduction checkpoint', async () => {
  const { resizeJob } = await import('../apps/drama-runner.mjs');
  const { signatureFor } = await import('../public/drama/production.js');
  const row = makeRow(32);
  const cache = {};
  for (let i = 0; i < 32; i++) cache['part' + i] = packet(result(i + 1));
  for (let i = 0; i < 32; i += 3) cache['merge0-' + i] = packet({ ...result(i + 1), summary: '一轮' + i });
  row.project.pending = { cache, signature: signatureFor(row.project, source) };
  await schedule(row, undefined);
  delete row.spec.concurrency;
  delete row.progress.concurrency;
  row.progress.elapsed = 300;
  const saved = structuredClone(row.project);
  resizeJob(row, row, 2);
  assert.deepEqual(row.project, saved);
  assert.equal(row.progress.completed, 43);
  assert.equal(row.progress.elapsed, 300);
  assert.equal(row.progress.eta, 400);
  const inputs = [];
  let active = 0,
    peak = 0;
  await execute(row, async (kind, input) => {
    assert.equal(kind, 'unify');
    assert.equal(input.resolveNames, true);
    const def = dramaTask({ kind, input });
    assert.deepEqual(def.schema.required, ['summary', 'aliases']);
    inputs.push(input.analyses[0].summary);
    active++;
    peak = Math.max(active, peak);
    await sleep(5);
    active--;
    return packet(verifyDrama(kind, input, { summary: '新一轮', aliases: { characters: [], looks: [], scenes: [] } }));
  });
  assert.equal(peak, 2);
  assert.equal(inputs.length, 6);
  assert.equal(inputs[0], '一轮0');
  assert.equal(inputs[1], '一轮9');
  assert.equal(row.progress.completed, 49);
  assert.equal(row.project.bible.scenes[0].episodes.length, 32);
});
