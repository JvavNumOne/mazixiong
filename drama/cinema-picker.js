import { esc, btn, icon, fmt } from './cinema-view.js';
import { filterLibrary, workSources } from './cinema-sources.js';
import { working } from './cinema-data.js';
import { classicShelf } from '../classic-shelf.js';

const searchIcon = '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.8"/><path d="m16 16 5 5" stroke-linecap="round"/></svg>';
const uploadIcon = '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V3m-5 5 5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/></svg>';
const badge = (text,tone='') => `<span class="badge ${tone}">${esc(text)}</span>`;
const marked = on => 'aria-pressed="'+on+'"';
const link = (id,label,cl='') => `<a class="${cl}" href="/mazixiong/cinema.html?book=${encodeURIComponent(id)}">${label}</a>`;
const clean = title => title?.replace(/\.(?:txt|md|markdown)$/iu,'') || '未命名';
const line = (text,cl='') => `<span class="${cl}">${esc(text)}</span>`;

// Stable miniature covers. Each jacket keeps its colour and illustration
// when a search reorders the books, including two files with the same title.
function jacket(row) {
  const key = (row.bookId || '') + '/' + row.id + '/' + row.title;
  let n=0;
  for(const ch of key)n=(Math.imul(31,n)+ch.codePointAt(0))>>>0;
  const shapes = [
    '<path d="M0 66 17 40 23 50 38 28 60 59V86H0Z"/><path d="M0 47 31 74 60 43V86H0Z"/><path d="M0 82 27 61 60 78V86H0Z"/>',
    '<path d="M0 28Q13 48 60 44V86H0Z"/><path d="M0 66Q33 65 60 27V86H0Z"/><path d="M0 54Q25 82 60 71V86H0Z"/>',
    '<path d="M0 63 11 49 14 52 23 43 38 54 48 48 60 60V86H0Z"/><path d="M0 74 20 57 32 62 45 51 60 54V86H0Z"/><path d="M0 64 19 69 35 75 60 64V86H0Z"/>',
    '<path d="M0 57V44H8V34H18V48H23V37H38V49H43V42H60V86H0Z"/><path d="M0 67H9V48H20V80H35V55H44V59H60V86H0Z"/><path d="M0 72H18V63H32V77H50V69H60V86H0Z"/>',
  ];
  return `<span aria-hidden="true" class="jacket tone-${(n>>>9)%8}"><svg viewBox="0 0 60 86">
    <circle cx="${n%2?39:24}" cy="${n%6+19}" r="${8+n%5}" fill="#fff0ce"/>
    <g fill="#140f2d">${shapes[(n>>>4)%shapes.length]}</g>
    <path d="M14 76H32M14 79H26" stroke="#ffedcd" stroke-width=".9" opacity=".76"/>
  </svg></span>`;
}

export function pickerFrame() {
  return `<section class="hero pick-hero">
    <div class="hero-text">
      <h1>选择原著</h1>
      <p>从书架或知识库选取作品，也可以导入小说、散文、诗歌或纪实文本。</p>
      <div class="row hero-actions">${btn('import',uploadIcon+'导入本地文件','primary')}${btn('paste',icon('pen-line')+'粘贴原文','glass')}<small>TXT / Markdown · 最大 24 MiB</small></div>
    </div></section>
    <div class="pick-nav">
      <div id="pick-areas" aria-label="原著来源" role="group"></div>
      <label class="find-books">${searchIcon}<input id="pick-search" type="search" autocomplete="off" aria-label="搜索原著" placeholder="搜索书名、作者、类型或标签"></label>
    </div>
    <div id="pick-results"></div>
    <div class="pick-drop" hidden>${uploadIcon}松开以预览原文</div>`;
}

export function pickerTabs({area}) {
  return [['all','全部','layout-grid'],['shelf','我的书架','library'],['knowledge','知识库','book-open-text']]
    .map(([key,name,image])=>btn('area:'+key,icon(image)+name,'',marked(area===key))).join('');
}

function card(row, kind, data) {
  const {current,sources,shelf}=data;
  const title = kind==='file' ? clean(row.title) : row.title || '未命名作品';
  let label, meta, action;
  if (kind==='book') {
    label = row.id===current ? badge('当前原著','rose') : working(row) ? badge('进行中','gold') :
      row.analyzed ? badge('已解析','mint') : row.count ? badge('可解析','violet') : badge('暂无正文');
    meta = [row.genre || (row.filmOnly ? '本地导入' : '小说'),fmt(row.count)+' 章'].join(' · ');
  } else if(kind==='file'){
    label = row.characters ? badge('有正文','mint') : badge(row.state==='failed'?'读取失败':'等待正文','gold');
    meta = [row.characters?fmt(row.characters)+' 字符':'知识库', row.bookTitle||'我的资料'].join(' · ');
    action='knowledge:'+sources.indexOf(row);
  } else {
    const {books,files}=workSources(row,shelf,sources);
    const total=books.length+files.length;
    label=total ? badge(books.length>1||files.length>1?'选择版本':'直接改编','mint') : badge(data.loading?'查找正文…':'导入全文','violet');
    meta = row.author + ' · ' + (row.group==='ranked'?'起点收藏榜':row.label);
  }
  const html=`${jacket(row)}<span class="jacket-info">
    <strong title="${esc(title)}">${esc(title)}</strong>
    <small title="${esc(meta)}">${esc(meta)}</small>${label}</span>${icon('chevron-right')}`;
  if(kind==='work')return `<a class="pick-card" href="/mazixiong/cinema.html?work=${encodeURIComponent(row.id)}">${html}</a>`;
  return kind==='book'?link(row.id,html,'pick-card'):btn(action,html,'pick-card');
}

function segment(rows,title,kind,next,data,help='') {
  if(!rows.length)return '';
  const limit=data.area==='all' ? 6 : 12;
  const pages=Math.ceil(rows.length/limit);
  const at=Math.max(0,Math.min(data.paging[kind]||0,pages-1));
  const pager=pages<=1?'':data.area==='all'?
    btn('area:'+next,'查看全部'+icon('chevron-right'),'text-btn'):
    `<div class="row pager">
      ${btn('turn:'+kind+':'+(at-1),icon('chevron-left'),'square','aria-label="'+title+'上一页" '+(at?'':'disabled'))}
      <small>${at+1} / ${pages}</small>
      ${btn('turn:'+kind+':'+(at+1),icon('chevron-right'),'square','aria-label="'+title+'下一页" '+(at===pages-1?'disabled':''))}
    </div>`;
  return `<section class="pick-group" id="group-${kind}">
    <div class="row apart"><div class="row"><h2>${title}</h2>${line(fmt(rows.length),'pick-count')}</div>${pager}</div>
    ${help?'<small class="group-hint">'+esc(help)+'</small>':''}
    <div class="pick-grid">${rows.slice(at*limit,at*limit+limit).map(row=>card(row,kind,data)).join('')}</div>
  </section>`;
}

export function pickerResults(data) {
  const {area,category,term,loading,error}=data;
  const {books,files,works,originals}=filterLibrary(data);
  const filters=area==='knowledge'?`<div class="pick-filters" role="group" aria-label="知识库分类">
    ${[['all','全部'],['classics','公版全本'],['files','上传资料'],['works','内置书目'],['awards','茅盾文学奖'],['ranked','起点收藏榜']].map(
        ([key,name])=>btn('category:'+key,name,'',marked(category===key))).join('')}</div>`:'';
  const status=area==='shelf'?'':loading?'<p role="status">正在读取知识库…</p>':error?
    `<div class="alert row apart">${esc(error)}${btn('reload-sources','重试','subtle')}</div>`:'';
  const full=originals.length?`<section class="classic-room">
    <div class="classic-heading"><h2>公版原著 · 全本</h2><p>选中即可改编，无需上传文件</p></div>
    ${classicShelf(originals,data.shelf.books)}</section>`:'';
  const sections=full+segment(books,'我的书架','book','shelf',data)+status+
    segment(files,'知识库资料','file','files',data)+
    segment(works,'内置书目','work','works',data,'选择要拍成电影的原著。书架和知识库中已有的正文可以直接使用。');
  const empty=`<section class="panel empty"><div class="glyph">${icon('book-open')}</div>
    <h2>${term?'没有找到相关作品':area==='shelf'?'书架上还没有作品':'还没有上传资料'}</h2>
    <div class="row">${term?btn('clear-search','清空搜索','subtle'):''}
    ${area!=='all'?btn('area:all','查看全部来源','subtle'):''}${btn('import','导入本地文件','primary')}</div></section>`;
  return filters+(sections||empty);
}

// An individual work is a movie source, never a modification to the book
// that happened to be open when the user followed the catalog link.
export function workView(entry,{books=[],files=[],error='',loading=false}={}) {
  const title=esc(entry.title);
  const versions=books.map(b=>link(b.id,`${icon('library')}<span>${esc(b.title)}<small>我的书架 · ${fmt(b.count)} 章${b.analyzed?' · 已解析':''}</small></span>进入制作${icon('arrow-right')}`,'work-version')).join('')+
    files.map((f,i)=>btn('knowledge:'+i,`${icon('book-open-text')}<span>${esc(f.title)}<small>知识库 · ${fmt(f.characters)} 字符${f.bookTitle?' · 来自「'+esc(f.bookTitle)+'」':''}</small></span>预览正文${icon('arrow-right')}`,'work-version')).join('');
  const upload=`<div class="work-upload">
      ${btn('import',uploadIcon+'选择原著文件','primary')}
      ${btn('paste',icon('pencil-line')+'粘贴全文','subtle')}
      <small>也可以把文件拖到这里 · TXT / Markdown · 最大 24 MiB</small>
    </div>`;
  return `<div class="work-desk">
    <a class="work-back" href="/mazixiong/cinema.html#pick-knowledge">${icon('chevron-left')}重新选书</a>
    <section class="work-sheet">
      <header class="work-head">
        ${jacket(entry)}
        <div><div class="work-caption">${icon('clapperboard')}电影改编</div>
          <h1>${title}</h1><p>${esc(entry.author)} 著</p></div>
        <div class="work-film" aria-hidden="true"></div>
      </header>
      <div class="work-body">
        ${loading?'<p role="status">正在书架和知识库中查找原著…</p>':`
        ${error?`<div class="alert row apart">${esc(error)}${btn('refresh','重新查找','subtle')}</div>`:''}
        ${versions?`<h2>${books.length+files.length>1?'选择《'+title+'》的版本':'《'+title+'》原著'}</h2>
          <div class="work-versions">${versions}</div>
          <details><summary>导入其他版本</summary>${upload}</details>`:
          `<h2>导入《${title}》全文</h2>
          <p>${error?'暂时无法核对知识库里的原文。':'这条书目只收录了作品信息和笔记。'}导入原著后，就可以解析全书并制作电影。</p>
          ${upload}`}`}
      </div>
    </section>
    <div class="work-steps">${icon('book-open-text')}全书解析 ${icon('chevron-right')}主线与取舍 ${icon('chevron-right')}电影方案 ${icon('chevron-right')}全片分场 ${icon('chevron-right')}制作成片</div>
    <div class="pick-drop" hidden>${uploadIcon}松开以导入《${title}》</div>
  </div>`;
}
export {catalogById} from '../reading-catalog.js';
