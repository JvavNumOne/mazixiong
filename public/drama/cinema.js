import { icon as draw } from './icons.js';
import { cinemaShelf, openCinema } from './cinema-store.js';
import { librarySources, sourceNovel, cinemaSelection, resolveWork } from './cinema-sources.js';
import { pickerFrame, pickerTabs, pickerResults, workView, catalogById } from './cinema-picker.js';
import { readCinemaFile, bodyCharacters, adaptationText } from './cinema-import.js';
import { cinemaManuscript, importManuscript, selectClassic } from './cinema-library.js';
import { classicById, chapterUnit } from '../classics.js';
import { cutFor, storyIndex, working, optionsFor, editedScene, cinemaActions, cinemaForms, suggestedMinutes } from './cinema-data.js';
import { formSelect, presets, reviewFor } from './cinema-outline.js';
import { cinemaProgress, cinemaStatus, cinemaRisks } from './cinema-engine.js';
import { createMovieProject, listMovieProjects } from './cinema-bridge.js';
import { renderPage, welcome, pages, chapterView, editFields, selectedScene, taskView, navigation, esc, icon, btn, clock, fmt, volumeContent, archiveSelection } from './cinema-view.js';

const $=id=>document.getElementById(id);
const page=$('page'), modal=$('modal'), rail=$('rail');
const query=cinemaSelection(location.search);
const classic=classicById.get(query.get('classic'));
const work=catalogById.get(query.get('work'));
const ui={page:'overview',vol:0,filter:'all',track:0,type:'全部',event:0,list:0,spot:0,beat:0,act:0,scene:0,settings:false,search:''};
let shelf,store,ctx,actionHandler,locked=false,pollTimer,toastTimer,movies=[],syncing=false;
function symbols(root){
  root.querySelectorAll('[data-icon]').forEach(node=>node.replaceWith(draw(node.dataset.icon,'ico')));
}
function fill(el,html){
  el.innerHTML=html;
  symbols(el);
}
function error(e){
  if(!modal.open&&work){
    dialog('无法导入原著','<p>'+esc(e.message)+'</p>');
    return;
  }
  if(!modal.open&&!hub.hidden&&pick){
    pick.error=e.message||'操作未完成，请稍后重试。';
    listSources();
    return;
  }
  const target=modal.open?$('modal-error'):$('message');
  target.textContent=e.message || '操作未完成，请稍后再试。';
  target.hidden=false;
}
function toast(text){
  clearTimeout(toastTimer);
  $('toast').textContent=text;
  $('toast').hidden=false;
  toastTimer=setTimeout(()=>$('toast').hidden=true,3600);
}
function updateContext(){
  const data=store.record;
  const {chapters}=store;
  const status=cinemaStatus({state:data.state,chapters,...optionsFor(data.edits)});
  ctx={...data,ui,status,chapters,local:store.local,movies,cut:cutFor(data.state,data.edits),
    chapterMap:new Map(chapters.map(c=>[c.number,c])),tracks:storyIndex(data.state,chapters)};
}
function paint(focus=false){
  if(!ctx)return;
  const keeps = ['.scene-list','.evidence-list','.directory:not(.scene-list)','.beat-list'].map(selector => [selector,page.querySelector(selector)?.scrollTop||0]);
  fill(rail,navigation(ctx));
  fill($('job'),taskView(ctx));
  fill(page,renderPage(ctx));
  for(const [selector,keep] of keeps){
    const list=page.querySelector(selector);
    if(!list||list.scrollHeight<=list.clientHeight)continue;
    list.scrollTop=keep;
    const selected=list.querySelector('[aria-pressed=true]');
    if(!selected)continue;
    const y=selected.getBoundingClientRect().top-list.getBoundingClientRect().top;
    if(y<0||y+selected.offsetHeight>list.clientHeight)
      list.scrollTop+=y-(list.clientHeight-selected.offsetHeight)/2;
  }
  if(focus)window.scrollTo({top:0,behavior:'instant'});
}
function go(key,opts={}){
  if(!Object.hasOwn(pages,key))key='overview';
  if(ui.page!==key) {
    ui.search='';
    ui.vol=0;ui.filter='all';ui.list=0;ui.settings=false;
  }
  Object.assign(ui,{page:key},opts);
  const url=new URL(location.href);
  url.hash=key;
  if(url.href!==location.href)history.pushState(null,'',url);
  paint(true);
}
function dialog(title,body,confirm,callback,wide=false){
  actionHandler=callback;
  modal.className=wide?'wide':'';
  fill(modal,`<form id="action-form">
    <div class="row apart"><h2 id="modal-title">${esc(title)}</h2>${btn('close',icon('x'),'square','aria-label="关闭"')}</div>
    <div class="contents">${body}</div><p id="modal-error" role="alert" hidden></p>
    ${confirm?`<div class="foot row end">${btn('close','取消','quiet')}<button type="submit" class="primary">${esc(confirm)}</button></div>`:''}
  </form>`);
  if(!modal.open)modal.showModal();
  modal.scrollTop=0;
  modal.querySelector('mark')?.scrollIntoView({block:'center'});
}
const hub=$('source-hub');
let pick, pickRequest=0, lastY=0;
function listSources(){
  fill($('pick-areas'),pickerTabs(pick));
  fill($('pick-results'),pickerResults(pick));
}
function returnToProject(){
  if(!ctx)return;
  ++pickRequest;
  document.body.classList.remove('selecting');
  hub.hidden=true;
  $('back-project').hidden=true;
  document.title=ctx.book.title+' · 电影制作 · 码字熊';
  window.scrollTo({top:lastY,behavior:'instant'});
}
function chooseArea(value,reset=true){
  const known=['knowledge','classics','files','works'];
  pick.area=known.includes(value)?'knowledge':value==='shelf'?'shelf':'all';
  pick.category=['classics','files','works'].includes(value)?value:'all';
  pick.paging={};
  if(reset)pick.term=$('pick-search').value='';
  listSources();
}
async function loadSources(){
  const request=++pickRequest;
  pick.loading=true;
  pick.error='';
  listSources();
  try{
    const sources=await librarySources(shelf);
    if(pickRequest!==request)return;
    pick.sources=sources;
  }catch(e){
    if(pickRequest!==request)return;
    pick.error=e.message || '知识库暂时无法读取。';
  }
  if(pickRequest!==request)return;
  pick.loading=false;
  listSources();
  return true;
}
async function picker(area='all',initial=false){
  if(store?.local&&working(store.record.job))throw Error('请暂停当前本机任务，再更换原著。');
  if(hub.hidden)lastY=window.scrollY;
  pick={area:'all',category:'all',term:'',paging:{},current:ctx?.book.id,shelf,sources:[],loading:true};
  hub.hidden=false;
  document.body.classList.add('selecting');
  document.title='选择原著 · 电影制作 · 码字熊';
  if(ctx){
    $('back-project').hidden=false;
    fill($('back-project'),icon('chevron-left')+'<span>返回《'+esc(ctx.book.title)+'》</span>');
    if(!initial)history.pushState(null,'','#pick-'+area);
  }
  fill(hub,pickerFrame());
  window.scrollTo({top:0,behavior:'instant'});
  chooseArea(area);
  const loaded=loadSources();
  if(!initial || !(await loaded) || modal.open)return;
  const id=query.get('source'), owner=query.get('owner');
  if(id){
    const matches=pick.sources.filter(f=>f.id===id&&(!owner||shelf.workspace==='local'||owner===f.bookId));
    if(matches.length===1)return run(()=>openSource(matches[0]));
    pick.error ||= '找不到这份资料，请重新选择。';
    listSources();
  }
}
async function openWork(){
  document.title=work.title+' · 电影改编 · 码字熊';
  document.body.classList.add('selecting');
  history.replaceState(null,'','/cinema.html?'+query);
  hub.hidden=false;
  hub.setAttribute('aria-label','改编《'+work.title+'》');
  fill(hub,workView(work,{loading:true}));
  let sources=[],message='';
  try{sources=await librarySources(shelf)}
  catch(e){message=e.message||'知识库暂时无法读取。'}
  const {books,files}=await resolveWork(work,shelf,sources);
  if(books.length===1&&!files.length){
    location.replace('/cinema.html?book='+encodeURIComponent(books[0].id));
    return;
  }
  pick={sources:files};
  fill(hub,workView(work,{books,files,error:message}));
  if(!books.length&&files.length===1&&!modal.open)await run(()=>openSource(files[0]));
}
async function openSource(row){
  if(!row)return;
  dialog('知识库原著','<p>正在读取完整正文并识别章节…</p>');
  try{
    const novel=await sourceNovel(shelf.workspace,row);
    if(modal.open)showImport(novel,row.title);
  }catch(e){
    if(modal.open)dialog('知识库资料',`<div class="stack"><strong>${esc(row.title)}</strong>
      <p>${esc(e.message)}</p><div class="row end">${btn('close','返回','quiet')}
      ${btn('knowledge:'+pick.sources.indexOf(row),'重新读取','subtle')}</div></div>`);
  }
}
function pasteWork(){
  if(store?.local&&working(store.record.job))throw Error('请先暂停当前任务。');
  dialog(work?'粘贴《'+work.title+'》全文':'粘贴原文',`<div class="stack">
    ${work?'':'<label>作品名<input name="title" maxlength="160" required placeholder="输入作品名"></label><label>原文类型'+formSelect('auto','paste-form')+'</label>'}
    <label>正文<textarea name="text" rows="9" required spellcheck="false" placeholder="粘贴小说、散文或诗歌，保留原文换行。"></textarea>
    <small>可直接粘贴无章节的作品。预览后再保存。</small></label></div>`,'预览原文',async form=>{
    const raw=form.elements.text.value;
    if(!raw.trim())throw Error('请粘贴原著正文。');
    const title=work?.title||form.elements.namedItem('title').value.trim();
    if(!title)throw Error('请填写作品名。');
    const novel=await readCinemaFile(new File([raw],'原文.txt'));
    novel.title=title;
    if(modal.open)showImport(novel,'粘贴的正文',form.elements.formType?.value);
  });
  modal.querySelector('input,textarea').focus();
}
async function previewImport(file){
  dialog('导入原著','<p>正在识别章节，请稍候…</p>');
  try{
    const novel=await readCinemaFile(file);
    if(modal.open)showImport(novel,file.name);
  }catch(e){
    if(modal.open)dialog('无法导入原著',`<div class="stack"><p>${esc(e.message)}</p>
      <div class="row end">${btn('import','重新选文件','primary')}</div></div>`);
  }
}
function showImport(novel,sourceName,formType='auto'){
  const adapted=adaptationText(novel,formType);
  const {chapters,encoding,characters,detected}=adapted;
  const unit=detected?'章':formType==='poetry'?'节':'段';
  const sample=chapters.length>6?[...chapters.slice(0,3),null,...chapters.slice(-2)]:chapters;
  const local=shelf.workspace==='local';
  const heading=work?'确认《'+work.title+'》原著':novel.origin?'选用知识库原著':'导入原著';
  dialog(heading,`<div class="stack">
    ${work?`<p class="work-filename">请核对是否为${esc(work.author)}的《${esc(work.title)}》<small>${esc(sourceName)}</small></p>`:
      `<label>作品名<input name="title" value="${esc(novel.title)}" required maxlength="160"></label>
      <label>原文类型${formSelect(formType,'import-form')}</label>`}
    <div class="row apart"><strong>正文 ${fmt(characters)} 字 · ${fmt(chapters.length)} ${unit}</strong>
      <span class="badge violet">${esc(novel.origin?'知识库原文':encoding)}</span></div>
    <div class="chapter-sample">${sample.map(c=>c?`<div><span>${esc(c.title)}</span><small>${fmt(bodyCharacters(c.body))} 字</small></div>`:
      `<small>中间还有 ${fmt(chapters.length-5)} ${unit}</small>`).join('')}</div>
    <details><summary>预览开头和结尾</summary><div class="chapter-preview">${esc(chapters[0].body.slice(0,96).toWellFormed())}
      ${chapters.length>1||chapters[0].body.length>96?'…<br>…'+esc(chapters.at(-1).body.slice(chapters.length>1?-96:Math.max(96,chapters[0].body.length-96)).toWellFormed()):''}</div></details>
    <p>${detected?'已按原文标题分章。':formType==='poetry'?'已保留诗行，按空行划分诗节。':chapters.length===1?'以单篇导入，提炼主线时可划分多个段落。':'已按原文顺序自动分段。'}
      ${local?'仅保存在此浏览器的电影工作区。':'将保存到当前账号的小说书架，已有作品和短剧不受影响。'}导入不调用模型。</p>
    <div role="status" class="saving-book" hidden>正在保存原著，请保持页面打开…</div></div>`,
    work||novel.origin?'导入并进入电影制作':'确认导入',async form=>{
      const text=form.querySelector('.saving-book');
      const title=form.elements.namedItem('title');
      text.hidden=false;if(title)title.readOnly=true;
      modal.oncancel=e=>e.preventDefault();
      try{
        const book=await cinemaManuscript(adapted,work?.title??title.value);
        if(formType!=='auto'){
          book.cinemaForm=formType;
          book.genre=cinemaForms[formType];
        }
        const id=await importManuscript(shelf.workspace,book);
        location.assign('/cinema.html?book='+encodeURIComponent(id));
      }catch(e){
        text.hidden=true;if(title)title.readOnly=false;modal.oncancel=null;
        if(e instanceof TypeError || e.name==='TimeoutError')
          throw Error('网络中断，暂时无法确认导入结果。可使用相同文件和书名重试。');
        throw e;
      }
    });
  const selector=$('import-form');
  if(selector)selector.onchange=()=>{
    const value=selector.form.elements.namedItem('title').value;
    showImport({...novel,title:value},sourceName,selector.value);
    $('import-form').focus();
  };
}
function source(number) {
  const fact=ui.page==='archive'?archiveSelection(ctx).selected:null;
  dialog('第 '+number+' '+chapterUnit(ctx.book),chapterView(ctx,number,fact?.number===number?fact:null),null,null,true);
}
async function save(edits){
  await store.edit(edits);
  updateContext();
  paint();
}
function readSettings(){
  const form=$('settings');
  if(!form)return ctx.edits;
  if(!form.reportValidity())return null;
  const data=new FormData(form);
  const result={...ctx.edits,minutes:Number(data.get('minutes')),direction:String(data.get('direction')).trim(),form:data.get('formType')||'auto'};
  if(result.form!==(ctx.edits.form||'auto'))result.selection=null;
  else if(result.selection && (result.minutes!==ctx.edits.minutes || result.direction!==(ctx.edits.direction||'')))
    result.selection={...result.selection,confirmed:false};
  return result;
}
function schedule(){
  clearTimeout(pollTimer);
  if(!store?.local&&working(store?.record.job))pollTimer=setTimeout(poll,2400);
}
async function poll(){
  if(locked||syncing){schedule();return}
  syncing=true;
  try {
    await store.poll();
    if($('message').dataset.offline){$('message').hidden=true;delete $('message').dataset.offline}
  } catch {
    $('message').dataset.offline='1';
    error(new Error('正在重新连接后台，已提交的任务无需重复启动。'));
  } finally {syncing=false;schedule()}
}
function onUpdate(kind){
  if(kind==='job') {
    const previous=ctx.job;
    ctx.job=store.record.job;
    fill($('job'),taskView(ctx));
    if(ui.page==='progress' && document.activeElement?.id!=='search' &&
        (ctx.job?.done!==previous?.done || ctx.job?.stage!==previous?.stage)){
      paint();
    }else if(ui.page==='progress'||ui.page==='overview') {
      const oldMeter=page.querySelector('.meter')?.closest('section');
      if(oldMeter)fill(oldMeter,volumeContent(ctx,ui.page==='progress'));
    }
    return;
  }
  if(kind==='checkpoint'&&!['overview','progress'].includes(ui.page))return;
  updateContext();
  if(kind==='finished'&&ctx.job?.status==='completed'){
    const target={read:'overview',outline:'outline',plans:'plans',scenes:'scenes'}[ctx.job.action];
    toast(ctx.job.message);
    go(target,{scene:0,settings:false,act:0,picked:0,treatment:'all'});
  }else paint();
}
async function submit(action,edits,forceNumbers){
  modal.close();
  $('message').hidden=true;
  ui.settings=false;
  if(store.local){
    // The model may spend minutes on a batch. Keep pause and navigation
    // available while the asynchronous run finishes in this browser.
    store.start(action,edits,forceNumbers).catch(e=>{updateContext();paint();error(e)});
  }else{
    try {await store.start(action,edits,forceNumbers)}
    catch(e){
      // A dropped POST response can still correspond to an accepted job.
      await store.poll().catch(()=>{});
      if(!working(store.record.job))throw e;
    }
  }
  updateContext();
  go(action==='read'?'progress':action);
  schedule();
}
function prepare(action,forceNumbers=[],retry=false){
  const {chapters,local,job,state,book}=ctx;
  if(working(job))throw new Error('已有任务正在进行。');
  let edits=['outline','plans','read'].includes(action)&&!retry?readSettings():ctx.edits;
  if(!edits)return;
  if(retry){
    edits={...edits,...optionsFor(job)};
    forceNumbers=(job.forceNumbers||[]).filter(n=>ctx.chapterMap.has(n)&&state.chapters?.[n]?.readJob!==job.id);
  }
  if(action==='plans'&&!retry)edits={...edits,planIndex:0};
  if(action==='plans'&&!retry&&(!ctx.status.selectionReady||!edits.selection?.confirmed)){
    if($('settings'))throw Error('请先保存调整后的设定，核对并确认剧情取舍。');
    return go(ctx.status.outlineReady?'selection':'outline');
  }
  const {minutes,planIndex}=optionsFor(edits);
  const s=cinemaProgress(state,chapters,forceNumbers);
  const label=cinemaActions[action];
  const returning=!!job&&['paused','failed'].includes(job.status)&&action===job.action;
  let detail;
  if(action==='read'){
    detail=`<p>${s.pending+s.stale?'本次精读 '+fmt(s.pending+s.stale)+' '+chapterUnit(book):'复用已保存的章节记录'}，预计分 ${s.batches} 批读取，进行 ${s.estimates.summary} 次汇总。</p>
      <p>按文体提取人物、事件、意象与情绪线索，每条记录保留原文依据。不会改动原文和已制作的视频。</p>`;
  }else if(action==='outline'){
    const previous=ctx.status.plansReady&&state.plans?.[planIndex];
    detail=`<p>复用已完成的原文解析，按 ${minutes} 分钟的片长提炼主线，并为每一段建议取舍、时长和衔接方式。</p>
      <p>${previous?'将参考当前方案《'+esc(previous.title)+'》。':''}本次调用一次模型，已有电影方案和制作版本保留。</p>
      ${state.outline?'<p class="alert">成功后会替换上次提炼的主线和取舍表，包括手动调整。</p>':''}`;
  }else if(action==='plans'){
    detail=`<p>按已确认的剧情取舍设计两种 ${minutes} 分钟的电影方案，保留指定内容和衔接要求。</p>
      ${state.plans?'<p>成功后会替换当前两份方案，已有制作版本独立保留。</p>':''}`;
  }else{
    detail=`<p>将《${esc(state.plans?.[planIndex]?.title)}》拆成带原文出处的场次，合计 ${minutes} 分钟。</p>
      ${state.scenes?.length?'<p>全部生成成功后将替换当前分场和试剪。已有制作版本独立保留，未投产的修改建议先导出分场表。</p>':''}`;
  }
  dialog((returning?'继续':'启动')+label,`<div class="stack"><strong>${esc(book.title)}</strong>${detail}
    <div class="excerpt"><p>使用当前写作模型，会消耗积分或个人模型额度。${local?'本机版请保持本页打开。':'任务在后台执行，可以关页。额度用完后可稍后继续。'}</p></div></div>`,
    returning?'继续任务':'确认'+label,()=>submit(action,edits,forceNumbers));
}
function changeCut(changes){
  const key=ctx.state.sceneKey;
  const prior=ctx.edits.cut?.key===key?ctx.edits.cut:{};
  return save({...ctx.edits,cut:{...prior,...changes,key}});
}
function produce(){
  const {edits,cut,book,state,chapters,status:s}=ctx;
  if(!s.scenesReady||!cut.kept.length||working(ctx.job))throw new Error('请先核对已生成的分场表。');
  const plan=state.plans[edits.planIndex||0];
  const warnings=cinemaRisks(cut.scenes,cut.removed);
  const units=cut.kept.reduce((a,b)=>a+Math.ceil(b.seconds/120),0);
  dialog('确认制作版本',`<div class="stack"><h2>${esc(plan.title)}</h2>
    <div class="row"><span class="badge violet">${cut.kept.length} 场 · ${clock(cut.seconds)}</span><span class="badge">16∶9 横屏</span></div>
    <p>将分为 ${units} 个制作单元。进入制作后可确认造型、批量生成分镜和视频、混音并导出整片。</p>
    ${warnings.length?`<div class="alert">还有 ${warnings.length} 处铺垫缺失。继续将按当前试剪制作。</div>`:''}
    <p>相同版本会接续进度，改动后会新建版本。此操作不会调用模型。</p></div>`,'进入制作',async()=>{
      const result=await createMovieProject({workspace:shelf.workspace,book,chapters,scenes:cut.kept,plan,summary:state.summary,archive:state.chapters,...optionsFor(edits)});
      location.assign(result.url);
    });
}
function download(){
  const file=new Blob([JSON.stringify({title:ctx.book.title,version:1,seconds:ctx.cut.seconds,
    scenes:ctx.cut.scenes.map(s=>({...s,removed:ctx.cut.removed.has(s.number),at:ctx.cut.times.get(s.number)})),
    warnings:cinemaRisks(ctx.cut.scenes,ctx.cut.removed)},null,2)],{type:'application/json'});
  const link=document.createElement('a');
  link.href=URL.createObjectURL(file);
  link.download=(ctx.book.title||'电影')+'-分场表.json';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}

function selectionCommands(name,arg,more){
  const {edits,status,state,job}=ctx;
  const {outline}=state;
  const report=reviewFor(ctx);
  const beat=report.beats.find(v=>v.number===Number(arg));
  function choose(number){
    ui.picked=number;ui.treatment='all';paint();
    if(matchMedia('(max-width: 740px)').matches)page.querySelector('.beat-inspector')?.scrollIntoView({block:'start'});
  }
  if(name==='treatment'){ui.treatment=arg;ui.picked=0;paint();return}
  if(name==='pick-beat')return choose(beat.number);
  if(name==='basis'){
    const numbers=ctx.chapters.filter(c=>c.number>=beat.from&&c.number<=beat.to);
    return dialog(beat.title,`<div class="stack"><p>${esc(beat.summary)}</p><div class="evidence-refs">${numbers.map(c=>btn('source:'+c.number,esc(c.title)+icon('chevron-right'),'subtle')).join('')}</div></div>`,null,null,true);
  }
  if(working(job))throw Error('请等待当前任务完成后再调整。');
  const draft={key:outline.key,confirmed:false,changes:{...edits.selection?.changes}};
  async function apply(patch){
    const id=beat.number;
    if(patch===null)delete draft.changes[id];
    else{
      const item={...draft.changes[id],...patch};
      for(const [key,v] of Object.entries(item))if(v===undefined)delete item[key];
      if(!Object.keys(item).length)delete draft.changes[id];
      else draft.changes[id]=item;
    }
    ui.picked=id;ui.treatment='all';
    await save({...edits,selection:draft});
    if(modal.open)modal.close();
    toast(status.selectionReady?'已保存修改，请重新确认取舍':'取舍草稿已保存');
  }
  if(name==='reset-selection')return dialog('恢复全部建议','<p>将清除这份取舍表中的手动调整、必留标记和备注。原文、电影方案和已制作的内容不受影响。</p>','恢复建议',async()=>{
    ui.picked=0;ui.treatment='all';
    await save({...edits,selection:{...draft,changes:{}}});modal.close();
  });
  if(name==='revert-beat')return apply(null);
  if(name==='pin'){
    const restoring=!beat.locked&&['drop','merge'].includes(beat.action);
    return apply({locked:!beat.locked,...(restoring?{action:'keep',mergeInto:0}:{})});
  }
  if(name==='change-beat'){
    if(beat.locked&&['drop','merge'].includes(more))throw Error('请先取消本段的必留标记。');
    if(more==='merge'){
      const list=report.beats.filter(v=>v.number!==beat.number&&!['merge','drop'].includes(v.action));
      if(!list.length)throw Error('请先保留一个可合并到的段落。');
      return dialog('合并段落',`<div class="stack"><p>将「${esc(beat.title)}」融入另一段，保留其中必要的信息。</p>
        <label>合并到<select required name="target">${list.map(v=>`<option value="${v.number}" ${v.number===beat.mergeInto?'selected':''}>${v.number} · ${esc(v.title)}</option>`).join('')}</select></label></div>`,'确认合并',form=>apply({action:more,mergeInto:Number(form.elements.namedItem('target').value)}));
    }
    if(more===beat.action)return;
    return apply({action:more,mergeInto:0,...(more==='drop'?{seconds:undefined}:{})});
  }
  if(name==='timing')return dialog('时长和备注',`<div class="stack"><strong>${esc(beat.title)}</strong>
    ${beat.action==='drop'?'<p>此段已删减，不计入片长。</p>':`<label>固定时长（秒）<input type="number" step="1" min="1" max="14400" name="seconds" value="${beat.fixed?beat.seconds:''}" placeholder="自动配时 · 当前 ${beat.seconds} 秒">
      <small>留空恢复自动配时。其他未固定的段落会一起调整。</small></label>`}
    <label>改编备注<textarea rows="4" name="note" maxlength="300" placeholder="记录要保留的细节，或删改后怎样补上前后联系。">${esc(beat.note)}</textarea></label></div>`,'保存修改',form=>{
      const seconds=form.elements.seconds?.value;
      return apply({seconds:seconds?Number(seconds):undefined,note:form.elements.note.value.trim()||undefined});
    });
  if(name==='runtime')return dialog('调整目标片长',`<div class="stack"><label>片长（分钟）
    <input name="lengthMin" type="number" required min="2" max="240" step="1" value="${edits.minutes||90}"></label>
    <p>保留已固定时长，其余段落自动配平。调整片长后需重新确认取舍，旧方案仍可查看。</p></div>`,'更新配时',async form=>{
      const minutes=Number(form.elements.lengthMin.value);
      if(minutes!==(edits.minutes||90))await save({...edits,minutes,selection:draft});
      modal.close();
    });
  if(name==='approve'){
    const blocking=report.issues.find(i=>i.blocking);
    if(blocking)throw Error(blocking.message);
    const must=report.beats.filter(v=>v.locked);
    const counts=report.beats.filter(v=>v.action==='drop').length;
    return dialog('确认剧情取舍',`<div class="stack"><strong>${esc(ctx.book.title)} · ${clock(report.totalSeconds)}</strong>
      <p>共 ${report.beats.length} 段，删去 ${counts} 段，必留 ${must.length} 段。${esc(must.map(v=>v.title).join('、'))}</p>
      ${report.issues.length?`<div class="alert">有 ${report.issues.length} 项衔接建议，请确认已核对前后关系。</div>`:''}
      <p>确认后进入电影方案页。已有方案仍可查看，生成新方案时才调用模型。</p></div>`,'确认并查看电影方案',async()=>{
        await store.edit({...edits,selection:{...draft,confirmed:true}});
        modal.close();updateContext();go('plans');
      });
  }
}


async function respond(cmd){
  const [name,arg,more]=cmd.split(':'), n=Number(arg);
  if(name==='close')return modal.close();
  if(name==='choose')return picker(arg);
  if(name==='back-project'){
    returnToProject();
    history.replaceState(null,'','#'+ui.page);
    return;
  }
  if(name==='area'){chooseArea(arg,false);return}
  if(name==='category'){pick.category=arg;pick.paging={};listSources();return}
  if(name==='turn'){
    pick.paging[arg]=Number(more);
    listSources();
    $('group-'+arg)?.scrollIntoView({block:'start'});
    return;
  }
  if(name==='clear-search'){pick.term=$('pick-search').value='';listSources();$('pick-search').focus();return}
  if(name==='reload-sources')return loadSources();
  if(name==='knowledge')return openSource(pick.sources[n]);
  if(name==='paste')return pasteWork();
  if(name==='import'){
    if(store?.local&&working(store.record.job))throw Error('请暂停当前本机任务，再导入其他原著。');
    $('book-file').click();
    return;
  }
  if(name==='refresh')return location.reload();
  if(name==='go')return go(arg);
  if(['treatment','pick-beat','basis','reset-selection','revert-beat','change-beat','pin','timing','runtime','approve'].includes(name))return selectionCommands(name,arg,more);
  if(name==='run')return prepare(arg);
  if(name==='retry')return prepare(ctx.job.action,[],true);
  if(name==='reread')return prepare('read',[n]);
  if(name==='dismiss'||name==='pause'){
    await store.control(name);
    if(!store.local&&!working(store.record.job))await store.poll();
    updateContext();paint();schedule();return;
  }
  if(name==='summary')return dialog('全书梗概','<p class="prose">'+esc(ctx.state.summary)+'</p>',null,null,true);
  if(name==='source')return source(n);
  if(name==='vol'||name==='group')ui.vol=n;
  if(name==='group'){ui.filter='all';ui.search=''}
  if(name==='filter'){ui.filter=arg;ui.vol=0}
  if(name==='spot'){ui.spot=n;ui.beat=0}
  if(name==='beat')ui.beat=n;
  if(name==='type'){ui.type=arg;ui.list=0;ui.track=0;ui.event=0}
  if(name==='list'){ui.list=n;ui.event=0}
  if(name==='evidence')return go('archive',{track:n,event:Number(more),type:'全部',list:Math.floor(n/15),search:''});
  if(name==='event'){ui.track=n;ui.event=Number(more)}
  if(name==='events'){ui.track=archiveSelection(ctx).trackIndex;ui.event=n*25}
  if(name==='settings')ui.settings=!ui.settings;
  if(name==='preset'){
    $('minutes').value=n;
    $('minutes').dataset.chosen='true';
    for(const b of $('settings').querySelectorAll('[data-cmd^="preset:"]'))b.setAttribute('aria-pressed',String(b.dataset.cmd===cmd));
    return;
  }
  if(name==='save-options'){
    const next=readSettings();
    if(!next)return;
    ui.settings=false;
    await save(next);toast('已保存改编设定');return;
  }
  if(name==='act')ui.act=n;
  if(name==='plan'){
    if($('settings'))throw new Error('请先保存设定或按新设定生成方案。');
    ui.act=0;
    return save({...ctx.edits,planIndex:n});
  }
  if(name==='scene'){
    if(modal.open)modal.close();
    if(ui.page!=='scenes')return go('scenes',{scene:n});
    ui.scene=n;
  }
  if(name==='produce')return produce();
  if(name==='download')return download();
  if(['cut','edit','move'].includes(name)){
    const e=selectedScene(ctx),{scenes,removed}=ctx.cut;
    if(name==='cut'){
      const copy=new Set(removed);
      if(copy.has(e.number))copy.delete(e.number);else copy.add(e.number);
      return changeCut({removed:[...copy]});
    }
    if(name==='move'){
      const order=scenes.map(q=>q.number),i=order.indexOf(e.number),next=i+n;
      if(next<0||next>=order.length)return;
      ui.scene=e.number;
      [order[i],order[next]]=[order[next],order[i]];
      return changeCut({order});
    }
    return dialog('编辑第 '+e.number+' 场',editFields(e),'保存本场',async form=>{
      const newScene=editedScene(Object.fromEntries(new FormData(form)),e,ctx.chapterMap);
      const changes=ctx.edits.cut?.key===ctx.state.sceneKey?ctx.edits.cut.changes:{};
      await changeCut({changes:{...changes,[e.number]:newScene}});
      modal.close();toast('场次已保存');
    },true);
  }
  paint();
  if(name==='vol'||name==='list')window.scrollTo({top:0,behavior:'instant'});
}
async function run(action){
  if(locked)return;
  locked=true;
  $('message').hidden=true;
  try{await action()}
  catch(e){error(e)}
  finally {locked=false}
}
document.addEventListener('click',e=>{
  const b=e.target.closest('[data-cmd]');
  if(!b||b.disabled)return;
  run(()=>respond(b.dataset.cmd));
});
$('book-file').addEventListener('change',e=>{
  const file=e.target.files[0];
  e.target.value='';
  if(file)run(()=>previewImport(file));
});
document.addEventListener('submit',e=>{
  e.preventDefault();
  if(e.target===modal.querySelector('form'))run(async()=>{
    const submit=modal.querySelector('[type=submit]');
    if(submit)submit.disabled=true;
    try{await actionHandler?.(e.target)}finally{if(submit)submit.disabled=false}
  });
  else if(e.target.id==='settings')run(()=>respond('save-options'));
});
function search(input){
  if(input.id==='minutes') {
    input.dataset.chosen='true';
    for(const b of $('settings').querySelectorAll('[data-cmd^="preset:"]'))
      b.setAttribute('aria-pressed',String(b.dataset.cmd==='preset:'+input.value));
    return;
  }
  if(input.id==='pick-search'){
    pick.term=input.value;
    pick.paging={};
    fill($('pick-results'),pickerResults(pick));
    return;
  }
  if(input.id!=='search')return;
  const at=input.selectionStart;
  ui.search=input.value;ui.list=0;ui.vol=0;ui.event=0;
  paint();$('search').focus({preventScroll:true});$('search').setSelectionRange(at,at);
}
document.addEventListener('change',e=>{
  if(e.target.id==='source-form'){
    const form=e.target.value;
    if(!ctx.state.plans&&!ctx.state.outline&&ctx.edits.minutes==null&&!$('minutes').dataset.chosen)
      $('minutes').value=suggestedMinutes(form);
    const minutes=Number($('minutes').value);
    fill($('time-presets'),presets(minutes,form));
    $('direction').placeholder=['prose','poetry'].includes(form)?'例如，保留关键意象和原文留白，以声音和光线串联情绪。':'写下要保留的内容、改编方向或必须避免的改动。';
  }
});
document.addEventListener('input',e=>{if(!e.isComposing)search(e.target)});
document.addEventListener('compositionend',e=>search(e.target));
window.addEventListener('popstate',()=>{
  if(modal.open)modal.close();
  if(!ctx)return;
  if(location.hash.startsWith('#pick-'))return picker(location.hash.slice(6),true);
  if(!hub.hidden)returnToProject();
  if(ui.page!==location.hash.slice(1))go(location.hash.slice(1));
});
window.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!modal.open&&!hub.hidden&&ctx)$('back-project').click();
});
function dragging(e){
  return !hub.hidden&&!modal.open&&e.dataTransfer?.types.includes('Files');
}
document.addEventListener('dragover',e=>{
  if(!dragging(e))return;
  e.preventDefault();
  hub.querySelector('.pick-drop').hidden=false;
});
document.addEventListener('dragleave',e=>{
  if(!hub.hidden&&!e.relatedTarget)hub.querySelector('.pick-drop').hidden=true;
});
document.addEventListener('drop',e=>{
  if(!dragging(e))return;
  e.preventDefault();
  hub.querySelector('.pick-drop').hidden=true;
  const files=e.dataTransfer.files;
  if(files.length===1)run(()=>previewImport(files[0]));
  else dialog('导入原著','<p>请一次拖入一本小说。</p>');
});
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
window.addEventListener('beforeunload',e=>{
  if(store?.local&&working(store.record.job)){e.preventDefault();e.returnValue=true}
});
async function init(){
  symbols(document);
  shelf=await cinemaShelf();
  if(shelf.signedOut){
    document.body.classList.add('intro');
    fill(page,welcome(true,query,location.hash,classic||work));
    return;
  }
  if(query.has('classic')){
    if(!classic)throw Error('找不到这部公版原著，请从知识库重新选书。');
    document.body.classList.add('intro');
    document.title=classic.title+' · 电影改编 · 码字熊';
    fill(page,`<section class="hero"><div class="hero-text">
      <div class="kicker"><span></span>公版原著 · ${esc(classic.author)}</div>
      <h1>${esc(classic.title)}</h1><p role="status">正在打开全本和电影工作台…</p>
    </div></section>`);
    const id=await selectClassic(shelf,classic);
    location.replace('/cinema.html?book='+encodeURIComponent(id));
    return;
  }
  if(work)return openWork();
  if(query.has('work'))throw Error('找不到这本书，请从知识库重新选择。');
  const b=shelf.books.find(b=>b.id===query.get('book'));
  const route=location.hash.slice(1);
  if(!b)return picker(query.has('source')?'knowledge':route.startsWith('pick-')?route.slice(5):'all',true);
  store=await openCinema(shelf,b.id,onUpdate);
  document.title=(b.title||'未命名小说')+' · 电影制作 · 码字熊';
  if(!b.filmOnly)$('short').href='/drama.html?from='+encodeURIComponent(b.id);
  $('chooser').hidden=false;
  fill($('chooser'),`<span>${esc(b.title||'未命名小说')}</span>${icon('replace')}`);
  $('chooser').title='选择原著或导入文件';
  updateContext();
  ui.page=Object.hasOwn(pages,route)?route:'overview';
  paint();
  schedule();
  if(route.startsWith('pick-'))await picker(route.slice(5),true);
  try {
    movies=await listMovieProjects(shelf.workspace,b.id);
    ctx.movies=movies;
    fill(rail,navigation(ctx));
    if(['overview','projects'].includes(ui.page))paint();
  } catch(e){error(e)}
}
init().catch(e=>{
  document.body.classList.remove('selecting');
  hub.hidden=true;
  document.body.classList.add('intro');
  fill(page,`<div class="panel empty"><h2>暂时无法打开电影项目</h2><p>${esc(e.message)}</p>
    <div class="row">${btn('refresh','重新读取','primary')}<a href="/">返回小说书架</a></div></div>`);
});
