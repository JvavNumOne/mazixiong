import test from 'node:test';
import assert from 'node:assert/strict';
import { planJob, runJob, resizeJob } from '../apps/drama-runner.mjs';
import { dramaTask, verifyDrama } from '../apps/drama.mjs';
import { applyOrganization, organizationTasks } from '../apps/drama-organize.mjs';
import { assetsInUse, catalogSnapshot, undoOrganization } from '../public/drama/production.js';
import { seriesAssets } from '../public/drama/adaptation.js';

const lookup = (name, period, description, n) => ({
  name,
  identity: '掌柜',
  looks: [{ period, description, episodes: [n] }],
});
const scene = (name, n) => ({ name, description: '柜台' + n, episodes: [n] });
const proposal = (...ids) => ({ ids, reason: '同一身份或地点' });
function makeProject() {
  const a = lookup('小兰', '少年', '红衣', 1);
  a.looks.push({ period: '少年', description: '红色外衣', episodes: [2] });
  const bible = {
    summary: '旧事',
    chapters: { 1: { number: 1, synopsis: '旧事', seconds: 60 } },
    characters: [a, lookup('兰掌柜', '成年', '蓝衣', 3), lookup('老李', '老年', '布衣', 1)],
    scenes: [scene('铺子·白日', 1), scene('店内·上午', 3), scene('铺子·雨夜', 4)],
  };
  const assets = seriesAssets(bible);
  return {
    bible,
    configured: true,
    imported: true,
    ids: [0],
    ep: 0,
    asset: 5,
    voices: { 0: 1, 1: 1, 2: 2 },
    episodes: [{ plan: [[]], mod: { 0: { look: 1, others: [2, 3], scene: 5, files: ['video.mp4'], dialogue: [] } } }],
    images: assets.map(() => []),
    refs: assets.map(() => 0),
    descriptions: assets.map((a) => a.description),
    priorAssets: {},
  };
}
const suggestions = {
  people: { merges: [proposal(1, 2)], featured: [2] },
  scenes: { merges: [proposal(1, 2)], featured: [] },
  looks: { merges: [proposal(1, 2)], featured: [] },
};
test('organizing uses only the existing catalog, resumes missing requests and restores bindings without changing media', async () => {
  const project = makeProject(),
    before = catalogSnapshot(project),
    row = { project, workspace_id: 'owner', snapshot: true };
  const calls = [];
  let fail = true;
  const models = {
    select: async () => ({ revision: 'pinned', status: { mode: 'live', model: 'model' } }),
    prepare: async () => async (request) => {
      const { kind, input } = request;
      assert.equal(kind, 'organize');
      assert(!Object.hasOwn(input, 'chapters'));
      assert(!Object.hasOwn(input, 'snapshot'));
      assert(!dramaTask(request).prompt.includes('video.mp4'));
      calls.push(input.scope);
      if (input.scope === 'scenes' && fail) throw Error('interrupted');
      return { result: verifyDrama(kind, input, suggestions[input.scope]) };
    },
  };
  Object.assign(
    row,
    await planJob(null, models, {}, 'owner', row, { action: 'organize', source: { title: '书' }, concurrency: 4 }),
  );
  const opts = {
    models,
    signal: new AbortController().signal,
    update: async (p, state) => {
      row.progress = structuredClone(p);
      if (state) row.project = structuredClone(state);
    },
  };
  await assert.rejects(runJob(structuredClone(row), opts), /interrupted/);
  assert.equal(row.progress.completed, 2);
  assert.deepEqual(catalogSnapshot(row.project), before);
  fail = false;
  resizeJob(row, row, 1);
  assert.equal(row.progress.remaining, 1);
  await runJob(structuredClone(row), opts);
  assert.equal(row.progress.completed, 3);
  assert.equal(calls.filter((k) => k === 'people').length, 1);
  assert.equal(calls.filter((k) => k === 'looks').length, 1);
  const s = JSON.parse(JSON.stringify(row.project));
  assert.equal(s.bible.characters.length, 2);
  assert.deepEqual(s.bible.characters[0].aliases, ['兰掌柜']);
  assert.equal(s.bible.characters[0].featured, true);
  assert.deepEqual(
    s.bible.characters[0].looks.map((v) => v.period),
    ['少年', '成年'],
  );
  assert.deepEqual(s.bible.characters[0].looks[0].episodes, [1, 2]);
  assert.equal(s.bible.scenes.length, 2);
  assert.equal(assetsInUse(s, 3)[3].label, '店内·上午');
  assert.equal(assetsInUse(s, 3)[3].description, '柜台3');
  assert.deepEqual(s.episodes[0].mod[0], { look: 0, others: [1, 2], scene: 3, files: ['video.mp4'], dialogue: [] });
  assert.equal(s.voices[1], 2);
  const edited = structuredClone(s);
  edited.descriptions[0] = '个人修改';
  await assert.rejects(undoOrganization(edited), /未覆盖/);
  assert.equal(edited.descriptions[0], '个人修改');
  await undoOrganization(s);
  assert.deepEqual(catalogSnapshot(s), before);
  assert.equal(s.asset, 5);
});
test('catalog merges and undo keep earlier script versions bound to the right assets', async () => {
  const s = makeProject(), e = s.episodes[0];
  e.scriptVersion = 2;
  e.scriptHistory = [{ scriptVersion: 1, plan: [[]],
    mod: { 0: { look: 2, others: [3], scene: 6, files: ['older.mp4'] } } }];
  const before = structuredClone(e);
  await applyOrganization(s, organizationTasks(s, '书'), {
    people0: suggestions.people, scenes0: suggestions.scenes, looks0: suggestions.looks,
  });
  assert.deepEqual(e.scriptHistory[0].mod[0], { look: 1, others: [2], scene: 4, files: ['older.mp4'] });
  await undoOrganization(s);
  assert.deepEqual(e, before);
});

test('different periods, different lighting, unknown IDs, voice conflicts and existing images are protected', async () => {
  const s = makeProject();
  s.voices[1] = 3;
  s.images[0] = ['kept'];
  const tasks = organizationTasks(s, '书');
  const result = {
    people0: suggestions.people,
    scenes0: { merges: [proposal(1, 3)], featured: [] },
    looks0: { merges: [proposal(1, 3), proposal(1, 2)], featured: [] },
  };
  await applyOrganization(s, tasks, result);
  assert.equal(s.bible.characters.length, 3);
  assert.equal(s.bible.scenes.length, 3);
  assert.equal(s.bible.characters[0].looks.length, 2);
  assert.deepEqual(s.images[0], ['kept']);
  const filtered = verifyDrama('organize', tasks[0].input, {
    merges: [proposal(1, 333), proposal(2, 2), proposal(1, 2), proposal(2, 3)],
    featured: [2, 2, 999],
  });
  assert.deepEqual(filtered, suggestions.people);
});
