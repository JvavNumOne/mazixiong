import { test } from 'node:test';
import assert from 'node:assert/strict';
import { castPage } from '../public/evolution-ui.js';

function book() {
  const characters = Array.from({ length: 1000 }, (_, n) => ({ id: 'p' + n, name: '乘客' + n }));
  characters[0].name = characters[999].name = '陈九';
  characters[1].name = '陈九娘';
  const relations = Array.from({ length: 65 }, (_, n) => {
    const a = 'p999', b = 'p' + (n + 1);
    return { id: 'r' + n, from: n % 2 ? a : b, to: n % 2 ? b : a };
  });
  relations.push({ id: 'duplicate-pair', from: 'p999', to: 'p2' });
  return { characters, relations, positions: { 'person:p999': { x: 122, y: 215 } }, locations: [], scenes: [] };
}

test('the final person in a thousand-person cast retains their unique focus and every inbound or outbound contact', () => {
  const data = book();
  const before = structuredClone(data);
  for (const size of [9, 24]) {
    const peers = new Set(), links = new Set();
    for (let page = 0; ; page++) {
      const projection = castPage(data, { page, size, focusId: 'p999', query: '陈九' });
      assert.equal(projection.page, page);
      assert.deepEqual([...projection.centers], ['p999']);
      assert.equal(projection.total, 65);
      const { map } = projection;
      assert.equal(map.characters[0], data.characters[999]);
      assert.ok(map.characters.length <= size);
      assert.ok(!map.characters.includes(data.characters[0]));
      for (const peer of map.characters.slice(1)) peers.add(peer.id);
      for (const link of map.relations) links.add(link.id);
      map.positions['person:p999'].x++;
      if (page === projection.last) break;
    }
    assert.equal(peers.size, 65);
    assert.equal(links.size, 66);
  }
  assert.deepEqual(data, before);
});

test('name lookup retains partial and duplicate names, supports several terms and clears back to the whole cast', () => {
  const data = book();
  assert.deepEqual([...castPage(data, { query: ' 陈九 ' }).centers], ['p0', 'p999', 'p1']);
  assert.deepEqual([...castPage(data, { query: '乘客９２４，乘客888、乘客924' }).centers], ['p888', 'p924']);
  assert.equal(castPage(data, { query: '不存在' }).map.characters.length, 0);
  const result = castPage(data, { query: '乘客', page: 999 });
  assert.equal(result.total, 997);
  assert.equal(result.page, result.last);
  assert.equal(result.end, 997);
  assert.equal(castPage(data).total, 1000);
});

test('small books can focus on isolated people and clear an obsolete id without losing other records', () => {
  const data = { characters: [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }], relations: [], positions: {} };
  const selected = castPage(data, { focusId: 'b' });
  assert.equal(selected.total, 0);
  assert.equal(selected.map.characters[0], data.characters[1]);
  assert.equal(castPage(data, { focusId: 'deleted' }).map.characters.length, 2);
});
