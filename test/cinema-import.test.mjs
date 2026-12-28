import test from 'node:test';
import assert from 'node:assert/strict';
import { adaptationText, readCinemaFile } from '../public/drama/cinema-import.js';

const read = (data, name = '照雪录.txt') => readCinemaFile(new File([data], name));

test('pasted prose splits by paragraph while poetry preserves lines within stanzas', async () => {
  const raw = '清晨\r\n船过渡口🚣\r\n　\r\n晚风\r\n灯火渐远\r\n';
  const source = await read(raw, '原文.txt');
  source.title = '渡口';
  const original = structuredClone(source);
  assert.equal(source.detected, false);
  assert.equal(source.chapters.length, 1);
  for (const form of ['prose', 'memoir']) {
    const prose = adaptationText(source, form);
    assert.deepEqual(prose.chapters, ['清晨','船过渡口🚣','晚风','灯火渐远'].map((body,i) =>
      ({ title: '第'+(i+1)+'段', body })));
    assert.equal(prose.characters, 13);
  }
  const poem = adaptationText(source, 'poetry');
  assert.equal(poem.title, '渡口');
  assert.equal(poem.characters, 13);
  assert.deepEqual(poem.chapters, [
    { title: '第1节', body: '清晨\n船过渡口🚣' },
    { title: '第2节', body: '晚风\n灯火渐远' },
  ]);
  for (const form of ['auto', 'novel']) assert.deepEqual(adaptationText(source,form), original);
  assert.deepEqual(source, original);
});

test('form previews preserve explicit headings and avoid a request per line on long texts', async () => {
  const marked = await read('第一章 清晨\n白雾\n\n渡口\n第二章 黄昏\n晚风\n灯火');
  assert.equal(marked.detected, true);
  for (const form of ['prose','poetry']) assert.deepEqual(adaptationText(marked,form), marked);
  const dense = await read('灯火\n'.repeat(73));
  assert.deepEqual(adaptationText(dense,'prose').chapters, [{title:'第1段',body:dense.chapters[0].body}]);
  const long = await read(('风'.repeat(1200)+'\n\n').repeat(21));
  const poem = adaptationText(long,'poetry');
  assert.deepEqual(poem.chapters.map(c=>c.body), long.chapters.map(c=>c.body));
});

test('Chinese serial headings keep the prologue and epilogue and skip entries without prose', async () => {
  const value = await read('\uFEFF写在前面的话。\r\n\r\n第一卷 雪\r\n第 一 章　旧镖局\r\n\r\n铃响。\r\n第一回见她，雪还没停。' +
    '\r\n第２回：归雁渡\r\n船开了。\r\n第三章 空\r\n　\r\n尾声\r\n江上无雪。\r\n后记\n翌年重修。', '照雪录.修订版.TXT');
  assert.equal(value.title, '照雪录.修订版');
  assert.equal(value.encoding, 'UTF-8');
  assert(value.detected);
  assert.deepEqual(value.chapters, [
    { title: '前言', body: '写在前面的话。' },
    { title: '第 一 章　旧镖局', body: '铃响。\n第一回见她，雪还没停。' },
    { title: '第２回：归雁渡', body: '船开了。' },
    { title: '尾声', body: '江上无雪。' },
    { title: '后记', body: '翌年重修。' },
  ]);
  assert.equal(value.characters, value.chapters.map((c) => c.body).join('').replace(/\s/gu, '').length);
});

test('Markdown ATX headings honor the chapter level, retain subheads and ignore fenced text', async () => {
  const result = await read('# 藏书卷\n\n## 槐巷铜铺 ##\n炉火。\n### 暗号\n三短一长。\n' +
    '~~~txt\n第四章 不是真标题\n## 旧信\n~~~\n## 空棺过巷\n纸钱。\n##尾声\n渡人。', '照雪录.MD');
  assert.deepEqual(result.chapters, [
    { title: '槐巷铜铺', body: '炉火。\n### 暗号\n三短一长。\n~~~txt\n第四章 不是真标题\n## 旧信\n~~~' },
    { title: '空棺过巷', body: '纸钱。' },
    { title: '尾声', body: '渡人。' },
  ]);
  assert.equal(result.title, '照雪录');
});

test('Markdown underlined headings and emphasized chapter names keep only the prose as body', async () => {
  const result = await read('照雪录\n===\n\n雪落旧镖局\n---\n铜铃。\n\n**第二章 归雁渡**\n冰缝。', '照雪录.md');
  assert.deepEqual(result.chapters, [
    { title: '雪落旧镖局', body: '铜铃。' },
    { title: '第二章 归雁渡', body: '冰缝。' },
  ]);
});

test('GB18030 including four-byte characters and UTF-16 BOMs decode without corrupted chapter titles', async () => {
  const bytes = Uint8Array.of(0xb5,0xda,0xd2,0xbb,0xd5,0xc2,10,0xb4,0xba,0xcc,0xec,0xa1,0xa3,0x90,0x30,0x81,0x30);
  const decoded = await read(bytes);
  assert.equal(decoded.encoding, 'GB18030');
  assert.deepEqual(decoded.chapters, [{ title: '第一章', body: '春天。𐀀' }]);
  assert.equal(decoded.characters, 4);
  const le = Buffer.from('\uFEFF序章\n霜白。\n终章\n雪尽。', 'utf16le');
  for (const [encoding, data] of [['UTF-16LE',le],['UTF-16BE',Buffer.from(le).swap16()]]) {
    const result = await read(data);
    assert.equal(result.encoding, encoding);
    assert.deepEqual(result.chapters.map((c) => c.body), ['霜白。','雪尽。']);
  }
});

test('automatic chapters prefer paragraphs, then sentence breaks, and never split a surrogate pair', async () => {
  const paragraphs = ['甲'.repeat(4620),'乙'.repeat(4930),'丙'.repeat(4200)];
  const plain = await read(paragraphs.join('\n\n'));
  assert.equal(plain.detected, false);
  assert.deepEqual(plain.chapters.map((c) => c.body), paragraphs);
  assert.deepEqual(plain.chapters.map((c) => c.title), ['第1章','第2章','第3章']);
  const story = '风'.repeat(4900) + '。”' + '雪'.repeat(2800);
  const lines = await read(story);
  assert(lines.chapters[0].body.endsWith('。”'));
  assert.equal(lines.chapters.map((c) => c.body).join(''), story);
  const dense = '山'.repeat(4999)+'🚣'+'河'.repeat(3999);
  const split = await read(dense);
  assert(split.chapters.every((c) => c.body.isWellFormed()));
  assert.equal(split.chapters.map((c) => c.body).join(''), dense);
  assert.equal(split.characters, 8999);
});

test('5 million Han characters, with and without 2,000 chapter names, fit the file and manuscript limits', async () => {
  const body = '雪'.repeat(2500);
  const grouped = await read(Array.from({ length: 2000 }, (_, i) => '第' + (i + 1) + '章 雪\n' + body).join('\n'));
  assert.equal(grouped.chapters.length, 2000);
  assert.equal(grouped.characters, 5_000_000);
  assert(grouped.chapters.every((c) => c.body === body));
  const unmarked = await read(body.repeat(2000));
  assert.equal(unmarked.chapters.length, 1000);
  assert.equal(unmarked.characters, 5_000_000);
  const large = await read('第九回 渡舟\n' + body.repeat(150));
  assert(large.chapters.length > 1);
  assert(large.chapters.every((c) => c.title.startsWith('第九回 渡舟') && Buffer.byteLength(c.body) <= 1024 * 1024));
  assert.equal(large.chapters.map((c) => c.body).join(''), body.repeat(150));
});

test('invalid, binary, empty and out-of-limit inputs fail before returning a partial book', async () => {
  await assert.rejects(read('第一章\n正文','书.docx'), /TXT/);
  await assert.rejects(read('第一章\n\n第2章\n　'), /没有读到正文/);
  await assert.rejects(read(' \r\n\t'), /没有读到正文/);
  await assert.rejects(read('%PDF-1.7\n'), /二进制/);
  await assert.rejects(read('字\0字'), /二进制/);
  await assert.rejects(read(Uint8Array.of(0xef,0xbb,0xbf,0xff)), /编码/);
  let accessed = false;
  await assert.rejects(readCinemaFile({
    name:'大书.txt', size:24 * 1024 * 1024 + 1, arrayBuffer() { accessed = true; },
  }), /24 MiB/);
  assert.equal(accessed, false);
  await assert.rejects(read('第一章\n雨\n'.repeat(10000)), /10000/);
  assert.equal((await read('第一章\n雨\n'.repeat(9999))).chapters.length, 9999);
});
