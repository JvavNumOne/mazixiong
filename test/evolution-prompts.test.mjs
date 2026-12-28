import test from 'node:test';
import assert from 'node:assert/strict';
import { callModel } from '../apps/model.mjs';
import { readEvolution, readProposals } from '../public/evolution-evidence.js';
import { automaticChapterSchema, automaticReviewSchema, readAutomaticChapterPlan, reviewSchema } from '../writing-cycle.mjs';

const proposals = {
  characters: [{ name: '邵岚', role: '渡船东家，正要收船', personality: '先问价再救人' }],
  locations: [{ name: '桑渡', detail: '夜间封渡' }],
  scenes: [{ name: '借船', place: '桑渡', detail: '用船份担保' }],
};
const outline = {
  action: 'next', title: '船份', goal: '借到一条船', reason: '陆路断了',
  turn: '林舟用船份做抵押。', beats: ['在桑渡与邵岚订约'], ending: '换来一张船票',
  cast: ['林舟', '邵岚'], proposals,
};
const first = '邵岚在桑渡收起了最后一块跳板。';
const second = '林舟当着邵岚的面按下手印，从此两人合股。';
const segment = first + second;
const changes = {
  characters: [{ name: '邵岚', role: '船东', personality: '', quote: first }],
  locations: [{ name: '桑渡', detail: '渡船即将离开', quote: first }],
  scenes: [{ name: '借船', place: '桑渡', detail: '跳板已收', active: true, quote: first }],
  states: [{ name: '林舟', status: 'active', state: '入股渡船', quote: second }],
  relations: [{ from: '林舟', to: '邵岚', label: '合伙', detail: '按手印入股', quote: second }],
};

test('chapter plans can name new participants without turning proposals into facts', () => {
  const raw = structuredClone(outline);
  Object.assign(raw.proposals.characters[0], { id: 'bad', status: 'dead', quote: '未来才发生的事' });
  const plan = readAutomaticChapterPlan(raw);
  assert.deepEqual(plan.proposals, proposals);
  assert.deepEqual(plan.cast, ['林舟', '邵岚']);
  assert.deepEqual(plan.scenes, ['借船']);
  assert.deepEqual(plan.locations, ['桑渡']);
  assert.equal(plan.continueScene, false);
  assert.equal(readAutomaticChapterPlan({ ...raw, continueScene: true }).continueScene, true);
  assert.equal(readAutomaticChapterPlan({ ...raw, continueScene: 'false' }).continueScene, false);
  assert.equal(readAutomaticChapterPlan({ ...raw, action: 'current', continueScene: true }).continueScene, false);
  assert.equal(readAutomaticChapterPlan({ ...raw, action: 'finish' }).proposals, undefined);
  assert.deepEqual(readAutomaticChapterPlan({ ...raw, proposals: undefined }).proposals, readProposals(null));
  assert.deepEqual(readEvolution(proposals, segment), readEvolution(null, segment));
});

test('strict automatic schemas keep the manual review contract unchanged', () => {
  function strict(node) {
    if (node.type === 'array') strict(node.items);
    if (node.type !== 'object') return;
    assert.equal(node.additionalProperties, false);
    assert.deepEqual(node.required, Object.keys(node.properties));
    Object.values(node.properties).forEach(strict);
  }
  strict(automaticChapterSchema);
  strict(automaticReviewSchema);
  assert.equal(reviewSchema.properties.evolution, undefined);
  assert.deepEqual(automaticReviewSchema.properties.evolution.required, Object.keys(changes));
});

test('a proposed change requires a unique quote in this section and verifiable names', () => {
  assert.deepEqual(readEvolution(changes, segment), changes);
  const invalid = {
    characters: [{ name: '朱蕴', role: '路过', quote: first }, { name: '邵岚', role: '路过', quote: '邵岚在桑渡' }],
    locations: [{ name: '桑渡', quote: second }],
    scenes: [{ name: '启航', place: '别处', quote: first }],
    states: [
      { name: '林舟', status: 'absent', state: '独自上路', quote: first },
      { name: '林舟', status: 'active', state: '独自上路', quote: '林舟昨天就离开了桑渡。' },
      { name: '邵岚', status: 'revived', state: '苏醒', quote: first },
    ],
    relations: [{ from: '林舟', to: '朱蕴', label: '失散', quote: second }, { from: '林舟', to: '林舟', label: '分道扬镳', quote: second },
      { from: '林舟', to: '邵岚', label: '合伙', quote: first }],
  };
  const empty = readEvolution(null, '');
  assert.deepEqual(readEvolution(invalid, segment), empty);
  assert.deepEqual(readEvolution(changes, segment.repeat(2)), empty);
  assert.deepEqual(readEvolution(changes, ''), empty);
  const long = first.repeat(18);
  assert.deepEqual(readEvolution({ locations: [{ name: '桑渡', quote: long }] }, long), empty);
});

test('death needs direct evidence beyond a mention or a rumour', () => {
  const death = quote => readEvolution({ states: [{ name: '林舟', state: '死于渡口', status: 'dead', quote }] }, quote).states;
  for (const quote of ['林舟的父亲在渡口病故。', '林舟得知邵岚去世。', '林舟在渡口没了踪影。', '听说林舟已经死了。', '林舟并没有死在渡口。', '她梦见林舟死在渡口。',
    '林舟差点就死在渡口。', '林舟看着父亲咽下最后一口气。', '林舟会死在渡口吗？', '林舟在渡口。老船夫去世了。']) {
    assert.equal(death(quote).length, 0, quote);
  }
  for (const quote of ['林舟在渡口咽下了最后一口气。', '林舟重伤不治身亡。', '林舟于当晚去世。']) {
    assert.equal(death(quote).length, 1, quote);
  }
});

test('automatic planning, prose and review share the proposed cast, with no extra model request', async () => {
  const input = {
    automatic: true, chapter: '来路', draft: '公路已经冲毁。', chapterSection: 1,
    recentStage: '连续三章都是林舟在修路。',
    storyMap: { characters: [{ name: '林舟', state: '失去了最后一趟陆路生意', status: 'active' }] },
    bookMap: { characters: [{ name: '段伍', state: '辞去东家一职', status: 'absent' }] },
  };
  const calls = [];
  const answers = [outline, { goal: '与邵岚订约' }, segment, { summary: '已入股', evolution: changes },
    { summary: '不一致', issues: [{ problem: '船不在', evidence: '此地无船' }], evolution: changes },
    { summary: '普通核对', evolution: changes }];
  const personal = {
    status: { mode: 'live', personal: true, model: 'test' },
    async *stream(messages) {
      calls.push(messages.map(item => item.content).join('\n'));
      const item = answers.shift();
      yield typeof item === 'string' ? item : JSON.stringify(item);
    },
  };
  const { plan } = await callModel('auto-chapter', input, { personal });
  assert.deepEqual(plan.proposals, proposals);
  assert.match(calls[0], /连续三章都是林舟在修路/);
  assert.match(calls[0], /已退场/);
  const packets = [];
  const chapter = { ...input, proposals: plan.proposals, chapter: plan.title, chapterOutline: plan };
  await callModel('generate', chapter, { personal, onPacket: packet => packets.push(packet) });
  assert.equal(packets.map(packet => packet.text).join(''), segment);
  const reviewed = await callModel('review', { ...chapter, segment }, { personal });
  assert.deepEqual(reviewed.evolution, changes);
  assert.equal(calls.length, 4);
  for (const content of calls.slice(1)) {
    assert.match(content, /待登场提案/);
    assert.match(content, /先问价再救人/);
    assert.match(content, /失去了最后一趟陆路生意/);
    assert.match(content, /辞去东家一职/);
    assert.equal(content.includes(input.recentStage), false);
  }
  const disputed = await callModel('review', { ...chapter, segment }, { personal });
  assert.equal(disputed.evolution, undefined);
  const manual = await callModel('review', { ...chapter, automatic: false, segment }, { personal });
  assert.equal(manual.evolution, undefined);
  assert.doesNotMatch(calls.at(-1), /待登场提案|evolution/);
});
