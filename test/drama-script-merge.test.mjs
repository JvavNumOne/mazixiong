import assert from 'node:assert/strict';
import test from 'node:test';
import { assetIds, sectionTimes, scriptLock, shotAssets } from '../public/drama/adaptation.js';
import { adaptation, mergeInfo, mergeScript, switchScript, assetsInUse, catalogSnapshot, catalogShot } from '../public/drama/production.js';
import { previewVodShot, continuousShot, videoBatch } from '../public/drama/output.js';
import { voicePlan } from '../public/drama/voices.js';

const profile = { provider: 'tencent', model: 'Vidu', version: 'q4-preview', mode: 'reference' };
const bounds = { min: 3, max: 16 };
function example() {
  const person = { name: '甲', identity: '角色', looks: ['当下', '少年'].map((period) => ({
    period, description: period, episodes: [1],
  })) };
  const scenes = ['花园', '老家'].map((name) => ({ name, episodes: [1], description: name }));
  const plan = [9, 6, 4, 5, 8].map((n, i) => [i, n, 0, [], [i * 10, i * 10 + 10]]);
  const e = {
    plan, scriptVersion: 2, k: 6, flags: ['j0', 'j1', 'j3', 'f2', 'f4', 'r2'],
    use: plan.map(() => 1), edits: { d3: { word: '字幕' }, f4: { shift: 1 } },
    joins: { 0: [0, 0.2], 1: [1, 0.4], 2: [0, 0.6], 3: [2, 0.4] },
    fxClips: [{ start: 18 }], music: 1,
    mod: Object.fromEntries(plan.map((_, i) => [i, {
      look: i === 2 ? 1 : 0, scene: i === 2 ? 3 : 2, others: [], feed: 0,
      take: 0, files: [{ filename: i + '.mp4' }], prompt: '原提示词' + i,
      opening: '开' + i, tail: '收' + i, action: '动作' + i, camera: '近景', sound: '鸟鸣',
      cuts: [{ action: '动作' + i, camera: '0—' + plan[i][1] + '秒，85毫米近景' }], dialogue: [{ speaker: '甲', line: '台词' + i }],
    }])),
  };
  return {
    bible: { characters: [person], scenes, chapters: { 1: { seconds: 32 } } }, ids: [0], ep: 0,
    images: [0, 1, 2, 3].map((i) => [{ filename: i + '.png' }]), descriptions: [], episodes: [e],
    voiceBank: [{ name: '甲', active: 0, periods: [{ period: '少年', active: 1 }],
      versions: [1, 2].map((n) => ({ file: { filename: n + '.mp3' } })) }],
  };
}

test('manual range branches without losing takes, original ranges, transitions, or absolute audio edits', () => {
  const s = example(), e = s.episodes[0], before = structuredClone(e);
  const cut = mergeScript(e, 1, 3, bounds);
  assert.deepEqual(e, before);
  assert.equal(cut.scriptVersion, 3);
  assert.equal(cut.k, 1);
  assert.deepEqual(cut.plan.map((a) => a[1]), [9, 15, 8]);
  assert.deepEqual(cut.plan[1], [1, 15, 0, [], [10, 40]]);
  assert.deepEqual(cut.use, [1, 0, 1]);
  assert.deepEqual(cut.mod[2], e.mod[4]);
  assert.deepEqual(cut.mod[0], e.mod[0]);
  assert.deepEqual(cut.joins, { 0: [0, 0.2], 1: [2, 0.4] });
  assert.deepEqual(cut.edits, { d3: { word: '字幕' }, f2: { shift: 1 } });
  assert.deepEqual(cut.fxClips, e.fxClips);
  assert.deepEqual(cut.flags, ['j0', 'j1', 'f2', 'r2']);
  const q = cut.mod[1];
  assert.equal(q.opening, '开1');
  assert.equal(q.tail, '收3');
  assert.equal(q.files, undefined);
  assert.equal(q.prompt, undefined);
  assert.deepEqual(q.dialogue.map((l) => l.line), ['台词1', '台词2', '台词3']);
  assert.deepEqual(sectionTimes(q).map((t) => [t.start, t.end, t.cut, t.line]), [[0,6,0,0],[6,10,1,1],[10,15,2,2]]);
  cut.mod[2].files[0].filename = 'new.mp4';
  q.cuts[0].action = '新动作';
  const restored = switchScript(JSON.parse(JSON.stringify(cut)), 2);
  assert.deepEqual(restored.mod, before.mod);
  assert.deepEqual(restored.joins, before.joins);
  assert.equal(mergeScript(restored, 1, 3, bounds).scriptVersion, 4);
});

test('repeated merge retains all intermediate bindings and uses the final scene for continuation', () => {
  const s = example(), e = s.episodes[0], assets = assetsInUse(s, 1);
  const partial = mergeScript(e, 2, 3, bounds);
  assert.equal(continuousShot(partial, 3), true);
  const cut = s.episodes[0] = mergeScript(partial, 1, 2, bounds);
  assert.deepEqual(scriptLock(cut, assets).visits, scriptLock(e, assets).visits);
  assert.deepEqual(cut.mod[1].sections.map((q) => q.seconds), [6, 4, 5]);
  assert.deepEqual(cut.mod[1].cuts.map((q) => q.camera), ['0—6秒，85毫米近景', '6—10秒，85毫米近景', '10—15秒，85毫米近景']);
  assert.deepEqual(assetIds(cut.mod[1]), [0, 2, 1, 3]);
  assert.deepEqual(shotAssets(cut.mod[1], assets), [0, 2, 1, 3]);
  for (const [i, key, ref, version] of catalogSnapshot(s).refs) {
    const q = catalogShot(s, i, key, version);
    assert.equal(q.look, ref.look);
    assert.equal(q.scene, ref.scene);
  }
});

test('locked clips, invalid ranges, model caps and discrete duration constraints refuse without mutation', () => {
  const e = example().episodes[0];
  e.mod[2].locked = true;
  assert.match(mergeInfo(e, 1, 3, bounds).problem, /锁定/);
  e.mod[2].locked = false;
  const copy = structuredClone(e);
  assert.throws(() => mergeScript(e, 1, 3, { max: 14 }), /超出上限 1 秒/);
  assert.throws(() => mergeScript(e, 1, 3, { ...bounds, durations: [4, 8, 16] }), /模型支持/);
  for (const [a, b] of [[1, 1], [-1, 2], [1, 9], [1.5, 3], [3, 2]]) assert.throws(() => mergeScript(e, a, b, bounds));
  assert.deepEqual(e, copy);
});

test('prompt requests, reference images and two period voices follow timed scenes after merging', async () => {
  const s = example(), e = s.episodes[0] = mergeScript(s.episodes[0], 1, 3, bounds);
  const ai = adaptation(s, { title: '例', episodes: [{}], chapterText: ['回忆。'] }, {
    async call(kind, input) {
      assert.equal(kind, 'prompts');
      assert.deepEqual(input.shots.map((q) => q.number), [2]);
      assert.match(input.shots[0].sections[1], /6–10 秒.*少年.*老家.*镜头 2.*对白 2/);
      return { result: { prompts: [{ number: 2, prompt: '完整的段内提示词' }] }, model: 'test' };
    },
    async checkpoint() {},
  });
  await ai.prompts(0);
  assert.equal(e.k, 2);
  const preview = previewVodShot(s, 1, profile);
  assert.deepEqual(preview.files.filter((v) => !v.tail).map((v) => v.id), [0, 2, 1, 3]);
  assert.deepEqual(voicePlan(s, e.mod[1], profile).refs.map((r) => r.version), [1, 2]);
  assert.match(preview.prompt, /6–10秒的甲仅参考音频2/);
  assert.match(preview.prompt, /10–15 秒.*当下.*花园/);
  assert.deepEqual(videoBatch(s, profile).indices, [1]);
});
