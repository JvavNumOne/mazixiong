import test from 'node:test';
import assert from 'node:assert/strict';
import { episodeLibrary, reuseEpisodePictures } from '../public/drama/episode-library.js';
import { referenceBatch, referenceFile } from '../public/drama/adaptation.js';
import { assetsInUse, bindImage, imageTarget, runReferenceBatch } from '../public/drama/production.js';
import { shotReferences } from '../public/drama/output.js';

function project() {
  const old = { filename: 'shared.png' };
  const take = { filename: 'take.mp4' };
  const mod = { 0: { look: 0, scene: 2, others: [], files: [take], take: 0 } };
  const cut = { plan: [[0, 12]], mod, use: [1], flags: [], k: 6 };
  return {
    ep: 0, ids: [0, 1], images: [
      [{ filename: 'other-episode.png', referenceEpisode: 1 }],
      [old, { filename: 'first.png', referenceEpisode: 0 }, { filename: 'second.png', referenceEpisode: 1 }],
      [], [{ filename: 'stable.png' }], [{ filename: 'unrelated.png' }],
    ],
    refs: [1, 3, 0, 1, 1], descriptions: [],
    episodes: [{ ...cut, scriptHistory: [
      { plan: [[0, 9]], mod: { 0: { look: 1, scene: 3, others: [] } } },
    ] }, structuredClone(cut)],
    bible: {
      characters: [{ name: '陆沉', looks: [
        { period: '试剑礼陪练时期', episodes: [1, 2] },
        { period: '少年陪剑期', episodes: [1], archived: true },
      ] }],
      scenes: [
        { name: '马厩', episodes: [1, 2] }, { name: '旧马厩', episodes: [2], archived: true },
        { name: '旧山门', episodes: [2] },
      ],
    },
  };
}

function filmedFirst() {
  const s = project();
  s.images[0] = [{ filename: 'actor.png', referenceEpisode: 0 }];
  s.images[2] = [{ filename: 'old.png' }, { filename: 'scene.png', referenceEpisode: 0 }];
  s.refs[2] = 2;
  s.images[4] = [];
  s.refs[4] = 0;
  s.ep = 1;
  s.episodes[1] = { plan: [], mod: {}, flags: [], use: [] };
  return s;
}

test('a later episode reuses the filmed look and location without rewriting the original project', () => {
  const s = filmedFirst();
  const before = structuredClone(s);
  assert.deepEqual(referenceBatch(s).indices, [4]);
  const linked = episodeLibrary(s).groups.filter((g) => g.linked);
  assert.deepEqual(linked.map((g) => g.pictures[0].file.filename), ['actor.png', 'scene.png']);
  assert.equal(linked[1].pictures[0].version, 2);
  assert.equal(referenceFile(s.images[0], 1, s), s.images[0][0]);
  assert.deepEqual(s, before);
  s.episodes[1] = { plan: [[0, 9]], mod: { 0: { look: 0, scene: 2, others: [] } }, use: [], flags: [] };
  assert.deepEqual(referenceBatch(s).indices, []);
  const input = shotReferences(s.episodes[1].mod[0], assetsInUse(s, 2), s.images, 1, s);
  assert.deepEqual(input.map((r) => r.file.filename), ['actor.png', 'scene.png']);
  s.bible.scenes[0].versions = [{ name: '另一时期', episodes: [2] }];
  assert.equal(referenceFile(s.images[2], 1, s).filename, 'old.png');
  s.images[4] = [{ filename: 'other.png', referenceEpisode: 0 }];
  assert.equal(referenceFile(s.images[4], 1, s), undefined);
});

test('mixed batch only remakes the selected local pick, shares missing art, and resumes without duplicate work', async () => {
  const s = filmedFirst();
  const original = structuredClone(s.episodes[0]);
  const calls = [];
  const batch = { s, indices: [0, 4], list: assetsInUse(s, 2), concurrency: 2,
    imageVersions: referenceBatch(s).versions, imageScope: 'episode', persist() {},
    timer: { begin() {}, finish() {} }, signal: AbortSignal.timeout(1500),
    async generate(i) { calls.push(i); return { filename: 'new-' + i }; },
  };
  await runReferenceBatch(batch);
  await runReferenceBatch(batch);
  assert.deepEqual(calls, [0, 4]);
  assert.equal(referenceFile(s.images[0], 1, s).filename, 'new-0');
  assert.equal(referenceFile(s.images[0], 2, s).filename, 'actor.png');
  assert.equal(referenceFile(s.images[4], 2, s).filename, 'new-4');
  assert.equal(referenceFile(s.images[0], 0, s).filename, 'actor.png');
  assert.deepEqual(s.episodes[0], original);
  assert.deepEqual(referenceBatch(s).indices, []);
});

test('new shared defaults keep filmed shots, private picks and the exact original version in the library', () => {
  const s = filmedFirst();
  const original = structuredClone(s.episodes[0]);
  s.ids.push(2, 3);
  s.episodes.push({ plan: [] }, { plan: [] });
  bindImage(s, 2, { filename: 'private.png' }, 2);
  bindImage(s, 2, { filename: 'new-default.png' }, imageTarget(s, 2, 'series'));
  const picks = () => s.ids.map((ep) => referenceFile(s.images[2], ep, s)?.filename);
  assert.deepEqual(picks(), ['scene.png', 'new-default.png', 'private.png', 'new-default.png']);
  const group = episodeLibrary({ ...s, ep: 0 }).groups.find((g) => g.item.id === 3);
  assert.deepEqual(group.pictures.map((p) => p.version), [2, 1]);
  assert.deepEqual(s.episodes[0], original);
  bindImage(s, 2, s.images[2][2], imageTarget(s, 2, 'episode'));
  assert.deepEqual(picks(), ['scene.png', 'private.png', 'private.png', 'new-default.png']);
  bindImage(s, 2, s.images[2].at(-1), imageTarget(s, 2, 'series'));
  assert.deepEqual(picks(), ['scene.png', 'private.png', 'private.png', 'private.png']);
  assert.equal(s.images[2].at(-1).episodeOnly, undefined);
});

test('library includes old outfits and earlier cuts without adding unrelated images to the episode or paid batch', () => {
  const s = project();
  const before = structuredClone(s);
  const library = episodeLibrary(s);
  assert.equal(library.looks, 1);
  assert.equal(library.scenes, 1);
  assert.equal(library.missingLooks, 1);
  assert.equal(library.missingScenes, 1);
  assert.equal(library.unused, 2);
  assert.deepEqual(library.groups.flatMap((g) => g.pictures.map((p) => p.file.filename)),
    ['first.png', 'shared.png', 'stable.png']);
  assert.equal(library.groups[0].pictures[0].version, 2);
  assert.deepEqual(referenceBatch(s).indices, [0, 2]);
  assert.deepEqual(s, before);
});

test('reuse appends the exact chosen versions to the target slots only in this episode and preserves videos', () => {
  const s = project();
  const before = structuredClone(s);
  const [actor, place] = episodeLibrary(s).groups;
  reuseEpisodePictures(s, 0, [
    { ...actor.pictures[0], target: 1 }, { ...place.pictures[0], target: 3 },
  ]);
  assert.deepEqual(referenceBatch(s).indices, []);
  assert.deepEqual(s.refs, [2, 3, 1, 1, 1]);
  assert.equal(referenceFile(s.images[0], 0).filename, 'first.png');
  assert.equal(referenceFile(s.images[0], 1).filename, 'other-episode.png');
  assert.equal(referenceFile(s.images[2], 0).filename, 'stable.png');
  assert.equal(referenceFile(s.images[2], 1), undefined);
  assert.equal(referenceFile(s.images[2]), undefined);
  assert.deepEqual(s.images[1], before.images[1]);
  assert.deepEqual(s.images[3], before.images[3]);
  assert.deepEqual(s.episodes[1], before.episodes[1]);
  assert.deepEqual(s.episodes[0].mod, before.episodes[0].mod);
  assert.deepEqual(s.episodes[0].scriptHistory, before.episodes[0].scriptHistory);
  assert.equal(episodeLibrary(s).missing.length, 0);
});

test('an archived episode picture stays visible until reused, without adding an extra generation target', () => {
  const s = project();
  const library = episodeLibrary(s);
  assert.deepEqual(library.retained.map((v) => v.id), [2]);
  assert.deepEqual(referenceBatch(s).items.map((a) => a.id), [1, 3]);
  const other = { ...s, ep: 1 };
  assert.deepEqual(episodeLibrary(other).retained.map((v) => v.id), [2]);
  reuseEpisodePictures(s, 0, [{ ...library.groups[0].pictures[0], target: 1 }]);
  const next = episodeLibrary(s);
  assert.deepEqual(next.retained, []);
  assert.equal(next.unused, 1);
  assert.equal(next.groups.find((g) => g.item.id === 2).reused, true);
  assert.equal(episodeLibrary(other).retained.length, 1);
  assert.deepEqual(referenceBatch(s).indices, [2]);
});

test('reject duplicate, wrong-kind, out-of-scope and stale mappings before writing even the first choice', () => {
  const s = project();
  const before = structuredClone(s);
  const [actor, scene] = episodeLibrary(s).groups;
  const first = { ...actor.pictures[0], target: 1 };
  const next = { ...scene.pictures[0], target: 3 };
  for (const invalid of [first, { ...first, target: 3 }, { ...next, target: 4 }, { ...next, file: s.images[0][0] }]) {
    assert.throws(() => reuseEpisodePictures(s, 0, [first, invalid]));
  }
  assert.throws(() => reuseEpisodePictures(s, 1, [first]));
  assert.deepEqual(s, before);
  reuseEpisodePictures(s, 0, [first]);
  assert.throws(() => reuseEpisodePictures(s, 0, [first]));
});
