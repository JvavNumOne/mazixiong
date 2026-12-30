'use strict';

const $ = id => document.getElementById(id);
const root = document.documentElement;
const keyPrefix = 'mazixiong-gallery:reader:';
const query = new URLSearchParams(location.search);
const bookId = query.get('book');
const progressKey = 'progress:' + bookId;
let book, chapterIndex = -1, pendingSave, requestNumber = 0;
const parts = new Map();
const pageSize = 80;
let matches = [], pageStart = 0;

function read(key) {
  try { return JSON.parse(localStorage.getItem(keyPrefix + key)); }
  catch { return null; }
}

function save(key, value) {
  try { localStorage.setItem(keyPrefix + key, JSON.stringify(value)); }
  catch { $('storageHint').textContent = '浏览器未允许保存，关闭页面后进度会丢失'; }
}

async function json(file) {
  const response = await fetch(file, { credentials: 'omit', redirect: 'error', cache: 'no-cache' });
  if (!response.ok) throw new Error('加载失败');
  return response.json();
}

function setTheme(dark) {
  root.dataset.theme = dark ? 'dark' : 'light';
  $('theme').title = dark ? '切换浅色模式' : '切换深色模式';
  $('theme').setAttribute('aria-label', $('theme').title);
}

const savedTheme = read('dark');
setTheme(typeof savedTheme === 'boolean' ? savedTheme : matchMedia('(prefers-color-scheme: dark)').matches);
$('theme').onclick = () => {
  const dark = root.dataset.theme !== 'dark';
  setTheme(dark);
  save('dark', dark);
};

function ratio() {
  const distance = root.scrollHeight - window.innerHeight;
  return distance > 0 ? Math.min(1, Math.max(0, window.scrollY / distance)) : 0;
}

function restore(fraction) {
  window.scrollTo(0, Math.max(0, root.scrollHeight - window.innerHeight) * fraction);
  $('progress').value = ratio();
}

function remember() {
  clearTimeout(pendingSave);
  if (chapterIndex >= 0) save(progressKey, { chapter: chapterIndex, fraction: ratio() });
}

window.addEventListener('scroll', () => {
  $('progress').value = ratio();
  clearTimeout(pendingSave);
  pendingSave = setTimeout(remember, 300);
}, { passive: true });
window.addEventListener('pagehide', remember);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) remember();
});
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

let size = read('size');
function setSize(n) {
  const fraction = ratio();
  size = Number.isInteger(n) ? Math.min(30, Math.max(16, n)) : 20;
  root.style.setProperty('--size', size + 'px');
  $('smaller').disabled = size === 16;
  $('larger').disabled = size === 30;
  if (chapterIndex >= 0) restore(fraction);
}
setSize(size);
for (const [control, step] of [['smaller', -2], ['larger', 2]]) {
  $(control).onclick = () => {
    setSize(size + step);
    save('size', size);
  };
}

// Older volumes carry the text inline. Large books only expose a numbered part
// in the index. Never interpret a path from a chapter or a URL parameter.
async function chapterText(index) {
  const { body, part } = book.chapters[index];
  if (typeof body === 'string') return body;
  let request = parts.get(part);
  if (!request) {
    request = json('./books/' + bookId + '/' + part + '.json');
    if (parts.size >= 3) parts.delete(parts.keys().next().value);
  }
  parts.delete(part);
  parts.set(part, request);
  try {
    const { start, bodies } = await request;
    if (!Number.isSafeInteger(start) || start < 0 || !Array.isArray(bodies) ||
        typeof bodies[index - start] !== 'string' || !bodies[index - start].trim()) {
      throw new Error('缺少章节正文');
    }
    return bodies[index - start];
  } catch (error) {
    if (parts.get(part) === request) parts.delete(part);
    throw error;
  }
}

function notice(text, retry) {
  $('message').hidden = !text;
  $('message').classList.toggle('floating', chapterIndex >= 0);
  $('status').textContent = text;
  $('retry').hidden = !retry;
  $('retry').onclick = retry || null;
}

async function showChapter(index, fraction = 0) {
  if (!book || !book.chapters[index]) return;
  const chapter = book.chapters[index];
  const ticket = ++requestNumber;
  notice('正在打开第 ' + (index + 1) + ' 章…');
  let body;
  try {
    body = await chapterText(index);
  } catch {
    if (ticket === requestNumber) {
      notice('未能加载第 ' + (index + 1) + ' 章', () => showChapter(index, fraction));
    }
    return;
  }
  // Rapid chapter jumps may complete in any order. Only the latest can change
  // the visible chapter and reading progress.
  if (ticket !== requestNumber) return;
  const first = chapterIndex < 0;
  chapterIndex = index;
  $('volume').textContent = chapter.volume || book.title;
  $('chapterTitle').textContent = chapter.title;
  document.title = chapter.title + ' · ' + book.title + ' · 码字熊';
  const content = document.createDocumentFragment();
  for (const text of body.split(/\r?\n(?:[ \t]*\r?\n)+/)) {
    const paragraph = document.createElement('p');
    paragraph.textContent = text;
    content.append(paragraph);
  }
  $('body').replaceChildren(content);
  $('prev').disabled = index === 0;
  $('next').disabled = index === book.chapters.length - 1;
  $('count').textContent = (index + 1) + ' / ' + book.chapters.length;
  $('ending').textContent = $('next').disabled ? '已读至最后一章' : '本章完';
  const episode = book.episodes.includes(index + 1) ? index + 1 : 1;
  $('watch').hidden = !book.adapted || !book.episodes.includes(index + 1);
  $('endWatch').hidden = !book.adapted;
  if (book.adapted) {
    const label = '看同名短剧第 ' + episode + ' 集';
    $('watchTitle').textContent = label;
    $('endWatch').textContent = label + '　→';
    $('endWatch').href = $('watch').href = './#episode-' + episode;
  }
  notice('');
  $('page').hidden = $('controls').hidden = false;
  if (!first) $('chapterTitle').focus({ preventScroll: true });
  if (query.has('chapter')) {
    query.set('chapter', String(index + 1));
    try { history.replaceState(null, '', '?' + query.toString()); } catch { /* Local preview. */ }
  }
  restore(fraction);
  remember();
}

function buildDirectory(meta) {
  $('bookTitle').textContent = $('tocTitle').textContent = book.title;
  const words = Number.isFinite(meta.words) && meta.words > 0 ? meta.words.toLocaleString('zh-CN') + ' 字' : '';
  const volumes = [...new Set(book.chapters.map(c => c.volume).filter(Boolean))];
  $('summary').textContent = [meta.genre, volumes.length > 1 ? volumes.length + ' 卷' : '',
    book.chapters.length + ' 章', words].filter(Boolean).join(' · ');
  if (typeof meta.cover === 'string' && /^(?:\.\/)?covers\/[\w-]+\.(?:webp|jpe?g|png)$/i.test(meta.cover)) {
    $('cover').onerror = () => { $('cover').hidden = true; };
    $('cover').src = meta.cover;
    $('cover').hidden = false;
  }
  $('volumeFilter').hidden = volumes.length < 2;
  for (const volume of volumes) {
    const option = document.createElement('option');
    option.textContent = option.value = volume;
    $('volumeFilter').append(option);
  }
}

function normalize(value) {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
}

function filterDirectory(center = false) {
  const term = normalize($('search').value);
  const number = term.match(/^第?(\d+)章?$/);
  const volume = $('volumeFilter').value;
  matches = [];
  book.chapters.forEach((chapter, index) => {
    if (volume && chapter.volume !== volume) return;
    if (number ? index + 1 === Number(number[1]) : !term || normalize(chapter.title).includes(term)) {
      matches.push(index);
    }
  });
  pageStart = center ? Math.floor(Math.max(0, matches.indexOf(chapterIndex)) / pageSize) * pageSize : 0;
  renderDirectory(center);
}

function renderDirectory(center) {
  const list = document.createDocumentFragment();
  let volume, current;
  const end = Math.min(pageStart + pageSize, matches.length);
  for (const index of matches.slice(pageStart, end)) {
    const chapter = book.chapters[index];
    if (chapter.volume && chapter.volume !== volume) {
      const heading = document.createElement('h3');
      heading.textContent = chapter.volume;
      list.append(heading);
    }
    volume = chapter.volume;
    const entry = document.createElement('button');
    entry.textContent = chapter.title;
    if (index === chapterIndex) {
      entry.setAttribute('aria-current', 'true');
      current = entry;
    }
    entry.onclick = () => choose(index);
    list.append(entry);
  }
  if (!matches.length) {
    const empty = document.createElement('p');
    empty.textContent = $('volumeFilter').value ? '本卷没有匹配章节，试试选择全部卷。' : '未找到章节，请换个章号或关键词。';
    list.append(empty);
  }
  $('list').replaceChildren(list);
  $('matches').textContent = matches.length > pageSize
    ? (pageStart + 1) + '–' + end + ' / ' + matches.length + ' 章'
    : '共 ' + matches.length + ' 章';
  $('backPage').hidden = $('forwardPage').hidden = matches.length <= pageSize;
  $('backPage').disabled = pageStart === 0;
  $('forwardPage').disabled = end >= matches.length;
  if (center && current) current.scrollIntoView({ block: 'center' });
  else $('list').scrollTop = 0;
}

function locate() {
  $('search').value = $('volumeFilter').value = '';
  filterDirectory(true);
}

function choose(index) {
  $('contents').close();
  showChapter(index);
}

$('search').oninput = $('volumeFilter').onchange = () => filterDirectory();
$('search').onkeydown = event => {
  if (event.key === 'Enter' && !event.isComposing && matches.length) {
    event.preventDefault();
    choose(matches[pageStart]);
  }
};
$('locate').onclick = locate;
$('backPage').onclick = () => { pageStart -= pageSize; renderDirectory(false); };
$('forwardPage').onclick = () => { pageStart += pageSize; renderDirectory(false); };
$('toc').onclick = () => {
  $('contents').showModal();
  locate();
};
$('close').onclick = () => $('contents').close();
$('contents').onclick = event => {
  if (event.target === $('contents')) $('contents').close();
};
$('prev').onclick = () => showChapter(chapterIndex - 1);
$('next').onclick = () => showChapter(chapterIndex + 1);
window.addEventListener('keydown', event => {
  if (chapterIndex < 0 || $('contents').open || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key === 'ArrowLeft') showChapter(chapterIndex - 1);
  if (event.key === 'ArrowRight') showChapter(chapterIndex + 1);
});

async function openBook() {
  notice('正在打开作品…');
  if (!bookId || !/^[a-z0-9-]+$/.test(bookId)) throw new Error('无效书号');
  const catalog = await json('./catalog.json');
  const meta = catalog.books.find(entry => entry.id === bookId);
  if (!meta) throw new Error('未收录');
  const data = await json('./books/' + bookId + '.json');
  if (!Array.isArray(data.chapters) || !data.chapters.length ||
      !data.chapters.every(chapter => typeof chapter?.title === 'string' &&
        (typeof chapter.body === 'string' || (Number.isSafeInteger(chapter.part) && chapter.part > 0)))) {
    throw new Error('暂无可读章节');
  }
  const adapted = bookId === 'dujie' && catalog.drama?.title &&
    catalog.episodes?.some(ep => Number(ep.number) === 1);
  book = { title: data.title || meta.title, chapters: data.chapters, adapted, episodes: adapted ? catalog.episodes.map(ep => Number(ep.number)) : [] };
  if (bookId === 'dujie') $('rights').textContent = '本书版权归作者所有，仅授权在线阅读';
  buildDirectory(meta);
  const saved = read(progressKey);
  const requested = Number(query.get('chapter'));
  const linked = Number.isInteger(requested) && requested >= 1 && requested <= book.chapters.length;
  const valid = Number.isInteger(saved?.chapter) && saved.chapter >= 0 && saved.chapter < book.chapters.length;
  const index = linked ? requested - 1 : valid ? saved.chapter : 0;
  const fraction = valid && saved.chapter === index && Number.isFinite(saved.fraction) &&
    saved.fraction >= 0 && saved.fraction <= 1 ? saved.fraction : 0;
  await showChapter(index, fraction);
}

function start() {
  openBook().catch(() => notice('暂时无法打开这本书。', start));
}
start();
