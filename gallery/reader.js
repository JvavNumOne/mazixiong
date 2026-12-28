'use strict';

const $ = id => document.getElementById(id);
const root = document.documentElement;
const keyPrefix = 'mazixiong-gallery:reader:';
const bookId = new URLSearchParams(location.search).get('book');
const progressKey = 'progress:' + bookId;
let book, chapterIndex = -1, items = [], pendingSave;

function read(key) {
  try { return JSON.parse(localStorage.getItem(keyPrefix + key)); }
  catch { return null; }
}

function save(key, value) {
  try { localStorage.setItem(keyPrefix + key, JSON.stringify(value)); }
  catch { $('storageHint').textContent = '浏览器未允许保存，关闭页面后进度会丢失'; }
}

async function json(file) {
  const response = await fetch(file, { credentials: 'omit', redirect: 'error' });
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

function showChapter(index, fraction = 0) {
  if (!book || !book.chapters[index]) return;
  const chapter = book.chapters[index];
  const first = chapterIndex < 0;
  if (!first) items[chapterIndex].removeAttribute('aria-current');
  chapterIndex = index;
  items[index].setAttribute('aria-current', 'true');
  $('volume').textContent = chapter.volume || book.title;
  $('chapterTitle').textContent = chapter.title;
  document.title = chapter.title + ' · ' + book.title + ' · 码字熊';
  const content = document.createDocumentFragment();
  for (const text of chapter.body.split(/\r?\n(?:[ \t]*\r?\n)+/)) {
    const paragraph = document.createElement('p');
    paragraph.textContent = text;
    content.append(paragraph);
  }
  $('body').replaceChildren(content);
  $('prev').disabled = index === 0;
  $('next').disabled = index === items.length - 1;
  $('count').textContent = (index + 1) + ' / ' + items.length;
  $('ending').textContent = $('next').disabled ? '已读至最后一章' : '本章完';
  $('message').hidden = true;
  $('page').hidden = $('controls').hidden = false;
  if (!first) $('chapterTitle').focus({ preventScroll: true });
  restore(fraction);
  remember();
}

function buildDirectory(meta) {
  $('bookTitle').textContent = $('tocTitle').textContent = book.title;
  const words = Number.isFinite(meta.words) && meta.words > 0 ? meta.words.toLocaleString('zh-CN') + ' 字' : '';
  $('summary').textContent = [meta.genre, book.chapters.length + ' 章', words].filter(Boolean).join(' · ');
  if (typeof meta.cover === 'string' && /^(?:\.\/)?[\w-][\w./-]*\.(?:webp|jpe?g|png|avif|svg)$/i.test(meta.cover) && !meta.cover.includes('..')) {
    $('cover').onerror = () => { $('cover').hidden = true; };
    $('cover').src = meta.cover;
    $('cover').hidden = false;
  }
  let volume;
  const list = document.createDocumentFragment();
  items = book.chapters.map((chapter, index) => {
    if (chapter.volume && chapter.volume !== volume) {
      const heading = document.createElement('h3');
      heading.textContent = chapter.volume;
      list.append(heading);
    }
    volume = chapter.volume;
    const entry = document.createElement('button');
    entry.textContent = chapter.title;
    entry.onclick = () => {
      $('contents').close();
      showChapter(index);
    };
    list.append(entry);
    return entry;
  });
  $('list').replaceChildren(list);
}

$('toc').onclick = () => {
  $('contents').showModal();
  items[chapterIndex].scrollIntoView({ block: 'center' });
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
  $('message').textContent = '正在打开作品…';
  if (!bookId || !/^[a-z0-9-]+$/.test(bookId)) throw new Error('无效书号');
  const catalog = await json('./catalog.json');
  const meta = catalog.books.find(entry => entry.id === bookId);
  if (!meta) throw new Error('未收录');
  const data = await json('./books/' + bookId + '.json');
  if (!Array.isArray(data.chapters) || !data.chapters.length ||
      !data.chapters.every(chapter => typeof chapter?.title === 'string' && typeof chapter.body === 'string')) {
    throw new Error('暂无可读章节');
  }
  book = { title: data.title || meta.title, chapters: data.chapters };
  buildDirectory(meta);
  const saved = read(progressKey);
  const valid = Number.isInteger(saved?.chapter) && saved.chapter >= 0 && saved.chapter < items.length;
  const fraction = valid && Number.isFinite(saved.fraction) && saved.fraction >= 0 && saved.fraction <= 1 ? saved.fraction : 0;
  showChapter(valid ? saved.chapter : 0, fraction);
}

openBook().catch(() => {
  $('message').textContent = '暂时无法打开这本书，请返回作品展重新选择。';
});
