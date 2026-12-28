import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timeAt, timeText, editInterval, lanesFor } from '../public/drama/mix-timeline.js';
import { musicName, placeEffect, audioClips, gainAt } from '../public/drama/mix-library.js';
import { captionConfig, frameBox } from '../public/drama/caption-box.js';
import { prepareMix } from '../apps/drama-audio.mjs';

test('timeline maps clicks relative to the scrolled track and clamps both ends', () => {
  assert.equal(timeAt(250, -50, 1200, 120), 30);
  assert.equal(timeAt(100, 140, 800, 120), 0);
  assert.equal(timeAt(1000, 140, 800, 120), 120);
  assert.equal(timeText(102.4), '01:42.40');
  assert.equal(timeText(59.999), '01:00.00');
});
test('cue edits snap by either edge, respect shot bounds and preserve minimum length', () => {
  const clip = { start: 4, length: 2, min: 2, max: 8, minLength: 0.25 };
  assert.equal(editInterval(clip, 'move', 0.89, [5], 0.2).start, 5);
  assert.equal(editInterval(clip, 'move', 0.89, [7], 0.2).start, 5);
  assert.equal(editInterval(clip, 'move', 0.89, [5], 0).start, 4.89);
  assert.equal(editInterval(clip, 'move', 5, [], 0).start, 6);
  assert.equal(editInterval(clip, 'left', -5, [], 0).start, 2);
  assert.equal(editInterval(clip, 'right', -5, [], 0).length, 0.25);
});
test('sound trims retain the source position and bounded loops cannot overrun the episode', () => {
  const fx = { start: 2, length: 2, offset: 1, sourceLength: 4, max: 10, trimSource: true };
  assert.deepEqual(editInterval(fx, 'left', 0.3, [], 0), { start: 2.3, offset: 1.3, length: 1.7 });
  assert.equal(editInterval(fx, 'left', -5, [], 0).start, 1);
  assert.equal(editInterval(fx, 'right', 6, [], 0).length, 3);
  const loop = { start: 1, length: 4, loop: true, max: 10 };
  assert.equal(editInterval(loop, 'move', 8, [], 0).start, 6);
  assert.equal(editInterval({ ...loop, length: 9 }, 'move', 2, [], 0).length, 7);
});
test('subtitle layout follows the video rather than the player, including older projects', () => {
  assert.deepEqual(frameBox(400, 320, 9 / 16), { width: 180, height: 320, left: 110, top: 0 });
  assert.deepEqual(frameBox(320, 400, 16 / 9), { width: 320, height: 180, left: 0, top: 110 });
  assert.deepEqual(captionConfig({ pos: 1 }), { style: 'film', bottom: 21, width: 86, size: 100 });
  assert.equal(captionConfig({ captionWidth: 120, captionStyle: 'unknown' }).width, 96);
});
test('one effect is reusable with independent edits and overlapping placements have distinct lanes', () => {
  const sound = { kind: 'fx', id: 'door', seconds: 4 };
  const e = { soundLibrary: [sound] };
  const a = placeEffect(e, sound, 4, 10);
  const b = placeEffect(e, sound, 7, 10);
  assert.notEqual(a.id, b.id);
  a.volume = 30;
  const clips = audioClips(e, 10);
  assert.equal(clips[1].volume, 85);
  assert.equal(clips[1].length, 3);
  assert.equal(lanesFor(clips).length, 2);
  b.start = 8;
  assert.equal(lanesFor(audioClips(e, 10)).length, 1);
});
test('music loops by default, fades and ducks only around speech', () => {
  const track = { kind: 'music', id: 'bg', name: '雨', seconds: 5 };
  const e = { soundLibrary: [track], level: 50, music: 'bg' };
  const [clip] = audioClips(e, 30);
  assert.equal(musicName(e), '雨');
  assert.equal(clip.length, 30);
  const lines = [{ at: 4, len: 3 }];
  assert.equal(gainAt(clip, 0, 10, lines), 0);
  assert.equal(gainAt(clip, 3, 10, lines), 0.5);
  assert.equal(gainAt(clip, 5, 20, lines), 0.05);
  assert.equal(gainAt(clip, 9, 10, lines), 0.5);
  track.loop = false;
  assert.equal(audioClips(e, 30)[0].length, 5);
});
test('mix endpoint rejects short and misaligned stereo PCM before running an encoder', async () => {
  for (const size of [0, 8816, 8821]) await assert.rejects(prepareMix({}, Buffer.alloc(size)), /5 分钟/);
});
