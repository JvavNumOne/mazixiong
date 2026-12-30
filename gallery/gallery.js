'use strict';

const $ = id => document.getElementById(id);

function element(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}

// Permit only local media in the published gallery folders.
function validPath(value, pattern) {
  return typeof value === 'string' && !value.includes('..') && pattern.test(value);
}
const coverPath = /^(?:\.\/)?covers\/[\w-]+\.(?:jpe?g|webp|png)$/i;
const videoPath = /^(?:\.\/)?films\/[\w-]+\.mp4$/i;
const posterPath = /^(?:\.\/)?films\/[\w-]+\.(?:jpe?g|webp|png)$/i;

function describe(description) {
  const p = element('p');
  const chars = Array.from(description || '');
  const excerpt = chars.slice(0, 70).join('');
  if (chars.length <= 70) {
    p.textContent = excerpt;
    return p;
  }
  const text = element('span', '', excerpt + '…');
  const more = element('button', 'more', '展开');
  more.setAttribute('aria-expanded', 'false');
  more.onclick = () => {
    const expanded = more.getAttribute('aria-expanded') !== 'true';
    text.textContent = expanded ? description : excerpt + '…';
    more.textContent = expanded ? '收起' : '展开';
    more.setAttribute('aria-expanded', String(expanded));
  };
  p.append(text, more);
  return p;
}

function progress(book) {
  try {
    const { chapter } = JSON.parse(localStorage.getItem('mazixiong-gallery:reader:progress:' + book.id));
    if (Number.isInteger(chapter) && chapter >= 0 && chapter < book.chapters) return chapter + 1;
  } catch { /* No stored chapter. */ }
  return 0;
}

function addBook(book, hasEpisode) {
  const card = element('article');
  const visual = element('div', 'visual');
  visual.setAttribute('aria-hidden', 'true');
  const cover = element('div', 'cover');
  cover.append(element('span', '', book.title));
  if (validPath(book.cover, coverPath)) {
    const img = element('img');
    img.alt = '';
    img.onerror = () => img.remove();
    img.src = book.cover;
    cover.append(img);
  }
  visual.append(cover);
  const details = element('div', 'card-text');
  const meta = element('div', 'meta');
  if (book.genre) meta.append(element('span', 'genre', book.genre));
  if (Number.isFinite(book.words)) meta.append(element('span', '', book.words.toLocaleString('zh-CN') + ' 字'));
  if (Number.isInteger(book.chapters)) meta.append(element('span', '', book.chapters + ' 章'));
  const title = element('h3');
  const link = element('a', '', book.title);
  link.href = './reader.html?book=' + book.id;
  title.append(link);
  const saved = progress(book);
  const label = saved ? '续读第 ' + saved + ' 章' : '开始阅读';
  if (book.id === 'dujie') {
    card.className = 'featured';
    const heading = element('div', 'edition');
    heading.append(element('span', 'seal', '完结'), document.createTextNode(hasEpisode ? '八卷全本　·　同名短剧原著' : '八卷全本'));
    const actions = element('div', 'actions');
    const open = element('a', 'open-book', saved ? label : '读第一章　→');
    open.href = link.href;
    actions.append(open);
    if (hasEpisode) {
      const watch = element('a', 'watch', '看短剧第 1 集');
      watch.href = '#episode-1';
      actions.append(watch);
    }
    details.append(heading, title, meta, element('p', '', book.description), actions);
  } else {
    details.append(meta, title, describe(book.description), element('span', 'read', label + '　→'));
  }
  card.append(visual, details);
  $('cards').append(card);
}

function duration(seconds) {
  const mins = Math.floor(seconds / 60);
  return String(mins).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
}

function showDrama(drama, episodes, original) {
  const player = $('player');
  const buttons = [];
  let selected;
  $('showTitle').textContent = drama.title;
  $('synopsis').textContent = drama.description || '';
  $('filmCount').textContent = episodes.length + ' 集';
  if (original) {
    $('readOriginal').hidden = false;
    const saved = progress(original);
    if (saved) {
      $('resume').textContent = '续读第 ' + saved + ' 章';
      $('resume').hidden = false;
    }
  }
  const update = () => {
    $('current').textContent = (player.paused ? '已选' : '正在播放') + ' · 第 ' + selected.number + ' 集';
  };
  const select = index => {
    const episode = episodes[index];
    if (episode === selected && !player.error) return;
    player.pause();
    $('filmError').hidden = true;
    for (const button of buttons) button.removeAttribute('aria-current');
    buttons[index].setAttribute('aria-current', 'true');
    selected = episode;
    if (original && [1, 2, 3].includes(Number(episode.number))) {
      $('readChapter').href = './reader.html?book=dujie&chapter=' + episode.number;
      $('readChapter').textContent = '读原著第 ' + episode.number + ' 章　→';
    }
    player.setAttribute('aria-label', drama.title + ' · ' + episode.title);
    if (validPath(episode.poster, posterPath)) player.poster = episode.poster;
    else player.removeAttribute('poster');
    player.src = episode.file;
    player.load();
    update();
  };
  for (const [index, episode] of episodes.entries()) {
    const button = element('button');
    const label = episode.title || '第 ' + episode.number + ' 集';
    button.append(
      element('span', 'number', String(episode.number).padStart(2, '0')),
      element('span', 'episode-title', label),
    );
    if (Number.isFinite(episode.duration) && episode.duration > 0) {
      const secs = Math.round(episode.duration);
      const time = element('time', '', duration(secs));
      time.dateTime = 'PT' + secs + 'S';
      button.append(time);
    }
    button.onclick = () => {
      select(index);
      try { history.replaceState(null, '', '#episode-' + episode.number); } catch { /* Local preview. */ }
      if (player.getBoundingClientRect().top < 0) player.scrollIntoView({ block: 'center' });
    };
    buttons.push(button);
    $('episodes').append(button);
  }
  player.onplay = player.onpause = update;
  player.onerror = () => { $('filmError').hidden = false; };
  $('filmLink').hidden = $('drama').hidden = false;
  function fromHash() {
    const index = episodes.findIndex(ep => location.hash === '#episode-' + ep.number);
    if (index !== -1) {
      select(index);
      player.scrollIntoView({ block: 'center' });
    } else if (!selected) select(0);
  }
  window.addEventListener('hashchange', fromHash);
  fromHash();
}

async function loadGallery() {
  const response = await fetch('./catalog.json', { credentials: 'omit', redirect: 'error', cache: 'no-cache' });
  if (!response.ok) throw new Error('作品目录不可用');
  const data = await response.json();
  const books = Array.isArray(data.books) ? data.books.filter(book =>
    typeof book?.id === 'string' && /^[a-z0-9-]+$/.test(book.id) && book.title) : [];
  const episodes = Array.isArray(data.episodes) ? data.episodes.filter(ep => validPath(ep?.file, videoPath)) : [];
  if (books.length) {
    const hasEpisode = data.drama?.title && episodes.some(ep => Number(ep.number) === 1);
    books.forEach(book => addBook(book, hasEpisode));
    $('bookCount').textContent = books.length + ' 部';
    $('bookLink').hidden = $('books').hidden = false;
  }
  $('status').hidden = Boolean(books.length || (data.drama?.title && episodes.length));
  if (data.drama?.title && episodes.length) showDrama(data.drama, episodes, books.find(book => book.id === 'dujie'));
  if (!$('status').hidden) $('status').textContent = '暂无公开作品。';
  if (location.hash === '#drama' || location.hash === '#books') {
    const target = $(location.hash.slice(1));
    if (!target.hidden) target.scrollIntoView();
  }
}

loadGallery().catch(() => {
  $('status').textContent = '作品目录暂时无法加载，请稍后刷新。';
});
