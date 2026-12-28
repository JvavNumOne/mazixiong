import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { writeScript, referenceBatch, taskPlan, fitSeconds } from '../public/drama/adaptation.js';
import { applyVideoPreset, feeEstimate, videoBounds, videoError, vodPresets } from '../public/drama/vod.js';
import { projectVideo, continuationFee } from '../public/drama/vod.js';
import {
  bindImage,
  episodeAssets,
  assetsInUse,
  shotAssets,
  mediaDefaults,
  referenceInput,
  portraitLinks,
  imageGroups,
  runReferenceBatch,
  terminalMediaError,
} from '../public/drama/production.js';
import { planJob, runJob } from '../apps/drama-runner.mjs';
import {
  imageSize,
  projectFormat,
  resolutions,
  videoBatch,
  videoPrompt,
  previewVodShot,
  shotReferences,
  vodVideoInput,
} from '../public/drama/output.js';
import { mediaUrl } from '../public/drama/comfy.js';
import { mediaRoot, saveMediaFile, readMediaFile } from '../apps/drama-files.mjs';
import { generateRemote, mediaProviders, saveProviders, providerSpec } from '../apps/drama-cloud.mjs';
import { mediaFetch } from '../apps/model-transport.mjs';
import dns from 'node:dns';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

function series() {
  const bible = {
    characters: [
      {
        name: '小林',
        identity: '短发',
        looks: [
          { period: '童年', episodes: [3] },
          { period: '长大', episodes: [1, 3] },
          { period: '上班', episodes: [1] },
        ],
      },
      { name: '别集人物', identity: '黑发', looks: [{ period: '未分集', episodes: [] }] },
    ],
    scenes: [
      { name: '客厅', episodes: [3] },
      { name: '走廊', episodes: [1] },
      { name: '旧版', episodes: [1], archived: true },
    ],
  };
  const ep = (look, scene) => ({ plan: [[0, 5]], mod: { 0: { look, scene, others: [] } }, flags: [], use: [1], k: 7 });
  return {
    bible,
    ids: [0, 2],
    ep: 0,
    episodes: [ep(1, 5), {}, ep(0, 4)],
    images: Array.from({ length: 7 }, () => []),
    refs: Array(7).fill(0),
    descriptions: Array(7).fill('描述'),
  };
}
test('episode assets keep global ids, hide unassigned and archived entries and de-duplicate a person within a shot', async () => {
  const s = series();
  assert.deepEqual(
    episodeAssets(s).map((v) => v.id),
    [2, 3, 6],
  );
  assert.deepEqual(
    episodeAssets(s, 0, true).map((v) => v.id),
    [2, 6],
  );
  assert.deepEqual(
    episodeAssets(s, 2).map((v) => v.id),
    [1, 2, 5],
  );
  const options = {
    text: '进门。',
    assets: assetsInUse(s),
    number: 1,
    maxSeconds: 5,
    targetSeconds: 5,
    call: async (_, input) => {
      assert.deepEqual(
        input.assets.map((a) => a.id),
        [2, 3, 6],
      );
      return { result: { segments: [{ cast: [3, 2], scene: 6, seconds: 5, through: 1 }] } };
    },
  };
  const result = await writeScript(options);
  assert.equal(result.mod[0].look, 2);
  assert.deepEqual(result.mod[0].others, []);
  assert.deepEqual(shotAssets({ look: 2, others: [1], scene: 5 }, options.assets), [2, 5]);
  await assert.rejects(writeScript({ ...options, number: 2 }), /没有关联场景/u);
  s.bible.scenes[0].assigned = [1];
  assert.deepEqual(
    episodeAssets(s).map((v) => v.id),
    [2, 3, 5, 6],
  );
  bindImage(s, 1, { filename: '新图' });
  assert.equal(s.refs[1], 1);
  assert.deepEqual(s.episodes[0].flags, ['r0']);
  assert.deepEqual(s.episodes[2].flags, []);
  assert.equal(s.episodes[2].k, 7);
});

test('reference scope follows current shots, keeps real costume changes and skips existing versions', () => {
  const s = series();
  const e = s.episodes[0];
  s.catalogScope = 'global';
  e.mod[0].others = [2];
  e.mod[2] = { look: 0, others: [], scene: 4 };
  assert.deepEqual(referenceBatch(s).indices, [1, 5]);
  e.plan.push([1, 6]);
  e.mod[1] = { look: 2, others: [], scene: 5 };
  assert.deepEqual(referenceBatch(s).indices, [1, 2, 5]);
  bindImage(s, 1, { origin: 'upload' });
  bindImage(s, 1, { origin: 'provider' });
  bindImage(s, 5, { origin: 'upload' });
  assert.deepEqual(referenceBatch(s).indices, [2]);
  assert.deepEqual(taskPlan('episodeImages', s).counts, { image: 1 });
  s.ep = 2;
  assert.deepEqual(referenceBatch(s).indices, [0, 4]);
  e.plan = [];
  s.ep = 0;
  s.bible.scenes[0].assigned = [1];
  assert.equal(referenceBatch(s).scripted, false);
  assert.deepEqual(referenceBatch(s).indices, [2, 4]);
});

test('a batch remake keeps original uploads, other episodes and existing videos while routing only the new episode to V2', async () => {
  const s = series();
  const first = s.episodes[0], other = s.episodes[2];
  other.mod[0].look = 1;
  first.mod[0].files = [{ filename: 'v1.mp4' }];
  first.mod[0].take = 0;
  s.images[1] = [{ filename: 'portrait.png', origin: 'upload' }];
  s.images[5] = [{ filename: 'street.png' }];
  s.refs[1] = s.refs[5] = 1;
  const prior = structuredClone(other);
  const profile = { provider: 'tencent', model: 'Vidu', version: 'q4-preview', mode: 'reference' };
  const view = () => previewVodShot(s, 0, profile).files.map((r) => r.file.filename);
  const { versions, indices } = referenceBatch(s);
  assert.deepEqual(indices, []);
  assert.deepEqual(versions, { 1: 1, 5: 1 });
  assert.deepEqual(view(), ['portrait.png', 'street.png']);
  const requests = [];
  const batch = {
    s, indices: [1], imageVersions: { 1: versions[1] }, list: assetsInUse(s, 1), concurrency: 2,
    timer: { begin() {}, finish() {} }, signal: AbortSignal.timeout(1500), persist() {},
    async generate(i) { requests.push(i); return { filename: 'new.png' }; },
  };
  await runReferenceBatch(batch);
  await runReferenceBatch(batch);
  assert.deepEqual(requests, [1]);
  assert.equal(s.images[1][0].origin, 'upload');
  assert.deepEqual(view(), ['new.png', 'street.png']);
  assert.equal(first.mod[0].files[0].filename, 'v1.mp4');
  assert.deepEqual(first.flags, ['r0']);
  assert.deepEqual(other, prior);
  s.ep = 2;
  assert.deepEqual(view(), ['portrait.png']);
});

test('single and batch reference prompts keep static designs and separate portrait and location framing', () => {
  const s = series();
  s.style = '古装写实';
  s.avoid = '手指变形';
  s.bible.characters[0].looks[1].cues = [{ detail: '奔跑' }];
  const list = assetsInUse(s, 1);
  const role = referenceInput(s, list[1]);
  const scene = referenceInput(s, list[5]);
  for (const { prompt, negative } of [role, scene]) {
    assert.match(prompt, /单幅连续画面/u);
    assert.match(prompt, /古装写实/u);
    assert.match(negative, /分屏.*手指变形/u);
  }
  assert.match(role.prompt, /单人全身/u);
  assert.match(role.prompt, /小林 · 长大/u);
  assert.doesNotMatch(role.prompt, /奔跑/u);
  assert.match(scene.prompt, /无人场景/u);
  assert.doesNotMatch(scene.prompt, /定妆照/u);
});

test('episode image job validates its manifest and resumes the accepted second request without regenerating the first', async (t) => {
  const workspace = randomUUID();
  const env = { LEAFDRAFT_CODEX_WORKSPACE: workspace, LEAFDRAFT_DRAMA_COMFY: 'http://127.0.0.1:8188' };
  const profile = {
    ...mediaDefaults().image,
    workflow: JSON.stringify({ node: { class_type: 'Text', inputs: { text: '{{prompt}}', avoid: '{{negative}}' } } }),
  };
  const project = series();
  project.asset = 0;
  project.catalogScope = 'global';
  project.bible.scenes[1].versions = [{ name: '冬日走廊', episodes: [1], description: '积雪' }];
  project.durations = { ['生图 · ' + profile.address]: { image: [30] } };
  const row = {
    workspace_id: workspace,
    project,
    snapshot: {
      order: ['a', 'b', 'c'],
      selected: [
        { id: 'a', body: '一' },
        { id: 'c', body: '三' },
      ],
    },
  };
  const start = (imageIndices, episode = 0, concurrency = 1, imageVersions) =>
    planJob(null, null, env, workspace, row, {
      action: 'episodeImages',
      concurrency,
      source: { title: '短剧' },
      episode,
      imageIndices,
      imageVersions,
      profile,
    });
  await assert.rejects(start([0, 1, 5]), /清单/u);
  await assert.rejects(start([1, 5], 2), /清单/u);
  await assert.rejects(start([]), /勾选/u);
  for (const ids of [[1, 1], ['1'], [2], [0], [4], [-1]]) await assert.rejects(start(ids), /清单/u);
  for (const width of [0, 1.5, 5, '2']) await assert.rejects(start([1], 0, width), /并发/u);
  const single = await start([5], 0, 4);
  assert.equal(single.progress.total, 1);
  assert.equal(single.progress.eta, 30);
  assert.deepEqual(single.spec.imageIndices, [5]);
  Object.assign(row, await start([1, 5]));
  assert.equal(row.progress.total, 2);
  assert.equal(row.progress.eta, 60);
  const submitted = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url).origin, profile.address);
    if (url.endsWith('/prompt')) {
      submitted.push(JSON.parse(options.body).prompt.node.inputs);
      return Response.json({ prompt_id: 'work-' + submitted.length });
    }
    const id = url.split('/').at(-1);
    return Response.json({ [id]: { outputs: { node: { images: [{ filename: id + '.png' }] } } } });
  });
  const controller = new AbortController();
  const update = async (p, state) => {
    row.progress = structuredClone(p);
    if (state) row.project = structuredClone(state);
    if (p.mediaIds?.[5] === 'work-2') controller.abort();
  };
  await assert.rejects(runJob(row, { env, update, signal: controller.signal }), { name: 'AbortError' });
  assert.equal(row.progress.completed, 1);
  assert.deepEqual(row.progress.mediaIds, { 5: 'work-2' });
  assert.match(row.progress.label, /冬日走廊/u);
  assert.equal(row.project.images[1].length, 1);
  assert.equal(row.project.images[5].length, 0);
  await assert.rejects(start([1]), /清单/u);
  // A paused job created before parallel image support stores one legacy ID.
  Object.assign(row.progress, { mediaIndex: 5, mediaId: row.progress.mediaIds[5] });
  delete row.progress.mediaIds;
  await runJob(row, { env, update, signal: AbortSignal.timeout(5000) });
  assert.equal(submitted.length, 2);
  assert.match(submitted[0].text, /单人全身/u);
  assert.match(submitted[0].avoid, /重复人物/u);
  assert.match(submitted[1].text, /冬日走廊/u);
  assert.deepEqual(row.project.refs, [0, 1, 0, 0, 0, 1, 0]);
  assert.equal(row.progress.total, 2);
  assert.equal(row.progress.completed, 2);
  assert.equal(row.progress.remaining, 0);
  await assert.rejects(start([]), /没有待生成/u);
  row.progress = undefined;
  for (const versions of [undefined, [], null, {}, { 1: 0 }, { 1: '1' }, { 1: 1, 5: 1 }])
    await assert.rejects(start([1], 0, 2, versions), /清单|没有待生成/u);
  await assert.rejects(start([0], 0, 2, { 0: 0 }), /清单/u);
  const redo = await start([5, 1], 0, 2, { 5: 1, 1: 1 });
  assert.equal(redo.progress.total, 2);
  // The previous run has updated duration history. Both images fit in one wave.
  assert.equal(redo.progress.eta, (await start([5], 0, 1, { 5: 1 })).progress.eta);
  assert.match(redo.spec.title, /重新生成/u);
  const scoped = (options) => planJob(null, null, env, workspace, row, {
    action: 'image', episode: 0, imageIndex: 1, imageVersion: 1, imageScope: 'episode',
    source: { title: '短剧' }, profile, ...options,
  });
  row.project.asset = 1;
  await assert.rejects(scoped({ imageScope: 'unexpected' }), /全剧共用/u);
  await assert.rejects(scoped({ episode: 2 }), /重新确认/u);
  await assert.rejects(scoped({ imageVersion: 0 }), /重新确认/u);
  await assert.rejects(scoped({ imageIndex: 5 }), /重新确认/u);
  Object.assign(row, await scoped({}));
  await runJob(row, { env, update, signal: AbortSignal.timeout(5000) });
  assert.equal(row.project.images[1][1].referenceEpisode, 0);
  assert.equal(row.project.images[1][1].episodeOnly, true);
  row.progress = undefined;
  Object.assign(row, await scoped({ action: 'episodeImages', imageIndices: [1, 5],
    imageScope: 'series', imageVersions: { 1: 2, 5: 1 } }));
  await runJob(row, { env, update, signal: AbortSignal.timeout(5000) });
  for (const i of [1, 5]) {
    assert.equal(row.project.images[i].at(-1).referenceEpisode, undefined);
    assert.equal(row.project.images[i].at(-1).sharedBy, 0);
  }
});

async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'drama-media-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { LEAFDRAFT_DRAMA_STORAGE: dir, LEAFDRAFT_CODEX_WORKSPACE: randomUUID() };
}
test('private assets are isolated by workspace and project; handles never contain original paths or data', async (t) => {
  const env = await directory(t);
  const owner = env.LEAFDRAFT_CODEX_WORKSPACE;
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  const file = await saveMediaFile(env, owner, 'project', png, 'image', 'upload');
  assert.match(mediaUrl(file), /^\/api\/drama\/projects\/project\/media\//u);
  assert.deepEqual(Buffer.from(await (await readMediaFile(env, owner, 'project', file)).arrayBuffer()), png);
  await assert.rejects(readMediaFile(env, owner, 'other', file));
  await assert.rejects(readMediaFile(env, randomUUID(), 'project', file));
  await assert.rejects(readMediaFile(env, owner, 'project', { ...file, filename: '../media.key' }));
  await assert.rejects(saveMediaFile(env, owner, 'project', Buffer.from('<svg>'), 'image'));
});
test('local media credentials remain separate, encrypted, pinned to provider and absent from status and job specs', async (t) => {
  const env = await directory(t),
    workspace = env.LEAFDRAFT_CODEX_WORKSPACE;
  const apiKey = randomUUID();
  const data = { image: { provider: 'ark', apiKey, model: 'img', size: '2K' }, video: { provider: 'local' } };
  const saved = await saveProviders(env, workspace, data);
  assert.deepEqual(await mediaProviders(env, workspace), saved);
  assert.equal(await mediaProviders(env, randomUUID()), null);
  assert.equal(saved.video, null);
  assert.equal(saved.image.baseUrl, 'https://ark.cn-beijing.volces.com/api/v3');
  const job = await providerSpec(env, workspace, { action: 'image', profile: { revision: saved.image.revision } });
  assert.deepEqual(
    await providerSpec(env, workspace, { action: 'episodeImages', profile: { revision: saved.image.revision } }),
    job,
  );
  assert(!JSON.stringify([job, saved]).includes(apiKey));
  assert(!(await readFile(join(mediaRoot(env, workspace), 'providers.json'), 'utf8')).includes(apiKey));
  const edit = (image) =>
    saveProviders(env, workspace, { image: { ...saved.image, ...image }, video: { provider: 'local' } });
  await assert.rejects(edit({ provider: 'openai', baseUrl: 'https://relay.example/v1' }), /密钥|Key/u);
  await assert.rejects(edit({ provider: 'openai', baseUrl: 'http://localhost:8888', apiKey }));
  await assert.rejects(mediaFetch('https://127.0.0.1/file?sig=x', { download: true }));
  const updated = await edit({ model: 'img2' });
  assert.notEqual(updated.image.revision, saved.image.revision);
  await assert.rejects(edit({ model: 'img3' }), /变更/u);
});
const base = { baseUrl: 'https://relay.example/v1', model: 'model', provider: 'ark-relay', mode: 'reference' };
const input = {
  signal: new AbortController().signal,
  report: () => {},
  prompt: '转身',
  duration: 6,
  kind: 'video',
  refs: [],
};
test('project canvas applies to both image types and overrides video defaults without rewriting dialogue', async () => {
  const s = { ...series(), ratio: 1, outputResolution: '1080P' };
  const wide = projectFormat(s);
  assert.deepEqual(wide, { ratio: '16:9', resolution: '1080P', width: 1920, height: 1080 });
  const vertical = projectFormat({ ratio: 0 });
  assert.deepEqual(vertical, { ratio: '9:16', resolution: '720P', width: 720, height: 1280 });
  assert.throws(() => projectFormat({ outputResolution: 'other' }), /分辨率/u);
  for (const asset of [1, 5]) assert.match(referenceInput(s, assetsInUse(s, 1)[asset]).prompt, /16:9 横屏/u);
  const q = { aiPrompt: '9:16 竖屏，台词「9:16」' };
  assert.match(videoPrompt(q, wide), /16:9 横屏.*台词「9:16」/u);
  assert.equal(q.aiPrompt, '9:16 竖屏，台词「9:16」');
  const vod = { provider: 'tencent', region: 'ap-guangzhou', subAppId: 1000 };
  const video = { ...vod, model: 'Kling', version: '3.0-Omni', mode: 'reference', resolution: 'auto' };
  const image = { ...vod, model: 'GG', version: '3.1', size: '720P' };
  assert.equal(imageSize(image, vertical), '720P');
  assert.equal(imageSize(image, wide), '2K');
  assert.deepEqual(resolutions(video), ['720P', '1080P']);
  const creds = JSON.stringify({ secretId: 'test-id', secretKey: 'test-secret' });
  const requests = [];
  const mock = async (_, o) => {
    requests.push(JSON.parse(o.body));
    return Response.json({ Response: { TaskId: 'receipt' } });
  };
  for (const profile of [image, video, { ...video, mode: 'first' }]) {
    const args = {
      ...input,
      kind: profile === image ? 'image' : 'video',
      format: wide,
      previous: { name: 'tail' },
      refs: [{ file: { name: 'role' }, label: '小林' }],
      load: async (file) => new Blob([file.name], { type: 'image/jpeg' }),
      onQueued: async () => {
        throw new Error('stop after receipt');
      },
    };
    await assert.rejects(generateRemote(profile, creds, args, mock), /stop after receipt/);
  }
  assert.equal(requests[0].OutputConfig.AspectRatio, '16:9');
  assert.equal(requests[0].OutputConfig.Resolution, '2K');
  assert.equal(requests[1].OutputConfig.AspectRatio, '16:9');
  assert.equal(requests[1].OutputConfig.Resolution, '1080P');
  assert.deepEqual(
    requests[1].FileInfos.map((f) => Buffer.from(f.Base64, 'base64').toString()),
    ['tail', 'role'],
  );
  assert.equal(requests[2].OutputConfig.AspectRatio, undefined);
  assert.equal(requests[2].OutputConfig.Resolution, '1080P');
  assert.deepEqual(
    requests[2].FileInfos.map((f) => f.Usage),
    ['FirstFrame'],
  );
});

test('episode video preflight distinguishes continuation, cuts, saved versions and missing input', () => {
  const s = series();
  const e = s.episodes[0];
  const profile = { provider: 'tencent', model: 'Kling', mode: 'reference', max: 15 };
  const shot = { ...e.mod[0], aiPrompt: '转身' };
  e.mod = [{ ...shot, files: [{}], take: 0 }, { ...shot }, { ...shot, feed: 1 }, { ...shot, scene: 4 }];
  e.plan = [8, 9, 10, 11].map((v, i) => [i, v]);
  const batch = videoBatch(s, profile);
  assert.equal(batch.seconds, 30);
  assert.deepEqual(batch.indices, [1, 2, 3]);
  assert.deepEqual(
    batch.blocked.map((r) => r.i),
    [2, 3],
  );
  assert.deepEqual(
    batch.pending.map((r) => r.handoff),
    ['上段尾帧作参考', '独立起镜', '独立起镜'],
  );
  s.images[1].push({});
  assert.equal(videoBatch(s, profile).blocked.length, 0);
  assert.equal(videoBatch(s, { ...profile, mode: 'first' }).pending[0].handoff, '上段尾帧作首帧');
  e.plan[2][1] = 16;
  e.mod[3].aiPrompt = '';
  assert.deepEqual(
    videoBatch(s, profile).blocked.map((r) => r.error),
    ['超过模型时长上限', '缺少视频提示词'],
  );
});

test('one episode commits each missing video before the next request and resumes past a saved checkpoint', async (t) => {
  const workspace = randomUUID();
  const profile = {
    ...mediaDefaults().video,
    workflow: JSON.stringify({
      node: { class_type: 'Text', inputs: { text: '{{prompt}}', w: '{{width}}', h: '{{height}}' } },
    }),
  };
  const env = { LEAFDRAFT_CODEX_WORKSPACE: workspace, LEAFDRAFT_DRAMA_COMFY: profile.address };
  const s = { ...series(), ids: [0], index: 0, ratio: 1, outputResolution: '1080P' };
  const e = s.episodes[0];
  const shot = { ...e.mod[0] };
  e.mod = [
    { ...shot, aiPrompt: '开场' },
    { ...shot, files: [{ filename: 'old.mp4' }], take: 0 },
    { ...shot, aiPrompt: '收尾' },
  ];
  e.plan = [
    [0, 5],
    [1, 6],
    [2, 7],
  ];
  e.use = [0, 1, 0];
  const row = {
    workspace_id: workspace,
    project: s,
    snapshot: { order: ['a'], selected: [{ id: 'a', body: '正文' }] },
  };
  const body = {
    action: 'allClips',
    episode: 0,
    clipIndices: [0, 2],
    concurrency: 4,
    profile,
    source: { title: '短剧' },
  };
  const plan = (override) => planJob(null, null, env, workspace, row, { ...body, ...override });
  await assert.rejects(plan({ episode: 1 }), /清单/u);
  await assert.rejects(plan({ clipIndices: [2, 0] }), /清单/u);
  Object.assign(row, await plan());
  assert.equal(row.spec.concurrency, 1);
  assert.equal(row.progress.total, 2);
  assert.equal(row.spec.format.resolution, '1080P');
  const log = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url).origin, profile.address);
    if (url.endsWith('/prompt')) {
      const { text, w, h } = JSON.parse(options.body).prompt.node.inputs;
      assert.deepEqual([w, h], [1920, 1080]);
      log.push(text.slice(-2));
      return Response.json({ prompt_id: 'next' });
    }
    assert(url.endsWith('/history/next'));
    return Response.json({ next: { outputs: { node: { videos: [{ filename: 'new.mp4' }] } } } });
  });
  const update = async (progress, state, done) => {
    if (state && !done) {
      row.progress = structuredClone(progress);
      row.project = structuredClone(state);
      log.push('已存' + progress.completed);
      if (progress.completed === 1) throw new Error('pause');
    }
  };
  const run = () => runJob(row, { env, update, signal: AbortSignal.timeout(8000) });
  await assert.rejects(run(), /pause/);
  assert.deepEqual(log, ['开场', '已存1']);
  await run();
  assert.deepEqual(log, ['开场', '已存1', '收尾', '已存2']);
  assert.equal(row.project.episodes[0].mod[1].files[0].filename, 'old.mp4');
  assert.equal(row.progress.total, 2);
});
test('Ark sends one ordered set of available shot images and the tail, downloads without bearer and resumes with no duplicate post', async () => {
  const requests = [];
  const send = async (url, options) => {
    requests.push({ url, ...options });
    if (options.download) return new Response('media');
    if (options.method === 'POST') return Response.json({ id: 'job-1' });
    return Response.json({
      status: 'succeeded',
      content: { video_url: 'https://files.example/a?sig=xx', last_frame_url: 'https://files.example/b' },
    });
  };
  let last;
  const args = {
    ...input,
    previous: {},
    refs: [{ label: '小林', file: {} }, { label: '路人' }],
    load: async () => new Blob(['test'], { type: 'image/png' }),
    onQueued: async (id) => assert.equal(id, 'job-1'),
    saveFrame: async (f) => {
      last = f;
    },
  };
  const data = await generateRemote(base, 'test', args, send);
  assert.equal(last.toString(), 'media');
  assert.equal(data.toString(), 'media');
  assert.equal(requests.length, 4);
  assert(requests[0].url.endsWith('/contents/generations/tasks'));
  const body = JSON.parse(requests[0].body);
  assert.equal(body.duration, 6);
  assert.deepEqual(
    body.content.slice(1).map((c) => c.role),
    ['reference_image', 'reference_image'],
  );
  assert.match(body.content[0].text, /图2：小林/u);
  assert(!requests[2].headers && !requests[3].headers);
  await generateRemote(base, 'test', { ...args, resumeId: 'job-1' }, send);
  assert.equal(requests.filter((r) => r.method === 'POST').length, 1);
  await assert.rejects(generateRemote(base, 'test', input, send), /缺少参考图/u);
});
test('OpenAI image and video adapters use separate endpoints, support base64 and multipart, and redact upstream errors', async () => {
  const profile = { ...base, provider: 'openai', mode: 'text' };
  const image = await generateRemote(profile, 'key', { ...input, kind: 'image' }, async (url, o) => {
    assert(url.endsWith('/images/generations'));
    assert.equal(JSON.parse(o.body).n, 1);
    return Response.json({ data: [{ b64_json: 'YQ==' }] });
  });
  assert.equal(image.toString(), 'a');
  const output = await generateRemote(profile, 'key', { ...input, onQueued: async () => {} }, async (url, o) => {
    if (o.method === 'POST') {
      assert(url.endsWith('/videos'));
      assert.match(o.headers['content-type'], /multipart/u);
      return Response.json({ id: 'vid' });
    }
    return url.endsWith('/content') ? new Response('video') : Response.json({ status: 'completed' });
  });
  assert.equal(output.toString(), 'video');
  await assert.rejects(
    generateRemote(profile, 'secret', { ...input, kind: 'image' }, async () => new Response('secret', { status: 401 })),
    (e) => e.message.includes('401') && !e.message.includes('secret'),
  );
});

test('VOD saves both credentials privately, reuses only on explicit selection, and cannot switch host', async (t) => {
  const env = await directory(t),
    ws = env.LEAFDRAFT_CODEX_WORKSPACE;
  const SECRET_KEY = randomUUID(),
    SECRET_ID = randomUUID();
  const common = {
    provider: 'tencent',
    VOD_REGION: 'ap-shanghai',
    OD_SUB_APP_ID: '1200567',
    baseUrl: 'https://relay.example/',
  };
  const setup = {
    image: { ...common, model: 'GG', version: '3.1', size: '2K', SECRET_KEY, SECRET_ID },
    video: { ...common, model: 'Vidu', version: 'q3', mode: 'reference', max: 16, useImageKey: true },
  };
  await assert.rejects(saveProviders(env, ws, { ...setup, image: { ...setup.image, SECRET_KEY: '' } }), /成对/);
  const saved = await saveProviders(env, ws, setup);
  assert.equal(saved.video.subAppId, 1200567);
  assert.equal(saved.video.baseUrl, 'https://vod.tencentcloudapi.com');
  assert.equal(saved.image.region, 'ap-shanghai');
  const raw = await readFile(join(mediaRoot(env, ws), 'providers.json'), 'utf8');
  for (const secret of [SECRET_KEY, SECRET_ID]) assert(!(raw + JSON.stringify(saved)).includes(secret));
  const updated = await saveProviders(env, ws, { ...saved, video: { ...saved.video, version: 'q3-pro' } });
  assert.equal(updated.image.revision, saved.image.revision);
  assert.notEqual(updated.video.revision, saved.video.revision);
  await assert.rejects(saveProviders(env, ws, { ...updated, video: { ...updated.video, provider: 'ark' } }));
});

test('VOD signs only fixed RPC host, sends local reference bytes in order, persists task, resumes without submitting', async () => {
  const profile = {
    provider: 'tencent',
    region: 'ap-guangzhou',
    subAppId: 123456,
    model: 'Vidu',
    version: 'q3',
    mode: 'reference',
    resolution: '720P',
    audio: 'Disabled',
  };
  const creds = JSON.stringify({ secretId: 'example', secretKey: 'test-only' });
  const calls = [];
  let resumeId;
  const send = async (url, options) => {
    if (options.download) {
      assert.equal(options.headers, undefined);
      assert.equal(url, 'https://files.example/f?token=abc');
      return new Response('mp4');
    }
    assert.equal(url, 'https://vod.tencentcloudapi.com/');
    const { headers, body } = options;
    assert.match(
      headers.authorization,
      /^TC3-HMAC-SHA256 Credential=example\/\d{4}-\d\d-\d\d\/vod\/tc3_request, SignedHeaders=content-type;host;x-tc-action, Signature=[0-9a-f]{64}$/,
    );
    assert(!JSON.stringify(options).includes('test-only'));
    assert.equal(headers['x-tc-region'], profile.region);
    const data = JSON.parse(body);
    assert.equal(data.SubAppId, 123456);
    calls.push(headers['x-tc-action']);
    if (calls.length === 1) {
      assert.equal(data.ModelVersion, 'q3');
      assert.equal(data.OutputConfig.Duration, 6);
      assert.equal(data.OutputConfig.AspectRatio, '9:16');
      assert.deepEqual(
        data.FileInfos.map((v) => [v.Usage, v.Type, Buffer.from(v.Base64, 'base64').toString()]),
        [
          ['Reference', 'Base64', 'tail'],
          ['Reference', 'Base64', 'look'],
        ],
      );
      return Response.json({ Response: { TaskId: 'test-task-1' } });
    }
    assert.equal(data.TaskId, resumeId);
    return Response.json({
      Response: {
        AigcVideoTask: {
          Status: 'FINISH',
          ErrCode: 0,
          Output: { FileInfos: [{ FileUrl: 'https://files.example/f?token=abc' }] },
        },
      },
    });
  };
  const args = {
    ...input,
    previous: 'film',
    refs: [{ file: 'look', label: '角色' }],
    load: async (f, tail) => new Blob([tail ? 'tail' : f], { type: 'image/png' }),
    onQueued: async (id) => {
      resumeId = id;
    },
  };
  assert.equal((await generateRemote(profile, creds, args, send)).toString(), 'mp4');
  await generateRemote(profile, creds, { ...input, resumeId }, send);
  assert.deepEqual(calls, ['CreateAigcVideoTask', 'DescribeTaskDetail', 'DescribeTaskDetail']);
  await assert.rejects(
    generateRemote(
      profile,
      creds,
      { ...args, load: () => new Blob([new Uint8Array(7 * 1024 * 1024)], { type: 'image/png' }) },
      send,
    ),
    /7 MB/,
  );
});
test('Kling Omni counts the tail, preserves scene, lead and speakers, and sends only the seven planned images', async () => {
  const s = series();
  const profile = {
    provider: 'tencent',
    model: 'Kling',
    version: '3.0-Omni',
    mode: 'reference',
    max: 15,
    region: 'ap-guangzhou',
    subAppId: 1000,
  };
  const e = s.episodes[0];
  s.bible.characters = Array.from({ length: 8 }, (_, n) => ({
    name: '人物' + n,
    looks: [{ period: '造型' + n, episodes: [1] }],
  }));
  s.images = Array.from({ length: 10 }, (_, n) => [{ filename: 'ref' + n }]);
  const shot = {
    look: 0,
    others: [1, 2, 3, 4, 5, 6, 7],
    scene: 9,
    dialogue: [{ speaker: '人物7', line: '出发' }],
    aiPrompt: '人物6转身',
  };
  e.plan = [
    [0, 6],
    [1, 10],
  ];
  e.mod = [{ ...shot, files: [{ filename: 'film' }], take: 0 }, shot];
  const copy = structuredClone(s);
  const preview = previewVodShot(s, 1, profile);
  assert.equal(preview.requested, 10);
  assert.deepEqual(
    preview.files.map((v) => v.id),
    [undefined, 0, 1, 2, 6, 7, 9],
  );
  assert.deepEqual(
    preview.textOnly.map((v) => v.id),
    [3, 4, 5],
  );
  assert.match(preview.prompt, /图1：上一段尾帧/u);
  assert.match(preview.prompt, /图7：走廊/u);
  assert.doesNotMatch(preview.prompt, /图8/u);
  assert.match(preview.prompt, /文字设定.*人物3 · 造型3/u);
  assert.deepEqual(videoBatch(s, profile).pending[0].input, preview);
  const args = {
    ...input,
    refs: shotReferences(shot, assetsInUse(s, 1), s.images),
    prompt: videoPrompt(shot, projectFormat(s)),
    previous: e.mod[0].files[0],
  };
  const loads = [];
  const creds = JSON.stringify({ secretId: 'demo', secretKey: 'synthetic' });
  await assert.rejects(
    generateRemote(
      profile,
      creds,
      {
        ...args,
        load: async (file, tail) => {
          loads.push(tail ? 'tail' : file.filename);
          return new Blob(['image'], { type: 'image/jpeg' });
        },
        onQueued: async () => {
          throw Error('end of capture');
        },
      },
      async (_, options) => {
        const request = JSON.parse(options.body);
        assert.equal(request.FileInfos.length, 7);
        assert.equal(request.Prompt, preview.prompt);
        return Response.json({ Response: { TaskId: 'offline-id' } });
      },
    ),
    /end of capture/,
  );
  assert.deepEqual(loads, ['tail', 'ref0', 'ref1', 'ref2', 'ref6', 'ref7', 'ref9']);
  assert.deepEqual(s, copy);
  const cut = vodVideoInput(profile, { ...args, previous: null });
  assert.equal(cut.files.length, 7);
  assert.equal(cut.textOnly.length, 2);
  assert.equal(vodVideoInput({ ...profile, mode: 'first' }, args).files.length, 1);
  assert.equal(vodVideoInput({ ...profile, mode: 'text' }, args).files.length, 0);
  assert.equal(vodVideoInput({ ...profile, model: 'other' }, args).files.length, 10);
  e.mod[0].files = [];
  assert.equal(previewVodShot(s, 1, profile).requested, 9);
  assert.equal(videoBatch(s, profile).pending[1].input.requested, 10);
});

test('VOD presets, fee rounding and timing follow model, input, audio and output resolution', () => {
  const p = { provider: 'tencent', model: 'Vidu', version: 'q4-preview', mode: 'text', max: 10 };
  applyVideoPreset(p);
  assert.equal(p.mode, 'reference');
  assert.equal(p.max, 16);
  assert.deepEqual(resolutions(p), ['720P', '1080P', '2K', '4K', '540P']);
  assert.equal(videoBounds(p).min, 3);
  assert.deepEqual(fitSeconds([{ seconds: 1 }, { seconds: 20 }], 19, 16, 3), [3, 16]);
  assert.throws(() => fitSeconds([{}, {}], 5, 16, 3), /段数/);
  assert.equal(feeEstimate(p, 'video', '720P', 98).amount, '¥58.19');
  assert.equal(feeEstimate(p, 'video', '720P', 10).amount, '¥5.94');
  assert.equal(feeEstimate(p, 'video', '1080P', 98).amount, '¥73.50');
  assert.equal(feeEstimate(p, 'video', '540P', 10).amount, '¥2.81');
  assert.equal(feeEstimate({ ...p, provider: 'ark' }, 'video', '720P', 10), null);
  assert.equal(feeEstimate({ ...p, model: 'GG', version: '3.1' }, 'image', '720P', 5).amount, '¥2.50');
  Object.assign(p, { model: 'Kling', version: '3.0-Omni' });
  applyVideoPreset(p);
  assert.equal(p.max, 15);
  assert.equal(feeEstimate(p, 'video', '720P', 10).amount, '¥6.00–8.00');
  assert.equal(feeEstimate({ ...p, audio: 'Enabled' }, 'video', '720P', 10).amount, '¥8.00');
  for (const id of vodPresets) {
    [p.model, p.version] = id.split('/');
    applyVideoPreset(p);
    for (const tier of resolutions(p)) {
      const { min, max } = videoBounds(p, tier);
      assert.equal(videoError(p, max, tier), '');
      assert.ok(videoError(p, min - 1, tier));
      assert.ok(videoError(p, max + 1, tier));
      assert.ok(feeEstimate(p, 'video', tier, max));
    }
  }
});

test('Vidu q4 reuses Tencent credentials, keeps two takes and schedules only unmade clips', async (t) => {
  const env = await directory(t),
    ws = env.LEAFDRAFT_CODEX_WORKSPACE;
  const old = await saveProviders(env, ws, {
    image: { provider: 'local' },
    video: {
      provider: 'tencent',
      model: 'Kling',
      version: '3.0-Omni',
      subAppId: 1234,
      region: 'ap-guangzhou',
      max: 15,
      mode: 'reference',
      secretId: randomUUID(),
      secretKey: randomUUID(),
    },
  });
  const saved = await saveProviders(env, ws, {
    image: { provider: 'local' },
    video: { ...old.video, model: 'Vidu', version: 'q4-preview', max: 88 },
  });
  assert.equal(saved.video.max, 16);
  assert.equal(saved.video.subAppId, 1234);
  assert.equal(saved.video.region, 'ap-guangzhou');
  const s = { ...series(), ids: [0], index: 2, outputResolution: '720P' };
  const e = s.episodes[0];
  e.plan = [9, 13, 10, 16].map((n, i) => [i, n]);
  e.mod = e.plan.map((_, i) => ({
    ...e.mod[0],
    aiPrompt: '镜头',
    ...(i < 2 ? { files: [{ filename: i + '.mp4' }], take: 0 } : {}),
  }));
  s.images[1].push({ filename: 'look' });
  const copy = structuredClone(s);
  const row = { project: s, snapshot: { order: ['a'], selected: [{ id: 'a', body: '原文' }] } };
  const start = (action) =>
    planJob(null, null, env, ws, row, {
      action,
      source: { title: '短剧' },
      profile: { revision: saved.video.revision },
      max: 100,
    });
  const { spec } = await start('allClips');
  assert.deepEqual(spec.clipIndices, [2, 3]);
  assert.equal(spec.max, 16);
  assert.equal(spec.concurrency, 1);
  assert.deepEqual(s, copy);
  e.plan[2][1] = 2;
  await assert.rejects(start('clip'), /至少 3 秒/);
  e.plan[2][1] = 17;
  await assert.rejects(start('allClips'), /上限/);
});

test('H3 continuity is scoped and explicit, follows the selected take and resolves planned clips in order', async (t) => {
  const env = await directory(t),
    ws = env.LEAFDRAFT_CODEX_WORKSPACE;
  const { video } = await saveProviders(env, ws, {
    image: { provider: 'local' },
    video: {
      provider: 'tencent',
      model: 'Vidu',
      version: 'q4-preview',
      mode: 'reference',
      max: 16,
      subAppId: 1234,
      region: 'ap-guangzhou',
      secretId: randomUUID(),
      secretKey: randomUUID(),
    },
  });
  const s = { ...series(), ids: [0], index: 1, videoContinuation: 'h3', outputResolution: '768P' };
  const p = projectVideo(video, s.videoContinuation);
  const e = s.episodes[0];
  const clip = (n) => ({ type: 'drama', filename: String(n).repeat(64) + '.mp4' });
  e.plan = [8, 6, 5, 7].map((n, i) => [i, n]);
  e.mod = e.plan.map(() => ({ ...e.mod[0], aiPrompt: '起身，走出门。' }));
  Object.assign(e.mod[0], { take: 0, files: [clip(1), clip(2)] });
  e.mod[3].feed = 1;
  s.images[1].push({ filename: 'look' });
  const before = structuredClone(s);
  const start = (action, continuation = 'h3') =>
    planJob(
      null,
      null,
      env,
      ws,
      {
        project: s,
        snapshot: { order: ['a'], selected: [{ id: 'a', body: '片段' }] },
      },
      { action, source: { title: '短剧' }, profile: { revision: video.revision, continuation }, max: 15 },
    );
  const { spec } = await start('allClips');
  assert.equal(spec.media.model, 'Hailuo');
  assert.equal(spec.media.version, 'H3');
  assert.equal(spec.concurrency, 1);
  assert.deepEqual(spec.clipIndices, [1, 2, 3]);
  assert.deepEqual((await mediaProviders(env, ws)).video, video);
  assert.deepEqual(s, before);
  await assert.rejects(start('clip', 'default'), /续拍方式/);
  const { pending } = videoBatch(s, p);
  assert.deepEqual(
    pending.map((r) => r.input.video),
    [clip(1), true, null],
  );
  assert.equal(continuationFee('768P', pending).amount, '¥16.00');
  assert.match(previewVodShot(s, 2, p).error, /上一段视频/);
  assert.equal(previewVodShot(s, 1, video).files[0].tail, true);
  e.mod[0].take = 1;
  assert.deepEqual(previewVodShot(s, 1, p).video, clip(2));
  e.mod[1].videoJoin = 'off';
  assert.equal(previewVodShot(s, 1, p).video, null);
  e.mod[1].videoJoin = 'auto';
  e.mod[1].scene = 4;
  assert.equal(previewVodShot(s, 1, p).video, null);
  e.mod[1].videoJoin = 'on';
  assert.deepEqual(previewVodShot(s, 1, p).video, clip(2));
  e.mod[0].files = [];
  await assert.rejects(start('clip'), /上一段视频/);
  s.outputResolution = '720P';
  await assert.rejects(start('clip'), /分辨率/);
});

test('H3 sends one silent MP4 separately from image and voice slots, and never resubmits a receipt', async () => {
  const p = projectVideo({ provider: 'tencent', region: 'ap-guangzhou', subAppId: 1234 }, 'h3');
  const creds = JSON.stringify({ secretId: 'test', secretKey: 'test' });
  const previous = { type: 'drama', filename: 'a'.repeat(64) + '.mp4' };
  const bytes = Buffer.from('0000ftypmp42');
  const args = {
    ...input,
    continuous: true,
    previous,
    duration: 6,
    prompt: '向小林走去',
    format: projectFormat({ outputResolution: '1080P' }),
    refs: Array.from({ length: 10 }, (_, i) => ({ file: i + 1, name: '人' + i, label: '人' + i })),
    voices: [0, 1, 2].map((i) => ({ file: { filename: i + '.mp3' }, name: '人' + i, seconds: 4 })),
    load: async (f, tail) => {
      assert.equal(tail, false);
      return new Blob(['pic'], { type: 'image/jpeg' });
    },
    loadVoice: async () => new Blob(['sound'], { type: 'audio/mpeg' }),
    loadVideo: async (file, budget) => {
      assert.equal(file, previous);
      assert.equal(budget, 7 * 1024 * 1024 - 39);
      return bytes;
    },
    onQueued: () => {
      throw Error('test capture');
    },
  };
  const plan = vodVideoInput(p, args);
  assert.equal(plan.limit, 8);
  assert.equal(plan.textOnly.length, 2);
  assert.equal(continuationFee('1080P', [{ seconds: 6, input: plan, previousSeconds: 16 }]).amount, '¥12.00');
  let calls = 0;
  const send = async (_, req) => {
    calls++;
    const body = JSON.parse(req.body);
    assert.equal(body.ModelVersion, 'H3');
    assert.equal(body.FileInfos.length, 12);
    assert.equal(body.FileInfos.filter((f) => f.Category === 'Audio').length, 3);
    assert.deepEqual(body.FileInfos.at(-1), {
      Category: 'Video',
      Type: 'Base64',
      Usage: 'Reference',
      Base64: bytes.toString('base64'),
    });
    assert.equal(body.Prompt, plan.prompt);
    assert.match(body.Prompt, /接着生成.*新增的6秒/);
    assert.match(body.Prompt, /不重复上段对白/);
    assert.match(body.Prompt, /图1中的人0仅参考音频1/);
    return Response.json({ Response: { TaskId: 'fake' } });
  };
  const submit = (changes) => generateRemote(p, creds, { ...args, ...changes }, send);
  await assert.rejects(submit({}), /test capture/);
  await assert.rejects(submit({ previous: null }), /上一段视频/);
  await assert.rejects(submit({ loadVideo: async () => Buffer.alloc(8 * 1024 * 1024) }), /7 MB/);
  await assert.rejects(submit({ prompt: '字'.repeat(7000) }), /7000/);
  await assert.rejects(submit({ voices: args.voices.map((v) => ({ ...v, seconds: 6 })) }), /15 秒/);
  assert.equal(calls, 1);
  const receipt = { ...args, resumeId: 'existing', loadVideo: () => assert.fail('unexpected load') };
  await assert.rejects(
    generateRemote(p, creds, receipt, async (_, req) => {
      assert.equal(req.headers['x-tc-action'], 'DescribeTaskDetail');
      return Response.json({ Response: { AigcVideoTask: { Status: 'FINISH', ErrCode: 70000 } } });
    }),
    /远程视频任务已失败/,
  );
});

test('Vidu q4 request uses exactly fifteen inputs including the tail and refuses unsupported submissions', async () => {
  const p = {
    provider: 'tencent',
    model: 'Vidu',
    version: 'q4-preview',
    subAppId: 123,
    mode: 'reference',
    region: 'ap-shanghai',
  };
  const creds = JSON.stringify({ secretId: 'test', secretKey: 'example' });
  const args = {
    ...input,
    format: projectFormat({}),
    duration: 16,
    previous: 'tail',
    refs: Array.from({ length: 16 }, (_, i) => ({ file: 'img' + i, label: '人' + i })),
    load: async (f) => new Blob([f], { type: 'image/jpeg' }),
    onQueued: async () => {
      throw Error('test capture');
    },
  };
  let calls = 0;
  const send = async (_, req) => {
    calls++;
    const body = JSON.parse(req.body);
    assert.equal(body.ModelName, 'Vidu');
    assert.equal(body.ModelVersion, 'q4-preview');
    assert.equal(body.OutputConfig.Duration, 16);
    assert.equal(body.OutputConfig.Resolution, '720P');
    assert.equal(body.FileInfos.length, 15);
    assert.ok(body.FileInfos.every((v) => v.Usage === 'Reference'));
    assert.equal(Buffer.from(body.FileInfos[0].Base64, 'base64').toString(), 'tail');
    assert.match(body.Prompt, /文字设定.*人14.*人15/);
    return Response.json({ Response: { TaskId: 'fake' } });
  };
  await assert.rejects(generateRemote(p, creds, args, send), /test capture/);
  await assert.rejects(generateRemote({ ...p, mode: 'text' }, creds, args, send), /输入方式/);
  await assert.rejects(generateRemote(p, creds, { ...args, previous: null, refs: [] }, send), /缺少参考图/);
  await assert.rejects(generateRemote(p, creds, { ...args, duration: 2 }, send), /至少 3 秒/);
  await assert.rejects(generateRemote(p, creds, { ...args, duration: 17 }, send), /上限/);
  assert.equal(calls, 1);
});

test('VOD terminal errors explain reference limits without echoing raw messages or resubmitting a polling receipt', async () => {
  const profile = { provider: 'tencent', model: 'Kling', version: '3.0-Omni', region: 'ap-guangzhou', subAppId: 1000 };
  const creds = JSON.stringify({ secretId: 'demo', secretKey: 'synthetic' });
  const failure = (fields) =>
    generateRemote(profile, creds, { ...input, resumeId: 'receipt' }, async (_, req) => {
      assert.equal(req.headers['x-tc-action'], 'DescribeTaskDetail');
      return Response.json({
        Response: {
          AigcVideoTask: { Status: 'FINISH', ErrCode: 70000, Input: { FileInfos: Array(8).fill({}) }, ...fields },
        },
      });
    });
  await assert.rejects(
    failure({
      ErrCodeExt: 'InvalidParameter',
      Message:
        'synthetic The number of images and elements exceeds the limit, max number is 7. https://example.com/private',
    }),
    (err) =>
      terminalMediaError(err.message) &&
      /70000.*InvalidParameter.*最多 7.*8 张图.*尾帧/u.test(err.message) &&
      !/synthetic|https/u.test(err.message),
  );
  await assert.rejects(failure({ ErrCodeExt: 'ContentModerationFailed', Message: 'secret' }), /审核未通过/u);
  await assert.rejects(
    failure({ ErrCodeExt: 'Untrusted.Secret', Message: 'sensitive' }),
    (err) => !/Untrusted|sensitive/u.test(err.message),
  );
});

test('VOD images and first frames use separate tasks; raw cloud errors never escape', async () => {
  const profile = {
    provider: 'tencent',
    region: 'ap-guangzhou',
    subAppId: 123456,
    model: 'GG',
    version: '3.1',
    size: '2K',
  };
  const creds = JSON.stringify({ secretId: 'test', secretKey: 'synthetic' });
  let queued;
  const send = async (url, options) => {
    if (options.download) return new Response('png');
    const body = JSON.parse(options.body);
    if (!queued) {
      assert.equal(options.headers['x-tc-action'], 'CreateAigcImageTask');
      assert.deepEqual(body.OutputConfig, { StorageMode: 'Temporary', AspectRatio: '16:9', Resolution: '2K' });
      assert.equal(body.FileInfos, undefined);
      return Response.json({ Response: { TaskId: 'image-1' } });
    }
    assert.equal(body.TaskId, queued);
    return Response.json({
      Response: {
        AigcImageTask: {
          Status: 'FINISH',
          ErrCode: 0,
          Output: { FileInfos: [{ FileUrl: 'https://files.example/img' }] },
        },
      },
    });
  };
  assert.equal(
    (
      await generateRemote(
        profile,
        creds,
        { ...input, kind: 'image', landscape: true, onQueued: (id) => (queued = id) },
        send,
      )
    ).toString(),
    'png',
  );
  const first = {
    ...input,
    refs: [{ file: 'second' }],
    previous: 'tail',
    load: async (f) => {
      assert.equal(f, 'tail');
      return new Blob(['t'], { type: 'image/png' });
    },
  };
  await assert.rejects(
    generateRemote({ ...profile, mode: 'first' }, creds, first, async (_, options) => {
      const data = JSON.parse(options.body);
      assert.equal(data.FileInfos[0].Usage, 'FirstFrame');
      assert.equal(data.OutputConfig.AspectRatio, undefined);
      return Response.json({ Response: { Error: { Code: 'AuthFailure', Message: 'synthetic' } } });
    }),
    (err) => !err.message.includes('synthetic') && err.message.includes('密钥'),
  );
});

test('VOD image passes the real transport with proxy DNS, retries a failed download without a second create', async (t) => {
  const profile = {
    provider: 'tencent',
    model: 'GG',
    version: '3.1',
    size: '720P',
    region: 'ap-guangzhou',
    subAppId: 123,
  };
  const creds = JSON.stringify({ secretId: 'test-id', secretKey: 'test-key' });
  let id;
  const options = {
    ...input,
    kind: 'image',
    onQueued: (value) => {
      id = value;
    },
  };
  const actions = [];
  const fileUrl = 'https://123.vod-qcloud.com/result.png?signature=private';
  t.mock.method(dns, 'lookup', (host, opts, cb) => process.nextTick(cb, null, [{ family: 4, address: '198.18.0.83' }]));
  t.mock.method(https, 'request', (url, settings, reply) => {
    const r = new EventEmitter();
    r.end = (body) =>
      settings.lookup(url.hostname, { all: true }, (err) => {
        if (err) return r.emit('error', err);
        const action = settings.headers['x-tc-action'];
        actions.push(action || 'GET');
        const socket = Object.assign(new PassThrough(), { statusCode: 200, headers: {} });
        if (action === 'CreateAigcImageTask') {
          assert.equal(JSON.parse(body).OutputConfig.Resolution, '720P');
          socket.end(JSON.stringify({ Response: { TaskId: 'image-job' } }));
        } else if (action === 'DescribeTaskDetail') {
          assert.equal(JSON.parse(body).TaskId, 'image-job');
          socket.end(
            JSON.stringify({
              Response: {
                AigcImageTask: { Status: 'FINISH', ErrCode: 0, Output: { FileInfos: [{ FileUrl: fileUrl }] } },
              },
            }),
          );
        } else {
          assert.equal(settings.headers.authorization, undefined);
          assert.equal(url.href, fileUrl);
          assert.equal(settings.method, 'GET');
          if (actions.length === 3) socket.statusCode = 503;
          socket.end('media');
        }
        reply(socket);
      });
    return r;
  });
  await assert.rejects(
    generateRemote(profile, creds, options),
    (e) => e.message.includes('下载失败') && !e.message.includes('private'),
  );
  assert.equal(id, 'image-job');
  const bytes = await generateRemote(profile, creds, { ...options, resumeId: id });
  assert.equal(bytes.toString(), 'media');
  assert.deepEqual(actions, ['CreateAigcImageTask', 'DescribeTaskDetail', 'GET', 'DescribeTaskDetail', 'GET']);
});

test('drawing prompts isolate each look from the old biography without rewriting project data', () => {
  const s = series();
  const actor = s.bible.characters[0];
  actor.identity = '十二岁失去左手小指，十七岁成为心魔。';
  actor.looks[0].period = '九岁戏班学徒';
  actor.looks[0].description = '儿童窄脸，靛蓝背心。';
  s.descriptions[0] = actor.identity + '\n' + actor.looks[0].description;
  s.style = '真人动漫风格，宋代。';
  const before = structuredClone(s);
  const list = assetsInUse(s);
  const role = referenceInput(s, list[0]);
  assert.match(role.prompt, /九岁戏班学徒.*\n儿童窄脸/u);
  assert.doesNotMatch(role.prompt, /十二岁|十七岁|心魔|定妆照|真人动漫/u);
  assert.match(role.prompt, /宋代/u);
  assert.match(role.negative, /真人实拍/u);
  assert.deepEqual(s, before);
  const scene = referenceInput(s, list[5], true);
  assert.match(scene.prompt, /无人场景动画背景原画/u);
  assert.doesNotMatch(scene.prompt, /五官|图1/u);
  for (const [style, pattern] of [['动漫风格', /动画原画/u], ['2D 动漫', /二维手绘/u], ['3D国漫', /三维动画/u]]) {
    s.style = style;
    assert.match(referenceInput(s, list[0]).prompt, pattern);
  }
  s.style = '真人写实，不要动漫风格';
  s.descriptions[0] = '手工修改的九岁外观';
  const edited = referenceInput(s, assetsInUse(s)[0]);
  assert.match(edited.prompt, /单人全身定妆照.*\n.*\n手工修改的九岁外观/u);
  assert.doesNotMatch(edited.negative, /真人实拍/u);
});

test('portrait links are limited to visible versions of the same role, with an explicit opt-out', () => {
  const s = series();
  s.style = '动漫';
  const list = assetsInUse(s);
  const file = { type: 'drama', origin: 'upload' };
  s.images[0] = [file, { ...file, referenceEpisode: 2 }];
  s.images[2] = [{ type: 'drama', origin: 'provider' }];
  assert.deepEqual(portraitLinks(s, list, [0, 1], 0), { 1: { id: 0, version: 3, fresh: true } });
  assert.deepEqual(portraitLinks(s, list, [0], 0, 2), { 0: { id: 2, version: 1 } });
  s.images[2] = [{ ...file, generation: { style: '实拍' } }];
  s.images[3] = [file];
  assert.deepEqual(portraitLinks(s, list, [1, 5], 0), { 1: { id: 0, version: 1 } });
  assert.deepEqual(portraitLinks(s, list, [1], 2), { 1: { id: 0, version: 2 } });
  assert.deepEqual(portraitLinks(s, list, [1], undefined, 2), { 1: { id: 2, version: 1 } });
  for (const mode of ['off', 1, 3, 5]) assert.deepEqual(portraitLinks(s, list, [1], 0, mode), {});
  const links = portraitLinks(s, list, [0, 1, 2, 3, 5], 0);
  assert.deepEqual(links, { 1: { id: 0, version: 3, fresh: true }, 2: { id: 0, version: 3, fresh: true } });
  assert.deepEqual(imageGroups([0, 1, 2, 3, 5], 3, links), [[0, 3, 5], [1, 2]]);
  assert.deepEqual(imageGroups([1, 2], 2, links), [[1, 2]]);
  assert.equal(feeEstimate({provider:'tencent', model:'OG', version:'image2_low'}, 'image', '1K', 2, 1).amount, '¥0.19');
  assert.equal(feeEstimate({provider:'tencent', model:'GG', version:'3.1'}, 'image', '1K', 2, 1).amount, '¥1.00');
});

test('VOD portrait batch pins the first result, resumes without resubmission and records the exact request text', async (t) => {
  const env = await directory(t);
  const workspace = env.LEAFDRAFT_CODEX_WORKSPACE;
  const { image } = await saveProviders(env, workspace, { video: { provider: 'local' }, image: {
    provider: 'tencent', model: 'OG', version: 'image2_low', size: '1K', region: 'ap-guangzhou',
    subAppId: 1000, secretId: 'example', secretKey: 'synthetic',
  } });
  const s = { ...series(), asset: 2, style: '动漫风格', outputResolution: '720P', ratio: 1 };
  s.episodes[0].plan = [];
  const row = { workspace_id: workspace, book_id: 'qa', project: s, snapshot: {
    order: ['a','b','c'], selected: [{ id:'a', body:'甲' }, { id:'c', body:'乙' }],
  } };
  const args = { action:'episodeImages', profile:{ revision:image.revision }, episode:0, imageIndices:[1,2],
    imageVersions:{1:0,2:0}, concurrency:4, source:{title:'短剧'}, portraitMode:'auto' };
  const start = (portraitLinks) => planJob(null, null, env, workspace, row, { ...args, portraitLinks });
  await assert.rejects(start({2:{id:3,version:1}}), /参考图/u);
  const legacy = await start(undefined);
  assert.equal(legacy.spec.portraitLinks, undefined);
  const plan = await start({2:{id:1, version:1, fresh:true}});
  assert.equal(plan.progress.eta, legacy.progress.eta * 2);
  Object.assign(row, plan);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const requests = [];
  const controller = new AbortController();
  t.mock.method(dns, 'lookup', (host, opts, cb) => process.nextTick(cb, null, [{family:4, address:'198.18.0.83'}]));
  t.mock.method(https, 'request', (url, settings, reply) => {
    const r = new EventEmitter();
    r.end = (body) => process.nextTick(() => {
      const action = settings.headers['x-tc-action'];
      const socket = Object.assign(new PassThrough(), {statusCode:200,headers:{}});
      if (action === 'CreateAigcImageTask') {
        requests.push(JSON.parse(body));
        socket.end(JSON.stringify({Response:{TaskId:'job-' + requests.length}}));
      } else if (action === 'DescribeTaskDetail') {
        socket.end(JSON.stringify({Response:{ AigcImageTask:{
          Status:'FINISH', ErrCode:0, Output:{FileInfos:[{FileUrl:'https://123.vod-qcloud.com/result.png'}]},
        }}}));
      } else socket.end(png);
      reply(socket);
    });
    return r;
  });
  const update = async (p,state) => {
    row.progress = structuredClone(p);
    if (state) row.project = structuredClone(state);
    if (p.mediaIds?.[2]) controller.abort();
  };
  await assert.rejects(runJob(row,{env,update,signal:controller.signal}), {name:'AbortError'});
  assert.equal(row.progress.completed, 1);
  assert.equal(row.progress.mediaIds[2], 'job-2');
  await runJob(row,{env,update,signal:AbortSignal.timeout(3000)});
  assert.equal(requests.length, 2);
  assert.equal(requests[0].FileInfos, undefined);
  assert.deepEqual(requests[1].FileInfos, [{Type:'Base64', Base64:png.toString('base64')}]);
  assert.match(requests[1].Prompt, /图1仅供辨认/u);
  const saved = row.project.images[2][0].generation;
  assert.equal(saved.prompt, requests[1].Prompt);
  assert.equal(saved.negative, requests[1].NegativePrompt);
  assert.equal(saved.reference, '小林 · 长大 · V1');
  assert.doesNotMatch(JSON.stringify(saved), /synthetic|base64|job-2/u);
  const single = (portraitMode,portraitLinks) => planJob(null,null,env,workspace,row,{
    action:'image', profile:args.profile, source:args.source, portraitMode, portraitLinks,
  });
  await assert.rejects(single(3,{2:{id:3,version:1}}),/参考图/u);
  const next = await single('auto',{2:{id:1,version:1}});
  assert.equal(next.spec.portraitLinks[2].id,1);
  assert.deepEqual((await single('off',{})).spec.portraitLinks,{});
});
