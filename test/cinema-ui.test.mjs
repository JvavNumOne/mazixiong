import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { archiveSelection, chapterView, clock, pages, readingStatus, renderPage } from '../public/drama/cinema-view.js';
import { pickerFrame } from '../public/drama/cinema-picker.js';
import { cinemaChapters, cutFor, storyIndex } from '../public/drama/cinema-data.js';
import { cinemaStatus } from '../public/drama/cinema-engine.js';

function fixture(n = 60) {
  const book = { title: '雾 <img onerror="x">', chapters: Array.from({length:n}, (_,i) => ({
    id: 'c' + i, title: '风雪 ' + i, body: '书中 <灯> 与钟声。<script>alert(0)</script>',
  })) };
  const chapters = cinemaChapters(book);
  const state = {};
  const ui = {page:'overview', search:'',vol:0,filter:'all',track:0,type:'全部',event:0,list:0,spot:0,beat:0,act:0,scene:0};
  return {book,chapters,state,ui,edits:{},chapterMap:new Map(chapters.map(c=>[c.number,c])),
    status:cinemaStatus({chapters,state}),movies:[],tracks:[],cut:cutFor(state,{})};
}

test('all eight film views render before first analysis, keep source as text and handle an empty manuscript', () => {
  assert.deepEqual(Object.keys(pages), ['overview','progress','archive','outline','selection','plans','scenes','projects']);
  for (const n of [0, 1, 2000]) {
    const ctx = fixture(n);
    for (const key of Object.keys(pages)) {
      ctx.ui.page = key;
      const page = renderPage(ctx);
      assert.doesNotMatch(page, /<script>|<img |undefined|NaN/);
      if (key === 'overview') assert.match(page, n ? /开始全书解析/ : /返回书架写正文/);
      if (key === 'outline' || key === 'selection') assert.match(page, /先完成原文解析/);
      if (key === 'progress' && n === 2000) {
        assert.equal((page.match(/data-cmd="group:/g)||[]).length,40);
        assert.equal((page.match(/class="entry"/g)||[]).length,50);
      }
    }
  }
});

function outlinedFixture(detectedForm = 'prose') {
  const ctx = fixture(1);
  const direction = '</textarea><script>alert(1)</script>';
  const title = '渡口" onclick="alert(2)';
  ctx.state.outline = {
    key:'outline-a', form:'auto', detectedForm, minutes:5, direction,
    protagonist:'清晨 <img src=x>', goal:'循光而行', conflict:'明与暗', stakes:'别离', arc:'渐远', ending:'灯熄',
    beats:['keep','drop','rewrite'].map((action,i)=>({
      number:i+1, from:1, to:1, title:[title,'晚风','灯光'][i], action, seconds:i===1?0:150,
      summary:'<script>渡船</script>', reason:'<风>', repair:'<em>补足风声</em>',
      dependsOn:i===2?[2]:[], mergeInto:0,
    })),
  };
  ctx.edits = { form:'auto', minutes:5, direction, selection:{
    key:'outline-a', confirmed:false, changes:{1:{locked:true,seconds:60,note:'保留 <灯光>'}},
  }};
  Object.assign(ctx.status,{ ready:true, outlineReady:true, selectionReady:false });
  Object.assign(ctx.ui,{ page:'outline', settings:true });
  return ctx;
}

test('paste is available from the source picker and the active work', () => {
  for (const page of [pickerFrame(),renderPage(fixture(1))]) {
    assert.match(page,/data-cmd="paste"/);
    assert.match(page,/粘贴原文/);
  }
});

test('outline escapes the source and direction and adapts its prompts and presets to the detected form', () => {
  for (const [form,unit] of [['prose','段'],['poetry','节'],['novel','章']]) {
    const ctx = outlinedFixture(form);
    const page = renderPage(ctx);
    assert.doesNotMatch(page, /<script>|<img |undefined|NaN/);
    assert.match(page,/清晨 &lt;img src=x&gt;/);
    assert.match(page,/&lt;\/textarea&gt;&lt;script&gt;/);
    assert.match(page,/data-cmd="go:selection"/);
    assert.match(page,form==='novel'?/核心冲突/:/意象对照/);
    const presets = Array.from(page.matchAll(/data-cmd="preset:(\d+)"/g),m=>Number(m[1]));
    assert.deepEqual(presets,form==='novel'?[30,60,90,120,180]:[3,5,10,15]);
    ctx.ui.page = 'selection';
    assert(renderPage(ctx).includes('第 1 '+unit+' · 原文'));
  }
});

test('selection escapes model text and author notes, protects pinned beats and gates approval by budget', () => {
  const ctx = outlinedFixture();
  ctx.ui.page = 'selection';
  const page = renderPage(ctx);
  assert.doesNotMatch(page, /<script>|<img |<em>补足|<灯光>|" onclick=|undefined|NaN/);
  assert.match(page,/title="渡口&quot; onclick=&quot;alert\(2\)/);
  assert.match(page,/&lt;script&gt;渡船&lt;\/script&gt;/);
  assert.match(page,/保留 &lt;灯光&gt;/);
  assert.match(page,/缺少「晚风」的铺垫[^<]*&lt;em&gt;补足风声&lt;\/em&gt;/);
  assert.match(page,/01:00 固定/);
  assert.match(page,/时长已配平/);
  for (const action of ['drop','merge']) {
    assert.match(page,new RegExp('data-cmd="change-beat:1:'+action+'"[^>]*disabled'));
  }
  assert.match(page,/data-cmd="approve"/);
  assert.doesNotMatch(page,/data-cmd="approve"[^>]*disabled/);
  ctx.edits.selection.changes[1].seconds = 301;
  assert.match(renderPage(ctx),/data-cmd="approve"[^>]*disabled/);
  ctx.edits.selection.changes[1].seconds = 60;
  ctx.edits.selection.confirmed = ctx.status.selectionReady = true;
  ctx.ui.treatment = 'drop';
  const confirmed = renderPage(ctx);
  assert.match(confirmed,/data-cmd="basis:2"/);
  assert.match(confirmed,/不占用时长/);
  assert.match(confirmed,/data-cmd="go:plans"/);
  assert.doesNotMatch(confirmed,/data-cmd="approve"/);
});

test('movie overview and single chapter use the same character count as import',()=>{
  const ctx=fixture(1);
  ctx.chapters[0].text=' 春\n 風 𠀀';
  assert.match(renderPage(ctx),/3 字/);
  assert.match(chapterView(ctx,1),/3 字/);
  ctx.chapters[0].text+='夜';
  assert.match(renderPage(ctx),/4 字/);
});

test('a filtered archive highlights its own quote and pages long occurrence lists', () => {
  const ctx = fixture();
  ctx.state.chapters = Object.fromEntries(ctx.chapters.map(c => [c.number, {id:c.id, facts:[
    {name:'阿雪',type:'人物',detail:'行人',quote:'书中',start:0,end:2},
    {name:'灯',type:'道具',detail:'灯光 <script> '+c.number,quote:'<灯>',start:3,end:6},
  ]}]));
  ctx.tracks = storyIndex(ctx.state,ctx.chapters);
  Object.assign(ctx.ui,{page:'archive',type:'道具'});
  const first = archiveSelection(ctx);
  assert.equal(first.trackIndex,1);
  assert.equal(first.selected.quote,'<灯>');
  Object.assign(ctx.ui,{track:first.trackIndex,event:51});
  const page = renderPage(ctx);
  assert.equal((page.match(/class="event"/g)||[]).length,10);
  assert.match(page,/data-cmd="event:1:51"/);
  const {selected} = archiveSelection(ctx);
  const chapter = chapterView(ctx,52,selected);
  assert.match(chapter,/<mark>&lt;灯&gt;<\/mark>/);
  assert.doesNotMatch(page+chapter,/<script>/);
});

test('ordered reading updates group, chapter and filter progress without transferring a manuscript', () => {
  const ctx = fixture();
  ctx.job = {action:'read',status:'running',stage:'read',done:56};
  assert.deepEqual(readingStatus(ctx).pendingNumbers,[57,58,59,60]);
  Object.assign(ctx.ui,{page:'progress',filter:'pending'});
  assert.equal((renderPage(ctx).match(/class="entry"/g)||[]).length,4);
  ctx.job.stage = 'summary';
  assert.equal(readingStatus(ctx).pending,0);
  assert.equal(clock(5400),'01:30:00');
});

test('both studio entries and their assets are available to standalone and built applications', async () => {
  const read = name => readFile(new URL('../'+name,import.meta.url),'utf8');
  const shelf = await read('public/index.html');
  for(const page of ['drama','cinema']){
    assert(shelf.includes('href="/'+page+'.html"'));
    assert((await read('vite.config.mjs')).includes('public/'+page+'.html'));
    assert((await read('server.mjs')).includes('/'+page+'.html'));
  }
  const server = await read('server.mjs');
  const seen = new Set();
  async function visit(name) {
    if (seen.has(name)) return;
    seen.add(name);
    assert(server.includes("'"+name+"'"),'missing standalone script '+name);
    const js=await read('public/drama/'+name+'.js');
    for(const m of js.matchAll(/from ['"]\.\/([-\w]+)\.js['"]/g)) await visit(m[1]);
  }
  await visit('cinema');
  await visit('studio');
});

test('progress shows the saved synopsis, not the changed flag, while reading', () => {
  const ctx = fixture(2);
  ctx.ui.page = 'progress';
  ctx.state.chapters = { 1: { id: ctx.chapters[0].id, synopsis: '本章摘录' } };
  assert.match(renderPage(ctx), /本章摘录/);
  ctx.status.staleNumbers = [1];
  assert.doesNotMatch(renderPage(ctx), /本章摘录/);
});
