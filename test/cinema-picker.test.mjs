import test from 'node:test';
import assert from 'node:assert/strict';
import { pickerFrame, pickerTabs, pickerResults, workView } from '../public/drama/cinema-picker.js';
import { filterLibrary, workSources, resolveWork, sourceNovel, cinemaSelection, librarySources } from '../public/drama/cinema-sources.js';

import { catalog } from '../public/reading-catalog.js';
import { cinemaManuscript } from '../public/drama/cinema-library.js';
import { welcome } from '../public/drama/cinema-view.js';
const entry=catalog.find(b=>b.title==='秦腔');

const shelf = { workspace:'ws', active:'b', books:[
  {id:'a', title:'空小说', count:0},
  {id:'b', title:'《秦腔》', count:12, genre:'乡土'},
  {id:'c', title:'星辰<img>',count:1},
]};
const sources = [{ id:'same',bookId:'a',bookTitle:'空小说',title:'星星.txt',characters:12000,enabled:false },
  {id:'same',bookId:'b',bookTitle:'《秦腔》',title:'星星.txt',characters:0}];
const picker = {shelf,sources,area:'all',category:'all',term:'',paging:{}};

test('source hub shows a file action, selectable current shelf, complete sources and direct work links',()=>{
  assert.match(pickerFrame(),/导入本地文件/);
  assert.match(pickerTabs(picker),/知识库/);
  const html=pickerResults(picker);
  assert.match(html,/星辰&lt;img&gt;/);
  assert.match(html,/12,000 字/);
  assert.match(html,/等待正文/);
  assert.doesNotMatch(html,/改编参考|写作笔记|reference:/);
  assert.match(html,/直接改编/);
  assert.match(html,/导入全文/);
  assert.doesNotMatch(html,/<img>|undefined|NaN/);
  assert.match(pickerResults({...picker,shelf:{books:[]},sources:[]}),/内置书目/);
  assert.match(pickerResults({...picker,term:'无匹配书目'}),/清空搜索/);
});

test('search covers titles, authors, genres, tags and source ownership, with bounded catalog pages',()=>{
  const find=arg=>filterLibrary({...picker,...arg});
  assert.equal(find({term:'乡土'}).books[0].id,'b');
  assert.equal(find({term:'秦腔'}).files[0].bookId,'b');
  assert.equal(find({term:'秦腔 贾平凹'}).works[0].title,'秦腔');
  assert.equal(find({area:'shelf'}).works.length,0);
  assert.equal(find({area:'knowledge',category:'files'}).works.length,0);
  assert.equal(find({area:'knowledge',category:'ranked'}).works.length,50);
  assert.equal(find({area:'knowledge',category:'awards'}).works.length,50);
  const seen=new Set();
  for(let i=0;i<9;i++){
    const html=pickerResults({...picker,area:'knowledge',paging:{work:i}});
    for(const m of html.matchAll(/href="\/cinema.html\?work=([^"]+)"/g))seen.add(decodeURIComponent(m[1]));
  }
  assert.deepEqual(seen,new Set(catalog.map(b=>b.id)));
});

test('catalog work is the sole original, including legacy redirects through login',()=>{
  for(const param of ['work','reference']){
    const query=cinemaSelection(new URLSearchParams({[param]:entry.id,book:'unrelated',owner:'wrong',source:'other'}));
    assert.deepEqual(Object.fromEntries(query),{work:entry.id});
    const html=welcome(true,query,'',entry);
    assert(html.includes('把《秦腔》拍成电影'));
    assert(html.includes('work='+encodeURIComponent(entry.id)));
    assert.doesNotMatch(html,/unrelated|wrong|other/);
  }
  assert.deepEqual(Object.fromEntries(cinemaSelection('?book=original')),{book:'original'});
  assert.deepEqual(Object.fromEntries(cinemaSelection('?book=b&source=f&owner=a')),{source:'f',owner:'a'});
});

test('only actual matching texts qualify, never other books, empty shells, reviews or matching owner titles',()=>{
  const books=[...shelf.books,{title:'秦腔',count:0},{title:'秦腔',author:'同名作品作者',count:3}];
  const files=['《秦 腔》.MD','秦腔（贾平凹）.txt','贾平凹 - 秦腔.txt','《秦腔》作者：贾平凹.txt']
    .map(title=>({title,characters:18000}));
  const more=['《秦腔》读后感','秦腔人物分析','秦腔（另一作者）','论秦腔','秦腔书摘'].map(title=>({title,characters:830}));
  assert.deepEqual(workSources(entry,{books},[...files,...more,...sources,{title:'秦腔',characters:0}]),{books:[books[1]],files});
  const options=workView(entry,{books:[books[1]],files});
  assert.match(options,/选择《秦腔》的版本/);
  assert.match(options,/cinema.html\?book=b/);
  assert.match(options,/knowledge:3/);
  assert.doesNotMatch(options,/空小说|<select|星辰/);
});

test('the same uploaded book resumes the film it created while distinct versions stay selectable',async()=>{
  const file={title:'《秦腔》.txt',characters:9,text:'第1章 测试\n仅用于流程验证'};
  const book=await cinemaManuscript(await sourceNovel('local',file),entry.title);
  const local={workspace:'local',books:[{title:book.title,id:book.id,count:1}]};
  assert.deepEqual(await resolveWork(entry,local,[file]),{books:local.books,files:[]});
  const changed={...file,text:file.text+'第二版'};
  assert.deepEqual(await resolveWork(entry,local,[changed]),{books:local.books,files:[changed]});
  assert.deepEqual(await resolveWork(entry,{...local,workspace:'account'},[file],async()=>{throw Error('offline')}),
    {books:local.books,files:[file]});
});

test('missing manuscripts lead to a dedicated book upload or paste, without a target selector or note',()=>{
  const state=workSources(entry,{books:[shelf.books[2]]},sources);
  assert.deepEqual(state,{books:[],files:[]});
  const html=workView(entry,state);
  assert.match(html,/导入《秦腔》全文/);
  assert.match(html,/贾平凹 著/);
  assert.match(html,/data-cmd="import"/);
  assert.match(html,/data-cmd="paste"/);
  assert.doesNotMatch(html,/用于哪部作品|改编参考|<select|开始全书解析|book=|星辰/);
  assert(!html.includes(entry.note));
  assert.doesNotMatch(workView({...entry,title:'<img>'},state),/<img>/);
});

test('full-text picker uses only the selected scoped source including text after the preview limit',async()=>{
  const requests=[];
  const request=async url=>{
    requests.push(url);
    if(requests.length===1)return Response.json({sources});
    return Response.json({title:'星星.txt',text:'第1章 远行\n'+'正文'.repeat(4600)+'\n第2章 回家\n结局'});
  };
  const rows = await librarySources(shelf,request);
  const novel = await sourceNovel('ws',rows[0],request);
  assert.equal(novel.chapters.length,2);
  assert.equal(novel.chapters.at(-1).body,'结局');
  assert.equal(novel.title,'星星');
  assert.deepEqual(requests,['/api/drama/cinema-sources?workspace=ws','/api/drama/cinema-sources/a/same?workspace=ws']);
  await assert.rejects(sourceNovel('ws',rows[1],async()=>Response.json({message:'暂无正文'},{status:409})),/暂无正文/);
  assert.equal((await sourceNovel('local',{title:'本地',text:'单独正文'})).chapters[0].body,'单独正文');
});
