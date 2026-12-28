import test from 'node:test';
import assert from 'node:assert/strict';
import { observeOutput } from '../apps/drama-runner.mjs';
import { jobActivity } from '../public/drama/store.js';
import { callModel } from '../apps/model.mjs';
import { codexStatus } from '../server.mjs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const input = {
  title: '短剧', requirements: {}, maxSeconds: 16, minSeconds: 3, targetSeconds: 15,
  sources: [{ number: 1, text: '信。' }, { number: 2, text: '回忆。' }],
  assets: [{ id: 1, type: 'scene', label: '门口' }],
};
const unit = {
  seconds: 6, through: 1, scene: 1, cast: [], connection: '独立', opening: '起', ending: '收',
  action: '信上有 } ] [ \\" { " 符号', camera: '特写', sound: '海风', dialogue: [],
  cuts: [{ camera: '近景', action: '举信', sound: '风' }, { camera: '近景', action: '放手', sound: '纸' }],
};
const result = { segments: [unit, { ...unit, seconds: 9, through: 2 }] };
const epoch = Date.parse('2026-01-01T00:00:00Z');
function activity(stats, after = 0, lag = 0) {
  return jobActivity({ serverTime: new Date(epoch + after * 1000).toISOString(),
    workerAt: new Date(epoch + (after - lag) * 1000).toISOString(), progress: { remaining: 1 }, activity: [stats] });
}

test('fragment boundaries, escaped braces and completed drafts do not create fictitious saved steps', () => {
  const { stats, onDramaEvent } = observeOutput('script', input, () => epoch);
  onDramaEvent('accepted');
  assert.equal(activity(stats).fraction, null);
  const a = '{"segments" : [\n' + JSON.stringify(unit);
  for (const c of a.slice(0, -1)) onDramaEvent('delta', c);
  assert.equal(stats.units, 0);
  onDramaEvent('delta', '},');
  assert.equal(stats.units, 1);
  assert.equal(stats.cuts, 2);
  assert.equal(stats.through, 1);
  assert.equal(activity(stats).fraction, 6/15);
  assert.match(activity(stats).marker, /草稿 6 \/ 15 秒/);
  assert.equal(activity(stats, 59).quiet, false);
  assert.equal(activity(stats, 60).quiet, true);
  assert.equal(activity(stats, 60).lag, false);
  assert.equal(activity(stats, 60, 49).lag, true);
  assert.ok(!JSON.stringify(stats).includes('举信'));
  onDramaEvent('delta', JSON.stringify(result.segments[1]) + ']}');
  assert.equal(stats.units, 2);
  assert.equal(stats.cuts, 4);
  assert.equal(stats.seconds, 15);
  assert.equal(stats.completed, undefined);
  onDramaEvent('checking');
  assert.match(activity(stats).title, /校验/);
});

test('prompt counters do not infer progress on malformed or non-streaming provider responses', () => {
  const watcher = observeOutput('prompts', { shots: [{ number: 4 }, { number: 5 }] });
  watcher.onDramaEvent('delta', '{"prompts":[{"number":4,"prompt":"xx"},');
  assert.equal(watcher.stats.units, 1);
  assert.equal(jobActivity({ progress: {}, activity: [watcher.stats], serverTime: new Date().toISOString() }).fraction, 0.5);
  watcher.onDramaEvent('delta', '{broken}]');
  assert.equal(watcher.stats.units, 1);
  assert.equal(activity(observeOutput('script', input, () => epoch).stats, 100).fraction, null);
});

test('account model stream delivers counters while the original verified response is still pending', async () => {
  const watcher = observeOutput('script', input);
  let seen = false;
  const personal = {
    status: { mode: 'live', model: 'fixture' },
    async *stream() {
      yield '{"segments":[' + JSON.stringify(unit) + ',';
      seen = watcher.stats.units === 1;
      yield JSON.stringify(result.segments[1]) + ']}';
    },
  };
  const reply = await callModel('drama', { kind: 'script', input }, { personal, onDramaEvent: watcher.onDramaEvent });
  assert.ok(seen);
  assert.deepEqual(reply.result, result);
  assert.equal(watcher.stats.stage, 'checking');
});

test('Codex answer deltas with or without phase are counted once, commentary is ignored', async (t) => {
  const path = await mkdtemp(join(tmpdir(), 'drama-progress-'));
  const bin = join(path, 'fixture.mjs');
  const prev = process.env.CODEX_BIN;
  t.after(async () => {
    if (prev) process.env.CODEX_BIN = prev;
    else delete process.env.CODEX_BIN;
    await rm(path, { recursive: true, force: true });
  });
  process.env.CODEX_BIN = bin;
  for (const phase of ['final_answer', null]) {
    const text = JSON.stringify(result);
    const cli = [
      '#!/usr/bin/env node',
      "import { createInterface } from 'node:readline';",
      "const answer = " + JSON.stringify(text) + ";",
      "const write = v => console.log(JSON.stringify(v));",
      "const send = (method,params) => write({method, params:{threadId:'t',...params}});",
      "for await (const line of createInterface({input:process.stdin})) {",
      "const {method,id} = JSON.parse(line); if (id===undefined) continue;",
      "write({id, result:{account:{type:'chatgpt'},config:{},modelProvider:'openai',thread:{id:'t'},turn:{id:'r'}}});",
      "if (method!=='turn/start') continue;",
      "send('turn/started',{turn:{id:'r'}});",
      "send('item/started',{item:{id:'c',type:'agentMessage',phase:'commentary'}});",
      "send('item/agentMessage/delta',{itemId:'c',delta:'ignored'});",
      "const item={id:'a',type:'agentMessage',phase:" + JSON.stringify(phase) + "};",
      "send('item/started',{item});",
      "for (let i=0;i<answer.length;i+=23) send('item/agentMessage/delta',{itemId:'a',delta:answer.slice(i,i+23)});",
      "send('item/completed',{item:{...item,text:answer}});",
      "send('turn/completed',{turn:{id:'r',status:'completed'}});",
      "}",
    ].join('\n');
    await writeFile(bin, cli, { mode: 0o700 });
    const { stats, onDramaEvent } = observeOutput('script', input);
    const reply = await callModel('drama', { kind: 'script', input }, {
      personal: { status: codexStatus, localCodex: true }, onDramaEvent, signal: AbortSignal.timeout(5000),
    });
    assert.equal(stats.units, 2);
    assert.equal(stats.chars, text.length);
    assert.deepEqual(reply.result, result);
  }
});
