import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { voicePlan, bindVoice, roleName, voiceFor, voiceError, voiceCost, selectVoice, voiceSelection } from '../public/drama/voices.js';
import { existingRecordings, sampleWindow } from '../public/drama/voice-editor.js';
import { envelope } from '../public/drama/voice-player.js';
import { videoBatch, previewVodShot } from '../public/drama/output.js';
import { generateRemote, saveProviders } from '../apps/drama-cloud.mjs';
import { planJob } from '../apps/drama-runner.mjs';
import { terminalMediaError } from '../public/drama/production.js';
import { prepareVoice } from '../apps/drama-audio.mjs';
import { mpsFetch } from '../apps/model-transport.mjs';
import { saveMediaFile, readMediaFile } from '../apps/drama-files.mjs';
const p = {
  provider: 'tencent',
  model: 'Vidu',
  version: 'q4-preview',
  mode: 'reference',
  audio: 'auto',
  region: 'ap-guangzhou',
  subAppId: 1234,
  max: 16,
};
const creds = JSON.stringify({ secretId: 'test-id', secretKey: 'test-key' });
const file = (c) => ({ type: 'drama', filename: c.repeat(64) + '.mp3' });
const dialogue = ['林姐', '小周', '旁白', '小林', '邻居', '小周'].map((speaker, i) => ({ speaker, line: '对话' + i }));
function fixture() {
  const characters = ['小林', '小周', '邻居', '小王'].map((name) => ({
    name,
    looks: [{ period: '当下', episodes: [1] }],
    aliases: ['大人'],
  }));
  characters[0].aliases.push('林姐');
  const s = {
    ids: [0],
    ep: 0,
    index: 0,
    episodes: [{ plan: [[0, 6]], mod: [{ look: 0, others: [1, 2], scene: 4, dialogue, aiPrompt: '夕阳' }], use: [0] }],
    images: [[{}], [{}], [{}], [], [{}]],
    bible: { characters, scenes: [{ name: '客厅', episodes: [1] }] },
    descriptions: Array(5).fill('描述'),
  };
  bindVoice(s, '小周', { file: file('1') });
  bindVoice(s, '小林', { file: file('2') });
  bindVoice(s, '小林', { file: file('3') });
  return s;
}
test('voice references follow unique speaker names and aliases across costumes, versions and scenes', () => {
  const s = fixture(),
    shot = s.episodes[0].mod[0];
  assert.equal(roleName(s, '大人'), null);
  assert.equal(roleName(s, '旁白'), '');
  assert.equal(roleName(s, ' 林姐 '), '小林');
  const before = structuredClone(s);
  const plan = voicePlan(s, shot, p);
  assert.deepEqual(
    plan.refs.map((v) => v.file),
    [file('3'), file('1')],
  );
  assert.deepEqual(plan.missing, ['邻居']);
  assert.deepEqual(voicePlan(s, { ...shot, look: 10 }, p), plan);
  assert.deepEqual(voicePlan(s, { dialogue: [] }, p).refs, []);
  assert.deepEqual(previewVodShot(s, 0, p).voices, plan.refs);
  assert.deepEqual(videoBatch(s, p).rows[0].voice, plan);
  assert.deepEqual(s, before);
  voiceFor(s, '小林').active = 0;
  assert.deepEqual(voicePlan(s, shot, p).refs[0].file, file('2'));
  voiceFor(s, '小周').active = -1;
  assert.equal(voicePlan(s, shot, p).refs.length, 1);
});
test('period samples follow the pictured lead and supporting actors, including aliases, preview and whole-episode plans', () => {
  const s = fixture();
  const [lin, zhou] = s.bible.characters;
  lin.looks.unshift({ period: '少年', episodes: [1] });
  zhou.looks.push({ period: '少年', episodes: [1] });
  s.images = Array.from({ length: 7 }, () => [{}]);
  s.descriptions = Array(7).fill('造型');
  const e = s.episodes[0];
  const first = { ...e.mod[0], look: 0, others: [3], scene: 6 };
  const second = { ...first, look: 2, others: [1] };
  e.mod = [first, second];
  e.plan.push([1, 6]);
  selectVoice(voiceFor(s, '小林'), 0, '少年');
  bindVoice(s, '小周', { file: file('4') }, '少年');
  const before = structuredClone(s);
  const files = (q) => voicePlan(s, q, p).refs.map((v) => v.file);
  const young = [file('2'), file('4')];
  const adult = [file('3'), file('1')];
  assert.deepEqual(files(first), young);
  assert.deepEqual(files(second), adult);
  assert.deepEqual(files({ ...first, others: [1, 3] }), young);
  assert.deepEqual(files({ ...first, look: -1, others: [] }), adult);
  assert.deepEqual(previewVodShot(s, 0, p).voices.map((v) => v.file), young);
  assert.deepEqual(videoBatch(s, p).rows.map((row) => row.voice.refs.map((v) => v.file)), [young, adult]);
  assert.deepEqual(s, before);
  // Renumbering the catalog does not transfer a binding to a different person.
  s.bible.characters.reverse();
  assert.deepEqual(files({ ...first, look: 4, others: [3] }), young);
});
test('overrides can pin the default, opt out, rejoin inheritance or be the only binding without changing saved takes', () => {
  const s = fixture();
  const shot = s.episodes[0].mod[0];
  shot.files = [{ filename: 'original.mp4', voiceRefs: [{ name: '小林', version: 2 }] }];
  shot.take = 0;
  const episodes = structuredClone(s.episodes);
  const lin = voiceFor(s, '小林');
  selectVoice(lin, lin.active, '当下');
  selectVoice(lin, 0);
  assert.equal(voicePlan(s, shot, p).refs[0].version, 2);
  selectVoice(lin, -1, '当下');
  assert.deepEqual(voicePlan(s, shot, p).missing, ['小林', '邻居']);
  selectVoice(lin, undefined, '当下');
  assert.equal(voicePlan(s, shot, p).refs[0].version, 1);
  assert.equal(lin.periods, undefined);
  bindVoice(s, '邻居', { file: file('a') }, '当下');
  const neighbor = voiceFor(s, '邻居');
  assert.equal(voiceSelection(neighbor).active, -1);
  assert.equal(voiceSelection(neighbor, '当下').active, 0);
  assert.equal(voicePlan(s, shot, p).refs.length, 3);
  assert.equal(voicePlan(s, { ...shot, others: [1] }, p).refs.length, 2);
  assert.throws(() => bindVoice(s, '小林', { file: file('b') }, '不存在'), /造型/);
  assert.throws(() => selectVoice(lin, 90, '当下'), /版本/);
  assert.equal(lin.versions.length, 2);
  assert.deepEqual(s.episodes, episodes);
  assert.deepEqual(voicePlan(JSON.parse(JSON.stringify(s)), shot, p), voicePlan(s, shot, p));
});
test('unavailable modes and a fourth voice block before billing, including batch, without touching completed takes', () => {
  const s = fixture(),
    e = s.episodes[0],
    q = e.mod[0];
  for (const profile of [{ ...p, mode: 'first' }, { ...p, audio: 'Disabled' }, { ...p, provider: 'ark' }, {}])
    assert.match(videoBatch(s, profile).blocked[0].error, /Vidu/);
  bindVoice(s, '邻居', { file: file('4') });
  bindVoice(s, '小王', { file: file('5') });
  assert.equal(videoBatch(s, p).blocked.length, 0);
  q.dialogue = [...dialogue, { speaker: '小王', line: '走吧' }];
  assert.match(videoBatch(s, p).blocked[0].error, /3 条/);
  assert.match(voiceError(p, [{ file: { filename: 'tmp.mp4' } }]), /样音无效/);
  e.plan = Array.from({ length: 14 }, (_, i) => [i, 6]);
  e.mod = e.plan.map((_, i) => ({ ...q, files: [{ filename: i + '.mp4', type: 'drama' }], take: 0 }));
  const old = structuredClone(s);
  assert.equal(videoBatch(s, p).pending.length, 0);
  assert.equal(existingRecordings(s, '小林').length, 14);
  assert.deepEqual(s, old);
});
test('VOD transmits ordered MP3 references after the previous frame and pictures with native audio, no VoiceId', async () => {
  const s = fixture(),
    voices = voicePlan(s, { dialogue }, p).refs;
  const args = {
    kind: 'video',
    signal: new AbortController().signal,
    previous: 'tail',
    duration: 6,
    dialogue,
    voices,
    prompt: '雨停',
    refs: [
      { file: 'zhou', name: '小周' },
      { file: 'lin', name: '小林' },
    ],
    load: async (f) => new Blob([f], { type: 'image/jpeg' }),
    loadVoice: async (f) => new Blob([f.filename], { type: 'audio/mpeg' }),
    onQueued: () => {
      throw Error('captured');
    },
  };
  let submits = 0;
  const send = async (u, req) => {
    submits++;
    const body = JSON.parse(req.body);
    assert.equal(body.OutputConfig.AudioGeneration, 'Enabled');
    assert.deepEqual(
      body.FileInfos.map((x) => x.Category),
      ['Image', 'Image', 'Image', 'Audio', 'Audio'],
    );
    assert.deepEqual(
      body.FileInfos.map((x) => Buffer.from(x.Base64, 'base64').toString()),
      ['tail', 'zhou', 'lin', file('3').filename, file('1').filename],
    );
    assert(body.FileInfos.every((x) => x.Type === 'Base64' && x.Usage === 'Reference' && !x.VoiceId));
    assert.match(body.Prompt, /图3中的小林仅参考音频1.*图2中的小周仅参考音频2/);
    assert.match(body.Prompt, /对话0.*对话5/);
    return Response.json({ Response: { TaskId: 'test' } });
  };
  await assert.rejects(generateRemote(p, creds, args, send), /captured/);
  await assert.rejects(generateRemote({ ...p, audio: 'Disabled' }, creds, args, send), /开启原声/);
  await assert.rejects(generateRemote(p, creds, { ...args, voices: voices.concat(voices) }, send), /3 条/);
  await assert.rejects(
    generateRemote(p, creds, { ...args, loadVoice: async () => new Blob(['x'], { type: 'video/mp4' }) }, send),
    /音频/,
  );
  await assert.rejects(
    generateRemote(
      p,
      creds,
      {
        ...args,
        previous: null,
        refs: args.refs.slice(0, 1),
        load: async () => new Blob([Buffer.alloc(7 * 1024 * 1024)], { type: 'image/jpeg' }),
      },
      send,
    ),
    /7 MB/,
  );
  assert.equal(submits, 1);
});
test('MPS only designs a preview, writes its receipt before polling and never sends keys to download host', async () => {
  const calls = [];
  const args = {
    kind: 'voice',
    text: '风停了，咱们是不是也该出发了？',
    prompt: '柔和轻声',
    signal: new AbortController().signal,
    report() {},
    onQueued: (id) => calls.push(id),
  };
  const send = async (url, req) => {
    if (req.download) {
      assert(!req.headers);
      assert.equal(req.method, 'GET');
      calls.push('download');
      return new Response('sample', { status: calls.length === 4 ? 503 : 200 });
    }
    assert.equal(url, 'https://mps.tencentcloudapi.com/');
    assert.equal(req.headers['x-tc-version'], '2019-06-12');
    assert(!req.headers['x-tc-region']);
    assert.match(req.headers.authorization, /\/mps\/tc3_request/);
    calls.push(req.headers['x-tc-action']);
    if (calls.at(-1) === 'DesignVoiceAsync') {
      assert.deepEqual(JSON.parse(req.body), {
        Text: args.text,
        Prompt: args.prompt,
        ExtParam: JSON.stringify({ engine: 'minimax' }),
      });
      return Response.json({ Response: { ErrorCode: 0, TaskId: 'receipt' } });
    }
    assert.deepEqual(JSON.parse(req.body), { TaskId: 'receipt' });
    return Response.json({
      Response: {
        ErrorCode: 0,
        Status: 'success',
        VoiceId: 'temp',
        AudioUrl: 'https://test.cos.ap-nanjing.myqcloud.com/a.mp3?signature=hidden',
      },
    });
  };
  await assert.rejects(generateRemote(p, creds, args, send), /下载失败/);
  const bytes = await generateRemote(p, creds, { ...args, resumeId: 'receipt' }, send);
  assert.equal(bytes.toString(), 'sample');
  assert.deepEqual(calls, [
    'DesignVoiceAsync',
    'receipt',
    'DescribeDesignTask',
    'download',
    'DescribeDesignTask',
    'download',
  ]);
  await assert.rejects(
    generateRemote(p, creds, { ...args, resumeId: 'receipt' }, async () =>
      Response.json({ Response: { Status: 'fail', Msg: 'private' } }),
    ),
    (e) => terminalMediaError(e.message) && !e.message.includes('private'),
  );
  await assert.rejects(mpsFetch('https://example.org/', { method: 'POST' }));
  await assert.rejects(mpsFetch('https://mps.tencentcloudapi.com/', { method: 'GET' }));
});
test('sample preview uses real peaks from each time window, including the final sample and silence', () => {
  assert.deepEqual(envelope(new Float32Array([0, 0, -0.25, 0, 0, 1]), 3), [2, 18, 34]);
  assert.deepEqual(envelope(new Float32Array(12000), 4), [2, 2, 2, 2]);
});
test('voice editor trims mixed PCM and rejects silent, short or overlong samples before encoding', async () => {
  const mono = new Float32Array(24000 * 16).fill(0.2);
  const { pcm, wav } = sampleWindow(mono, 0.15, 4.15);
  assert.equal(pcm.byteLength, 24000 * 4 * 2);
  assert.equal(wav.size, pcm.byteLength + 44);
  for (const end of [2, 12, 17, NaN]) assert.throws(() => sampleWindow(mono, 0, end));
  assert.throws(() => sampleWindow(mono.fill(0), 0, 4), /静音/);
  await assert.rejects(prepareVoice({}, Buffer.alloc(24000 * 6)), /静音/);
  await assert.rejects(prepareVoice({}, Buffer.alloc(100)), /11.8/);
});
test('design uses the saved encrypted Tencent video profile without manuscript access, project media is private', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'voice-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ws = randomUUID(),
    env = { LEAFDRAFT_DRAMA_STORAGE: dir, LEAFDRAFT_CODEX_WORKSPACE: ws };
  const settings = await saveProviders(env, ws, {
    image: { provider: 'local' },
    video: { ...p, ...JSON.parse(creds) },
  });
  const s = fixture(),
    before = structuredClone(s);
  const voice = { name: '小林', text: '咱们改天再来好不好？今天太晚了。', prompt: '自然' };
  const plan = (name, revision = settings.video.revision, period) =>
    planJob(
      null,
      null,
      env,
      ws,
      { snapshot: true, project: s },
      { profile: { revision }, source: { title: '剧集' }, action: 'voice', voice: { ...voice, name, period } },
    );
  const { spec, progress } = await plan('小林');
  assert.equal(spec.voice.period, undefined);
  assert.equal((await plan('小林', undefined, '当下')).spec.voice.period, '当下');
  for (const bad of ['已删除', '', 1, null]) await assert.rejects(plan('小林', undefined, bad), /造型/);
  assert.equal(spec.voice.estimate, voiceCost(voice.text));
  assert.equal(progress.total, 1);
  assert(progress.remaining > 0);
  assert.equal(spec.media.revision, settings.video.revision);
  assert(!JSON.stringify(spec).includes('test-key'));
  assert.deepEqual(s, before);
  await assert.rejects(plan('大人'), /唯一/);
  await assert.rejects(plan('小林', 'stale'));
  const bytes = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(4500)]);
  const saved = await saveMediaFile(env, ws, 'one', bytes, 'voice');
  assert.equal((await readMediaFile(env, ws, 'one', saved)).type, 'audio/mpeg');
  await assert.rejects(readMediaFile(env, ws, 'two', saved));
  await assert.rejects(readMediaFile(env, randomUUID(), 'one', saved));
});
