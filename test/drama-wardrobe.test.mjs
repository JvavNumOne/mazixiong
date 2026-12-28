import assert from 'node:assert/strict';
import { test } from 'node:test';
import { restyle } from '../apps/drama-wardrobe.mjs';
import { verifyDrama } from '../apps/drama.mjs';
import { seriesAssets } from '../public/drama/adaptation.js';
import { adaptation, undoOrganization } from '../public/drama/production.js';

function fixture() {
  const bible = {
    characters: [
      {
        name: '甲',
        identity: '前两章受伤',
        looks: ['童年', '青年雨前', '青年雨后', '青年礼服'].map((period) => ({
          period,
          description: period,
          episodes: [1],
        })),
      },
      { name: '乙', identity: '青年', looks: [{ period: '工作服', description: '外套', episodes: [1] }] },
    ],
    scenes: [{ name: '书房', description: '木桌', episodes: [1] }],
    chapters: { 1: { synopsis: '旧梗概' } },
  };
  const list = seriesAssets(bible);
  const state = {
    bible,
    ids: [0],
    asset: 2,
    priorAssets: {},
    images: list.map(() => []),
    refs: list.map(() => 0),
    descriptions: list.map((v) => v.description),
    episodes: [
      {
        plan: [
          [0, 5, 0, [], [0, 3]],
          [1, 5, 0, [], [3, 6]],
        ],
        k: 2,
        mod: {
          0: { look: 1, others: [2, 4], scene: 5, action: '推门', aiPrompt: '旧版' },
          1: { look: 3, others: [], scene: 5, action: '进门' },
        },
      },
    ],
  };
  const data = {
    looks: bible.characters
      .flatMap((p) => p.looks)
      .map((v, i) => ({ ids: [i + 1], period: v.period, description: '静态' + i })),
    merges: [{ ids: [2, 3], reason: '同衣' }],
    cues: list.slice(0, 5).map((_, i) => ({ id: i + 1, detail: '表演' + i })),
    chapters: [
      {
        number: 1,
        synopsis: '进入书房',
        beats: [
          { start: 0, end: 3, detail: '开门' },
          { start: 3, end: 6, detail: '见到手稿' },
        ],
      },
    ],
  };
  return { state, data };
}
test('wardrobe keeps age and real costume changes, maps references and passes only matching beats to prompts', async () => {
  const { state, data } = fixture();
  const { state: s } = await restyle(state, data);
  assert.deepEqual(
    s.bible.characters[0].looks.map((v) => v.period),
    ['童年', '青年雨前', '青年礼服'],
  );
  assert.equal(s.descriptions[1], '静态1');
  assert.deepEqual(
    s.bible.characters[0].looks[1].cues.map((v) => v.detail),
    ['表演1', '表演2'],
  );
  assert.equal(s.asset, 1);
  assert.deepEqual(s.episodes[0].mod[0].others, [3]);
  assert.equal(s.episodes[0].mod[0].scene, 4);
  assert.equal(state.episodes[0].mod[0].scene, 5);
  const call = async (kind, { shots }) => {
    assert.equal(kind, 'prompts');
    assert.deepEqual(
      shots.map((v) => v.performance),
      [['开门'], ['见到手稿']],
    );
    assert.equal(shots[0].assets[0].description, '静态1');
    return { result: { prompts: shots.map(({ number }) => ({ number, prompt: '镜头' + number })) }, model: 'test' };
  };
  await adaptation(
    s,
    { chapterText: ['开门并见手稿'], episodes: [{ title: '一' }] },
    { call, checkpoint: async () => {} },
  ).prompts(0);
  await undoOrganization(s);
  assert.equal(s.episodes[0].mod[0].scene, 5);
  assert.equal(s.episodes[0].mod[0].aiPrompt, '镜头1');
});
test('wardrobe rejects incomplete, protected and cross-character changes; continuity drops fabricated evidence', async () => {
  const { state, data } = fixture();
  await assert.rejects(restyle(state, { ...data, cues: data.cues.slice(1) }));
  await assert.rejects(restyle(state, { ...data, merges: [{ ids: [1, 5] }] }));
  state.images[1].push({ id: 1 });
  await assert.rejects(restyle(state, data));
  const input = { chapters: [{ number: 1, units: [{ unit: 1, text: '他穿白衫。' }] }] };
  const result = {
    chapters: [
      {
        number: 1,
        synopsis: '白衫',
        beats: [{ unit: 1, detail: '进门' }],
        costumes: [
          { person: '甲', quote: '白衫' },
          { person: '甲', quote: '大衣' },
        ],
      },
    ],
  };
  assert.equal(verifyDrama('continuity', input, result).chapters[0].costumes.length, 1);
  result.chapters[0].beats[0].unit = 2;
  assert.throws(() => verifyDrama('continuity', input, result));
});
test('whole-book review returns its summary without requiring individual shots', () => {
  const result = { summary: '全书概述' };
  assert.deepEqual(verifyDrama('seriesReview', { chapters: [{ number: 1, synopsis: '全书概述' }] }, result), result);
});
