import assert from 'node:assert/strict';
import test from 'node:test';
import { castArcContext, castNamesForChapter } from '../public/cast-arcs.js';

const spine = (length, castNames = []) => Array.from({ length }, (_, i) =>
  ({ id: 'c' + (i + 1), body: '', _hasText: true, castNames }));

test('save index distinguishes names in the prose from planned cast, stale edits and invented evidence', () => {
  const chapter = { body: '青梅合上书。老吴出海了。', map: { characters: [
    { name: '青梅' }, { name: '青梅' }, { name: '程掌柜' },
  ] }, evolution: [
    { type: 'person', start: 6, quote: '老吴出海了。', name: '老吴' },
    { type: 'state', start: 3, quote: '程掌柜退了。', name: '程掌柜' },
  ] };
  chapter.castNames = castNamesForChapter(chapter);
  assert.deepEqual(chapter.castNames, ['青梅', '老吴']);
  chapter.body = '甲板上空无一人。';
  assert.deepEqual(castNamesForChapter(chapter), []);
  chapter.body = '  ';
  assert.deepEqual(castNamesForChapter(chapter), []);
});

test('a long absence survives a partial worker snapshot and a planned appearance does not erase the gap', () => {
  const chapters = spine(1117, ['唐舟']);
  const current = chapters.at(-1);
  chapters[587].castNames = ['程望川', '唐舟'];
  current.map = { characters: [{ name: '程望川', bookPersonId: 'b' }] };
  const bible = { characters: [
    { id: 'a', name: '唐舟', role: '主人公', state: '自立门户', history: [{ chapterId: 'c510', before: { state: '受人差遣' } }] },
    { id: 'b', name: '程望川', state: '留守渡船' },
  ], relations: [
    { id: 'r', from: 'a', to: 'b', label: '结盟', history: [{ chapterId: 'c410', before: { label: '互疑' } }] },
  ] };
  const book = { chapters, bible };
  const original = structuredClone(book);
  const context = castArcContext(book, current);
  assert.match(context, /程望川.*留守渡船.*第588章.*528章/);
  assert.match(context, /离场经历.*动机.*路径/);
  assert.match(context, /唐舟.*受人差遣 → 自立门户/);
  assert.match(context, /互疑 → 结盟/);
  assert.deepEqual(book, original);
  chapters[1114].castNames = ['程望川'];
  assert.doesNotMatch(castArcContext(book, current), /528章|若重返/);
});

test('repeated appearances prompt a check for earned gains until a real change is recorded', () => {
  const chapters = spine(20, ['林青']);
  const person = { id: 'a', name: '林青', role: '主人公', state: '替班' };
  const book = { chapters, bible: { characters: [person] } };
  const prompt = () => castArcContext(book, chapters.at(-1));
  assert.match(prompt(), /近12章有12章提及.*成果改变/);
  person.history = [{ chapterId: 'c18', before: { state: '替班' } }];
  person.state = '班主';
  assert.match(prompt(), /替班 → 班主/);
  assert.doesNotMatch(prompt(), /未记录新的状态变化/);
});

test('current facts override future arcs, homonyms, nonhuman edges and chapter-specific relationships', () => {
  const chapters = spine(22, ['林青', '阿辛', '小雅']);
  const chapter = chapters[20];
  chapter.map = { characters: [
    { name: '阿青', id: 'local-a', bookPersonId: 'a', state: '暂代掌柜' },
    { name: '阿辛', id: 'local-b', bookPersonId: 'b' },
  ], relations: [{ from: 'local-a', to: 'local-b', label: '佯作陌生人' }] };
  const bible = { characters: [
    { id: 'a', name: '林青', role: '主角', status: 'dead', state: '离世', history: [
      { chapterId: 'c2', before: { status: 'active', state: '跑堂' } },
      { chapterId: 'c22', before: { status: 'active', state: '掌柜' } },
    ] },
    { id: 'b', name: '阿辛' }, { id: 'c', name: '余光', firstChapterId: 'c22' },
    { id: 'd', name: '小雅', status: 'dead' }, { id: 'e', name: '小雅', status: 'active' },
  ], relations: [
    { from: 'a', to: 'b', fromKind: 'place', label: '地点' },
    { id: 'r', from: 'a', to: 'b', label: '决裂', history: [
      { chapterId: 'c22', before: { label: '姐弟' } },
    ] },
  ] };
  const context = castArcContext({ chapters, bible }, chapter, '余光找小雅问阿辛');
  assert.match(context, /林青.*暂代掌柜/);
  assert.match(context, /佯作陌生人/);
  assert.doesNotMatch(context, /已离世|决裂|小雅|余光|地点/);
  chapter.map.relations = [];
  assert.match(castArcContext({ chapters, bible }, chapter), /姐弟/);
});

test('deceased and explicitly absent characters never become routine comeback suggestions', () => {
  const chapters = spine(40);
  chapters[0].castNames = ['陆衡', '余烟'];
  const book = { chapters, bible: { characters: [
    { id: 'a', name: '陆衡', role: '主角', status: 'dead' },
    { id: 'b', name: '余烟', role: '重要配角', status: 'absent' },
  ] } };
  assert.equal(castArcContext(book, chapters.at(-1), '', { closing: true }), '');
  const focus = castArcContext(book, chapters.at(-1), '陆衡、余烟');
  assert.match(focus, /陆衡已离世/);
  assert.match(focus, /余烟已退场/);
  assert.doesNotMatch(focus, /重大托付|离场经历/);
});

test('older books fall back to the actual text, with a shorter horizon at the ending', () => {
  const chapters = Array.from({ length: 10 }, (_, i) => ({ id: String(i), body: '雨落。' }));
  chapters[1].body = '杨肃不肯说。';
  chapters[7].map = { characters: [{ name: '杨肃' }] };
  const book = { chapters, bible: { characters: [{ id: 'a', name: '杨肃', role: '关键证人' }] } };
  assert.equal(castArcContext(book, chapters[9]), '');
  assert.match(castArcContext(book, chapters[9], '', { closing: true }), /临近收束[\s\S]*杨肃.*第2章.*7章/);
  chapters[7].body = '杨肃把证词带来了。';
  assert.doesNotMatch(castArcContext(book, chapters[9], '', { closing: true }), /7章未见/);
});

test('large timelines use recorded names without loading old prose and rotate other overdue names within budget', () => {
  const chapters = spine(2600, ['殷虹']);
  const characters = Array.from({ length: 1100 }, (_, i) =>
    ({ id: String(i), name: '旧人' + i + '号', role: '重要配角', state: '离开乡里'.repeat(20) }));
  characters.push({ id: 'hero', name: '殷虹', role: '主人公' });
  for (const [i, p] of characters.entries()) chapters[i].castNames = [p.name];
  Object.defineProperty(chapters[0], 'body', { get() { assert.fail('must use castNames'); } });
  const book = { chapters, bible: { characters } };
  const context = castArcContext(book, chapters.at(-1), '旧人987号');
  assert.match(context, /旧人987号/);
  assert(context.length <= 700);
  assert.notEqual(context.match(/旧人\d+号/g).join(), castArcContext(book, chapters.at(-2), '旧人987号').match(/旧人\d+号/g).join());
});
