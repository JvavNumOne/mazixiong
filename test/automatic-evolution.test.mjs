import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createApi } from '../apps/api.mjs';
import { openDatabase, migrate } from '../apps/database.mjs';
import { makeBook, makeChapter } from '../public/library-data.js';
import { canRepairIssue } from '../apps/writing.mjs';

test('only a verified candidate quote with a suggestion can trigger a continuity retry', () => {
  const text = '方才跟他定了亲的那位，独一个进的殿，他都没认出来。';
  const check = (evidence, suggestion = '改成领着沈家人进殿') => canRepairIssue({ evidence, suggestion }, text);
  assert.ok(check('独一个进的殿'));
  assert.ok(check('前文写“两家人一前一后进了正殿”，且沈知微是“沈家打头的”；新增正文却写“方才跟他定了亲的那位，独一个进的殿，他都没认出来”。'));
  assert.ok(check('本节「独一个进的殿」／前文「两家人一前一后进了正殿」'));
  assert.equal(check('本节「领着沈家人进的殿」／前文「独一个进的殿」'), false);
  assert.equal(check('前文写“独一个进的殿”'), false);
  assert.equal(check('新增正文写“那位”'), false);
  assert.equal(check('独一个进的殿', '  '), false);
});

test('automatic worker commits both maps with prose, carries changes across chapters, pauses before disputed facts', {
  skip: !process.env.TEST_DATABASE_URL, timeout: 30000,
}, async t => {
  const pool = openDatabase(process.env.TEST_DATABASE_URL);
  t.after(() => pool.end());
  await migrate(pool, { vector: false });
  const jobs = [], calls = [];
  const env = { APP_ORIGIN: 'http://localhost:5173' };
  const queue = { send: async (name, data) => { if (name === 'writing') jobs.push(data); } };
  const quote = '摆渡人顾苇把林照拉上了船。';
  const place = '石门渡只剩一条船了。';
  const ending = '顾苇一篙把船撑离了岸。';
  const disputed = '马九正坐在船头看水。';
  const first = { name: '顾苇', role: '摆渡人', personality: '沉着' };
  const candidate = { name: '马九', role: '掌柜' };
  const proposals = { characters: [first], locations: [{ name: '石门渡', detail: '只余一条船' }],
    scenes: [{ name: '夜渡', place: '石门渡', detail: '赶末班船' }] };
  const invoke = async (action, input, { onPacket }) => {
    calls.push({ action, input: structuredClone(input) });
    if (action === 'auto-chapter') return { plan: {
      action: input.completed ? 'next' : 'current', title: input.completed ? '追船' : '登船',
      continueScene: input.completed,
      goal: '找到船', beats: ['追上船', '离岸'], ending: '开船', cast: ['林照', '顾苇'], locations: ['石门渡'], scenes: ['夜渡'],
      proposals: input.completed ? { characters: [candidate] } : proposals,
    } };
    if (action === 'generate') {
      await onPacket({ phase: 'writing', plan: { goal: '追上船' } });
      await onPacket({ text: input.chapter === '登船' ? (input.draft ? ending : place + quote) : disputed });
      await onPacket({ done: true });
    }
    if (action === 'review') {
      if (input.segment === ending) return { review: {
        summary: '船离了岸', issues: [], chapterComplete: true,
        coverage: { beatEvidence: [...input.beatEvidence, { beat: 2, quote: ending }], endingEvidence: ending },
      } };
      if (input.segment === disputed) return {
        review: { issues: [{ problem: '马九此时尚在城里。', evidence: '前文写“马九在城里”，新增正文却写“' + disputed + '”', suggestion: '删掉马九。' }], chapterComplete: false },
        evolution: { characters: [{ ...candidate, quote: disputed }] },
      };
      return {
        review: { summary: '顾苇救了林照', issues: [], chapterComplete: false,
          coverage: { beatEvidence: [{ beat: 1, quote }] } },
        evolution: {
          characters: [{ ...first, quote }], locations: [{ ...proposals.locations[0], quote: place }],
          scenes: [{ ...proposals.scenes[0], quote: place, active: true }],
          states: [{ name: '林照', state: '被救上了船', status: 'active', quote }],
          relations: [{ from: '林照', to: '顾苇', label: '欠救命之恩', detail: '拉他上船', quote }],
        },
      };
    }
  };
  const { app, writing } = createApi({ pool, env, queue, storage: null, modelOptions: { invoke, demo: false } });
  t.after(() => app.close());
  const register = async () => {
    const response = await app.inject({ method: 'POST', url: '/api/v1/auth/register', headers: { origin: env.APP_ORIGIN },
      payload: { username: 'evo_' + randomUUID().slice(0, 8), password: randomUUID() } });
    assert.equal(response.statusCode, 201, response.body);
    return response.json().accessToken;
  };
  const token = await register();
  const call = async (url, payload, code = 200, user = token) => {
    const response = await app.inject({ method: payload ? 'POST' : 'GET', url: '/api/v1/' + url,
      headers: { origin: env.APP_ORIGIN, authorization: 'Bearer ' + user }, ...(payload && { payload }) });
    assert.equal(response.statusCode, code, response.body);
    return response.json();
  };
  const book = makeBook({ title: '江岸', characters: [{ name: '林照', role: '主人公' }] });
  book.useKnowledge = false;
  const chapter = makeChapter('登船', book, new Set());
  book.chapters.push(chapter);
  await call('imports', { format: 'leafdraft-workspace-v1', library: { sourceBook: book.id, books: [book] }, sources: [] });
  const run = await call('writing-runs', {
    operationId: randomUUID(), bookId: book.id, chapterId: chapter.id,
    expectedRevision: 1, expectedBookRevision: 1, kind: 'auto', maxChapters: 2, maxChars: 500, input: {},
  });
  async function step() {
    assert.ok(jobs.length);
    const job = jobs.shift();
    await writing.process(job);
    const status = await call('writing-runs/' + run.id);
    assert.ok(['running', 'paused'].includes(status.state), JSON.stringify(status));
    return { job, status };
  }
  const path = 'books/' + book.id + '/writing-update/';
  await step();
  const pending = await call(path + chapter.id + '?revision=1');
  assert.equal(pending.book, null);
  assert.equal(pending.chapter.autoOutline.proposals.characters[0].name, '顾苇');
  assert.deepEqual(pending.chapter.map.characters.map(person => person.name), ['林照']);
  const { job } = await step();
  await writing.process(job);
  assert.equal(jobs.length, 1);
  assert.deepEqual(calls.map(c => c.action), ['auto-chapter', 'generate', 'review']);
  assert.equal(calls[1].input.automatic, true);
  assert.equal(calls[1].input.proposals.characters[0].name, '顾苇');
  const saved = await call(path + chapter.id + '?revision=1');
  assert.equal(saved.book._revision, 2);
  assert.equal(saved.book.bible.characters.length, 2);
  assert.equal(saved.chapter.body, place + quote);
  assert.equal(saved.chapter.evolution.length, 5);
  assert.equal(saved.chapter.map.characters[1].bookPersonId, saved.book.bible.characters[1].id);
  assert.equal(saved.chapter.map.relations[0].label, '欠救命之恩');
  assert.equal(saved.chapter._hasText, undefined);
  await call(path + chapter.id, undefined, 404, await register());
  await step();
  assert.deepEqual(calls[3].input.beatEvidence, [{ beat: 1, quote }]);
  assert.equal(calls[3].input.proposals.characters.length, 0);
  assert.equal(calls[3].input.storyMap.characters[1].name, '顾苇');
  const nextId = (await step()).status.chapterId;
  assert.equal(calls[5].input.verifiedEnding, ending);
  assert.equal(calls[5].input.beatEvidence.length, 2);
  assert.notEqual(nextId, chapter.id);
  const next = await call(path + nextId + '?revision=2');
  assert.equal(next.book, null);
  assert.equal(next.chapter.map.characters[0].state, '被救上了船');
  assert.equal(next.chapter.map.relations[0].label, '欠救命之恩');
  assert.equal(next.chapter.map.locations[0].bookLocationId, saved.book.bible.locations[0].id);
  assert.equal(next.chapter.map.scenes[0].bookSceneId, saved.chapter.map.scenes[0].bookSceneId);
  assert.notEqual(next.chapter.map.activeScene, saved.chapter.map.activeScene);
  const { status } = await step();
  assert.equal(status.state, 'paused');
  assert.equal(status.candidate, disputed);
  assert.deepEqual(calls.slice(6).map(call => call.action), ['generate', 'review', 'generate', 'review']);
  assert.match(calls[8].input.repair, /删掉马九/);
  assert.equal(calls[6].input.bookMap.relations[0].label, '欠救命之恩');
  assert.equal(calls[6].input.previous, place + quote + '\n\n' + ending);
  const [after] = (await call('library')).books;
  assert.equal(after._revision, 2);
  assert.equal(after.bible.characters.length, 2);
  assert.equal(after.bible.scenes.length, 1);
  assert.equal(after.chapters[1].body, '');
  assert.equal(after.chapters[1].evolution, undefined);
  assert.equal(jobs.length, 0);
});
