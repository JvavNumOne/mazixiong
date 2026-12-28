import { sampleSources } from './seed.js';

const database = new Promise((resolve, reject) => {
  const request = indexedDB.open('mazixiong-experience-v1-sources', 1);
  request.onupgradeneeded = () => {
    const store = request.result.createObjectStore('sources', { keyPath: 'id' });
    sampleSources.forEach(source => store.put(source));
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function transaction(mode, work) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('sources', mode);
    const request = work(transaction.objectStore('sources'));
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

export const readSources = () => transaction('readonly', store => store.getAll());
export const saveSource = source => transaction('readwrite', store => store.put(source));
export const removeSource = id => transaction('readwrite', store => store.delete(id));

export async function readNovelFile(file) {
  if (!/\.(?:txt|md|markdown)$/i.test(file.name)) throw new Error('请选择 TXT 或 Markdown 文件。');
  if (file.size > 5 * 1024 * 1024) throw new Error(`${file.name} 超过 5 MB。`);
  const raw = new Uint8Array(await file.arrayBuffer());
  let codec = 'utf-8';
  if (raw[0] === 0xff && raw[1] === 0xfe) codec = 'utf-16le';
  if (raw[0] === 0xfe && raw[1] === 0xff) codec = 'utf-16be';
  let decoded;
  try {
    decoded = new TextDecoder(codec, { fatal: true }).decode(raw);
  } catch {
    decoded = new TextDecoder('gb18030').decode(raw);
  }
  const text = decoded.replace(/\r\n?/g, '\n').trim();
  if (!text || /\0/.test(text)) throw new Error(`${file.name} 没有可读的正文。`);
  return { id: crypto.randomUUID(), title: file.name, text, enabled: true };
}

const chunkCache = new WeakMap();
const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
const stopWords = new Set('一下,已经,没有,不是,一个,自己,这个,那个,这里,这么,那么,那里,什么,可以,开始,接着,然后,正在,因为,所以,继续,续写,还是,时候,只是,那些,如果,她的,他的,他们,出了,出来,一片,之中,就是,不要,说道,有点,关于,现在'.split(','));

function chunks(source) {
  if (chunkCache.has(source)) return chunkCache.get(source);
  const result = [];
  const { text } = source;
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + 520, text.length);
    if (end < text.length) {
      const nearEnd = text.slice(end - 125, end);
      const breakAt = Math.max(nearEnd.lastIndexOf('\n'), nearEnd.lastIndexOf('。'), nearEnd.lastIndexOf('！'), nearEnd.lastIndexOf('？'));
      if (breakAt >= 0) end += breakAt - 124;
    }
    result.push({ title: source.title, id: source.id, index: result.length, text: text.slice(start, end).trim() });
    if (end === text.length) break;
    start = end - 75;
  }
  chunkCache.set(source, result);
  return result;
}

function keywords(text, cap) {
  const words = new Set();
  for (const entry of segmenter.segment(text.toLowerCase())) {
    const word = entry.segment;
    if (entry.isWordLike && word.length > 1 && !stopWords.has(word)) words.add(word);
    if (words.size >= cap) break;
  }
  return words;
}

export async function retrieve(sources, instruction, context, signal, plots = [], preferred = new Set()) {
  const explicitInstruction = instruction.toLowerCase().trim();
  const priority = keywords(instruction.slice(0, 450), 28);
  const query = keywords(context.slice(-260), 45);
  const weighted = new Map([...query].map(word => [word, 1]));
  priority.forEach(word => weighted.set(word, 2.5));
  const results = [];
  let checked = 0;
  for (const source of sources.filter(source => source.enabled)) {
    const documents = chunks(source);
    const pinned = preferred.has(source.id);
    const automatic = source.kind === 'craft' && !pinned;
    let matched = false;
    const tagScore = (source.tags || []).reduce((score, tag) => score +
      (plots.includes(tag) || explicitInstruction.includes(tag.toLowerCase()) ? 4 : 0), 0);
    const titleScore = explicitInstruction.includes(source.title.toLowerCase().replace(/\.(?:txt|md|markdown)$/u, '')) ? 12 : 0;
    for (const document of documents) {
      if (checked++ % 300 === 0) {
        await new Promise(resolve => setTimeout(resolve, 0));
        signal?.throwIfAborted();
      }
      const sample = `${document.title}\n${document.text}`.toLowerCase();
      let score = tagScore + titleScore;
      for (const [word, weight] of weighted) {
        if (sample.includes(word)) score += weight * (word.length > 2 ? 1.35 : 1);
      }
      if (score >= (automatic ? 2.5 : 1)) {
        matched = true;
        results.push({ ...document, kind: source.kind, score: score + (pinned ? 6 : source.bookId ? 2 : 0) });
      }
    }
    if (!matched && pinned && documents.length) results.push({ ...documents[0], kind: source.kind, score: 2 });
  }
  results.sort((a, b) => b.score - a.score);
  const best = [];
  for (const match of results) {
    if (best.some(item => item.id === match.id && Math.abs(item.index - match.index) <= 1)) continue;
    best.push(match);
    if (best.length === 4) break;
  }
  return best.map(({ id, title, text, kind }) => ({ id, title, text, ...(kind && { kind }) }));
}
