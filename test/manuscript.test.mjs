import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeChapter, makeBook } from '../public/library-data.js';
import { volumeHeading, manuscriptText } from '../public/manuscript.js';
import { volumeSections, volumeChanges } from '../public/volume-ui.js';
import { indexRecords, findRecords } from '../public/folio-index.js';

test('volume headings are emitted once with stable global chapter numbers, no spoiler or blank volume', () => {
  const book = makeBook({ title: '书' });
  const old = makeChapter('引子', book, new Set());
  assert.equal(old.volumeId, undefined);
  old.body = '卷前';
  book.chapters.push(old);
  book.volumes = ['启程','回程','尾声'].map((title, i) => ({ title, id:'v'+i, ending:'卷末秘密' }));
  for (const [title, body] of [['出门','一'], ['上船','二'], ['还乡','三']]) {
    const chapter = makeChapter(title, book, new Set());
    if (title === '还乡') chapter.volumeId = 'v1';
    chapter.body = body;
    book.chapters.push(chapter);
  }
  assert.equal(volumeHeading(book, old), '');
  assert.equal(manuscriptText(book), '书\n\n第一章  引子\n\n卷前\n\n第一卷 · 启程\n\n第二章  出门\n\n一\n\n第三章  上船\n\n二\n\n第二卷 · 回程\n\n第四章  还乡\n\n三');
  assert.deepEqual(findRecords(indexRecords(book,'chapters'), {query:'启程'}).map(r => r.index), [1,2]);
  assert.equal(makeChapter('明日', book, new Set()).volumeId, 'v1');
});

test('a 2500 chapter directory keeps all indexes without allowing overlapping or reversed volumes', () => {
  const book = { volumes:[{id:'a'}, {id:'b'}, {id:'c'}],
    chapters:Array.from({length:2500}, (_,i) => ({id:'c'+i,volumeId:i<1200?'a':'b'})) };
  const sections = volumeSections(book);
  assert.equal(sections[1].positions[636], 1836);
  assert.deepEqual(sections.map(s=>s.appendable),[false,true,true]);
  const patch = volumeChanges(book,'c',2001,2500);
  assert.equal(patch.changes.length,500);
  assert.equal(book.chapters[2000].volumeId,'b');
  assert.ok(volumeChanges(book,'c',400,500).error);
  assert.ok(volumeChanges(book,'a',100,1300).changes);
});
