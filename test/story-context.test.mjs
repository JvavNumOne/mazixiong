import assert from 'node:assert/strict';
import test from 'node:test';
import { asOfChapter, bookContextFor, recentStageFor } from '../public/story-context.js';
import { emptyStoryMap } from '../public/story-map-data.js';

const draft = id => ({ id, body: '', map: emptyStoryMap() });

test('an earlier chapter sees the cast, locations and relationships of its own time', () => {
  const chapters = ['rain', 'bridge', 'goodbye'].map(draft);
  const [rain, bridge, goodbye] = chapters;
  const bible = emptyStoryMap();
  bible.characters.push({ id: 'a', name: '林舟', role: '主角', status: 'dead', state: '离世', history: [
    { chapterId: bridge.id, before: { status: 'active', state: '学徒' } },
    { chapterId: goodbye.id, before: { status: 'absent', state: '上京当差' } },
  ] }, { id: 'b', name: '程渡' }, { id: 'c', name: '阿青', firstChapterId: bridge.id });
  bible.relations.push({ id: 'ab', from: 'a', to: 'b', label: '决裂', detail: '卖掉船票', history: [
    { chapterId: bridge.id, before: { label: '同门', detail: '一起学艺' } },
  ] }, { id: 'ac', from: 'a', to: 'c', label: '受托' },
  { id: 'ba', from: 'b', to: 'a', label: '悼念', firstChapterId: goodbye.id });
  bible.locations.push({ id: 'market', name: '灯市', firstChapterId: bridge.id });
  bible.scenes.push({ id: 'trip', name: '认人', place: '灯市', firstChapterId: bridge.id });
  const book = { chapters, bible };
  const original = structuredClone(book);
  const early = bookContextFor(book, rain, '阿青在灯市认人');
  assert.equal(early.characters[0].state, '学徒');
  assert.equal(early.characters[0].status, 'active');
  assert.equal(early.characters.length, 2);
  assert.equal(early.locations.length + early.scenes.length, 0);
  assert.deepEqual(early.relations.map(link => [link.label, link.detail]), [['同门', '一起学艺']]);
  assert.doesNotMatch(JSON.stringify(early), /阿青|离世|决裂|卖掉船票|上京当差|灯市|悼念/);
  const middle = asOfChapter(book, bridge).bible;
  assert.equal(middle.characters[0].state, '上京当差');
  assert.equal(middle.characters[0].status, 'absent');
  assert.equal(middle.characters.length, 3);
  assert.equal(middle.relations.length, 2);
  assert.equal(middle.relations[0].label, '决裂');
  assert.equal(middle.locations.length + middle.scenes.length, 2);
  assert(!JSON.stringify(middle).includes('history'));
  assert.equal(bookContextFor(book, goodbye).characters[0].status, 'dead');
  assert.deepEqual(book, original);
});

test('a large roster keeps explicit names, main characters, contacts, locations and role matches within budget', () => {
  const bible = emptyStoryMap();
  for (let i = 0; i < 240; i++) {
    bible.characters.push({ id: 'p' + i, name: '旧人' + i, role: '住户', personality: '谨慎'.repeat(5000) });
    bible.locations.push({ id: 'l' + i, name: '村落' + i });
    bible.scenes.push({ id: 's' + i, name: '村宴' + i, place: '村落' + i });
    bible.relations.push({ id: 'r' + i, from: 'p' + i, to: 'p' + (i + 1), label: '邻居' });
    bible.beats.push({ id: 'b' + i, name: '年月' + i });
  }
  bible.characters.push(
    { id: 'central', name: '秋生', role: '男主角' }, { id: 'old', name: '谢三娘', status: 'absent', state: '出走' },
    { id: 'contact', name: '方小七' }, { id: 'local', name: '晚娘' }, { id: 'dead', name: '陆四', status: 'dead' },
    { id: 'match', name: '何直', role: '修钟匠' },
  );
  bible.relations.push({ id: 'kin', from: 'old', to: 'contact', label: '收养' });
  bible.locations.push({ id: 'l', name: '旧港' });
  bible.scenes.push({ id: 's', name: '归船', place: '旧地名', location: 'l' });
  const chapter = draft('current');
  chapter.map.characters.push({ name: '本章别名', bookPersonId: 'local' });
  const old = Array.from({ length: 3000 }, (_, n) => ({
    id: 'old' + n,
    get body() { assert.fail('reading the entire novel is not needed'); },
  }));
  const book = { bible, chapters: [...old, {}, {}, {}, chapter] };
  const map = bookContextFor(book, chapter, '谢三娘回旧港找修钟匠，打听陆四的死因。');
  const names = map.characters.map(item => item.name);
  for (const name of ['秋生', '谢三娘', '方小七', '晚娘', '陆四', '何直']) assert(names.includes(name), name);
  assert.equal(map.characters.find(item => item.name === '谢三娘').status, 'absent');
  assert.equal(map.characters.find(item => item.name === '陆四').status, 'dead');
  assert(map.locations.some(place => place.name === '旧港'));
  assert(map.scenes.some(scene => scene.name === '归船' && scene.place === '旧港'));
  assert(map.relations.some(edge => edge.label === '收养'));
  assert(map.relations.every(edge => names.includes(edge.from) && names.includes(edge.to)));
  assert(map.characters.length <= 16 && map.relations.length <= 16);
  assert(map.scenes.length <= 8 && map.locations.length <= 8 && map.beats.length <= 12);
  assert(JSON.stringify(map).length < 20000);
  assert.equal(bible.characters[0].personality.length, 10000);
});

test('recent stage hints flag recurring names and places without counting future chapters or blank plans', () => {
  const chapters = ['one', 'two', 'three', 'four', 'five'].map(draft);
  const bible = emptyStoryMap();
  bible.characters = [{ id: 'a', name: '严青' }];
  bible.locations = [{ id: 'l', name: '桃渡' }];
  for (const chapter of chapters.slice(0, 3)) chapter.body = '严青又来桃渡。';
  chapters[1].map.characters = [{ name: '严青' }];
  chapters[2].map.scenes = [{ place: '桃渡' }];
  chapters[3].map.characters = [{ name: '未登场' }];
  chapters[4].body = '后来到了宁州。';
  chapters[4].map.locations = [{ name: '宁州' }];
  const report = recentStageFor({ chapters, bible }, chapters[3]);
  assert.match(report, /连续三章都有的人物.*严青/);
  assert.match(report, /连续三章都有的地点.*桃渡/);
  assert.doesNotMatch(report, /宁州|未登场|第4章|第5章/);
  assert.equal(recentStageFor({ chapters: [draft('new')] }, null), '');
});
