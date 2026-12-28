import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAtlas } from '../public/atlas-data.js';
import { initialStory } from '../public/seed.js';
import { loadLibrary } from '../public/library-data.js';

test('atlas matches imported identities, scene edges and authored beats without placing a whole chapter cast together', () => {
  const book = loadLibrary({ getItem: () => null }, initialStory).books[0];
  const before = structuredClone(book);
  const { stops, places, beats } = buildAtlas(book);
  const [lin, zhou, brother] = book.bible.characters;
  const [letter, pier, next] = stops;
  assert.deepEqual(letter.people, [lin.id]);
  assert.equal(letter.personSources[lin.id], '关系连线');
  assert.deepEqual(letter.chapterPeople, [zhou.id, brother.id]);
  assert.deepEqual(letter.beats, beats.map(beat => beat.id));
  assert.equal(letter.sceneId, book.bible.scenes[0].id);
  assert.equal(letter.localSceneId, 'post-office');
  assert.equal(places.find(item => item.id === letter.placeId).name, '雾港 · 码头邮局');
  assert.equal(pier.chapterNumber, 1);
  assert.deepEqual(pier.people, []);
  assert.deepEqual(pier.beats, []);
  assert.equal(next.kind, 'chapter');
  assert.equal(next.chapterNumber, 2);
  assert.equal(stops.length, 4);
  assert.deepEqual(book, before);
});

test('planned locations, scene and beat mentions stay distinct from chapter records and namesakes', () => {
  const bible = {
    characters: [{ id: 'son', name: '陈九' }, { id: 'mother', name: '陈九娘' },
      { id: 'other', name: '韩师傅' }, { id: 'master', name: '韩师傅' }],
    locations: [{ id: 'rail', name: '津浦铁路' }],
    scenes: [
      { id: 'a', name: '典地夜话', place: '柳洼村', detail: '陈九娘决定逃荒。' },
      { id: 'b', name: '塌方', place: '津浦铁路', detail: '韩师傅点名。' },
      { id: 'c', name: '归来', place: '柳洼村' },
    ],
    beats: [
      { id: '1', name: '出发', detail: '陈九到津浦铁路上工' },
      { id: '2', name: '重访', detail: '陈九想起柳洼村' },
    ],
  };
  const { stops, places } = buildAtlas({ bible });
  assert.deepEqual(stops.map(s => s.sceneId), ['a','b','c']);
  assert.ok(stops.every(s => s.source === 'plan' && !s.chapterId));
  assert.deepEqual(stops[0].people, ['mother']);
  assert.deepEqual(stops[1].people, ['son']);
  assert.deepEqual(stops[1].beats, ['1']);
  assert.equal(stops[1].personSources.son, '情节提及');
  assert.equal(stops[1].placeId, 'rail');
  assert.equal(stops[0].placeId, stops[2].placeId);
  assert.equal(places.length, 2);
  assert.deepEqual(stops[2].people, []);
});

test('explicit links take priority over name, stale ids do not alias replacements, and local changes stay local', () => {
  const bible = {
    characters: [{ id: 'a', name: '戚平' }, { id: 'b', name: '戚平' }, { id: 'c', name: '唐桥' }],
    locations: [{ id: 'p', name: '旧城' }],
    scenes: [{ id: 'r', name: '渡江', place: '旧城' }, { id: 's', name: '追捕' }],
  };
  const chapter = { id: 'first', title: '夜渡', map: {
    characters: [{ id: '1', name: '戚掌柜', bookPersonId: 'b' }, { id: '2', name: '唐桥', bookPersonId: 'missing' }],
    locations: [{ id: 'dock', name: '旧城渡口', bookLocationId: 'p' }],
    scenes: [{ id: 'cross', name: '登船', bookSceneId: 'r', location: 'dock' }, { id: 'hide', name: '藏身' }],
    relations: [{ from: 'cross', fromKind: 'scene', to: '1' }],
    beats: [{ id: 'late', name: '追逐', scene: 'hide' }, { id: 'early', name: '夜渡', scene: 'cross' },
      { id: 'loose', name: '替戚掌柜还债' }],
  } };
  const atlas = buildAtlas({ bible, chapters: [chapter, { ...chapter, id: 'second' }] });
  const [hidden, crossed, hiddenAgain, crossedAgain, planned] = atlas.stops;
  assert.deepEqual(atlas.stops.map(s => s.name), ['藏身', '登船', '藏身', '登船', '追捕']);
  assert.equal(planned.source, 'plan');
  assert.notEqual(hidden.id, hiddenAgain.id);
  assert.notEqual(crossed.id, crossedAgain.id);
  assert.equal(crossed.sceneId, 'r');
  assert.equal(crossed.placeId, 'p');
  assert.equal(crossed.place, '旧城渡口');
  assert.deepEqual(crossed.people, ['b']);
  assert.equal(crossed.chapterPeople.length, 1);
  assert.notEqual(crossed.chapterPeople[0], 'c');
  assert.ok(atlas.people.some(p => p.id === crossed.chapterPeople[0] && p.local && p.chapterId === 'first'));
  assert.deepEqual(hidden.people, []);
  assert.equal(hidden.chapterBeats.length, 1);
  assert.equal(atlas.beats.find(b => b.id === hidden.chapterBeats[0]).name, '替戚掌柜还债');
});

test('scene witnesses require the same quote at the saved offset, plans and chapter-only proposals do not count as evidence', () => {
  const bible = {
    characters: [{ id: 'sun', name: '孙骁' }], scenes: [{ id: 'bridge', name: '决堤' }],
  };
  const quote = '孙骁划船到桥下。';
  const chapter = {
    id: 'one', title: '水灾', body: '夜。' + quote,
    autoOutline: { proposals: { characters: [{ name: '赵传' }] } },
    map: { scenes: [{ id: 'local', name: '决堤' }] },
    evolution: [{ type: 'scene', entityId: 'bridge', start: 2, quote }],
  };
  const { stops, people } = buildAtlas({ bible, chapters: [chapter] });
  assert.equal(people.length, 1);
  assert.equal(stops[0].personSources.sun, '演变记录');
  chapter.body = '只是风雨。';
  assert.deepEqual(buildAtlas({ bible, chapters: [chapter] }).stops[0].people, []);
});

test('the atlas has useful fallbacks for outline-only or location-only workspaces', () => {
  const bible = { locations: [{ id: 'a', name: '龙湾码头' }] };
  assert.deepEqual(buildAtlas({}).stops, []);
  assert.equal(buildAtlas({ bible }).stops[0].kind, 'place');
  bible.beats = [{ id: 'b', name: '停船', detail: '在龙湾码头等人' }];
  const [stop] = buildAtlas({ bible }).stops;
  assert.equal(stop.kind, 'beat');
  assert.equal(stop.placeId, 'a');
  assert.deepEqual(stop.beats, ['b']);
});

test('large cast queries use settings only, keep planned scenes, and never read manuscript bodies without witnesses', () => {
  const characters = Array.from({ length: 1000 }, (_, i) => ({ id: 'id' + i, name: '旅人' + i }));
  const scenes = characters.map(({ name }, i) => ({ id: 's' + i, name: '场' + i, detail: name + '下船。' }));
  const chapters = Array.from({ length: 100 }, (_, i) => ({
    id: 'c' + i, title: '第' + i + '章', get body() { throw Error('unexpected manuscript scan'); },
    map: { scenes: [{ ...scenes[i], id: 'probe', bookSceneId: scenes[i].id }] },
  }));
  const { stops } = buildAtlas({ bible: { characters, scenes }, chapters });
  assert.equal(stops.length, 1000);
  assert.deepEqual(stops[999].people, ['id999']);
  assert.deepEqual(stops[25].people, ['id25']);
  assert.equal(stops[99].source, 'chapter');
  assert.equal(stops[100].source, 'plan');
});

test('legacy minimal scene imports recover book details and explicit cast links without importing people from another chapter', () => {
  const bible = {
    characters: [{ id: 'a', name: '许小山' }, { id: 'b', name: '许小山' }],
    scenes: [{ id: 'wharf', name: '初见', detail: '天色向晚。', place: '南渡口' }],
    relations: ['a', 'b'].map(from => ({ from, toKind: 'scene', to: 'wharf' })),
  };
  const map = {
    characters: [{ id: 'author', bookPersonId: 'a', name: '许小山' }],
    scenes: [{ id: 'local', bookSceneId: 'wharf', name: '初见' }],
  };
  const book = { bible, chapters: [{ id: 'one', title: '夜', map }] };
  const [stop] = buildAtlas(book).stops;
  assert.deepEqual(stop.people, ['a']);
  assert.equal(stop.place, '南渡口');
  assert.equal(stop.detail, '天色向晚。');
  map.scenes[0].place = '';
  map.scenes[0].detail = '';
  const [changed] = buildAtlas(book).stops;
  assert.equal(changed.place, '');
  assert.equal(changed.detail, '');
});

test('repeated places do not leak unnamed beats to a different place with a shorter name', () => {
  const { stops } = buildAtlas({ bible: {
    scenes: [{ id: 'a', name: '下船', place: '东港' }, { id: 'b', name: '躲雨', place: '东港口' },
      { id: 'c', name: '还船', place: '东港口' }],
    beats: [{ id: 'loose', name: '东港口等人' }, { id: 'exact', name: '东港接客' }],
  } });
  assert.deepEqual(stops.map(stop => stop.beats), [['exact'], [], []]);
});

function longBook(count) {
  const characters = Array.from({ length: 1000 }, (_, i) => ({ id: 'p' + i, name: '船工' + i }));
  const locations = Array.from({ length: 250 }, (_, i) => ({ id: 'l' + i, name: '渡口' + i }));
  const scenes = [], chapters = [];
  for (let index = 0; index < count; index++) {
    const location = locations[index % locations.length];
    const cast = Array.from({ length: 6 }, (_, i) => characters[(index + i) % characters.length]);
    const map = {
      characters: cast.map(({ id, name }, i) => ({ id: 'actor' + i, name, bookPersonId: id })),
      locations: [{ id: 'bank', name: location.name, bookLocationId: location.id }],
      scenes: [], relations: [], beats: [],
    };
    for (let j = 0; j <= index % 3; j++) {
      const id = 's' + scenes.length;
      const name = '行舟' + scenes.length;
      const local = 'stop' + j;
      scenes.push({ id, name, place: location.name, detail: cast[1].name + '将船桨收回。' });
      map.scenes.push({ id: local, name, location: 'bank', bookSceneId: id });
      map.relations.push({ from: 'actor0', toKind: 'scene', to: local });
      map.beats.push({ id: 'beat' + j, name: '转舵' + j, detail: cast[2].name + '改道前行。', scene: local });
    }
    chapters.push({
      id: 'c' + index, title: '远行' + index, map,
      get body() { throw Error('must not scan chapter text for the atlas'); },
    });
  }
  return { bible: { characters, locations, scenes }, chapters };
}

test('2500 chapters and 1000 people retain all 4999 scenes, local beats and attribution with bounded catalogue reads', () => {
  const book = longBook(2500);
  // Count operations rather than asserting elapsed milliseconds on a busy CI worker.
  let nameReads = 0;
  for (const person of book.bible.characters) {
    const name = person.name;
    Object.defineProperty(person, 'name', { get() { nameReads++; return name; } });
  }
  const atlas = buildAtlas(book);
  assert.equal(atlas.people.length, 1000);
  assert.equal(atlas.stops.length, 4999);
  assert.equal(atlas.places.length, 250);
  assert.equal(atlas.beats.length, 4999);
  assert.equal(new Set(atlas.stops.map(stop => stop.id)).size, atlas.stops.length);
  assert.ok(nameReads < 50000, 'global people were repeatedly scanned');
  for (let i = 0; i < atlas.stops.length; i++) {
    const stop = atlas.stops[i];
    assert.equal(stop.sceneId, 's' + i);
    assert.equal(stop.placeId, 'l' + (stop.chapterNumber - 1) % 250);
    assert.equal(stop.beats[0], atlas.beats[i].id);
    assert.equal(stop.people.length, 3);
    assert.equal(stop.chapterPeople.length, 3);
  }
  assert.equal(atlas.stops.at(-1).chapterNumber, 2500);
  assert.deepEqual(atlas.stops.at(-1).personSources, { p499: '关系连线', p500: '场景提及', p501: '情节提及' });
});
