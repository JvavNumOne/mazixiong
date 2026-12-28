import test from 'node:test';
import assert from 'node:assert/strict';
import { dramaTask, verifyDrama } from '../apps/drama.mjs';
import { dramaPromptLimit } from '../public/drama/adaptation.js';
import {
  analyzeCinema, cinemaProgress, cinemaRisks, cinemaStatus, planCinema, sceneCinema,
} from '../public/drama/cinema-engine.js';

function source(count, length = 40) {
  return Array.from({ length: count }, (_, i) => ({
    id: 'c' + i, number: i + 1, title: '第' + (i + 1) + '章', text: '清河的钟响了。'.repeat(Math.ceil(length / 7)).slice(0, length),
    secret: '未发送的笔记',
  }));
}
const numbers = (sections) => sections.flatMap((v) => v.number || v.highlights.map((h) => h.number));
const types = ['人物', '道具', '场景', '伏笔', '事件'];
function response(kind, input) {
  if (kind === 'cinemaRead') return {
    chapters: input.chapters.map(({ number, text }) => ({
      number, synopsis: '小河听见河对岸的钟声。'.repeat(12),
      facts: types.map((type) => ({
        type, name: '钟', detail: '她听见钟声，决定渡河。'.repeat(3), quote: text.slice(0, 20).trim(),
      })),
    })).reverse(),
  };
  if (kind === 'cinemaSummary') {
    const all = numbers(input.sections);
    return {
      summary: '渡河寻找姐姐。'.repeat(70),
      highlights: [...new Set([...all.slice(0, 11), all.at(-1)])].map((number) => ({ number, detail: '姐姐渡河。'.repeat(8) })),
    };
  }
  if (kind === 'cinemaPlans') {
    const all = numbers(input.sections);
    return { plans: ['渡河', '寻人'].map((title) => ({
      title, logline: '找回姐姐', theme: '信任', keep: '钟声', merge: '两次渡河', cut: '陌生人', ending: '回家',
      acts: [2, 5, 3].map((weight) => ({
        seconds: weight * 100, title: '河岸', summary: '顺流而下。',
        chapters: [...new Set([all[0], all.at(-1)])],
      })),
    })) };
  }
  assert.equal(kind, 'cinemaScenes');
  return { scenes: input.numbers.map((number) => ({
    number, title: '渡河', summary: '捡起木桨。划向对岸。', seconds: number % 2 ? 35 : 175,
    chapters: input.sources.map((s) => s.number), characters: ['小河'], location: '船上',
    opening: '小河上船', ending: '小河捡起木桨', transition: '水声', risk: '木桨的来历不明',
    dependsOn: number === 1 ? [] : [number - 1],
  })) };
}
function setup(chapters) {
  const requests = [];
  const call = async (kind, input) => {
    const task = dramaTask({ kind, input });
    assert(task.prompt.length <= dramaPromptLimit);
    assert(!task.prompt.includes('未发送的笔记'));
    assert.match(task.instructions, /电影/);
    requests.push({ kind, input });
    return { model: 'mock', result: verifyDrama(kind, input, response(kind, input)) };
  };
  const opts = { state: {}, chapters, title: '河岸', minutes: 90, direction: '保留钟声', call };
  return { call, requests, opts, state: opts.state };
}
const reads = (requests) => requests.filter((r) => r.kind === 'cinemaRead').flatMap((r) => r.input.chapters);
const seconds = (items) => items.reduce((sum, item) => sum + item.seconds, 0);

test('5 million characters use 50-chapter volumes and a bounded tree, with no manuscript in storage', async (t) => {
  const { opts, requests, state } = setup(source(2000, 2500));
  const initial = cinemaProgress(state, opts.chapters);
  assert.deepEqual(initial.estimates, { read: 334, summary: 46, total: 380 });
  let writes = 0;
  opts.checkpoint = async (_, patch) => {
    writes++;
    assert(Object.keys(patch.chapters || {}).length <= 6);
  };
  await analyzeCinema(opts);
  assert.equal(requests.length, 380);
  assert.equal(writes, 381);
  assert.equal(reads(requests).reduce((n, c) => n + c.text.length, 0), 5_000_000);
  assert.equal(state.volumes.length, 40);
  assert.equal(state.volumes.at(-1).to, 2000);
  assert.equal(Object.keys(state.reductions).length, 6);
  assert(requests.filter(({ kind }) => kind === 'cinemaSummary').every(({ input }) =>
    input.sections.length <= (input.level ? 8 : 50)));
  assert.equal(cinemaProgress(state, opts.chapters).ready, true);
  await analyzeCinema(opts);
  assert.equal(requests.length, 380);
  await planCinema(opts);
  const sections = requests.at(-1).input.sections;
  assert.equal(sections.length, 40);
  assert.equal(new Set(numbers(sections)).size, 2000);
  assert.equal(numbers(sections).at(-1), 2000);
  const stored = JSON.stringify(state);
  assert(!stored.includes(opts.chapters[0].text));
  assert(Buffer.byteLength(stored) < 10 * 1024 * 1024);
  t.diagnostic('Mock manuscript analysis used ' + Buffer.byteLength(stored) + ' bytes');
  requests.length = 0;
  opts.chapters[1100].text += '河上起了雾。';
  const stale = cinemaProgress(state, opts.chapters);
  assert.deepEqual(stale.staleNumbers, [1101]);
  assert.deepEqual(stale.estimates, { read: 1, summary: 3, total: 4 });
  await analyzeCinema(opts);
  assert.deepEqual(reads(requests).map((c) => c.number), [1101]);
  assert.equal(requests.length, 4);
  assert.equal(cinemaStatus(opts).plansReady, false);
});

test('interrupted long chapters resume at exact UTF-16 offsets and preserve literal evidence', async () => {
  const text = '甲'.repeat(15999) + '🚤河面\n起雾了。' + '乙'.repeat(19000);
  const { opts, requests, state, call } = setup([{ id: 'river', title: '雾', number: 4, text }]);
  let fail = true;
  opts.call = async (kind, input) => {
    if (requests.length && fail) { fail = false; throw Error('中断'); }
    if (input.chapters?.[0].text.startsWith('🚤')) {
      const packet = await call(kind, input);
      packet.result.chapters[0].facts[0].quote = '🚤河面起雾了';
      return packet;
    }
    return call(kind, input);
  };
  await assert.rejects(analyzeCinema(opts), /中断/);
  assert.equal(state.chapters[4].through, 15999);
  assert.equal(cinemaProgress(state, opts.chapters).done, 0);
  opts.state = JSON.parse(JSON.stringify(state));
  await analyzeCinema(opts);
  const parts = reads(requests);
  assert.equal(parts.map((p) => p.text).join(''), text);
  assert(parts.every((part) => part.text.isWellFormed()));
  assert(parts[1].continued && parts[1].prior);
  const facts = opts.state.chapters[4].facts;
  assert(facts.some((f) => f.quote === '🚤河面\n起雾了'));
  assert(facts.every((f) => text.slice(f.start, f.end) === f.quote));
});

test('moving, inserting and deleting chapters reuses unchanged IDs and emits replayable deletion patches', async () => {
  const { opts, requests, state } = setup(source(10));
  const mirror = {};
  opts.checkpoint = async (current, patch) => {
    for (const [field, value] of Object.entries(structuredClone(patch))) {
      if (field !== 'chapters' && field !== 'reductions') mirror[field] = value;
      else {
        mirror[field] ??= {};
        for (const [k, record] of Object.entries(value)) {
          if (record === null) delete mirror[field][k];
          else mirror[field][k] = record;
        }
      }
    }
    assert.deepEqual(current, mirror);
  };
  await analyzeCinema(opts);
  requests.length = 0;
  opts.chapters = [{ id: 'new', title: '序', text: '河对岸响起了钟声。', number: 1 },
    ...opts.chapters.map((c) => ({ ...c, number: c.number + 2 }))];
  await analyzeCinema(opts);
  assert.deepEqual(reads(requests).map((c) => c.number), [1]);
  assert.equal(state.chapters[3].id, 'c0');
  assert.equal(state.chapters[2], undefined);
  requests.length = 0;
  opts.chapters = opts.chapters.slice(1).reverse().map((c, i) => ({ ...c, number: i + 1 }));
  await analyzeCinema(opts);
  assert.equal(reads(requests).length, 0);
  assert.equal(state.chapters[1].id, 'c9');
  assert.equal(state.chapters[12], undefined);
  assert.equal(cinemaProgress(state, opts.chapters).ready, true);
});

test('failed re-read retains previous work, and a restarted forced job skips completed calls', async () => {
  const { opts, requests, state, call } = setup(source(57));
  await analyzeCinema(opts);
  await planCinema(opts);
  await sceneCinema(opts);
  const original = structuredClone(state);
  opts.forceNumbers = [2];
  opts.jobId = 'read-again';
  opts.call = async () => { throw Error('重读失败'); };
  await assert.rejects(analyzeCinema(opts), /重读失败/);
  assert.deepEqual(state, original);
  requests.length = 0;
  opts.call = async (kind, input) => {
    if (kind === 'cinemaSummary') throw Error('汇总中断');
    return call(kind, input);
  };
  await assert.rejects(analyzeCinema(opts), /汇总中断/);
  opts.call = call;
  await analyzeCinema(opts);
  await analyzeCinema(opts);
  assert.deepEqual(reads(requests).map((c) => c.number), [2]);
  assert.deepEqual(requests.map((r) => r.kind), ['cinemaRead', 'cinemaSummary', 'cinemaSummary']);
  assert.deepEqual(state.scenes, original.scenes);
  assert.notEqual(state.analysisKey, original.analysisKey);
  assert.equal(cinemaStatus(opts).plansReady, false);
});

test('two plans and across-chapter scenes fit exact runtimes, with references, resumable batches and deletion risks', async () => {
  const { opts, requests, state, call } = setup(source(13));
  await assert.rejects(planCinema(opts), /全书解析/);
  await analyzeCinema(opts);
  for (const minutes of [2, 90, 240]) {
    opts.minutes = minutes;
    opts.jobId = 'plan-' + minutes;
    await planCinema(opts);
    await planCinema(opts);
    assert.equal(state.plans.length, 2);
    assert(state.plans.every((plan) => seconds(plan.acts) === minutes * 60 && plan.acts.every((a) => a.seconds >= 30)));
    opts.jobId = 'scene-' + minutes;
    const prior = structuredClone(state.scenes);
    const at = requests.length;
    opts.call = async (kind, input) => {
      if (requests.length > at) throw Error('断点');
      return call(kind, input);
    };
    await assert.rejects(sceneCinema(opts), /断点/);
    assert.deepEqual(state.scenes, prior);
    assert(state.sceneWork.scenes.length > 0);
    opts.call = call;
    await sceneCinema(opts);
    await sceneCinema(opts);
    const sceneRequests = requests.slice(at).map((r) => r.input);
    assert.deepEqual(sceneRequests.flatMap((r) => r.numbers), state.scenes.map((s) => s.number));
    assert(sceneRequests.slice(1).every((r) => r.previous.number === r.numbers[0] - 1));
    assert.equal(state.sceneWork, null);
    assert.equal(seconds(state.scenes), minutes * 60);
    assert(state.scenes.every((s) => s.seconds >= 30 && s.seconds <= 180 && s.chapters.length === 2));
    assert.equal(cinemaStatus(opts).scenesReady, true);
    assert.equal(cinemaStatus({ ...opts, planIndex: 1 }).scenesReady, false);
    assert.equal(cinemaStatus({ ...opts, direction: '不同方向' }).plansReady, false);
    assert.deepEqual(cinemaRisks(state.scenes, [1]), [{ number: 2, missing: [1], risk: '木桨的来历不明' }]);
  }
  assert.equal(requests.filter((r) => r.kind === 'cinemaPlans').length, 3);
});

test('planning can cite real chapters left out of a volume recap without accepting blank chapters or repeating the read', async () => {
  const book = source(101);
  book[18].text = ' ';
  const {opts, state, requests} = setup(book);
  await analyzeCinema(opts);
  const volumes = structuredClone(state.volumes);
  assert.equal(numbers(volumes).length,24);
  assert(!numbers(volumes).includes(18));
  requests.length = 0;
  const {call} = opts;
  await planCinema({...opts,call:async (kind,input)=>{
    assert.equal(kind,'cinemaPlans');
    const task = dramaTask({kind,input});
    const expected = book.filter(c=>c.text.trim()).map(c=>c.number);
    assert.deepEqual(numbers(input.sections),expected);
    const plans = task.schema.properties.plans;
    const acts = plans.items.properties.acts;
    const fields = acts.items.properties;
    assert.deepEqual([plans.minItems,plans.maxItems,acts.minItems,acts.maxItems],[2,2,3,3]);
    assert.deepEqual(fields.chapters.items,{type:'integer',enum:expected});
    assert.deepEqual(fields.seconds,{type:'integer',minimum:30,maximum:5340});
    assert.match(task.instructions,/5400/);
    const output = response(kind,input);
    const act = output.plans[1].acts[1];
    act.chapters = [18,1,18];
    assert.throws(()=>verifyDrama(kind,{...input,sections:volumes},output),/第 2 份方案第 2 幕.*章号 18/);
    const result = verifyDrama(kind,input,output);
    assert.deepEqual(result.plans[1].acts[1].chapters,[18,1]);
    act.chapters = [19];
    assert.throws(()=>verifyDrama(kind,input,output),/第 2 份方案第 2 幕.*章号 19/);
    act.chapters = [18]; act.seconds = 0;
    assert.throws(()=>verifyDrama(kind,input,output),/第 2 份方案第 2 幕时长/);
    output.plans[1].acts.pop();
    assert.throws(()=>verifyDrama(kind,input,output),/第 2 份方案有 2 幕/);
    return {result,model:'mock'};
  }});
  assert.deepEqual(state.volumes,volumes);
  assert(state.plans.every(p=>seconds(p.acts)===5400));
  await sceneCinema({...opts,planIndex:1,call});
  const calls = requests.filter(r=>r.kind==='cinemaScenes' && r.input.act===2);
  assert(calls.length);
  for(const {input} of calls)assert.deepEqual(input.sources.map(s=>s.number),[18,1]);
  assert.equal(reads(requests).length,0);
});

test('model protocol rejects forged evidence, out-of-scope chapters, forward dependencies and malformed inputs', () => {
  const title = '故乡', requirements = {};
  const input = { title, requirements, summary: '渡河', chapters: source(1), sections: [{ number: 1, synopsis: '渡河' }],
    numbers: [1], sources: [{ number: 1, synopsis: '渡河' }], targetSeconds: 180, act: 1, plan: { title } };
  for (const kind of ['cinemaRead', 'cinemaSummary', 'cinemaPlans', 'cinemaScenes']) {
    assert.throws(() => dramaTask({ kind, input: { title, requirements } }), { statusCode: 400 });
    assert.doesNotThrow(() => dramaTask({ kind, input }));
  }
  const read = response('cinemaRead', input);
  for (const fact of read.chapters[0].facts) fact.quote = '原文没有这句话';
  assert.throws(() => verifyDrama('cinemaRead', input, read), /原文证据/);
  const summary = response('cinemaSummary', input);
  summary.highlights[0].number = 2;
  assert.throws(() => verifyDrama('cinemaSummary', input, summary), /章号/);
  const plans = response('cinemaPlans', input);
  plans.plans[1].acts[0].chapters = [2];
  assert.throws(() => verifyDrama('cinemaPlans', input, plans), /章号/);
  const scenes = response('cinemaScenes', input);
  scenes.scenes[0].dependsOn = [2];
  assert.throws(() => verifyDrama('cinemaScenes', input, scenes), /依赖/);
  const movie = dramaTask({ kind: 'analyze', input: { ...input, requirements: { movie: true } } });
  assert.match(movie.instructions, /电影制作单元/);
  assert.match(movie.instructions, /references/);
});
