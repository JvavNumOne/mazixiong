import test from 'node:test';
import assert from 'node:assert/strict';
import { makeBook, makeChapter } from '../public/library-data.js';
import { stageChapter, canResumeOutline, pendingProposals, applyEvolution } from '../public/story-evolution.js';
import { bookContextFor } from '../public/story-context.js';

const proposals = {
  characters: [{ name: '顾苇', role: '摆渡人', personality: '善察风色' }, { name: '乔县令', role: '县令' }],
  locations: [{ name: '石门渡', detail: '城外末班渡口' }],
  scenes: [{ name: '夜渡', place: '石门渡', detail: '师徒分道' }],
};
const plan = { cast: ['林照', '周师傅', '顾苇'], scenes: ['夜渡'], locations: ['石门渡'],
  goal: '渡江', beats: ['登船'], turn: '决裂', ending: '开船', proposals };

function setup() {
  const book = makeBook({ title: '江岸', characters: [
    { name: '林照', role: '学徒', personality: '惜字如金' }, { name: '周师傅', role: '师傅' },
  ], relations: [{ from: '林照', to: '周师傅', label: '师徒', detail: '三年前拜师' }] });
  const first = makeChapter('学艺', book, new Set(book.bible.characters.map(person => 'person:' + person.id)));
  first.body = '林照给周师傅敬茶。';
  const chapter = makeChapter('分别', book, new Set());
  book.chapters.push(first, chapter);
  stageChapter(book, chapter, plan, '离乡');
  return { book, first, chapter };
}

const place = '石门渡入夜后只剩一条船。';
const arrival = '摆渡人顾苇持篙上船。';
const split = '林照与周师傅当场断绝了师徒情分。';
const leave = '周师傅转身回了老家。';
const change = '林照接过船篙，头一回独掌了舵。';
const events = {
  characters: [{ ...proposals.characters[0], quote: arrival }, { ...proposals.characters[1], quote: '乔县令坐在船上。' }],
  locations: [{ ...proposals.locations[0], quote: place }],
  scenes: [{ ...proposals.scenes[0], active: true, quote: place }],
  states: [{ name: '林照', status: 'active', state: '能独立掌舵', quote: change },
    { name: '周师傅', status: 'absent', state: '回乡', quote: leave }],
  relations: [{ from: '林照', to: '周师傅', label: '决裂', detail: '在渡口决裂', quote: split }],
};
const passage = place + arrival + split + leave + change;
function append(book, chapter, text, value) {
  const start = chapter.body.length;
  chapter.body += text;
  return applyEvolution(book, chapter, start, chapter.body.length, value);
}

test('proposed cards wait for prose, two maps share origins, earlier cast and relationships stay historical', () => {
  const { book, first, chapter } = setup();
  const initial = structuredClone(first);
  const { bible } = book;
  assert.equal(chapter.map.characters.length, 2);
  assert.equal(chapter.map.scenes.length, 0);
  assert.equal(bible.characters.length, 2);
  assert.equal(pendingProposals(book, chapter).characters.length, 2);
  assert.equal(append(book, chapter, passage, events), 6);
  assert.equal(applyEvolution(book, chapter, 0, passage.length, events), 0);
  assert.equal(chapter.evolution.length, 6);
  for (const event of chapter.evolution) assert.equal(chapter.body.slice(event.start, event.start + event.quote.length), event.quote);
  assert.equal(bible.characters.length, 3);
  assert.equal(chapter.map.characters[2].bookPersonId, bible.characters[2].id);
  assert.equal(chapter.map.locations[0].bookLocationId, bible.locations[0].id);
  assert.equal(chapter.map.scenes[0].bookSceneId, bible.scenes[0].id);
  assert.equal(chapter.map.scenes[0].location, chapter.map.locations[0].id);
  assert.equal(chapter.map.activeScene, chapter.map.scenes[0].id);
  assert.equal(bible.scenes[0].location, bible.locations[0].id);
  assert.equal(bible.characters[0].role, '学徒');
  assert.equal(bible.characters[0].personality, '惜字如金');
  assert.equal(chapter.map.characters[0].state, '能独立掌舵');
  assert.equal(bible.characters[1].status, 'absent');
  assert.deepEqual(pendingProposals(book, chapter).characters.map(item => item.name), ['乔县令']);
  for (const map of [bible, chapter.map]) assert.deepEqual(map.relations.map(item => item.label), ['决裂']);
  assert.deepEqual(first, initial);
  const earlier = bookContextFor(book, first);
  assert.equal(earlier.characters[0].state, undefined);
  assert.equal(earlier.characters.length, 2);
  assert.equal(earlier.relations[0].label, '师徒');
  assert.equal(earlier.locations.length, 0);
  const next = makeChapter('回头', book, new Set());
  book.chapters.push(next);
  stageChapter(book, next, plan);
  assert.deepEqual(next.map.characters.map(item => item.name), ['林照', '顾苇']);
  assert.equal(next.map.characters[0].history, undefined);
  assert.equal(next.map.characters[0].state, '能独立掌舵');
  assert.equal(next.map.scenes[0].location, next.map.locations[0].id);
  const quote = '周师傅骑驴追上了他们。';
  assert.equal(append(book, next, quote, { states: [{ name: '周师傅', status: 'active', state: '回来追债', quote }] }), 1);
  assert.equal(next.map.characters[2].bookPersonId, bible.characters[1].id);
  assert.equal(next.map.relations[0].label, '决裂');
  assert.equal(bookContextFor(book, chapter).characters[1].status, 'absent');
  assert.equal(bookContextFor(book, next).characters[1].status, 'active');
  assert.equal(append(book, chapter, change, events), 0);
});

test('reject bad evidence, duplicate names, and automatic revival, preserve author-edited local edges', () => {
  const { book, chapter } = setup();
  chapter.map.relations[0].label = '暗中保护';
  book.bible.characters.push({ id: 'x', name: '顾苇' }, { id: 'y', name: '顾苇' });
  assert.equal(append(book, chapter, arrival + place + place, events), 0);
  assert.equal(book.bible.locations.length, 0);
  assert.equal(chapter.map.characters.length, 2);
  assert.equal(append(book, chapter, split, events), 1);
  assert.equal(chapter.map.relations[0].label, '暗中保护');
  assert.equal(book.bible.relations[0].label, '决裂');
  function update(quote, status) {
    return append(book, chapter, quote, { states: [{ name: '周师傅', status, state: quote, quote }] });
  }
  assert.equal(update('传闻周师傅死在了江上。', 'dead'), 0);
  assert.equal(update('周师傅坐船顺江而下。', 'absent'), 1);
  assert.equal(update('周师傅在客栈病故。', 'dead'), 1);
  assert.equal(update('周师傅再一次登上了船。', 'active'), 0);
  assert.equal(book.bible.characters[1].status, 'dead');
  assert.equal(book.bible.characters[1].history.length, 1);
});

test('resume preserves one coherent plan and the author’s own local state', () => {
  const { book, chapter } = setup();
  chapter.map.characters[0].state = '本章仍需隐瞒身份';
  book.bible.characters.push({ id: 'x', name: '宋知县' });
  assert.equal(canResumeOutline(chapter, null, '另写一个走向'), false);
  assert.equal(canResumeOutline(chapter, null, ''), true);
  stageChapter(book, chapter, { ...plan, cast: ['宋知县'], goal: '告状', proposals: {} }, '', true);
  assert.equal(chapter.autoOutline.goal, '渡江');
  assert.equal(chapter.autoOutline.authorDirection, '离乡');
  assert.equal(chapter.autoOutline.proposals.characters.length, 2);
  assert.equal(chapter.map.characters.length, 2);
  append(book, chapter, change, events);
  assert.equal(chapter.map.characters[0].state, '本章仍需隐瞒身份');
  assert.equal(book.bible.characters[0].state, '能独立掌舵');
});

test('an existing blank refreshes inherited states without overwriting a custom chapter direction', () => {
  const { book, chapter } = setup();
  const blank = makeChapter('远行', book, new Set(book.bible.characters.map(person => 'person:' + person.id)));
  blank.map.characters[1].state = '本章改用书信交代近况';
  book.chapters.push(blank);
  append(book, chapter, passage, events);
  stageChapter(book, blank, plan);
  assert.equal(blank.map.characters[0].state, '能独立掌舵');
  assert.equal(blank.map.characters[1].status, 'absent');
  assert.equal(blank.map.characters[1].state, '本章改用书信交代近况');
  assert.equal(blank.map.relations[0].label, '决裂');
});

test('one scene can span multiple chapters without a place, duplicate cards or a namesake mix-up', () => {
  const book = makeBook({ title: '长夜', scenes: [
    { name: '谈判', detail: '第一次和谈' }, { name: '谈判', detail: '第二次和谈' },
  ] });
  const source = book.bible.scenes[1];
  const opening = makeChapter('落座', book, new Set(['scene:' + source.id]));
  opening.body = '双方各自落座。';
  opening.map.scenes[0].name = '帐中和谈';
  book.chapters.push(opening);
  for (const name of ['帐中和谈', '谈判']) {
    const next = makeChapter('交涉', book, new Set());
    book.chapters.push(next);
    stageChapter(book, next, { ...plan, action: 'next', locations: [], scenes: [name], proposals: {}, continueScene: true });
    assert.equal(next.map.scenes.length, 1);
    assert.equal(next.map.locations.length, 0);
    assert.equal(next.map.scenes[0].bookSceneId, source.id);
    assert.equal(next.map.activeScene, next.map.scenes[0].id);
    next.body = '双方仍未达成共识。';
  }
  assert.equal(new Set(book.chapters.map(entry => entry.map.activeScene)).size, 3);
  assert.equal(book.bible.scenes.length, 2);
  assert.equal(opening.map.scenes[0].name, '帐中和谈');
});

test('a free-text place can continue across chapters without creating a new location', () => {
  const book = makeBook({ title: '夜雨', scenes: [{ name: '守夜', place: '半山破庙' }] });
  const source = book.bible.scenes[0];
  const first = makeChapter('上山', book, new Set(['scene:' + source.id]));
  const second = makeChapter('天明', book, new Set());
  book.chapters.push(first, second);
  stageChapter(book, second, { ...plan, action:'next', locations:[], scenes:['守夜'], continueScene:true });
  assert.equal(second.map.scenes[0].bookSceneId, source.id);
  assert.equal(second.map.scenes[0].place, '半山破庙');
  assert.deepEqual(second.map.locations, []);
});

test('no implicit carry when the plan is silent or ambiguous, the link went stale or the next scene differs', () => {
  const book = makeBook({ title: '码头', locations: [{ name: '渡口' }, { name: '街口' }],
    scenes: [{ name: '告别', place: '渡口' }, { name: '重逢', place: '渡口' }, { name: '告别', place: '街口' }] });
  const [origin, other] = book.bible.scenes;
  const opening = makeChapter('别离', book, new Set(['scene:' + origin.id]));
  opening.body = '汽笛响了。';
  function next(options, preset = []) {
    const blank = makeChapter('启程', book, new Set(preset));
    book.chapters = [opening, blank];
    stageChapter(book, blank, { ...plan, action: 'next', locations: [], scenes: [], proposals: {}, ...options });
    return blank.map.scenes.map(item => item.bookSceneId);
  }
  assert.deepEqual(next({}), []);
  assert.deepEqual(next({ scenes: ['告别'] }), []);
  assert.deepEqual(next({ continueScene: true, locations: ['街口'] }), []);
  assert.deepEqual(next({ continueScene: true, scenes: ['重逢'] }), [other.id]);
  assert.deepEqual(next({ continueScene: true, scenes: ['告别'] }, ['scene:' + other.id]), [other.id]);
  assert.deepEqual(next({ continueScene: true, scenes: ['告别'] }), [origin.id]);
  book.bible.scenes.shift();
  assert.deepEqual(next({ continueScene: true, scenes: ['告别'] }), []);
});

test('a book can grow beyond a chapter roster, and author-defined chapter settings survive automatic staging', () => {
  const { book, chapter } = setup();
  chapter.map.characters[0].personality = '本章故作开朗';
  for (let i = 0; i < 50; i++) book.bible.characters.push({ id: 'old' + i, name: '旧人' + i, role: '路人' });
  stageChapter(book, chapter, plan);
  assert.equal(chapter.map.characters.length, 2);
  assert.equal(chapter.map.characters[0].personality, '本章故作开朗');
  assert.equal(append(book, chapter, arrival, events), 1);
  assert.equal(book.bible.characters.length, 53);
  assert.equal(chapter.map.characters.length, 3);
  assert.equal(bookContextFor(book, chapter, '召回旧人49').characters.some(item => item.name === '旧人49'), true);
});
