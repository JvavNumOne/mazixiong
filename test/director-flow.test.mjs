import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { callModel } from '../apps/model.mjs';
import { createApi } from '../apps/api.mjs';
import { openDatabase, migrate, transaction } from '../apps/database.mjs';
import { makeBook, makeChapter } from '../public/library-data.js';
import { previewActions } from '../public/settings-tools.js';
import { displayPlots } from '../public/plot-direction.js';
import { plotContext, selectDirection, stageBeats, updateBeats } from '../public/story-tools.js';

const cast = [{ name: '宋迟', role: '船工' }, { name: '方棠', role: '东家' }];
const link = { kind: 'relation', scope: 'chapter', name: '宋迟', target: '方棠', value: '同盟', detail: '共同掌船' };
const plot = { kind: 'plot', scope: 'chapter', name: '短暂同盟' };

test('explicit settings route produces a preview and never appends text or runs arbitrary actions', async () => {
  const book = makeBook({ title: '潮线', characters: cast });
  const chapter = makeChapter('渡口', book, new Set());
  chapter.body = '宋迟把缺了一角的船契递给方棠。';
  book.chapters.push(chapter);
  const before = structuredClone(book);
  const actions = [link, plot, { kind: 'scene', scope: 'chapter', name: '交割', target: '望河渡' },
    { kind: 'reference', scope: 'book', name: '北上' }, { kind: 'hook', scope: 'chapter', name: '船契缺角', value: chapter.body, detail: '谁撕走了那一角' }];
  const packets = [];
  const personal = { status: { mode: 'live' }, async *stream() { yield JSON.stringify({ intent: 'settings', actions }); } };
  await callModel('generate', { instruction: '把宋迟和方棠设为同盟，加入短暂同盟这个词。', draft: chapter.body },
    { personal, onPacket: packet => packets.push(packet) });
  assert.ok(packets.at(-1).settings);
  assert.ok(!packets.some(p => p.text || p.plan));
  const preview = previewActions(book, chapter, packets.at(-1).settings);
  assert.equal(preview.chapterEdit.map.relations[0].label, '同盟');
  assert.equal(preview.chapterEdit.map.scenes[0].id, preview.chapterEdit.map.activeScene);
  assert.equal(preview.chapterEdit.map.locations[0].name, '望河渡');
  assert.equal(preview.bookEdit.referenceIds.length, 1);
  assert.equal(preview.bookEdit.hooks[0].origin.start, 0);
  assert.deepEqual(preview.chapterEdit.plots, ['短暂同盟']);
  assert.throws(() => previewActions(book, chapter, [plot, { kind: 'run_command', name: 'x' }]));
  assert.throws(() => previewActions(book, chapter, [link, { ...plot, name: '虚构词条' }]));
  assert.deepEqual(book, before);
});

test('standalone plan shows only real catalog terms, filters excluded terms before writing, respects author timelines', async () => {
  const book = makeBook({ title: '潮线' });
  const chapter = makeChapter('渡口', book, new Set());
  chapter.plots = ['慢烧'];
  chapter.blockedPlots = ['高燃'];
  chapter.autoOutline = { goal: '查证', beats: ['见到方棠', '订约'], ending: '交出船契' };
  stageBeats(chapter, { plotPlan: [] });
  chapter.map.beats[1].detail = '作者暂缓签字';
  chapter.body = '宋迟在船尾见到了方棠。两人当面订了契约。';
  updateBeats(chapter, [{ beat: 1, quote: '宋迟在船尾见到了方棠。' }, { beat: 2, quote: '两人当面订了契约。' }]);
  assert.equal(chapter.map.beats[0].done, true);
  assert.equal(chapter.map.beats[1].done, false);
  const messages = [], packets = [];
  const personal = { status: { mode: 'live' }, async *stream(input) {
    messages.push(input.at(-1).content);
    yield messages.length === 1 ? JSON.stringify({ intent: 'write', target: 'current_chapter', goal: '交换筹码', steps: ['试一试对方'],
      plotTerms: ['高燃', '互相试探', '不存在的词'], plotReason: '双方试着压价' }) : '宋迟只肯先交一半。';
  } };
  await callModel('generate', { instruction: '接着写一段', plotContext: plotContext(chapter) },
    { personal, onPacket: packet => packets.push(packet) });
  assert.deepEqual(packets.find(p => p.plotDirection).plotDirection.plots, ['慢烧', '互相试探']);
  assert.match(messages[1], /慢烧、互相试探/);
  assert.doesNotMatch(messages[1], /高燃|不存在的词/);
  const guide = selectDirection({ plotContext: plotContext(chapter), authorDirection: '这次不要互相试探，改用短暂同盟' },
    { plotTerms: ['互相试探', '高燃'] });
  assert.deepEqual(guide.plots, ['慢烧', '短暂同盟']);
});

for (const grouped of [false, true]) test('a whole-book run plans, revises, verifies, advances and finishes ' +
  (grouped ? 'across authored volumes' : 'across generated stages'), {
  skip: !process.env.TEST_DATABASE_URL, timeout: 30000,
}, async t => {
  const pool = openDatabase(process.env.TEST_DATABASE_URL);
  t.after(() => pool.end());
  await migrate(pool, { vector: false });
  const env = { APP_ORIGIN: 'http://localhost:5173' };
  const jobs = [], prompts = [], lookups = [];
  const queue = { send: async (name, item) => { if (name === 'writing') jobs.push(item); } };
  const original = '从此以后，命运的齿轮开始转动。';
  const turn = '宋迟和方棠各按了一枚手印。';
  const finale = '方棠拆了栅栏，放最后一船人回了家。';
  const first = { action: 'current', title: '订契', reason: '需要一条船', goal: '谈妥船钱', beats: ['共同签约'], ending: '落印',
    plotPlan: [{ beat: 1, terms: ['互相试探'], reason: '甲乙压价' }], cast: ['宋迟', '方棠'],
    bookPlan: { stage: 1, ending: '让渡口恢复通行', arcs: [
      { name: '交涉', goal: '借船', exit: '押契' }, { name: '放行', goal: '救人', exit: '拆掉栅栏' }] } };
  const next = { action: 'next', title: '开渡', reason: '船钱已付', goal: '开渡', beats: ['解禁'], ending: '放船',
    stageEvidence: turn, endingEvidence: turn, cast: first.cast, bookPlan: { stage: 2, ending: '', arcs: [] },
    plotPlan: [{ beat: 1, terms: ['兑现誓言'], reason: '履行承诺' }] };
  const review = (quote, extra) => ({ summary: quote, issues: [], chapterComplete: true,
    endingEvidence: quote, beatEvidence: [{ beat: 1, quote }], ...extra });
  const accepted = '江水涨到了门槛。'.repeat(55) + turn;
  const answers = [
    first, { goal: '订契', steps: ['签字'], plotTerms: ['互相试探'] }, original,
    { summary: '退稿', issues: [], polish: { quote: original, instruction: '删掉评述，落到手印。' } },
    accepted, review(turn, { ledger: [{ kind: 'gain', subject: '手印', detail: '获得双方签押的凭证', quote: turn }],
      evolution: { relations: [{ from: '宋迟', to: '方棠', label: '合伙人', detail: '共同押契', quote: turn }] } }),
    next, { goal: '放船', steps: ['撤栏'], plotTerms: ['兑现誓言'] },
    '岸上的人挪开了脚。'.repeat(48) + finale, review(finale),
    { action: 'finish', reason: '通行恢复', endingEvidence: finale, finishEvidence: finale, bookPlan: { stage: 2, arcs: [], ending: '' } },
  ];
  const personal = { status: { mode: 'live' }, async *stream(messages) {
    prompts.push(messages.at(-1).content);
    const answer = answers.shift();
    yield typeof answer === 'string' ? answer : JSON.stringify(answer);
  } };
  const api = createApi({ pool, env, queue, storage: null, modelOptions: { demo: false,
    invoke: (action, input, options) => callModel(action, input, { ...options, personal }),
  } });
  t.after(() => api.app.close());
  api.knowledge.retrieve = async (_workspace, _book, options) => {
    lookups.push(options.plots);
    return [{ id: 'r', title: '北上', kind: 'craft', text: '渡口动作参考' }];
  };
  const headers = { origin: env.APP_ORIGIN };
  async function call(url, payload) {
    const response = await api.app.inject({ method: payload ? 'POST' : 'GET', url: '/api/v1/' + url, headers, ...(payload && { payload }) });
    assert.ok(response.statusCode < 300, response.body);
    return response.json();
  }
  const auth = await call('auth/register', { username: 'flow_' + randomUUID().slice(0, 8), password: randomUUID() });
  headers.authorization = 'Bearer ' + auth.accessToken;
  const book = makeBook({ title: '潮线', characters: cast });
  if (grouped) {
    book.volumes = [
      { id:'v1', title:'潮起', goal:'夺船', ending:'押契', targetWords:500 },
      { id:'v2', title:'潮落', goal:'护送乡亲', ending:'放行', targetWords:500 },
    ];
    first.bookPlan = { stage:1, ending:'', arcs:[] };
  }
  const chapter = makeChapter('订契', book, new Set());
  book.chapters.push(chapter);
  await call('imports', { format: 'leafdraft-workspace-v1', library: { sourceBook: book.id, books: [book] }, sources: [] });
  const task = await call('writing-runs', { operationId: randomUUID(), bookId: book.id, chapterId: chapter.id,
    expectedRevision: 1, expectedBookRevision: 1, kind: 'auto', wholeBook: true, targetWords: 1000,
    maxChapters: 1, maxChars: 300, input: {} });
  let steps = 0;
  const workspace = jobs[0].workspace;
  while (jobs.length && ++steps <= 8) await api.writing.process(jobs.shift());
  const status = await call('writing-runs/' + task.id);
  assert.equal(status.state, 'complete', JSON.stringify({ status, steps, prompts: prompts.length }));
  assert.equal(status.checkpoint.completedBook, true);
  assert.equal(status.checkpoint.revisions, 1);
  assert.equal(status.checkpoint.chapters, 2);
  const planned = await transaction(pool, workspace, client => client.query(
    "SELECT packet FROM writing_events WHERE workspace_id=$1 AND run_id=$2 AND packet ? 'chapterPlanned' ORDER BY sequence",
    [workspace, task.id]));
  assert.deepEqual(planned.rows.map(row => row.packet.plotDirection.auto), [['互相试探'], ['兑现誓言']]);
  assert.equal(answers.length, 0);
  assert.ok(lookups.some(plots => plots.includes('互相试探')));
  assert.ok(lookups.some(plots => plots.includes('兑现誓言')));
  assert.match(prompts[2], /渡口动作参考/);
  assert.match(prompts[4], /删掉评述/);
  assert.match(prompts[8], /合伙人/);
  for (const index of [6, 8, 9]) assert.match(prompts[index], /获得双方签押的凭证/);
  const [result] = (await call('library')).books;
  if (grouped) {
    assert.deepEqual(result.chapters.map(c => c.volumeId), ['v1', 'v2']);
    assert.deepEqual(result.bookPlan.arcs.map(arc => arc.name), ['潮起','潮落']);
    assert.deepEqual(result.bookPlan.completed.map(record => record.volumeId), ['v1','v2']);
    assert.match(prompts[0], /护送乡亲/);
    assert.match(prompts[2], /第 1 \/ 2 卷《潮起》/);
    assert.doesNotMatch(prompts[2], /护送乡亲/);
    assert.match(prompts[8], /第 2 \/ 2 卷《潮落》/);
  }
  assert.equal(result.bookPlan.finished, true);
  assert.deepEqual(result.bookPlan.completed.map(entry => entry.quote), [turn, finale]);
  assert.equal(result.chapters[0].body, accepted);
  assert.equal(result.chapters[0].plotHistory.length, 1);
  assert.equal(result.chapters[0].map.beats[0].done, true);
  assert.equal(result.chapters[0].lastReferences.references[0].title, '北上');
  assert.deepEqual(displayPlots(result.chapters[0]).auto, ['互相试探']);
  assert.deepEqual(displayPlots(result.chapters[1]).auto, ['兑现誓言']);
  assert.equal(result.chapters[1].map.relations[0].label, '合伙人');
});
