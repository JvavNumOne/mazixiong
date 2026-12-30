import test from 'node:test';
import assert from 'node:assert/strict';
import { paceContext, paceIssue, pacePolish } from '../public/narrative-pace.js';

const hide = '阿惠把账页折进灯笼底下，收起桌上的烛台，绕过两道院墙朝门楼走。巡夜的孩子听见脚步，从草席里钻出脑袋，睡眼惺忪地问她要去哪里。她在门口站了好一会儿，终于决定把今晚的事都告诉他。';
const gate = '码头的铺子已经关了门，墙头只剩一盏将灭的风灯。周叔来得很急，连外衫都没有披，衣领上还沾着揉碎的烟叶。等他把几块踏板全拆了，下游才有人跑来报信，说押运货物的车队已经改道往北了。';
const dock = '芦花深处停了艘小船，桅杆上的布条染得鲜红。最先认出来的是那个给渡口送饭的老太太。她端着汤碗没动，怔怔望着顺水漂下来的空木桶，半晌才转身去敲对岸渔家约定报平安的那口铜钟。';
const source = hide + '\n\n' + gate + '\n\n' + dock;
const rescue = '少年把船家救出，自己却再次受伤。';
function chapter(detail, quote = rescue) {
  return { body: rescue, writingReview: { length: rescue.length, result: { storyNotes: [{ kind: 'turn', detail, quote }] } } };
}
const mechanical = [
  '她把右手往船头一伸，左膝缓慢地抵住第二排用麻绳紧紧缚住的木板。',
  '老周也挪了挪右脚，用左手托住了抵在肩头那只红漆斑驳的小木桶。',
  '阿惠攀住竹架，膝盖碰着栏杆，脚尖还挪了挪，才把竹篙横着塞了过去。',
  '老周抬起脚跟，身子往后侧了半寸，抬手搭住她撑在台阶上的右肩。',
  '她抬起左手，右手从背后绕过来，正抵在生满青苔的一排石砖上。',
  '老周往船舷边侧了侧身，紧紧扣住她的胳膊，挪了两次才把重心压稳。',
  '她将左肘慢慢收回来，拇指按进木桩上那道缺口，右脚朝外探出两寸。',
  '老周往前伸出了左手，扶住摇柄，腾出右手握住麻绳，脚跟往后又退了一步。',
].join('\n');

test('the planner sees only grounded recent outcomes, repeated costs and earned agency', () => {
  const chapters = [
    ...Array.from({ length: 1500 }, () => ({ get body() { throw Error('read a distant chapter'); } })),
    chapter('过期的转折', '正文里根本没写过这件事'),
    chapter('救出船家，少年受伤'),
    chapter('救出车夫，少年再度受伤'),
    { ...chapter('误用定稿前的记录'), body: rescue + '后来旧稿被改动。' },
    { body: '' },
    chapter('未来才有的胜利'),
  ];
  const prompt = paceContext(chapters, 1504);
  assert.match(prompt, /第1502章 · 救出船家/);
  assert.match(prompt, /救险、伤病或自损/);
  assert.match(prompt, /享用成果/);
  assert.doesNotMatch(prompt, /未来才有|过期的转折|误用定稿/);
  assert.equal(paceContext([], 0), '');
  assert.equal(paceContext([{body: ''}], 0), '');
  assert(paceContext(Array.from({ length: 6 }, () => chapter('救出受伤对质追杀'.repeat(30))), 5).length <= 600);
});

test('earned gains are revisited only as checks and failed bids are not booked as wins', () => {
  const chapters = [chapter('少年赢得船家信任', '船家已把船桨交给少年'), chapter('少年没能拿到朝廷文书')];
  chapters[0].body = '船家已把船桨交给少年';
  chapters[0].writingReview.length = chapters[0].body.length;
  const prompt = paceContext(chapters, 1);
  assert.match(prompt, /核对第1章的成果是否到手/);
  assert.doesNotMatch(prompt, /核对第2章/);
});

test('a cluster of dense procedural passages earns a soft edit only for another dense candidate', () => {
  const chapters = [{ body: mechanical }, { body: mechanical }, { body: '' }];
  assert.match(paceContext(chapters, 2), /肢体动作集中/);
  const polish = pacePolish(chapters, 2, mechanical);
  assert(mechanical.includes(polish.quote));
  assert.match(polish.instruction, /关键动作/);
  assert.equal(pacePolish(chapters, 0, mechanical), null);
  assert.equal(pacePolish(chapters, 2, source), null);
  assert.equal(paceIssue([{body: ''}], 0, mechanical), null);
  assert.doesNotMatch(paceContext([{body: mechanical}], 0), /肢体动作集中/);
});

test('copying large chunks from the prior, current or candidate text yields a repairable raw quote', () => {
  const changedSpacing = source.replaceAll('，', '，  ').replaceAll('。', '！\n');
  for (const [chapters, index, text, expected] of [
    [[{body: source}, {body: ''}], 1, changedSpacing, /第1章/],
    [[{body: source}], 0, source, /第1章/],
    [[{body: ''}], 0, source + '\n\n' + source, /本节前部/],
    [[{body: gate}, {body: dock}, {body: hide}, {body: ''}], 3, gate + '后来呢？' + hide + '她接着问。' + dock, /第1章/],
  ]) {
    const issue = paceIssue(chapters, index, text);
    assert.match(issue.problem, expected);
    assert(text.includes(issue.evidence));
    assert(issue.evidence.length >= 6 && issue.evidence.length <= 140);
    assert(issue.suggestion.length > 0);
  }
});

test('echoes, short refrains, reused clues and future drafts are not treated as a paste', () => {
  const chapters = [{body: source}, {body: source}, {body: mechanical}];
  assert.equal(paceIssue(chapters, 1, mechanical), null);
  assert.equal(paceIssue(chapters, 1, hide + mechanical), null);
  assert.equal(paceIssue(chapters, 1, '还得往山上走半里，才有地方坐下来歇脚。'.repeat(16)), null);
  assert.equal(paceIssue(chapters, 1, '台下有人应道，方稻生。'), null);
  assert.equal(paceIssue(chapters, 1, undefined), null);
});

test('a short legitimate callback does not become the repair quote for a longer copied passage', () => {
  const chapters = [{body: hide}, {body: gate + dock}];
  const candidate = hide + '后来的事我们都知道了。换一条船，再去下一个码头。' + gate + dock;
  const issue = paceIssue(chapters, 1, candidate);
  assert.match(issue.problem, /第2章/);
  assert((gate + dock).includes(issue.evidence));
});
