import test from 'node:test';
import assert from 'node:assert/strict';
import { dramaTask, verifyDrama } from '../apps/drama.mjs';
import { referenceBatch, referenceFile } from '../public/drama/adaptation.js';
import { adaptation, switchScript } from '../public/drama/production.js';

function series() {
  const ids = [0, 1, 2, 3, 4, 5];
  const episodes = [1, 2, 3, 4, 5, 6];
  const look = (period) => ({ period, episodes, description: period });
  const bible = {
    summary: '海边重逢',
    characters: [
      { name: '许乐', identity: '长发', looks: [look('青年'), { ...look('少年'), archived: true }, look('晚年')] },
      { name: '阿海', identity: '短发', looks: [look('日常')] },
      { name: '小宋', identity: '卷发', looks: [look('校服')] },
    ],
    scenes: ['海滩', '教室', '老家'].map((name) => ({ name, description: name, episodes })),
    chapters: Object.fromEntries(episodes.map((n) => [n, { synopsis: '相遇', seconds: 40 }])),
  };
  const shots = [[6, [1, 4]], [6, [4]], [7, [2]], [6, [1]]];
  const s = {
    ids, ep: 5, bible, images: Array.from({ length: 8 }, (_, id) => [{ filename: id + '.png' }]),
    voices: { 0: 2 }, descriptions: [], refs: Array(8).fill(1),
    episodes: ids.map((ep) => ({
      plan: shots.map((_, j) => [j, 10]), use: [1, 1, 1, 1], k: 6,
      mod: Object.fromEntries(shots.map(([scene, cast], j) => [j, {
        scene: scene - 1, look: cast[0] - 1, others: cast.slice(1).map((n) => n - 1), action: '剧情' + j,
        tail: '第' + (ep + 1) + '集尾帧', take: 0, files: [{ filename: ep + '-' + j + '.mp4' }],
      }])),
    })),
  };
  s.images[0].push({ referenceEpisode: 5, filename: 'episode6.png' });
  s.refs[0]++;
  const project = { title: '海边', episodes: ids.map(() => ({ title: '重逢' })), chapterText: ids.map(() => '重逢。') };
  const calls = [];
  const result = { segments: [[6, [4, 1]], [7, [2]], [6, [1]]].map(([scene, cast], i) => ({
    scene, cast, through: 1, seconds: i ? 13 : 14, connection: '独立',
    action: '回头', opening: '背影', ending: '挥手', camera: '中景', dialogue: [], sound: '风声',
    cuts: [{ action: '回头', camera: '中景', sound: '风声' }],
  })) };
  const ai = adaptation(s, project, {
    async call(kind, input) {
      calls.push({ input, task: dramaTask({ kind, input }) });
      return { result: verifyDrama(kind, input, result), model: 'test' };
    },
    async checkpoint() {},
  });
  return { s, ai, calls, shots: result.segments, current: s.episodes[5] };
}

test('episode six can change pacing while retaining archived looks, shared and local art, and the first five episodes', async () => {
  const { s, ai, calls, current } = series();
  const before = structuredClone(s);
  await ai.script(5, 16, 3);
  assert.equal(calls.length, 1);
  const { input, task } = calls[0];
  assert.equal(task.kind, 'script');
  assert.match(task.instructions, /lockedShots/);
  assert.deepEqual(input.assets.map((a) => a.id), [1, 2, 4, 6, 7]);
  assert.equal(input.previous.ending, '第5集尾帧');
  assert.equal(input.lockedShots.length, 4);
  assert.equal(input.minimumSegments, 3);
  assert.equal(current.plan.length, 3);
  assert.deepEqual(current.scriptHistory[0].mod, before.episodes[5].mod);
  assert.deepEqual(referenceBatch(s).items, referenceBatch(before).items);
  assert.equal(referenceBatch(s).missing.length, 0);
  assert.equal(referenceFile(s.images[0], 5).filename, 'episode6.png');
  assert.equal(referenceFile(s.images[0], 4).filename, '0.png');
  assert.deepEqual(s.episodes.slice(0, 5), before.episodes.slice(0, 5));
  for (const key of ['bible', 'voices', 'images', 'refs', 'descriptions']) assert.deepEqual(s[key], before[key]);
  assert.deepEqual(switchScript(current, 1).mod, before.episodes[5].mod);
});

test('a changed cast, missing role, scene swap or swapped costumes cannot replace the existing cut', async () => {
  for (const change of [
    (a) => a[0].cast.push(5),
    (a) => a[0].cast.pop(),
    (a) => { a[1].scene = 6; },
    (a) => { a[2].cast = [2]; },
    (a) => { a[0].cast = [1, 2, 4]; },
    (a) => { a[0].cast = [1]; a[2].cast = [1, 4]; },
  ]) {
    const { s, ai, shots } = series();
    change(shots);
    const before = structuredClone(s);
    await assert.rejects(ai.script(5, 16, 3), /已保留原版/);
    assert.deepEqual(s, before);
  }
});

test('same-location changes of period stay in order, and an impossible duration fails before a model call', async () => {
  const { s, ai, calls, current, shots } = series();
  current.mod[2].scene = 5;
  shots[1].scene = 6;
  const before = structuredClone(s);
  await assert.rejects(ai.script(5, 20, 20), /至少需要 3 段/);
  assert.equal(calls.length, 0);
  shots[0].cast = [4, 2];
  shots[1].cast = [1];
  await assert.rejects(ai.script(5, 16, 3), /已保留原版/);
  assert.deepEqual(s, before);
});

test('reselection requires an explicit draft and is never inherited by a later version', async () => {
  const { s, ai, current, calls, shots } = series();
  current.scriptDraft = { reselectAssets: true, custom: false };
  shots[1].cast = [5];
  const before = structuredClone(s);
  await ai.script(5, 16, 3);
  assert.equal(calls[0].input.lockedShots, undefined);
  assert.equal(current.mod[1].look, 4);
  assert.deepEqual(s.bible, before.bible);
  assert.deepEqual(s.images, before.images);
  assert.deepEqual(s.episodes.slice(0, 5), before.episodes.slice(0, 5));
  assert.equal(current.scriptDraft, undefined);
  assert.equal(current.scriptHistory[0].scriptDraft, undefined);
  await ai.script(5, 16, 3);
  assert.deepEqual(calls[1].input.assets.map((a) => a.id), [1, 4, 5, 6, 7]);
});
