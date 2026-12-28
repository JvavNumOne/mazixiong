import { esc, icon, fmt, clock, btn } from './cinema-ui.js';
export { esc, icon, fmt, clock, btn } from './cinema-ui.js';
import { outlinePage, selectionPage, settingsForm, planStep, formOf, lyrical } from './cinema-outline.js';
const pad = n => String(n).padStart(2,'0');
import { cinemaActions, quoteRange, working } from './cinema-data.js';
import { cinemaRisks } from './cinema-engine.js';
import { bodyCharacters } from './cinema-import.js';
import { classicByBookId, chapterUnit } from '../classics.js';

export const pages = {
  overview:['全书总览','layout-grid'], progress:['解析进度','list-checks'], archive:['原著档案','book-open-text'],
  outline:['核心主线','blend'], selection:['剧情取舍','scissors'],
  plans:['电影方案','clapperboard'], scenes:['全片分场','film'], projects:['制作版本','layers-3'],
};
const clip = (str,n=68) => str.length<=n ? str : str.slice(0,n).toWellFormed()+'…';
const cn = (n, book) => `第 ${n} ${chapterUnit(book)}`;
const sceneName = n => `第 ${n} 场`;
const actName = (n,ctx) => (lyrical(formOf(ctx))?['起笔','展开','余韵']:['第一幕','第二幕','第三幕'])[n-1];
const shortCount = n => n>=10000 ? Number((n/10000).toFixed(1))+' 万' : fmt(n);
const cleanTitle = c => c.title.replace(/^第\s*[0-9〇○一二三四五六七八九十百千万零两]+\s*[章回][\s·、：:.-]*/u,'') || c.title;
const tones = ['violet','rose','mint'];
const textLink = (cmd,str) => btn(cmd,str+icon('chevron-right'),'text-btn');
const main = (cmd,str,disabled=false) => btn(cmd,str+icon('arrow-right'),'primary',disabled?'disabled':'');
const badge = (label,color='') => `<span class="badge ${color}">${esc(label)}</span>`;
const top = (title,sub='',actions='') => `<div class="row apart heading"><div><h1>${title}</h1>${sub?`<p>${sub}</p>`:''}</div>${actions}</div>`;
const alert = msg => `<div class="alert">${icon('circle-alert')}<span>${msg}</span></div>`;
const box = (title,content,extra='') => `<section class="panel stack"><div class="row apart"><h2>${title}</h2>${extra}</div>${content}</section>`;
const empty = (img,title,detail,action) => `<section class="panel empty"><div class="glyph">${icon(img)}</div><h2>${title}</h2><p>${detail}</p>${action}</section>`;
const choices = (name,entries,current) => `<div class="choices" role="group">${entries.map(([k,v])=>btn(name+':'+k,esc(v),'','aria-pressed="'+(k===current)+'"')).join('')}</div>`;
const pageNav = (key,i,n) => n>1 ? `<div class="row pager">${btn(key+':'+(i-1),icon('chevron-left'),'square','aria-label="上一页" '+(i?'':'disabled'))}<small>${i+1} / ${n}</small>${btn(key+':'+(i+1),icon('chevron-right'),'square','aria-label="下一页" '+(i+1<n?'':'disabled'))}</div>` : '';
const chapterRefs = (numbers,book) => numbers.map(n=>btn('source:'+n,cn(n,book),'chip')).join('');
const hasWork = ctx=>working(ctx.job);
function readAction({status:s,job,book}) {
  if(working(job))return textLink('go:progress','查看任务');
  if(!s.total)return '<a class="primary" href="/">返回书架写正文</a>';
  if(s.ready){
    if(s.outlineReady&&!s.selectionReady)return main('go:selection','查看剧情取舍');
    if(s.plansReady||s.selectionReady)return main('go:plans','查看电影方案');
    return main('go:outline','提炼核心主线');
  }
  const label=lyrical(book?.cinemaForm)?'原文解析':'全书解析';
  return main('run:read', s.stale&&!s.pending?'更新 '+s.stale+' '+chapterUnit(book):(s.done?'继续':'开始')+label);
}

export function navigation({ui,local,status:s,movies,job}) {
  const sections = Object.entries(pages).map(([key,[label,symbol]],i)=>
    (i===0||i===3?`<small>${i?'电影制作':'原著解析'}</small>`:'')+
    btn('go:'+key,icon(symbol)+`<span>${label}</span>`+
      (key==='progress'&&(s.stale||working(job))?'<b class="notice"></b>':'')+
      (key==='projects'&&movies.length?`<em>${movies.length}</em>`:''),'',ui.page===key?'aria-current="page"':'')).join('');
  return `<nav aria-label="项目导航">${sections}</nav><footer><div class="row">${icon(local?'inbox':'shield-check')}${local?'本机工作区':'账号工作区'}</div>
    <small>${local?'保存在此浏览器':'项目独立保存'}</small></footer>`;
}
export function taskView({job,local}) {
  if(!job||job.status==='completed')return '';
  const live=working(job), waiting=job.status==='pausing';
  const label=({queued:'已排队',paused:'已暂停',failed:'已中断',pausing:'正在暂停',running:'进行中'})[job.status];
  return `<section class="panel task ${live?'':'idle'}"><div class="row apart">
    <div class="row">${icon(live?'loader-circle':'circle-alert')}<strong>${esc(cinemaActions[job.action])} · ${label}</strong>
    ${job.total?badge(`${fmt(job.done)} / ${fmt(job.total)}`,'violet'):''}</div>
    <div class="row">${live?btn('pause',icon('pause')+'暂停','subtle',waiting?'disabled':''):
      btn('dismiss','收起','quiet')+btn('retry',icon('play')+'继续','subtle')}</div></div>
    <p>${esc(job.error||job.message)}${live?(local?' · 请保持页面打开':' · 可离开页面，后台继续运行'):''}</p>
    ${live?`<progress aria-label="任务进度" ${job.total?'max="'+job.total+'" value="'+job.done+'"':''}></progress>`:''}</section>`;
}

function volumeBar(ctx,full=false) {
  return '<section class="panel stack tight">'+volumeContent(ctx,full)+'</section>';
}
// A heartbeat carries counts, not chapter bodies. Reading is ordered, so
// completed chapters can be reflected in the list before the final refresh.
export function readingStatus({chapters,status:s,job}) {
  if (!working(job)||job.action!=='read'||!['read','summary'].includes(job.stage))return s;
  const todo=new Set([...s.staleNumbers,...s.pendingNumbers,...(job.forceNumbers||[])]);
  const done=job.stage==='summary'?s.total:Math.min(s.total,job.done);
  let covered=todo.size-(s.total-done);
  for (const c of chapters) {
    if(covered<=0)break;
    if(todo.delete(c.number))covered--;
  }
  const staleNumbers=s.staleNumbers.filter(n=>todo.has(n));
  for(const n of staleNumbers)todo.delete(n);
  return {...s,done,staleNumbers,stale:staleNumbers.length,pendingNumbers:[...todo],pending:todo.size};
}
export function volumeContent(ctx,full=false) {
  const {chapters,state,job,ui,book}=ctx,s=readingStatus(ctx);
  const unit=chapterUnit(book);
  const workingRead=working(job)&&job.action==='read';
  const done=s.done;
  const complete=s.ready&&!workingRead;
  const pending=new Set(s.pendingNumbers),changed=new Set(s.staleNumbers);
  const chunks=[];
  for(let p=0;p<chapters.length;p+=50)chunks.push(chapters.slice(p,p+50));
  const partCount=Math.min(70,Math.max(32,chunks.length));
  const bars=Array.from({length:partCount},(_,i)=>{
    const from=Math.floor(i*s.total/partCount), until=Math.max(from+1,Math.floor((i+1)*s.total/partCount));
    const range=chapters.slice(from,until);
    const cls=range.some(c=>changed.has(c.number))?'stale':range.some(c=>pending.has(c.number))?'':'read';
    return `<i class="${cls}"></i>`;
  }).join('');
  const link=complete?'查看进度':s.stale?s.stale+' '+unit+'有改动':'查看章节';
  const label=complete?'全文已读完':workingRead?(job.stage==='summary'?'汇总中':'精读中'):s.stale?'待更新':done?'部分已读':'待解析';
  return `
    <div class="row apart"><div class="row"><h2>全书精读</h2>${badge(label,complete?'mint':s.stale?'gold':'violet')}</div>
      ${full?(!s.ready&&!hasWork({job})?readAction({status:s,job,book}):''):textLink('go:progress',link)}</div>
    <div class="row apart"><p class="stat"><b>${fmt(done)}</b> / ${fmt(s.total)} ${unit}</p><span class="hint">${s.total?Math.floor(done*100/s.total):0}%</span></div>
    <div class="meter" role="img" aria-label="已读 ${done} ${unit}">${s.total?bars:''}</div>
    <div class="row apart"><small>${s.total?`${chunks.length} 个解析分组 · 每组最多 50 ${unit}`:'尚无可解析正文'}</small>
      <small>${complete?esc(state.model||'已同步')+' · 全书汇总完成':workingRead?'每批完成后保存':s.total?'预计还需 '+fmt(s.estimates.total)+' 次模型调用':'请先在小说书架保存正文'}</small></div>
    ${full&&chunks.length>1?`<div class="volumes">${chunks.map((slice,i)=>btn('group:'+i,pad(i+1),'vol '+(slice.some(c=>changed.has(c.number))?'stale':slice.some(c=>pending.has(c.number))?'':'read'),'aria-label="第 '+(i+1)+' 组" aria-pressed="'+(ui.vol===i&&ui.filter==='all'&&!ui.search)+'"')).join('')}</div>`:''}`;
}
function sample(rows) {
  return rows.length<=4?rows:[0,1,2,3].map(i=>rows[Math.round(i*(rows.length-1)/3)]);
}
const symbols=['book-open','scan-text','aperture','film'];
function spotlight({ui,tracks,chapters,chapterMap,book}) {
  if(!chapters.length)return '';
  const candidates=[];
  for(const row of tracks)if(!candidates.some(t=>t.type===row.type)&&candidates.length<3)candidates.push(row);
  const track=candidates[ui.spot]||candidates[0];
  const rows=sample(track?track.events:chapters);
  const chosen=rows[Math.min(ui.beat,rows.length-1)]||rows[0];
  const header=track?'跨章线索':'原著速览';
  const control=track?choices('spot',candidates.map((r,i)=>[i,clip(r.name,10)]),candidates.indexOf(track)):textLink('go:progress','全部章节');
  return box(header,`<div class="trail" style="--steps:${rows.length}">${rows.map((e,i)=>btn('beat:'+i,
    `<span class="node">${icon(symbols[i])}</span><strong>${esc(clip(track?e.detail:cleanTitle(e),14))}</strong><small>${cn(e.number,book)}</small>`,'','aria-pressed="'+(e===chosen)+'"')).join('')}</div>
    <div class="excerpt"><div><small>${track?esc(track.type+' · '+track.name):cn(chosen.number,book)+' · '+esc(cleanTitle(chosen))}</small>
    <p>${esc(track?chosen.detail:clip(chapterMap.get(chosen.number).text,125))}</p></div>
    ${textLink(track?'evidence:'+tracks.indexOf(track)+':'+track.events.indexOf(chosen):'source:'+chosen.number,track?'核对原文':'阅读本'+chapterUnit(book))}</div>`,control);
}
// The same chapter objects are reused for each job update. Count a long
// manuscript once, using the same whitespace and Unicode rules as preview.
const chapterSizes=new WeakMap();
function chapterSize(chapter) {
  const old=chapterSizes.get(chapter);
  if(old?.text===chapter.text)return old.size;
  const size=bodyCharacters(chapter.text);
  chapterSizes.set(chapter,{text:chapter.text,size});
  return size;
}
function overview(ctx) {
  const {book,chapters,status:s,state,movies}=ctx;
  const size=chapters.reduce((n,c)=>n+chapterSize(c),0);
  const title=book.title||'未命名小说';
  const genre=book.genre?.trim()||'文学作品';
  const edition=classicByBookId.get(book.id);
  const credit=edition?`<details class="source-edition">
    <summary>公版原著 · 版本与出处</summary>
    <p>${esc(edition.edition)}</p>
    ${edition.notes?'<p>'+esc(edition.notes)+'</p>':''}
    <p>${esc(edition.license)}</p>
    <div class="row"><a href="${esc(edition.source)}" target="_blank" rel="noopener noreferrer">查看原文来源</a>
      <a href="/assets/classics/${esc(edition.id)}.json" download>下载原版数据与校录说明</a></div>
    <small>电影使用书架中的独立副本。改稿会保留在你的工作区，知识库原版保持不变。</small>
  </details>`:'';
  return `<div class="source-tools" role="group" aria-label="选择原著">
    <h2>${icon('book-open')}当前原著</h2>
    ${btn('choose:shelf',icon('library')+'书架选书','subtle')}
    ${btn('choose:knowledge',icon('book-open-text')+'知识库选书','subtle')}
    ${btn('import',icon('list-plus')+'本地导入','subtle local-file')}
    ${btn('paste',icon('pen-line')+'粘贴原文','subtle')}
    </div><section class="hero"><div class="hero-text">
    <div class="kicker"><span></span>${edition?esc(edition.author)+' · ':''}${esc(clip(genre,24))}</div>
    <h1 class="${title.length>12?'long':''}" title="${esc(title)}">${esc(title)}</h1>
    <div class="hero-meta">${shortCount(size)} 字 <i></i> ${fmt(chapters.length)} ${chapterUnit(book)} <i></i> ${s.scenesReady?ctx.cut.kept.length+' 场戏':s.plansReady?'2 个改编方案':'电影改编'}</div>
    <div class="row hero-actions">${movies.length?main('go:projects','继续制作')+btn('go:plans','电影方案','glass'):readAction(ctx)+
      (!s.ready?btn('go:outline',icon('sliders-horizontal')+'文体与片长','glass'):s.plansReady||s.outlineReady?btn('go:outline',icon('blend')+(s.outlineReady?'核心主线':'主线与取舍'),'glass'):'')}</div>
  </div></section>
  ${s.ready?planStep(ctx,true):''}
  ${volumeBar(ctx)}
  ${s.ready?box('全书梗概',`<p class="prose">${esc(clip(state.summary,218))}</p>`,textLink('summary','阅读全文')):''}
  ${spotlight(ctx)}${credit}`;
}
function progress(ctx) {
  const {state,ui,chapters}=ctx,s=readingStatus(ctx),stale=new Set(s.staleNumbers),pending=new Set(s.pendingNumbers);
  const term=ui.search.trim().toLowerCase();
  const rows=chapters.filter(c=>(ui.filter==='all'||(ui.filter==='stale'?stale:pending).has(c.number))&&
    (!term||String(c.number)===term||c.title.toLowerCase().includes(term)));
  const count=Math.ceil(rows.length/50),idx=Math.min(ui.vol,Math.max(0,count-1));
  const chapterRows=rows.slice(idx*50,idx*50+50);
  const v=state.volumes?.find(v=>v.from===chapterRows[0]?.number);
  return top('解析进度','对照书架上已保存的正文，更新新增或改动的章节。',btn('refresh',icon('refresh-cw')+'检查更新','subtle'))+
    volumeBar(ctx,true)+
    box('章节记录',`<div class="row apart">${choices('filter',[['all','全部 '+s.total],['stale','有改动 '+s.stale],['pending','未读 '+s.pending]],ui.filter)}
    <input id="search" type="search" value="${esc(ui.search)}" placeholder="搜索章号或标题" aria-label="搜索章节"></div>
    ${v&&ui.filter==='all'&&!term?`<details><summary>第 ${idx+1} 组梗概</summary><p class="prose">${esc(v.summary)}</p></details>`:''}
    <div>${chapterRows.map(c=>{
      const note=state.chapters?.[c.number],changed=stale.has(c.number);
      return `<div class="entry"><div class="entry-info"><div class="row">${badge(changed?'待重读':pending.has(c.number)?'未读':'已读',changed?'gold':pending.has(c.number)?'':'mint')}
      <strong>${cn(c.number,ctx.book)}　${esc(cleanTitle(c))}</strong></div>
      <p>${esc(clip((note?.id===c.id&&note.synopsis&&!changed)||c.text,105))}</p></div>
      <div class="row">${!hasWork(ctx)&&!pending.has(c.number)&&!changed?btn('reread:'+c.number,'重读','quiet'):''}${textLink('source:'+c.number,'原文')}</div></div>`;
    }).join('')||'<p class="empty-line">没有匹配的章节</p>'}</div>${pageNav('vol',idx,count)}`,
    `<small>${chapterRows.length?'本页 '+chapterRows.length+' '+chapterUnit(ctx.book):''}</small>`);
}

function highlight(text,fact,full=false) {
  const r=quoteRange(text,fact);
  if(!r)return esc(full?text:clip(text,220));
  const from=full?0:Math.max(0,r[0]-88),to=full?text.length:Math.min(text.length,r[1]+98);
  return (from?'…':'')+esc(text.slice(from,r[0]))+'<mark>'+esc(text.slice(...r))+'</mark>'+esc(text.slice(r[1],to))+(to<text.length?'…':'');
}
export function chapterView(ctx,number,fact) {
  const c=ctx.chapterMap.get(number);
  if(!c)return '<p>原章已移除，请更新全书解析。</p>';
  const stale=ctx.status.staleNumbers.includes(number);
  const old=ctx.state.chapters?.[number];
  const scenes=ctx.cut.scenes.filter(x=>x.chapters.includes(number));
  const links=scenes.map(x=>btn('scene:'+x.number,sceneName(x.number)+' · '+esc(x.title),'chip')).join('');
  return `<div class="stack"><div class="row apart"><strong>${esc(cleanTitle(c))}</strong><small>${fmt(chapterSize(c))} 字</small></div>
    ${stale?alert('原文有改动，需重读后更新档案。'+(old?.id===c.id&&old.facts?.length?' 上版摘录“'+esc(old.facts[0].quote)+'”':'')):''}
    ${links?`<div class="row"><small>关联场次</small>${links}</div>`:''}
    <article>${highlight(c.text,fact,true)}</article></div>`;
}
export function archiveSelection({ui,tracks}) {
  const filtered=tracks.filter(r=>(ui.type==='全部'||r.type===ui.type)&&(!ui.search||
    r.name.toLowerCase().includes(ui.search.toLowerCase())||r.events.some(e=>e.detail.includes(ui.search))));
  const idx=Math.min(ui.list,Math.max(0,Math.ceil(filtered.length/15)-1));
  const list=filtered.slice(idx*15,idx*15+15);
  const t=list.includes(tracks[ui.track])?tracks[ui.track]:list[0];
  const trackIndex=tracks.indexOf(t);
  const eventIndex=t===tracks[ui.track]&&t?Math.min(ui.event,t.events.length-1):0;
  return {filtered,idx,list,t,selected:t?.events[eventIndex],trackIndex,eventIndex};
}
function archive(ctx) {
  const {ui,tracks,chapterMap,status:s,cut}=ctx;
  if(!tracks.length)return top('原著档案')+empty('book-open-text','从原著里定位关键线索','精读后可以按人物、道具、场景、伏笔和事件回查原句。',readAction(ctx));
  const {filtered,idx,list,t,selected,trackIndex,eventIndex}=archiveSelection(ctx);
  const eventPage=Math.floor(eventIndex/25), start=eventPage*25;
  const c=selected&&chapterMap.get(selected.number);
  const scenes=c?cut.scenes.filter(q=>q.chapters.includes(c.number)):[];
  const source=c?`<div class="stack trace-detail">${box(esc(t.name),`<p>${esc(selected.detail)}</p>
    <blockquote>${highlight(c.text,selected)}</blockquote>
    ${s.staleNumbers.includes(c.number)||!quoteRange(c.text,selected)?alert('这处原文已变动，建议更新解析后再取材。'):''}
    <div class="row apart"><small>${cn(c.number,ctx.book)} · ${esc(cleanTitle(c))}</small>${textLink('source:'+c.number,'展开原文')}</div>
    ${scenes.length?`<div class="row"><small>相关场次</small>${scenes.map(q=>btn('scene:'+q.number,sceneName(q.number),'chip')).join('')}</div>`:''}`,badge(t.type,'violet'))}
    ${box('出现记录',`<div class="evidence-list">${t.events.slice(start,start+25).map((event,i)=>btn('event:'+trackIndex+':'+(start+i),
      `<small>${cn(event.number,ctx.book)}</small><span>${esc(event.detail)}</span>`,'event','aria-pressed="'+(event===selected)+'"')).join('')}</div>${pageNav('events',eventPage,Math.ceil(t.events.length/25))}`,badge(t.events.length+' 条'))}</div>`:'';
  return top('原著档案',fmt(tracks.length)+' 条线索 · 点击记录核对原句',textLink('go:plans','电影方案'))+
    `<div class="row apart">${choices('type',['全部','人物','道具','场景','伏笔','事件'].map(x=>[x,x]),ui.type)}
    <input id="search" type="search" value="${esc(ui.search)}" placeholder="搜索名称或剧情" aria-label="搜索档案"></div>`+
    (list.length?`<div class="columns"><section class="panel directory"><div>${list.map(r=>btn('event:'+tracks.indexOf(r)+':0',
      `<span>${esc(r.name)}</span><small>${r.events.length}</small>`,'item','aria-pressed="'+(t===r)+'"')).join('')}</div>
    ${pageNav('list',idx,Math.ceil(filtered.length/15))}</section>${source}</div>`:'<div class="panel empty-line">没有匹配的记录</div>');
}


function plans(ctx) {
  const {ui,state,edits,status:s}=ctx;
  const {minutes=90,planIndex=0}=edits;
  const v=state.plans?.[planIndex];
  const settings=settingsForm(ctx,'plans');
  const step=planStep(ctx);
  const poetic=lyrical(formOf(ctx));
  const intro=top('电影方案',poetic?'比较两种视听表达，看意象和情绪如何贯穿全片。':'比较两种改编视角，查看故事的起承转合与时长分配。',v&&s.plansReady&&!ui.settings?btn('settings',icon('sliders-horizontal')+minutes+' 分钟 · 调整设定','subtle'):'');
  const outdated=!s.ready?`<div class="panel row apart"><p>原文解析完成后，先提炼主线并确认取舍。</p>${readAction(ctx)}</div>`:
    !s.plansReady&&v?alert('原著或设定已变化，以下是上一次的方案。请重新生成后再分场。'):'';
  if(!v)return intro+outdated+step+(s.selectionReady?settings:'')+(s.ready?box('全书梗概',`<p class="prose">${esc(state.summary)}</p>`,textLink('go:archive','核对档案')):'');
  let time=0;
  const acts=v.acts.map((act,i)=>{
    const start=time;time+=act.seconds;
    return btn('act:'+i,`<small>${actName(i+1,ctx)} · ${clock(start)} – ${clock(time)}</small><strong>${esc(act.title)}</strong>`,
      'act '+tones[i],'aria-pressed="'+(ui.act===i)+'"');
  }).join('');
  const act=v.acts[ui.act];
  const decisions=[['保留',v.keep],['合并',v.merge],['删减',v.cut],[poetic?'收束':'结局',v.ending]];
  return intro+outdated+step+(ui.settings||(!s.plansReady&&s.selectionReady)?settings:'')+
    `<div class="two">${state.plans.map((entry,i)=>btn('plan:'+i,
      `<span class="row apart"><small>方案 ${pad(i+1)}</small>${icon(i===planIndex?'circle-check':'aperture')}</span><strong>${esc(entry.title)}</strong>
      <span>${esc(entry.logline)}</span>`,'panel choice','aria-pressed="'+(i===planIndex)+'" '+(hasWork(ctx)||ui.settings||!s.plansReady?'disabled':''))).join('')}</div>`+
    box(poetic?'三段结构':'三幕大纲',`<p>${esc(v.theme)}</p><div class="acts">${acts}</div>
    <div class="stack"><p class="prose">${esc(act.summary)}</p><div class="row"><small>原著取材</small>${chapterRefs(act.chapters,ctx.book)}</div></div>
    <div class="decisions">${decisions.map(([label,val])=>`<b>${label}</b><p>${esc(val)}</p>`).join('')}</div>
    <div class="row apart foot">${textLink('go:archive','原著档案')}
    <div class="row">${s.scenesReady?btn('run:scenes','重新分场','subtle',hasWork(ctx)?'disabled':''):''}
    ${s.scenesReady?main('go:scenes','查看全片分场',ui.settings):main('run:scenes',state.sceneWork?'生成或继续分场':'生成全片分场',!s.plansReady||hasWork(ctx)||ui.settings)}</div></div>`,badge(clock(time),'violet'));
}
export function selectedScene(ctx) {
  return ctx.cut.scenes.find(q=>q.number===ctx.ui.scene)||ctx.cut.scenes[0];
}
function scenePage(ctx) {
  const {cut,edits,status:s,state,job}=ctx;
  const e=selectedScene(ctx);
  if(!e)return top('全片分场')+empty('film','把电影大纲拆成可拍的场次',
    state.sceneWork?.scenes?.length?'已写好 '+state.sceneWork.scenes.length+' 场，剩余场次完成后合并。':'每场都保留取材章节、人物、时长、首尾动作和前后依赖。',
    s.plansReady?main('run:scenes','生成全片分场',hasWork(ctx)):main('go:plans','前往电影方案'));
  const pos=cut.scenes.indexOf(e),dropped=cut.removed.has(e.number);
  const warnings=cinemaRisks(cut.scenes,cut.removed);
  const disabled=working(job)||!s.scenesReady;
  const detail=[['剧情',e.summary],['出场',e.characters.join('、')||'空镜'],['入场',e.opening],['离场',e.ending],['转场',e.transition]];
  const list=cut.scenes.map((q,i)=>{
    const omitted=cut.removed.has(q.number);
    return `${i===0||cut.scenes[i-1].act!==q.act?'<small class="act-heading">'+actName(q.act,ctx)+'</small>':''}${btn('scene:'+q.number,
      `<small>${pad(q.number)}</small><span>${esc(q.title)}</span><small>${omitted?'已删':clock(q.seconds)}</small>`,
      'item '+(omitted?'omitted':''),'aria-pressed="'+(q===e)+'"')}`;
  }).join('');
  const time=cut.times.get(e.number);
  const delta=cut.seconds-(edits.minutes||90)*60;
  const line=cut.kept.map(q=>btn('scene:'+q.number,'','segment '+tones[q.act-1],
    `style="flex:${q.seconds}" aria-label="定位第 ${q.number} 场" title="第 ${q.number} 场 · ${esc(q.title)}" aria-pressed="${q===e}"`)).join('');
  return top('全片分场',`保留 ${cut.kept.length} / ${cut.scenes.length} 场 · 预计 ${clock(cut.seconds)} · ${delta?(delta>0?'超出目标 ':'短于目标 ')+clock(Math.abs(delta)):'符合目标片长'}`,
    `<div class="row">${btn('download',icon('download')+'导出分场表','subtle')}${main('produce','进入电影制作',disabled||!cut.kept.length)}</div>`)+
    (!s.scenesReady?`<div class="panel row apart"><p>以下分场来自旧方案。切回原方案或重新分场后再制作。</p>${textLink('go:plans','查看方案')}</div>`:'')+
    `<div class="strip">${line}</div>
    ${warnings.length?`<details class="warning" open><summary>${warnings.length} 处剧情衔接需要核对</summary>${warnings.map(w=>`<p>${sceneName(w.number)} 依赖前面的第 ${w.missing.join('、')} 场，目前缺少铺垫。${btn('scene:'+w.number,'查看','text-btn')}</p>`).join('')}</details>`:''}
    <div class="columns shots"><div class="panel directory scene-list">${list}</div>
    <div class="panel stack scene-detail"><div class="row apart"><div><small class="tint">${actName(e.act,ctx)}　·　${sceneName(e.number)}</small>
      <h2>${esc(e.title)}</h2></div>${badge(dropped?'已试删':clock(time)+' – '+clock(time+e.seconds),dropped?'gold':'violet')}</div>
      <div class="row"><strong>${esc(e.location)}</strong><small>${e.seconds} 秒</small></div>
      <div class="decisions">${detail.map(([k,v])=>`<b>${k}</b><p>${esc(v)}</p>`).join('')}</div>
      <div class="row"><small>取材</small>${chapterRefs(e.chapters,ctx.book)}</div>
      ${e.dependsOn.length?`<div class="row"><small>依赖</small>${e.dependsOn.map(i=>btn('scene:'+i,sceneName(i),'chip')).join('')}</div>`:''}
      ${dropped?alert(esc(e.risk||'此场不会进入电影制作。')):''}
      <div class="foot row apart"><div class="row">
      ${btn('move:-1','前移','subtle',disabled||pos===0?'disabled':'')}
      ${btn('move:1','后移','subtle',disabled||pos+1===cut.scenes.length?'disabled':'')}</div>
      <div class="row">${btn('cut',dropped?icon('undo-2')+'恢复本场':icon('scissors')+'试删本场','quiet',disabled?'disabled':'')}
      ${btn('edit',icon('pen-line')+'编辑本场','primary',disabled?'disabled':'')}</div></div>
    </div></div>`;
}
export function editFields(scene) {
  const field=(key,label,area=false)=>`<label>${label}${area?`<textarea rows="${key==='summary'?5:2}" maxlength="3000" name="${key}">${esc(scene[key])}</textarea>`:
    `<input required name="${key}" value="${esc(scene[key])}" ${key==='seconds'?'type="number" min="30" max="1200"':'maxlength="3000"'}>`}</label>`;
  return `<div class="stack"><div class="two">${field('title','场名')}${field('seconds','时长（秒）')}</div>
    ${field('location','场景')}${field('summary','剧情',true)}
    <label>出场人物（用逗号分隔，空镜可留空）<input name="characters" value="${esc(scene.characters.join('、'))}"></label>
    ${field('chapters','来源章号（用逗号分隔）')}${field('opening','入场状态',true)}${field('ending','离场状态',true)}${field('transition','转场',true)}</div>`;
}
function projects(ctx) {
  return top('制作版本','同一版分场再次打开时会接续制作。修改分场后，可创建独立版本。',textLink('go:scenes','查看分场'))+
    (ctx.movies.length?`<div class="stack">${ctx.movies.map(m=>`<a class="panel movie row apart" href="${esc(m.url)}">
      <div class="row"><div class="reel">${icon('film')}</div><div><h2>${esc(m.plan)}</h2>
      <small>${clock(m.seconds)} · ${esc(m.units)} 个制作单元 · ${esc(m.id.slice(-6))}</small></div></div>
      <span class="row">继续制作 ${icon('arrow-right')}</span></a>`).join('')}</div>`:
    empty('layers-3','还没有制作版本','确认分场后，进入角色与场景、分镜、生成视频、混音和整片导出。',main('go:'+(ctx.status.scenesReady?'scenes':'plans'),ctx.status.scenesReady?'确认分场':'查看电影方案')));
}
export function welcome(signedOut,query,hash,work) {
  const next=new URLSearchParams({open:'cinema'});
  for(const [key,value] of query)next.set(key,value);
  const href=signedOut?'/?'+next+(hash||''):'/';
  const guide=[
    ['book-open-text','全书解析','分批读完整部小说，按人物、道具和伏笔回查原文。改稿后只需补读有变化的章节。'],
    ['clapperboard','电影改编','比较两份改编方案，按目标片长编排三幕和场次。试删一场，检查哪些剧情会失去铺垫。'],
    ['film','整片制作','统一角色与场景，分批生成分镜和视频。调整声音与字幕，再把各场拼成一部横屏电影。'],
  ];
  return `<section class="hero"><div class="hero-text">
    <div class="kicker"><span></span>电影制作</div>
    <h1>把${work?'《'+esc(work.title)+'》':'小说'}拍成电影</h1>
    <p>${work?.bookId?'公版原著已收录，登录后直接进入这本书的电影工作台。':work?'登录后，自动查找这本书的正文。':signedOut?'登录后从书架、知识库选书，或导入本地小说。':'先在书架创建或导入小说，保存正文后即可改编。'}</p>
    <div class="hero-actions row">
      ${signedOut?'':btn('import',icon('list-plus')+'导入原著','primary')}
      <a href="${esc(href)}" class="${signedOut?'primary':'glass'}">${signedOut?'登录书房':'前往小说书架'} ${icon('arrow-right')}</a></div>
  </div></section>
  <div class="guide">${guide.map(([symbol,title,copy])=>`<section>
    <div class="row"><span class="guide-icon">${icon(symbol)}</span><h2>${title}</h2></div>
    <p>${copy}</p></section>`).join('')}</div>`;
}
export const renderPage=ctx=>({overview,progress,archive,outline:outlinePage,selection:selectionPage,plans,scenes:scenePage,projects})[ctx.ui.page](ctx);
