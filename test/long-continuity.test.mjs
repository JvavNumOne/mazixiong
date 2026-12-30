import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { callModel } from '../apps/model.mjs';
import { digest, openDatabase, migrate } from '../apps/database.mjs';
import { saveBook, saveChapter } from '../apps/library.mjs';
import { indexWritingMemory, writingMemory } from '../apps/writing-index.mjs';
import { loadLedgerSources, readWritingBook, verifyWritingSources } from '../apps/writing-library.mjs';
import { automaticContext } from '../public/automatic-context.js';
import { ledgerEvidence, mergeLedger, readLedger, selectLedger } from '../public/story-ledger.js';
import { readSegmentReview } from '../writing-cycle.mjs';

const lost = { kind: 'lost', subject: '婚书', detail: '两家仅有的一张婚书已在祠堂焚尽', quote: '祠堂里，那张唯一的婚书已烧成了灰。' };
const restored = { kind: 'restored', subject: '婚书', detail: '两家重新签下婚书', quote: '两家又在新写的婚书上各自按下了手印。' };
const incident = { kind: 'event', subject: '北桥', detail: '唐舟站着用船缆绊倒追兵', quote: '北桥初战，唐舟一直站着，猛收船缆绊倒了追兵。' };
const arc = { kind: 'thread', subject: '渡人盟', detail: '盟主许下免收船钱的承诺', quote: '渡人盟答应让所有船工的孩子免费出渡。' };
const chapter = (i, entries = []) => {
  const body = entries.map(e => e.quote).join('\n');
  return { id: 'chapter-' + i, title: '河上', body, writingReview: { length: body.length, digest: digest(body),
    result: { summary: '一日', ledger: entries } } };
};
const evidence = (list, index, query) => ledgerEvidence(list, selectLedger(list, index, query));
test('only unique manuscript evidence is indexed and edits invalidate affected records', () => {
  assert.deepEqual(readLedger([lost, { ...lost, subject: '手谕' }, { ...lost, kind: 'future' }, restored], lost.quote), [lost]);
  assert.deepEqual(readLedger([lost], lost.quote.repeat(2)), []);
  assert.deepEqual(mergeLedger([lost], [restored, restored], restored.quote), [restored]);
  const old = chapter(0, [lost]);
  assert.equal(writingMemory(old, old.body + '续文').cues[0][1], '婚书');
  assert.deepEqual(writingMemory(old, old.body.replace('灰', '纸')).cues, []);
  old.writingReview.result = { storyNotes: [{ quote: old.body, detail: '婚书失效' }] };
  assert.equal(writingMemory(old, old.body).cues[0][0], 'note');
});

test('a named item, a past fight and a pending faction survive 1,300 chapters of common names without future leakage', () => {
  const list = [chapter(0, [lost, incident, arc])];
  for (let i = 1; i <= 1300; i++) list.push(chapter(i, [
    { kind: 'event', subject: '唐舟', detail: '唐舟仍在河上', quote: '唐舟泊船河上，听见远处的歌声。' },
  ]));
  list.push(chapter(1301, [restored, { ...arc, kind: 'settled', detail: '旧约已兑现', quote: '渡人盟从此免收孩子的渡钱。' }]));
  const query = '唐舟提及北桥初战的经过，又从箱里拿出婚书。';
  const before = evidence(list, 1300, query);
  assert.ok(before.length <= 12);
  assert.deepEqual(before.filter(e => e.number === 1).map(e => e.kind), ['lost', 'event', 'thread']);
  assert.ok(!before.some(e => e.number > 1301));
  const after = evidence(list, 1301, query + '渡人盟');
  assert.ok(after.some(e => e.kind === 'restored'));
  assert.ok(after.some(e => e.kind === 'settled'));
  assert.ok(!after.some(e => e.kind === 'lost' || e.kind === 'thread'));
  list[0].body = incident.quote;
  assert.deepEqual(evidence(list, 1300, '婚书'), []);
  list.splice(0, 1);
  assert.deepEqual(evidence(list, 1299, '北桥'), []);
});

test('retrospective contradiction must be anchored at both ends before a rewrite', () => {
  const segment = '北桥那一战，他躺倒装死，根本没碰过船缆。';
  const conflict = { earlierQuote: incident.quote, newQuote: segment, problem: '取胜手段变了', suggestion: '保留船缆绊敌' };
  const context = { segment, ledger: [{ ...incident, number: 12 }] };
  const review = patch => readSegmentReview({ summary: '北桥初战', conflict: { ...conflict, ...patch },
    ledger: [{ ...incident, quote: segment }] }, 'live', [], segment, context);
  assert.match(review().issues[0].problem, /第12章/);
  assert.deepEqual(review().ledger, []);
  assert.deepEqual(review({ earlierQuote: '这是一段杜撰的旧闻' }).issues, []);
  assert.deepEqual(review({ newQuote: '指向了不存在的新句子' }).issues, []);
});

test('a similar old solution is still available when the same chapter has higher priority facts', () => {
  const list = Array.from({ length: 40 }, (_, i) => chapter(i, [incident]));
  const quote = '他替船夫挡了一刀，才抢出了那个孩子。';
  list[0].body += quote;
  list[0].writingReview.result.storyNotes = [{ kind: 'turn', quote, detail: '替船夫挡刀救人，主角再次受伤' }];
  const rows = evidence(list, 39, '北桥初战后，他又打算挡刀救人。');
  assert.ok(rows.some(e => e.kind === 'turn' && e.number === 1 && e.quote === quote));
});

test('recent setbacks inform planning without forcing a premature ending or resurrecting old losses', async () => {
  const a = { kind: 'setback', subject: '木舟', detail: '失去小船', quote: '木舟在风浪里沉了下去。' };
  const b = { kind: 'setback', subject: '船帮', detail: '无权调船', quote: '船帮收回了他的调船令。' };
  const chapters = [chapter(0, [a]), chapter(1, [b]), chapter(2)];
  const book = { chapters };
  const direction = { progress: 1.1, stage: 1, arcs: [{}, {}] };
  const first = await automaticContext(book, chapters[2], direction);
  assert.match(first.guidance, /受挫/);
  assert.doesNotMatch(first.guidance, /接近全书收束/);
  for (let i = 3; i < 11; i++) chapters.push(chapter(i));
  const final = await automaticContext(book, chapters[10], { ...direction, stage: 2 }, '木舟船帮');
  assert.doesNotMatch(final.guidance, /受挫/);
  assert.match(final.guidance, /接近全书收束/);
  const help = { kind: 'gain', subject: '船帮', detail: '船帮欠他一次调遣', quote: '船帮承诺听他一次调遣。' };
  const used = { kind: 'lost', subject: '船帮', detail: '旧约用尽', quote: '船帮最后一次听他调遣，旧约至此作废。' };
  const history = Array.from({ length: 300 }, (_, i) => chapter(i + 20));
  history[0] = chapter(20, [help]);
  const book2 = { chapters: [...history, chapter(321, [b]), chapter(322, [a]), chapter(323)] };
  const recall = async () => (await automaticContext(book2, book2.chapters.at(-1), {})).ledger;
  assert.ok((await recall()).some(e => e.kind === 'gain'));
  book2.chapters[73] = chapter(93, [used]);
  assert.ok(!(await recall()).some(e => e.kind === 'gain'));
});

test('actual model routes carry chapter payoff and tempo through to generation', async () => {
  const messages = [];
  const goal = '船队过关', reward = '唐舟凭旧约免检通行';
  const personal = { status: { mode: 'live' }, async *stream(input) {
    messages.push(input.at(-1).content);
    yield messages.length === 1 ? JSON.stringify({ action: 'current', reason: goal, title: '开闸', goal,
      beats: [reward], ending: '闸门打开', reward, tempo: 'brief' }) : '老闸门开了。';
  } };
  const input = { automatic: true, ledger: [{ ...arc, number: 1 }] };
  const { plan } = await callModel('auto-chapter', input, { personal });
  assert.equal(plan.reward, reward);
  assert.equal(plan.tempo, 'brief');
  await callModel('generate', { ...input, chapterSection: 1, suggestedPlan: { goal }, chapterOutline: plan },
    { personal, onPacket: () => {} });
  assert.equal(messages.length, 2);
  for (const message of messages) assert.ok(message.includes(arc.quote));
  assert.match(messages[1], /本章从简/);
  assert.ok(messages[1].includes(reward));
});

test('finishing requires real payoff evidence or an explicit reason for leaving a thread open', async () => {
  const payoff = '最后一名船工的孩子也没花一文钱就上了船。';
  const input = { automatic: true, ledger: [{ ...arc, number: 1 }], previous: arc.quote, draft: payoff };
  const finish = async answer => {
    const personal = { status: { mode: 'live' }, async *stream() {
      yield JSON.stringify({ action: 'finish', reason: '上船', finale: [{ item: 1, verdict: 'shown', ...answer }] });
    } };
    return (await callModel('auto-chapter', input, { personal })).plan;
  };
  assert.equal((await finish({ quote: arc.quote })).action, 'pause');
  assert.match((await finish({ quote: '编造的回收证据' })).reason, /渡人盟/);
  assert.equal((await finish({ verdict: 'missing' })).action, 'pause');
  assert.equal((await finish({ verdict: 'open', reason: '作者要求去向留给读者想象' })).action, 'finish');
  assert.equal((await finish({ quote: payoff })).action, 'finish');
  input.ledger = [];
  input.chapterNumber = 9;
  input.hooks = [{ id: 'h', title: '免渡钱', origin: 6, state: 'open', quote: arc.quote, chapter: '旧约' }];
  input.storyArchive = [{ number: 2, title: '旧闻', kind: 'excerpt', quote: '另一个船夫也没有收过船钱。' }];
  assert.equal((await finish({ quote: input.storyArchive[0].quote })).action, 'pause');
  assert.equal((await finish({ quote: payoff })).action, 'finish');
});

test('worker hydrates surprise references on demand, checks source revisions and backfills without rewriting chapters', {
  skip: !process.env.TEST_DATABASE_URL,
}, async t => {
  const pool = openDatabase(process.env.TEST_DATABASE_URL);
  t.after(() => pool.end());
  await migrate(pool, { vector: false });
  const client = await pool.connect();
  const workspace = randomUUID(), bookId = 'long';
  const scope = () => client.query("SELECT set_config('leafdraft.workspace', $1, true)", [workspace]);
  const load = () => readWritingBook(client, workspace, bookId, 'c15', '海上追敌', true);
  const remember = book => automaticContext(book, book.chapters[15], {}, '他从袖中取出婚书',
    selected => loadLedgerSources(client, workspace, book, selected));
  try {
    await client.query('BEGIN');
    await scope();
    await client.query('INSERT INTO users(id,identity) VALUES ($1,$2)', [workspace, workspace]);
    await client.query('INSERT INTO workspaces(id,user_id) VALUES ($1,$1)', [workspace]);
    await saveBook(client, workspace, { id: bookId, position: 0, expectedRevision: 0, data: { title: '夜渡' } });
    const old = chapter(0, [lost]);
    const data = { title: '祠堂', writingReview: old.writingReview, map: { characters: [{ name: '祠堂' }, { name: '未出场' }] } };
    const replace = (body, expectedRevision) => saveChapter(client, workspace, {
      bookId, id: 'c0', position: 0, expectedRevision, body, data,
    });
    await replace(old.body, 0);
    for (let i = 1; i <= 15; i++) await saveChapter(client, workspace, {
      bookId, id: 'c' + i, position: i, expectedRevision: 0, body: i === 15 ? '' : '海上追敌，风平浪静。', data: { title: '渔村' },
    });
    await client.query("UPDATE chapters SET writing_memory=NULL WHERE workspace_id=$1 AND book_id=$2 AND id='c0'", [workspace, bookId]);
    await indexWritingMemory(client);
    await scope();
    const book = await load();
    assert.equal(book.chapters[0].body, '');
    assert.equal(book.chapters[0]._revision, 1);
    assert.deepEqual(book.chapters[0].castNames, ['祠堂']);
    assert.doesNotMatch(JSON.stringify(book), /_ledgerCues|castNames/);
    assert.deepEqual((await remember(book)).ledger, [{ ...lost, number: 1 }]);
    await verifyWritingSources(client, workspace, { book, index: 15 });
    const stale = await load();
    await replace(old.body.replace('灰', '纸'), 1);
    await assert.rejects(remember(stale), /前文已更新/);
    await assert.rejects(verifyWritingSources(client, workspace, { book, index: 15 }), /前文有修改/);
    assert.deepEqual((await remember(await load())).ledger, []);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});
