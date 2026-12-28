import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFilmPlan } from '../apps/drama-export.mjs';
import { renderGraph } from '../apps/drama-render.mjs';
import { captionRuns, renderFps, musicBed, seamAt, transitionFrames } from '../public/drama/render-plan.js';
import { sr } from '../public/drama/sound.js';

const workspace = 'local',
  book = 'book';
function fixture() {
  const video = { type: 'drama', book, workspace, filename: 'a'.repeat(64) + '.mp4' };
  const audio = { ...video, filename: 'b'.repeat(64) + '.mp3' };
  const durations = [9, 13, 10, 13, 13, 9, 8, 7, 6, 6, 7, 7, 7, 5];
  const episode = {
    plan: durations.map((d, i) => [i, d]),
    mod: durations.map(() => ({ files: [video], take: 0 })),
    joins: { 0: [1, 0.4], 1: [2, 0.6] },
    mutes: [],
    level: 28,
    duck: 10,
    sub: 1,
    music: 0,
    soundLibrary: [{ kind: 'fx', seconds: 2, id: 'door', file: audio }],
    fxClips: [{ id: 'x', sound: 'door', start: 119, offset: 0.5, volume: 80 }],
  };
  const row = { episode, ratio: 0, outputResolution: '720P', revision: 3 };
  const body = {
    episode: 0,
    revision: 3,
    items: durations.map((seconds) => ({ file: video.filename, seconds, join: [0, 0.4] })),
    lines: [{ j: 0, at: 1, len: 2, subtitle: '灯亮了。', subAt: 0.9, subEnd: 2.3 }],
  };
  return { row, body };
}
test('export snapshots current takes, per-segment audio, trim and delivery, never mutating the edit', () => {
  const { row, body } = fixture();
  row.episode.mod[0].native = 0;
  const original = structuredClone(row);
  const plan = createFilmPlan(row, body, workspace, book);
  assert.deepEqual(row, original);
  assert.equal(plan.total, 120);
  assert.equal(plan.format.width, 720);
  assert.equal(plan.shots[0].native, false);
  assert.equal(plan.shots[1].native, true);
  assert.equal(plan.lines.length, 0);
  assert.equal(plan.cues.length, 1);
  assert.equal(plan.tracks[0].length, 1);
  assert.equal(plan.tracks[0].offset, 0.5);
  row.episode.joins[0][0] = 0;
  assert.equal(plan.shots[0].join[0], 1);
  const graph = renderGraph(
    plan,
    plan.shots.map((_, i) => ({ audio: i >= 2 })),
    true,
    false,
  );
  assert.match(graph, /xfade=transition=fade/);
  assert.match(graph, /fade=out/);
  assert.match(graph, /trim=end_frame=2880/);
  assert.match(graph, /atrim=end_sample=5292000/);
  assert.equal(graph.match(/anullsrc/g).length, 2);
  assert.doesNotMatch(graph, /overlay=/);
});
test('preview and export snap the same symmetrical transition to the frame grid', () => {
  assert.equal(renderFps, 24);
  assert.equal(transitionFrames([1, 0.4]), 5);
  assert.equal(seamAt([0, 0.4], 0), null);
  assert.equal(seamAt([1, 0.4], 0).mix, 0.5);
  assert.equal(seamAt([2, 0.4], 0).visibility, 0);
  assert.equal(seamAt([1, 0.4], -5 / 24), null);
  assert.equal(seamAt([1, 0.4], 3 / 24).mix, 0.8);
});
test('cue runs preserve gaps and overlaps using absolute half-open frame times', () => {
  const lines = [
    { subAt: 0.05, subEnd: 0.4, subtitle: '甲' },
    { subAt: 0.2, subEnd: 0.9, subtitle: '乙' },
  ];
  assert.deepEqual(captionRuns(lines, 1), [
    { index: -1, frames: 2 },
    { index: 0, frames: 8 },
    { index: 1, frames: 12 },
    { index: -1, frames: 2 },
  ]);
  assert.deepEqual(captionRuns([], 120), [{ index: -1, frames: 2880 }]);
});
test('the ducked built-in score has identical samples when preview starts mid-episode', () => {
  const spec = { total: 9, music: 0, level: 32, duck: 12, lines: [{ at: 2, len: 2 }] };
  const track = musicBed(spec),
    preview = musicBed(spec, 2, 5);
  assert.deepEqual(preview, track.slice(sr * 2, sr * 5));
  assert.ok(track.some((x) => Math.abs(x) > 0.015));
  assert.equal(
    musicBed({ ...spec, music: null }).every((x) => x === 0),
    true,
  );
});
test('track visibility and muting carry into the render graph', () => {
  const { row, body } = fixture();
  row.episode.mutes = [0, 1, 2, 4];
  row.episode.sub = 0;
  const spec = createFilmPlan(row, body, workspace, book);
  assert.equal(spec.delivery, 2);
  assert.equal(spec.bed, null);
  assert.equal(spec.tracks.length, 0);
  assert.equal(
    spec.shots.some((x) => x.native),
    false,
  );
});
test('stale revisions, foreign media, untrusted filter options and invalid layers fail closed', () => {
  for (const update of [
    ({ body }) => body.revision++,
    ({ row }) => (row.episode.mod[2].files[0].book = 'other'),
    ({ row }) => (row.episode.soundLibrary[0].file.workspace = 'other'),
    ({ body }) => (body.items[2].file = '../changed.mp4'),
    ({ body }) => (body.items[2].join = [1, '0.2,other']),
    ({ row }) => (row.episode.plan[3][1] = 0),
    ({ body }) => (body.lines[0].subEnd = 121),
    ({ row, body }) => {
      row.episode.sub = 0;
      body.layers = ['', ''];
    },
  ]) {
    const f = fixture();
    update(f);
    assert.throws(
      () => createFilmPlan(f.row, f.body, workspace, book),
      (e) => [400, 409].includes(e.statusCode),
    );
  }
});
