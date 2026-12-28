import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createApi } from '../apps/api.mjs';
import { openDatabase, migrate, transaction } from '../apps/database.mjs';
import { dramaTask, verifyDrama } from '../apps/drama.mjs';
import { analyzeAll, batches, fitSeconds, segmentOptions, sourceUnits, writePrompts } from '../public/drama/adaptation.js';
import { fromBook } from '../public/drama/source.js';
import { adaptation, mediaDefaults, validateProfile, switchScript, scriptVersions } from '../public/drama/production.js';
import { readWorkflow, localAddress, bindWorkflow, outputFile } from '../public/drama/comfy.js';

const context = { title: '一封信', requirements: { style: '黑白胶片', rules: '不改动结局', promptRules: '标注焦距' } };
const chapter = { number: 1, title: '海边', text: '她打开信。十年前，她封好信。' };
const notes = {
  summary: '信是给未来的自己。',
  characters: [
    {
      name: '许乐',
      identity: '圆脸，左眉有痣',
      looks: [
        { period: '如今', description: '短发，蓝衣', episodes: [1] },
        { period: '十年前', description: '长发，白衣', episodes: [1] },
      ],
    },
  ],
  scenes: [{ name: '海边', description: '栈桥向北，夜晚', episodes: [1] }],
};
const analysis = { ...notes, chapters: [{ number: 1, synopsis: '信引发回忆。', seconds: 30 }] };
const shot = {
  seconds: 15,
  through: 1,
  scene: 3,
  cast: [1],
  action: '开信',
  camera: '远景',
  opening: '背影',
  ending: '看信',
  connection: '连续',
  sound: '潮水',
  dialogue: [],
  cuts: [{ camera: '推镜', action: '举手', sound: '纸声' }],
};

test('drama reads only imported prose, keeping source ranges even at unicode and batch boundaries', () => {
  const p = fromBook({ title: '测试', chapters: [{ id: 'A', body: chapter.text, secret: 'not for AI' }] }, null, {
    manuscriptOnly: true,
  });
  assert.equal(p.episodes[0].plan, undefined);
  assert.deepEqual(p.looks, []);
  assert(!JSON.stringify(p.snapshot([0])).includes('not for AI'));
  const text = '云'.repeat(10499) + '🌧️' + '。他在桥边。'.repeat(5600);
  const parts = batches([{ ...chapter, text }]).flat();
  assert(parts.length >= 3 && parts.every((c) => c.text.isWellFormed()));
  assert.equal(parts.map((c) => c.text).join(''), text);
  assert.equal(
    sourceUnits(text)
      .map((c) => c.text)
      .join(''),
    text,
  );
});

test('analysis checkpoints resume without rerunning earlier requests and merge every chapter', async () => {
  const cache = {},
    order = [];
  const chapters = Array.from({ length: 13 }, (_, i) => ({ ...chapter, number: i + 1 }));
  let first = true;
  const call = async (kind, input) => {
    order.push(kind === 'analyze' ? input.chapters[0].number : kind);
    if (order.at(-1) === 7 && first) {
      first = false;
      throw new Error('interrupted');
    }
    return {
      result:
        kind === 'analyze'
          ? { ...notes, chapters: input.chapters.map(({ number }) => ({ ...analysis.chapters[0], number })) }
          : notes,
      model: 'test',
    };
  };
  await assert.rejects(analyzeAll({ context, chapters, cache, call }), /interrupted/);
  const bible = await analyzeAll({ context, chapters, cache, call });
  assert.deepEqual(order, [1, 7, 7, 13, 'unify']);
  assert.equal(Object.keys(bible.chapters).length, 13);
  assert.equal(bible.characters[0].looks.length, 2);
});

test('project uses authored rules, model-selected looks, consecutive source anchors, and per-shot prompt overrides', async () => {
  const e = { mod: {}, plan: [], flags: [], direction: '只拍手部' };
  const s = { ...context.requirements, episodes: [e], ids: [0], images: [] };
  const project = { title: context.title, episodes: [chapter], chapterText: [chapter.text] };
  const prompts = [];
  const call = async (kind, input) => {
    dramaTask({ kind, input });
    assert.deepEqual(input.requirements.rules, context.requirements.rules);
    if (kind !== 'analyze') assert.equal(input.requirements.direction, e.direction);
    let result = analysis;
    if (kind === 'script') {
      assert.equal(input.sources.map((c) => c.text).join(''), chapter.text);
      result = { segments: [shot, { ...shot, through: 2, cast: [2], seconds: 13, connection: '独立' }] };
    }
    if (kind === 'prompts') {
      assert.equal(input.requirements.promptRules, context.requirements.promptRules);
      prompts.push(...input.shots);
      result = {
        prompts: input.shots.map((q) => ({
          number: q.number,
          prompt: '黑白胶片，栈桥向北，夜晚，焦距三十五毫米。潮水涌来。',
        })),
      };
    }
    return { result: verifyDrama(kind, input, result), model: 'test' };
  };
  const ai = adaptation(s, project, { call, checkpoint: async () => {} });
  await ai.analyze();
  await ai.script(0, 15);
  assert.deepEqual(
    e.plan.map((q) => q[1]),
    [15, 15],
  );
  assert.equal(e.plan.map((q) => chapter.text.slice(...q[4])).join(''), chapter.text);
  await ai.prompts(0);
  assert.equal(prompts[1].assets[0].label, '许乐 · 十年前');
  assert.equal(prompts[1].connection, '独立');
  e.mod[1].prompt = '自定文本';
  await ai.prompts(0);
  assert.equal(prompts.length, 2);
  await ai.prompts(0, 0);
  assert.equal(prompts.length, 3);
  assert.equal(e.mod[1].prompt, '自定文本');
});

test('episode capacity is a lower bound, with exact feasibility for discrete and fixed video models', () => {
  assert.equal(segmentOptions(120, 16, 3).counts[0], 8);
  assert.equal(segmentOptions(120, 30).counts[0], 4);
  assert.equal(segmentOptions(120, 10).counts[0], 12);
  assert.deepEqual(segmentOptions(15, 8, 3, [3, 5, 8]).counts, [3, 5]);
  assert.deepEqual(segmentOptions(18, 6, 6).counts, [3]);
  assert.throws(() => segmentOptions(13, 8, 4, [4, 6, 8]), /目标时长/);
  assert.throws(() => segmentOptions(17, 8, 8), /目标时长/);
  assert.deepEqual(fitSeconds([{ seconds: 7 }, { seconds: 5 }, { seconds: 3 }], 15, 8, 3, [3, 5, 8]), [5, 5, 5]);
  assert.deepEqual(fitSeconds([{ seconds: 15 }, { seconds: 6 }, { seconds: 10 }], 30, 16, 3), [14, 6, 10]);
});

function storyboard(seconds, changes = {}, video) {
  const text = seconds.map((_, i) => '动作' + i + '。').join('');
  const episode = { plan: [[0, 7]], mod: { 0: { prompt: '旧提示词', files: [{ filename: 'old.mp4' }] } } };
  const s = {
    ...context.requirements, episodes: [episode], ids: [0], descriptions: ['甲', '乙', '丙', '丁'],
    bible: {
      ...notes, scenes: [...notes.scenes, { ...notes.scenes[0], name: '老屋' }],
      chapters: { 1: { seconds: seconds.reduce((a, b) => a + b, 0), synopsis: '过去与现在' } },
    },
  };
  const project = { title: context.title, episodes: [chapter], chapterText: [text] };
  const calls = [];
  const segments = seconds.map((seconds, i) => ({
    ...shot, through: i + 1, seconds, opening: '开' + i, ending: '收' + i,
    dialogue: [{ speaker: '许乐', line: '台词' + i }], cuts: [{ ...shot.cuts[0], action: '动作' + i }],
    ...changes[i],
  }));
  const ai = adaptation(s, project, {
    video,
    call: async (kind, input) => {
      const task = dramaTask({ kind, input });
      calls.push({ kind, input, task });
      const result = kind === 'script' ? { segments } : {
        prompts: input.shots.map(({ number }) => ({ number, prompt: '海岸边的许乐缓缓转身，看向远方的船只与地平线。' })),
      };
      return { result: verifyDrama(kind, input, result), model: 'test' };
    },
    checkpoint: async () => {},
  });
  return { s, episode, ai, calls, text, segments };
}

test('a 120s screenplay can choose nine unequal beats at a 16s cap and carry them into video prompts', async () => {
  const times = [16, 14, 9, 16, 15, 12, 16, 8, 14];
  const { ai, calls, episode } = storyboard(times);
  await ai.script(0, 16, 3);
  assert.equal(calls.length, 1);
  const { input, task } = calls[0];
  assert.equal(input.segmentSeconds, undefined);
  assert.equal(input.allowedCounts, undefined);
  assert.match(task.instructions, /按剧情决定段数/);
  assert.match(task.instructions, /上限 16 秒/);
  assert.deepEqual(episode.plan.map((p) => p[1]), times);
  await ai.prompts(0);
  assert.deepEqual(calls.slice(1).flatMap((c) => c.input.shots.map((q) => q.seconds)), times);
});

test('script and prompt writers share scene timing without prescribing a scene, shot or speed', async () => {
  const profile = { provider: 'tencent', mode: 'reference', model: 'Vidu', version: 'q4-preview' };
  const dialogue = [{ speaker: '许乐', line: '你把信寄出去了吗？' }];
  const beats = [
    { action: '许乐边走边问，脚步未停。', sound: '话音与脚步重叠' },
    { action: '听见回音，她停下等答复。', sound: '回音消退' },
    { action: '潮水冲来，她一跃躲开，随即沿堤跑远。', sound: '浪声盖过脚步' },
    { action: '空栈桥上，退潮露出一角信封。', sound: '水声渐远' },
  ];
  const changes = beats.map((beat, i) => ({
    ...beat,
    dialogue: i ? [] : dialogue,
    cuts: [{ camera: i === 3 ? '远景' : '中景', ...beat }],
    ...(i === 3 ? { cast: [], connection: '独立' } : {}),
  }));
  const { ai, calls, episode } = storyboard([4, 9, 16, 6], changes, profile);
  const direction = '只有最后回忆的镜头用慢动作。';
  episode.direction = direction;
  await ai.script(0, 16, 3);
  await ai.prompts(0);
  const [script, video] = calls;
  for (const { task, input } of [script, video]) {
    assert.match(task.instructions, /逐场判断节奏/);
    assert.match(task.instructions, /自然语速/);
    assert.match(task.instructions, /仅在指定范围内生效/);
    assert.doesNotMatch(task.instructions, /尾帧定格|攻防在同一拍|近身交手|0–0\.8|旧事4秒/);
    assert.equal(input.requirements.direction, direction);
    assert.equal(input.requirements.promptRules, context.requirements.promptRules);
  }
  assert.match(script.task.instructions, /连续事件组合/);
  assert.match(video.task.instructions, /小数秒/);
  const shots = calls.slice(1).flatMap((call) => call.input.shots);
  assert.deepEqual(shots.flatMap((q) => q.cuts.map(({ action, sound }) => ({ action, sound }))), beats);
  assert.deepEqual(shots.flatMap((q) => q.dialogue), dialogue);
  assert.deepEqual(episode.plan.map((p) => p[1]), [13, 16, 6]);
  const analysis = dramaTask({ kind: 'analyze', input: { ...context, chapters: [chapter] } });
  assert.doesNotMatch(analysis.instructions, /逐场判断节奏/);
});

test('continuous short coverage combines without losing a line, shot, original range or performance endpoint', async () => {
  const pieces = [...Array(5).fill([7, 3, 3, 6, 3]).flat(), 7, 3];
  const { ai, calls, episode, text, segments } = storyboard(pieces);
  await ai.script(0, 16, 3);
  assert.equal(calls.length, 1);
  assert(episode.plan.length < 12);
  assert(episode.plan.every((p) => p[1] >= 3 && p[1] <= 16));
  assert.equal(episode.plan.reduce((a, p) => a + p[1], 0), 120);
  assert.equal(episode.plan.map((p) => text.slice(...p[4])).join(''), text);
  const clips = Object.values(episode.mod);
  assert.deepEqual(clips.flatMap((q) => q.dialogue), segments.flatMap((q) => q.dialogue));
  assert.deepEqual(clips.flatMap((q) => q.cuts), segments.flatMap((q) => q.cuts));
  for (const [i, clip] of clips.entries()) {
    assert.equal(clip.opening, clip.cuts[0].action.replace('动作', '开'));
    assert.equal(clip.tail, clip.cuts.at(-1).action.replace('动作', '收'));
    assert.equal(episode.plan[i][1], clip.cuts.reduce((sum, c) => sum + pieces[+c.action.slice(2)], 0));
  }
});

test('independent cuts, changes of location, period costumes and dramatic pauses keep their boundaries', async () => {
  const { ai, episode } = storyboard([6, 4, 5, 4, 5, 6], {
    1: { connection: '独立' }, 2: { scene: 4 }, 3: { scene: 4, cast: [2] },
    4: { scene: 4, cast: [2], connection: '连续转折' }, 5: { scene: 4, cast: [2] },
  });
  await ai.script(0, 16, 3);
  assert.deepEqual(episode.plan.map((p) => p[1]), [6, 4, 5, 4, 11]);
  assert.equal(episode.mod[1].feed, 1);
  assert.equal(episode.mod[3].look, 1);
  assert.equal(episode.mod[4].feed, 0);
});

test('a brief flashback can share a generation with its setup and return without relaxing asset locks', async () => {
  const profile = { provider: 'tencent', mode: 'reference', model: 'Vidu', version: 'q4-preview' };
  const { ai, episode, calls } = storyboard([6, 4, 5, 12], {
    1: { scene: 4, cast: [2], connection: '段内切换' },
    2: { connection: '段内切换' },
    3: { connection: '连续转折' },
  }, profile);
  await ai.script(0, 16, 3);
  assert.equal(calls[0].input.timedScenes, true);
  assert.match(calls[0].task.instructions, /段内切换/);
  assert.deepEqual(episode.plan.map((p) => p[1]), [15, 12]);
  assert.deepEqual(episode.mod[0].sections.map((q) => q.look), [0, 1, 0]);
  await ai.script(0, 16, 3);
  assert.deepEqual(calls[1].input.lockedShots.map((q) => q.scene), [3, 4, 3, 3]);
  assert.deepEqual(episode.plan.map((p) => p[1]), [15, 12]);
  await ai.prompts(0);
  assert.match(calls[2].input.shots[0].sections[1], /6–10 秒.*十年前.*老屋/);
  assert.equal(calls[2].input.shots[1].connection, '连续');
});

test('reverse angles can share one clip unless the combined references exceed the video model capacity', async () => {
  const profile = { provider: 'tencent', mode: 'reference', model: 'Vidu', version: 'q4-preview' };
  const run = async (video, voices) => {
    const { s, episode, ai } = storyboard([7, 6], {
      1: { cast: [2], dialogue: [{ speaker: '林月', line: '那封信呢？' }] },
    }, video);
    s.bible.characters = ['许乐', '林月'].map((name, i) => ({ name, looks: [notes.characters[0].looks[i]] }));
    if (voices) s.voiceBank = s.bible.characters.map(({ name }) => ({
      name, active: 0, versions: [{ file: { filename: 'sample.mp3' }, seconds: 8 }],
    }));
    await ai.script(0, 15, 3);
    return episode;
  };
  const vidu = await run(profile, true);
  assert.deepEqual(vidu.plan.map((p) => p[1]), [13]);
  assert.deepEqual(vidu.mod[0].others, [1]);
  assert.deepEqual(vidu.mod[0].dialogue.map((q) => q.speaker), ['许乐', '林月']);
  const h3 = await run({ ...profile, model: 'Hailuo', version: 'H3', continuation: 'h3' }, true);
  assert.deepEqual(h3.plan.map((p) => p[1]), [7, 6]);
  const single = await run({ ...profile, mode: 'first' }, false);
  assert.equal(single.plan.length, 2);
});

test('a smaller episode cap and preset durations always win, and an infeasible target leaves previous work intact', async () => {
  const { ai, episode, calls } = storyboard([4, 4, 6, 4, 4, 8]);
  await ai.script(0, 8, 4, [4, 6, 8, 10]);
  assert.deepEqual(calls[0].input.allowedSeconds, [4, 6, 8]);
  assert.deepEqual(episode.plan.map((p) => p[1]), [8, 6, 8, 8]);
  const prior = structuredClone(episode);
  await assert.rejects(ai.script(0, 8, 8), /目标时长/);
  assert.deepEqual(episode, prior);
  assert.equal(calls.length, 1);
});

test('episode cuts survive a database roundtrip, switching, edits and branching from V1', async () => {
  const { ai, episode, s, calls } = storyboard([10, 10, 10]);
  Object.assign(episode.mod[0], { take: 1, look: 0, scene: 2, others: [], locked: true });
  episode.mod[0].files.push({ filename: 'selected.mp4' });
  Object.assign(episode, {
    k: 5, limit: -1, direction: '原版', goal: 120, custom: true, flags: [], use: [2],
    edits: { d0: { word: '旧字幕' } }, joins: { 0: [2, 0.5] }, music: 'song', selectedFx: 'fx1',
    soundLibrary: [{ id: 'song', file: { filename: 'music.mp3' } }], fxClips: [{ id: 'fx1', start: 1 }],
  });
  const original = structuredClone(episode);
  episode.scriptDraft = { direction: '新版', goal: 30, limit: 10, custom: true };
  await ai.script(0, 10, 3);
  assert.equal(calls[0].input.requirements.direction, '新版');
  assert.equal(calls[0].input.targetSeconds, 30);
  assert.equal(episode.scriptVersion, 2);
  assert.deepEqual(episode.scriptHistory, [{ ...original, scriptVersion: 1 }]);
  assert.equal(episode.scriptDraft, undefined);
  assert.equal(episode.mod[0].files, undefined);
  assert.deepEqual(episode.fxClips, []);
  assert.deepEqual(episode.joins, {});
  assert.deepEqual(episode.edits, {});
  episode.mod[0].files = [{ filename: 'second.mp4' }];
  episode.soundLibrary[0].id = 'edited';
  const one = switchScript(JSON.parse(JSON.stringify(episode)), 1);
  assert.equal(one.soundLibrary[0].id, 'song');
  assert.equal(one.direction, '原版');
  assert.deepEqual(one.mod, original.mod);
  assert.equal(one.selectedFx, 'fx1');
  one.mod[0].prompt = 'V1 再修改';
  assert.throws(() => switchScript(one, 9), /重新选择/);
  one.scriptDraft = { direction: '第三版', goal: 30, limit: 10, custom: true };
  s.episodes[0] = one;
  await ai.script(0, 10, 3);
  assert.equal(one.scriptVersion, 3);
  assert.equal(one.scriptHistory.length, 2);
  assert.ok(one.scriptHistory.every((v) => !v.scriptHistory && !v.scriptDraft));
  const two = switchScript(one, 2);
  assert.equal(two.mod[0].files[0].filename, 'second.mp4');
  assert.equal(two.selectedFx, undefined);
  assert.equal(switchScript(two, 1).mod[0].prompt, 'V1 再修改');
  assert.equal(scriptVersions(two).length, 3);
});

test('failed screenplay response keeps the original script, selected take and settings', async () => {
  const { ai, episode, segments } = storyboard([15, 15]);
  episode.scriptDraft = { direction: '备用', limit: 15, custom: true, goal: 30 };
  const before = structuredClone(episode);
  segments[0].scene = 400;
  await assert.rejects(ai.script(0, 15), /编号/);
  assert.deepEqual(episode, before);
});

test('validation rejects partial responses, nonexistent asset IDs and impossible durations', () => {
  const input = { ...context, assets: [{ id: 3, type: 'scene' }], sources: [{}], maxSeconds: 15, targetSeconds: 15 };
  assert.throws(() => verifyDrama('script', input, { segments: [shot] }), /编号/);
  assert.throws(() => verifyDrama('analyze', { chapters: [chapter] }, { ...analysis, chapters: [] }), /遗漏/);
  assert.throws(() => verifyDrama('prompts', { shots: [{ number: 1 }] }, { prompts: [] }), /缺段/);
  assert.throws(() => dramaTask({ kind: 'toString', input }), /不完整/);
  assert.throws(() => fitSeconds([shot], 16, 15), /不匹配/);
  assert.deepEqual(fitSeconds([shot, shot], 13, 7), [6, 7]);
});

test('prompt batching commits completed groups before a later error', async () => {
  const shots = Array.from({ length: 7 }, (_, i) => ({ number: i + 1, action: '桥边' }));
  const saved = [];
  await assert.rejects(
    writePrompts({
      context,
      shots,
      indices: shots.map((_, j) => j),
      number: 1,
      call: async (_, input) => {
        if (input.shots[0].number === 5) throw new Error('failure');
        return { result: { prompts: input.shots.map((q) => ({ ...q, prompt: '已完成' })) } };
      },
      commit: async (j) => saved.push(j),
    }),
    /failure/,
  );
  assert.deepEqual(saved, [0, 1, 2, 3]);
});

test('local ComfyUI bindings stay on loopback, preserve numeric inputs and never substitute prompt text twice', () => {
  const wf = JSON.stringify({
    1: { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}', seed: '{{seed}}', image: '{{first_frame}}' } },
  });
  for (const address of ['https://example.com', 'http://user@127.0.0.1', 'http://localhost/a', 'file:///etc/passwd'])
    assert.throws(() => localAddress(address));
  const graph = readWorkflow(wf);
  assert.throws(() => readWorkflow('{"nodes":[]}'));
  assert.throws(() => bindWorkflow(graph, { prompt: 'a', seed: 1 }), /first_frame/);
  const bound = bindWorkflow(graph, { prompt: '“{{seed}}”', seed: 13, first_frame: 'shot.png' });
  assert.deepEqual(bound[1].inputs, { text: '“{{seed}}”', seed: 13, image: 'shot.png' });
  assert.throws(() => validateProfile({ ...mediaDefaults().video, max: 0 }));
  const record = {
    outputs: {
      9: { images: [{ filename: 'preview.png', type: 'temp' }] },
      11: { gifs: [{ filename: 'scene.mp4', type: 'output' }] },
    },
  };
  assert.equal(outputFile(record, 'video', '11').filename, 'scene.mp4');
  assert.throws(() => outputFile(record, 'image', '9'));
});

test(
  'account-bound drama route uses configured personal model, rejects mismatches before billing and never writes books',
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const pool = openDatabase(process.env.TEST_DATABASE_URL);
    t.after(() => pool.end());
    await migrate(pool, { vector: false });
    const env = { APP_ORIGIN: 'http://localhost:5173', LEAFDRAFT_MODEL_KEY: randomBytes(32).toString('hex') };
    const key = randomUUID(),
      requests = [];
    const modelFetch = async (_url, request) => {
      const body = JSON.parse(request.body);
      assert.equal(request.headers.Authorization, 'Bearer ' + key);
      requests.push(body);
      const chunk = {
        choices: [{ delta: { content: JSON.stringify(analysis) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 3, completion_tokens: 2 },
      };
      return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      });
    };
    const { app } = createApi({ pool, env, queue: {}, storage: null, modelOptions: { modelFetch } });
    t.after(() => app.close());
    const headers = { origin: env.APP_ORIGIN };
    const post = (url, payload, method = 'POST') => app.inject({ method, url, payload, headers });
    const url = '/api/drama';
    const data = { kind: 'analyze', input: { ...context, chapters: [chapter] } };
    assert.equal((await post(url, data)).statusCode, 401);
    const { accessToken } = (
      await post('/api/v1/auth/register', { username: 'drama_' + randomUUID().slice(0, 8), password: randomUUID() })
    ).json();
    headers.authorization = 'Bearer ' + accessToken;
    const {
      user: { workspace },
    } = (await post('/api/v1/session', undefined, 'GET')).json();
    const settings = await post(
      '/api/v1/model-settings',
      { enabled: true, protocol: 'openai', baseUrl: 'https://model.upstream.ai/v1', apiKey: key, model: 'river' },
      'PUT',
    );
    assert.equal(settings.statusCode, 200);
    assert.equal((await post(url, { ...data, workspace: randomUUID() })).statusCode, 409);
    assert.equal((await post(url, { ...data, workspace, kind: 'invalid' })).statusCode, 400);
    const reply = await post(url, { ...data, workspace, model: 'ignored', apiKey: 'ignored' });
    assert.equal(reply.statusCode, 200, reply.body);
    assert(!reply.body.includes(key));
    assert.equal(reply.json().model, 'river');
    assert.deepEqual(reply.json().result, analysis);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].model, 'river');
    await transaction(pool, workspace, async (client) => {
      assert.equal(
        (await client.query("SELECT action FROM usage_events WHERE workspace_id=$1 AND action='drama'", [workspace]))
          .rowCount,
        1,
      );
      assert.equal((await client.query('SELECT id FROM books WHERE workspace_id=$1', [workspace])).rowCount, 0);
    });
  },
);

test('ComfyUI discovers loader choices, submits only a bound graph and reads the job output', async (t) => {
  const { localModels, chooseModel, generateLocal, mediaUrl } = await import('../public/drama/comfy.js');
  const profile = {
    ...mediaDefaults().video,
    workflow: JSON.stringify({
      1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'initial.safetensors' } },
      2: {
        class_type: 'Text',
        inputs: {
          text: '{{prompt}}',
          width: '{{width}}',
          height: '{{height}}',
          frames: '{{frames}}',
          negative: '{{negative}}',
        },
      },
    }),
  };
  let submitted = false;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(new URL(url).origin, profile.address);
    if (url.endsWith('/object_info/CheckpointLoaderSimple'))
      return Response.json({
        CheckpointLoaderSimple: { input: { required: { ckpt_name: [['initial.safetensors', 'new.safetensors']] } } },
      });
    if (url.endsWith('/prompt')) {
      const { prompt } = JSON.parse(options.body);
      assert.equal(prompt[1].inputs.ckpt_name, 'new.safetensors');
      assert.deepEqual(prompt[2].inputs, { text: '空镜', negative: '水印', width: 720, height: 1280, frames: 96 });
      submitted = true;
      return Response.json({ prompt_id: 'testjob' });
    }
    assert(url.endsWith('/history/testjob'));
    return Response.json({ testjob: { outputs: { 5: { videos: [{ filename: 'render.mp4', type: 'output' }] } } } });
  });
  const signal = AbortSignal.timeout(6000);
  const slots = await localModels(profile, signal);
  assert.equal(slots.length, 1);
  assert.equal(submitted, false);
  profile.workflow = chooseModel(profile.workflow, slots[0], 1);
  const result = await generateLocal(profile, {
    kind: 'video',
    prompt: '空镜',
    negative: '水印',
    duration: 4,
    signal,
    report: () => {},
  });
  assert.equal(submitted, true);
  assert.equal(new URL(mediaUrl(result)).searchParams.get('filename'), 'render.mp4');
});

test('new analyses preserve earlier video references and manually edited scene names when AI changes period labels', async () => {
  const project = { title: context.title, episodes: [chapter], chapterText: [chapter.text] };
  const e = { mod: {}, plan: [], flags: [] },
    s = { episodes: [e], ids: [0], images: [] };
  let result = structuredClone(analysis);
  const ai = adaptation(s, project, { call: async () => ({ result, model: 'test' }), checkpoint: async () => {} });
  await ai.analyze();
  e.mod[0] = { look: 1, scene: 2, others: [], aiPrompt: '旧提示词' };
  e.plan = [[0, 15]];
  e.k = 2;
  s.descriptions[2] = '手动描述';
  s.images[1].push({ filename: 'old.png' });
  result = structuredClone(analysis);
  result.characters[0].looks[1].period = '旧时';
  await ai.analyze();
  assert.equal(s.images[e.mod[0].look][0].filename, 'old.png');
  assert.equal(s.descriptions[e.mod[0].scene], '手动描述');
  assert.equal(e.k, 1);
  assert.equal(e.mod[0].stale, true);
});
