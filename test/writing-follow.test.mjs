import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTick } from 'node:timers/promises';
import { writingFollow } from '../public/writing-follow.js';
import { events } from '../public/cloud.js';

test('a reload follows a previously live chapter, never a different book or a manual selection', () => {
  const values = new Map();
  const storage = {
    setItem: (k, v) => values.set(k, v), getItem: k => values.get(k), removeItem: k => values.delete(k),
  };
  writingFollow(storage).record('book', 'ch100');
  const reloaded = writingFollow(storage);
  assert.ok(reloaded.watching('book', 'ch100'));
  assert.ok(!reloaded.watching('other', 'ch100'));
  assert.ok(!reloaded.watching('book', 'ch22'));
  reloaded.record('book', 'ch224');
  assert.ok(!reloaded.watching('book', 'ch100'));
  assert.ok(reloaded.watching('book', 'ch224'));
  reloaded.record('book', null);
  assert.ok(!writingFollow(storage).watching('book', 'ch224'));
});

test('an idle event connection resumes after the last packet without starting a second writing job', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [], seen = [];
  const frame = id => new TextEncoder().encode('id: ' + id + '\ndata: {"i":' + id + '}\n\n');
  let controller;
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    calls.push(path);
    if (calls.length === 1) return new Response(new ReadableStream({
      start(stream) {
        controller = stream;
        stream.enqueue(frame(42));
        options.signal.addEventListener('abort', () => stream.error(options.signal.reason));
      },
    }));
    if (calls.length === 2) return new Response(new ReadableStream({
      start(stream) { stream.enqueue(frame(42)); stream.enqueue(frame(43)); stream.close(); },
    }));
    return Response.json({ state: 'complete' });
  });
  const result = events('test', packet => seen.push(packet.i), new AbortController().signal, 41);
  await nextTick();
  t.mock.timers.tick(45_000);
  controller.enqueue(new TextEncoder().encode(': heartbeat\n\n'));
  await nextTick();
  t.mock.timers.tick(20_000);
  await nextTick();
  assert.equal(calls.length, 1);
  t.mock.timers.tick(41_000);
  await nextTick();
  t.mock.timers.tick(1_100);
  await nextTick();
  assert.equal((await result).state, 'complete');
  assert.deepEqual(seen, [42, 43]);
  assert.deepEqual(calls, [
    '/api/v1/writing-runs/test/events?after=41',
    '/api/v1/writing-runs/test/events?after=42',
    '/api/v1/writing-runs/test',
  ]);
});
