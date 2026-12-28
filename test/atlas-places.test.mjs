import assert from 'node:assert/strict';
import test from 'node:test';
import { atlasRoutes } from '../public/atlas.js';
import { groupPlaces } from '../public/atlas-places.js';

const scene = (id, sceneId, name, placeId, place, chapterId = '') =>
  Object.freeze({ id, sceneId, name, placeId, place, chapterId, kind: 'scene' });

test('a place holds multiple scenes and every visit in route order without multiplying chapters', () => {
  const places = [{ id: 'port', name: '新北港' }, { id: 'lane', name: '后巷' }];
  const path = Object.freeze([
    scene('first', 'farewell', '送别', '', '', 'one'),
    scene('side', 'chase', '追逐', 'lane', '后巷', 'two'),
    scene('next', 'farewell', '雨中送别', 'port', '旧北港', 'two'),
    scene('third', 'wait', '等待', 'port', '新北港', 'two'),
    scene('plan', 'arrive', '归来', 'port', '新北港'),
  ]);
  const { hubs, hubFor, unplaced } = groupPlaces(path, places);
  assert.deepEqual(hubs.map(h => h.name), ['新北港', '后巷']);
  assert.equal(hubs[0].placeId, 'port');
  assert.equal(hubs[0].chapterCount, 2);
  assert.equal(hubs[0].sceneOnly, false);
  assert.deepEqual(hubs[0].scenes.map(g => g.sceneId), ['farewell', 'wait', 'arrive']);
  assert.deepEqual(hubs[0].scenes[0].stops, [path[0], path[2]]);
  assert.deepEqual(hubs[0].stops, [path[0], path[2], path[3], path[4]]);
  assert.equal(hubFor.get(path[2]), hubs[0]);
  assert.equal(hubFor.get(path[1]), hubs[1]);
  assert.deepEqual(unplaced, []);
});

test('unique canonical names merge unlinked and chapter-local spellings while different global ids stay separate', () => {
  const places = [
    { id: 'port', name: '南口' },
    { id: 'first', name: '老城' }, { id: 'second', name: '老城' },
    { id: 'local-1', name: '南 口', local: true }, { id: 'local-2', name: '南口', local: true },
    { id: 'x', name: '押运站Ｘ', local: true }, { id: 'y', name: '押运站 x', derived: true },
  ];
  const path = [
    scene('1', '', '交 货', 'local-1', '南 口'),
    scene('2', 'delivery', '交货', 'local-2', '南口'),
    scene('3', '', '交货', '', '南口'),
    scene('4', 'market-a', '赶集', 'first', '老城'),
    scene('5', 'market-b', '赶集', 'first', '老城'),
    scene('6', '', '赶集', 'first', '老城'),
    scene('7', 'market-c', '赶集', 'second', '老城'),
    scene('8', 'market-d', '赶集', '', '老城'),
    scene('9', '', '还钱Ａ', 'x', '押运站Ｘ'),
    scene('10', '', '还 钱 a', 'y', '押运站 x'),
  ];
  const { hubs } = groupPlaces(path, places);
  assert.deepEqual(hubs.map(h => h.placeId), ['port', 'first', 'second', '', '']);
  assert.equal(hubs[0].scenes.length, 1);
  assert.equal(hubs[0].scenes[0].sceneId, 'delivery');
  assert.equal(hubs[0].scenes[0].stops.length, 3);
  assert.deepEqual(hubs[1].scenes.map(group => group.sceneId), ['market-a', 'market-b', '']);
  assert.equal(hubs[4].scenes.length, 1);
  assert.equal(hubs[4].scenes[0].stops.length, 2);
});

test('an unlocated scene stays its own hub when the global scene visits several places', () => {
  const places = [{ id: 'port', name: '港口' }, { id: 'inn', name: '客栈' }];
  const path = [
    scene('1', 'wait', '守候', 'port', '港口'),
    scene('2', 'wait', '守候', 'inn', '客栈'),
    scene('3', 'wait', '守候', 'port', '港口'),
    scene('4', 'wait', '守候', '', ''),
    scene('5', 'wait', '第二次守候', '', ''),
    scene('6', 'wait2', '守候', '', ''),
    scene('7', '', '守 候', '', ''),
    scene('8', '', '守候', '', ''),
  ];
  const { hubs, unplaced } = groupPlaces(path, places);
  assert.deepEqual(hubs.map(h => h.sceneOnly), [false, false, true, true, true]);
  assert.equal(hubs[2].stops.length, 2);
  assert.equal(hubs[3].stops.length, 1);
  assert.equal(hubs[4].stops.length, 2);
  assert.deepEqual(unplaced, []);
});

test('chapter or beat titles never become locations and unassigned chapters remain accessible', () => {
  const path = [
    { id: 'one', kind: 'chapter', chapterId: 'c1', name: '上山' },
    { id: 'two', kind: 'beat', name: '断粮' },
    { id: 'three', kind: 'chapter', chapterId: 'c2', name: '归来', place: '石桥' },
    { id: 'four', kind: 'chapter', chapterId: 'c3', name: '垂钓', place: '石桥' },
    { id: 'five', kind: 'beat', name: '错过', place: '石桥' },
  ];
  const { hubs, unplaced, hubFor } = groupPlaces(path, []);
  assert.deepEqual(unplaced, path.slice(0, 2));
  assert.equal(hubFor.has(path[0]), false);
  assert.equal(hubs.length, 1);
  assert.equal(hubs[0].chapterCount, 2);
  assert.equal(hubs[0].scenes.length, 1);
  assert.equal(hubs[0].scenes[0].id, 'unassigned');
  assert.deepEqual(hubs[0].scenes[0].stops, path.slice(2));
  assert.deepEqual(groupPlaces([], []), { hubs: [], unplaced: [], hubFor: new Map() });
});

test('the projected atlas preserves 2500 chapter visits and their local cast in one location and one recurring scene', () => {
  const bible = {
    characters: Array.from({ length: 1000 }, (_, n) => ({ id: 'user' + n, name: '路人' + n })),
    locations: [{ id: 'station', name: '老车站' }],
    scenes: [{ id: 'meet', name: '接站', place: '老车站', location: 'station' }],
  };
  const chapters = Array.from({ length: 2500 }, (_, n) => ({
    id: 'ch' + (n + 1), title: '进城', map: {
      characters: [{ id: 'passenger', bookPersonId: 'user' + (n % 1000), name: '路人' + (n % 1000) }],
      locations: [{ id: 'local-station', name: '老车站', bookLocationId: 'station' }],
      scenes: [{ id: 'local-meet', name: '接站', bookSceneId: 'meet', location: 'local-station' }],
      relations: [{ from: 'passenger', to: 'local-meet', toKind: 'scene' }],
    },
  }));
  const { stops, places } = atlasRoutes({ bible, chapters });
  const { hubs, hubFor } = groupPlaces(stops, places);
  assert.equal(hubs.length, 1);
  assert.equal(hubs[0].scenes.length, 1);
  assert.equal(hubs[0].chapterCount, 2500);
  assert.equal(hubFor.size, 2500);
  assert.equal(hubs[0].scenes[0].stops[1836], stops[1836]);
  assert.deepEqual(stops[1836].people, ['user836']);
  assert.equal(stops[1836].chapterNumber, 1837);
});
