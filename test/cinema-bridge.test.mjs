import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { planJob, runJob } from '../apps/drama-runner.mjs';
import { dramaTask, verifyDrama } from '../apps/drama.mjs';
import { buildMovieProject, createMovieProject, unitDurations, unitName } from '../public/drama/cinema-bridge.js';
import { adaptation, mediaDefaults, episodeAssets, projectContext, referenceInput } from '../public/drama/production.js';
import { continuousShot, previousShot, movieVideoBatch, videoBatch } from '../public/drama/output.js';
import { fromBook } from '../public/drama/source.js';

function outline() {
  const quote = '小满在码头找到了那只信箱。';
  const prefix = '潮水上涨。'.repeat(2000);
  const scene = {
    number: 1, title: '潮水', location: '码头', act: 1, characters: ['小满'], chapters: [1],
    summary: '小满划船靠岸。她看见信箱。', seconds: 121, opening: '船靠近。', ending: '她抬手。', transition: '切至次日',
  };
  return {
    book: { id: 'book123', title: '石堤' }, workspace: 'local', minutes: 3,
    chapters: [{ id: 'ch1', title: '石桥', number: 1, text: prefix + quote + prefix }],
    scenes: [scene, { ...scene, number: 2, act: 2, title: '来信', seconds: 59, summary: '小满打开信箱。' }],
    plan: { title: '潮汐', logline: '寻找来信。', theme: '乡愁' },
    archive: { 1: { facts: [
      { name: '小满', type: '人物', quote, start: prefix.length, end: prefix.length + quote.length, detail: '十七岁' },
    ] } },
  };
}

test('movie units preserve full timing and source evidence without duplicating a long novel', () => {
  for (const length of [30, 60, 120, 121, 235, 240, 241, 2700]) {
    const sizes = unitDurations(length);
    assert(sizes.every((s) => s >= 30 && s <= 120));
    assert.equal(sizes.reduce((sum, n) => sum + n, 0), length);
  }
  assert.throws(() => unitDurations(29));
  const input = outline();
  const { state, snapshot } = buildMovieProject(input);
  assert.equal(state.movie.seconds, 180);
  assert.deepEqual(state.movie.units.map((u) => u.offset), [0,61,121]);
  assert.deepEqual(state.episodes.map(e => e.goal), [61,60,59]);
  assert.equal(state.ratio, 1);
  assert.deepEqual(state.movie.units.map(unitName), ['第 01 场 · 1/2', '第 01 场 · 2/2', '第 02 场']);
  assert.equal(state.bible.characters[0].identity, '十七岁');
  assert.deepEqual(state.bible.characters[0].looks[0].episodes, [1,2,3]);
  assert.equal(episodeAssets(state, 0).length, 2);
  assert.match(referenceInput(state, episodeAssets(state, 0)[0]).prompt, /十七岁/);
  const [source] = state.movie.units[0].references;
  assert.equal(source.text, input.chapters[0].text.slice(source.start, source.end));
  assert(source.text.includes(input.archive[1].facts[0].quote));
  assert(source.text.length <= 470);
  const project = fromBook({ ...snapshot.originBook, chapters: [] }, snapshot, { manuscriptOnly: true });
  assert.deepEqual(project.available, [0,1,2]);
  assert.equal(projectContext(state, project).requirements.movie, true);
  assert.equal(project.chapterText[0], '船靠近。\n小满划船靠岸。');
  assert.equal(project.chapterText[1], '她看见信箱。\n她抬手。');
  assert(!JSON.stringify(snapshot).includes(input.chapters[0].text));
  assert.throws(() => buildMovieProject({ ...input, chapters: [] }), /第 1 章/);
});

test('same cut reopens without replacing progress and revised cuts are separate from the original drama', async () => {
  const sample = outline();
  const records = new Map([[sample.book.id, { drama: true }]]);
  const open = async (workspace, id) => {
    assert.equal(workspace, 'local');
    assert.match(id, /^snapshot\.[a-f0-9]{64}$/);
    return { state: records.get(id), save(state) { records.set(id, state); } };
  };
  const first = await createMovieProject(sample, open);
  records.get(first.id).locked = true;
  const again = await createMovieProject(structuredClone(sample), open);
  assert.equal(first.id, again.id);
  assert.equal(first.existing, false);
  assert.equal(again.existing, true);
  assert.equal(records.get(first.id).locked, true);
  const next = await createMovieProject({ ...sample, direction: '暖色光' }, open);
  assert.notEqual(next.id, first.id);
  assert.equal(records.size, 3);
  assert.deepEqual(records.get(sample.book.id), { drama: true });
});

test('script and prompt inputs carry only the cut, the selected chapter excerpts and the previous ending', async () => {
  const { state, snapshot } = buildMovieProject(outline());
  const project = fromBook({ ...snapshot.originBook, chapters: [] }, snapshot, { manuscriptOnly: true });
  const calls = [];
  const ai = adaptation(state, project, {
    checkpoint: async () => {},
    call: async (kind, input) => {
      const task = dramaTask({ kind, input });
      assert.match(task.instructions, /电影/);
      assert(!task.prompt.includes(outline().chapters[0].text));
      const unit = input.requirements.unit;
      assert.equal(unit.scene, 1);
      assert.match(unit.references[0].text, /找到了那只信箱/);
      calls.push([kind, unit.part]);
      let result;
      if (kind === 'script') {
        assert.equal(input.targetSeconds, unit.seconds);
        if (unit.part === 2) assert.equal(input.previous.ending, '船靠岸');
        result = { segments: [{
          seconds: unit.seconds, through: input.sources.length,
          scene: 2, cast: [1], connection: '独立', dialogue: [],
          action: '伸手', camera: '广角', opening: '船行', ending: '船靠岸', sound: '水声',
          cuts: [{ camera: '广角', action: '伸手', sound: '水声' }],
        }] };
      } else {
        assert.match(input.shots[0].connection, /承接同场/);
        result = { prompts: [{ number: 1, prompt: '横屏，水声，接上段动作。远景推至人物手部，焦点落到信箱。' }] };
      }
      verifyDrama(kind, input, result);
      return { result, model: 'mock' };
    },
  });
  await ai.script(0, 90);
  await ai.script(1, 90);
  await ai.prompts(1);
  assert.deepEqual(calls, [['script',1], ['script',2], ['prompts',2]]);
  assert.equal(state.episodes[1].mod[0].feed, 0);
  assert.match(state.episodes[1].mod[0].aiPrompt, /水声/);
});

function production() {
  const { state, snapshot } = buildMovieProject(outline());
  Object.assign(state, { locked: true, outputResolution: '1080P' });
  for (const [i, e] of state.episodes.entries()) {
    const shot = { aiPrompt: ['靠岸', '抬手', '开信'][i], look: 0, others: [], scene: 1, feed: 0, dialogue: [] };
    Object.assign(e, { plan: [[0,5]], k: 2, use: [0], mod: [shot] });
  }
  const profile = {
    ...mediaDefaults().video,
    workflow: JSON.stringify({ node: { class_type: 'Text', inputs: { text: '{{prompt}}', w: '{{width}}', h: '{{height}}' } } }),
  };
  return { state, snapshot, profile };
}

test('same scene may hand off a shot across adjacent units, never across a scene change', () => {
  const { state: s, profile } = production();
  s.ep = 1;
  assert.equal(previousShot(s, 0).episode, 0);
  assert(continuousShot(s.episodes[1], 0, s));
  assert.equal(previousShot({ ...s, ep: 2 }, 0), null);
  assert.equal(previousShot({ ...s, movie: undefined }, 0), null);
  const first = { ...profile, mode: 'first', provider: 'test' };
  assert.match(videoBatch(s, first).blocked[0].error, /上一单元/);
  s.images[0] = [{ filename: 'reference.png' }];
  assert.equal(movieVideoBatch(s, first).blocked.length, 0);
  s.episodes[0].mod[0].stale = true;
  assert.equal(movieVideoBatch(s, profile).blocked[0].episode, 0);
  s.episodes[1].mod[0].feed = 1;
  assert(!continuousShot(s.episodes[1], 0, s));
});

test('movie video preflight and runner resume across units with identical shot indices', async (t) => {
  const { state: s, snapshot, profile } = production();
  const workspace = randomUUID();
  const env = { LEAFDRAFT_CODEX_WORKSPACE: workspace, LEAFDRAFT_DRAMA_COMFY: profile.address };
  const row = { workspace_id: workspace, project: s, snapshot };
  const saved = s.episodes[2];
  Object.assign(saved.mod[0], { files: [{ filename: 'old.mp4' }], take: 0 });
  saved.use[0] = 1;
  const body = {
    action: 'movieClips', profile, concurrency: 3, source: { title: '石堤' },
    movieIndices: [{ episode: 0, indices: [0] }, { episode: 1, indices: [0] }],
  };
  const plan = (extra) => planJob(null, null, env, workspace, row, { ...body, ...extra });
  await assert.rejects(plan({ movieIndices: [...body.movieIndices].reverse() }), /清单/);
  s.episodes[1].mod[0].stale = true;
  await assert.rejects(plan(), /提示词/);
  s.episodes[1].mod[0].stale = false;
  Object.assign(row, await plan());
  assert.equal(row.spec.concurrency, 1);
  assert.equal(row.progress.total, 2);
  const log = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url).origin, profile.address);
    if (url.endsWith('/prompt')) {
      const { text, w, h } = JSON.parse(options.body).prompt.node.inputs;
      assert.deepEqual([w,h], [1920,1080]);
      log.push(text.slice(-2));
      return Response.json({ prompt_id: 'next' });
    }
    assert(url.endsWith('/history/next'));
    return Response.json({ next: { outputs: { node: { videos: [{ filename: 'new.mp4' }] } } } });
  });
  const update = async (progress, state, done) => {
    if (state && !done) {
      row.project = structuredClone(state);
      row.progress = structuredClone(progress);
      log.push('保存' + progress.completed);
      if (progress.completed === 1) throw new Error('pause');
    }
  };
  const run = () => runJob(row, { env, update, signal: AbortSignal.timeout(8000) });
  await assert.rejects(run(), /pause/);
  assert.deepEqual(log, ['靠岸','保存1']);
  await run();
  assert.deepEqual(log, ['靠岸','保存1','抬手','保存2']);
  assert.equal(row.project.episodes[2].mod[0].files[0].filename, 'old.mp4');
  assert.equal(row.progress.total, 2);
});
