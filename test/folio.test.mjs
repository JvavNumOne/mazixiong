import { strict as assert } from 'node:assert';
import test from 'node:test';
import { indexRecords, findRecords } from '../public/folio-index.js';
import { atlasRoutes, plotStops } from '../public/atlas.js';

test('a thousand-person directory resolves relationship, status and chapter filters without reading prose', () => {
  const characters = Array.from({ length: 1000 }, (_, i) => ({ id: 'p' + i, name: '陈' + i }));
  Object.assign(characters[999], { role: '掌柜', status: 'absent', starred: true });
  const book = {
    bible: { characters, relations: [{ from: 'p999', to: 'p8', label: '师徒' }] },
    chapters: [{ id: 'c', title: '初遇', get body() { throw new Error('read manuscript'); },
      map: { characters: [{ name: '老掌柜', bookPersonId: 'p999' }, { name: '陈999' }] } }],
  };
  const rows = indexRecords(book, 'characters');
  assert.equal(findRecords(rows, { query: '陈８' })[0].item.id, 'p8');
  assert.equal(findRecords(rows, { query: '掌柜 师徒 陈8 初遇', filter: 'star' })[0].item.id, 'p999');
  assert.equal(findRecords(rows, { filter: 'absent' }).length, 1);
  assert.equal(findRecords(rows, { filter: 'linked' }).length, 2);
  assert.equal(findRecords(rows, { filter: 'detached' }).length, 998);
  assert.deepEqual(findRecords(rows, { filter: 'current', active: 'c' }).map(row => row.chapters.length), [1]);
});

test('namesakes are only assigned to a chapter by their stable id', () => {
  const rows = indexRecords({
    bible: { characters: [{ id: 'a', name: '阿满' }, { id: 'b', name: '阿满' }], relations: [] },
    chapters: [{ id: 'c', map: { characters: [{ name: '阿满' }, { name: '阿满', bookPersonId: 'b' }] } }],
  }, 'characters');
  assert.deepEqual(rows.map(row => row.chapters.length), [0, 1]);
});

test('planned storylines keep their sequence and manual associations as scenes enter the manuscript', () => {
  const book = {
    bible: {
      characters: [{ id: 'a', name: '韩师傅' }, { id: 'b', name: '陈九' }],
      scenes: [{ id: 's', name: '离村', detail: '陈九出门' }, { id: 't', name: '归家' }],
      beats: [{ id: 'beat', name: '重逢' }],
    },
    storyAtlas: {
      routes: [{ id: 'r', name: '回忆', stops: ['scene:t', 'scene:s', 'scene:removed'] }],
      links: { 'scene:s': { people: { add: ['a'], remove: ['b'] }, beats: { add: ['beat'] } } },
    },
    chapters: [],
  };
  for (const draft of [false, true]) {
    if (draft) book.chapters.push({ id: 'c', title: '离乡', map: {
      scenes: [{ id: 'local', name: '出发', bookSceneId: 's', detail: '陈九出门' }],
    } });
    const original = structuredClone(book);
    const { routes } = atlasRoutes(book);
    assert.deepEqual(routes[0].stops.map(stop => stop.sceneId), ['t', 's']);
    const stop = routes[0].stops[1];
    assert.deepEqual(stop.people, ['a']);
    assert.deepEqual(stop.beats, ['beat']);
    assert.equal(stop.personSources.a, '手动关联');
    if (draft) assert.equal(stop.chapterId, 'c');
    assert.deepEqual(book, original);
  }
});

test('the map keeps each stop on screen in both wide and narrow layouts', () => {
  for (const [width, height, count] of [[330, 390, 4], [532, 310, 6], [580, 340, 8], [1120, 620, 8]]) {
    const positions = plotStops(count, width, height);
    assert.equal(positions.length, count);
    for (const { x, y } of positions) {
      assert.ok(x > 55 && width - x > 55 && y > 55 && height - y > 55);
    }
  }
});
