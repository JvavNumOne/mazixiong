import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { catalog } from '../public/reading-catalog.js';
import { knowledgeCinemaHref } from '../public/reading-catalog-ui.js';

function destination(id, book) {
  const link = new URL(knowledgeCinemaHref(id, book), 'https://example.org');
  assert.equal(link.pathname, '/cinema.html');
  assert.equal(link.hash, '');
  return Object.fromEntries(link.searchParams);
}

test('秦腔 opens its own movie even while writing a different novel', () => {
  const { id } = catalog.find(work => work.title === '秦腔');
  assert.equal(knowledgeCinemaHref(id, '别的作品'), '/cinema.html?work=' + encodeURIComponent(id));
});

test('every award and ranking opens as the work being adapted, regardless of the current book', () => {
  assert.deepEqual(new Set(catalog.map(b => b.group)), new Set(['winner', 'finalist', 'ranked']));
  const book = '旧书&副本 #1';
  for (const { id } of catalog) {
    assert.deepEqual(destination(id, book), { work:id });
    assert.deepEqual(destination(id), { work:id });
  }
});

test('uploaded material retains its exact owner, and a standalone source does not invent one', () => {
  const source = '稿子/第一版?owner=1&book=2#末章';
  for (const owner of ['云上&海边', '另一册']) assert.deepEqual(destination(source, owner), { source, owner });
  assert.deepEqual(destination(source), { source });
});

test('knowledge previews keep existing controls and open the cinema workspace separately', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const [id, label] of [['catalog-cinema','改编这本书'], ['source-cinema','改编这份资料']]) {
    const anchors = [...html.matchAll(/<a\b[^>]*>[\s\S]*?<\/a>/g)].filter(([tag]) => tag.includes('id="' + id + '"'));
    assert.equal(anchors.length, 1);
    assert.match(anchors[0][0], /target="_blank"/);
    assert.match(anchors[0][0], /rel="noopener"/);
    assert.equal(anchors[0][0].replace(/<[^>]*>/g, '').trim(), label);
  }
  for (const id of ['catalog-toggle','catalog-links','delete-source','choose-files'])
    assert(html.includes('id="' + id + '"'));
});
