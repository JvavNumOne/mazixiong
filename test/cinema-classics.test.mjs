import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createApi } from '../apps/api.mjs';
import { migrate, openDatabase, transaction } from '../apps/database.mjs';
import { classics, classicHref, classicChapters, classicByBookId } from '../public/classics.js';
import { classicShelf } from '../public/classic-shelf.js';
import { cinemaSelection, filterLibrary } from '../public/drama/cinema-sources.js';
import { cinemaManuscriptId, selectClassic } from '../public/drama/cinema-library.js';
import { bodyCharacters } from '../public/drama/cinema-import.js';
import { knowledgeCinemaHref } from '../public/reading-catalog-ui.js';
import { welcome } from '../public/drama/cinema-view.js';
import { pickerResults } from '../public/drama/cinema-picker.js';

const expected = ['西游记','三国演义','水浒传','聊斋志异'];
const read = async entry => JSON.parse(await readFile(new URL('../public/assets/classics/'+entry.id+'.json',import.meta.url),'utf8'));

test('classic editions pin complete independent texts and preserve the original prefaces',async()=>{
  assert.deepEqual(classics.map(e=>e.title),expected);
  assert.equal(classicByBookId.size,4);
  assert.deepEqual(classics.map(e=>e.count),[100,120,120,496]);
  const minimum=[700000,570000,880000,480000];
  for(const [i,entry] of classics.entries()){
    const original=await read(entry);
    assert.equal(original.title,entry.title);
    assert.equal(original.author,entry.author);
    assert.equal(original.source,entry.source);
    assert.match(original.source,/^https:/);
    assert(original.license);
    const chapters=classicChapters(original);
    assert.equal(chapters.length,entry.count);
    assert.equal(new Set(original.chapters.map(c=>c.body)).size,entry.count);
    if (entry.id==='liaozhai') {
      assert.equal(new Set(chapters.map(c=>c.title.split(' ')[0])).size,12);
      assert.equal(chapters.filter(c=>c.title.includes('附錄')).length,4);
      assert.match(chapters.at(-1).title,/愛才/);
    }
    const nonBlank=chapters.reduce((n,c)=>n+bodyCharacters(c.body),0);
    assert(nonBlank>minimum[i]);
    assert.equal(nonBlank,entry.characters);
    for(const c of chapters){
      assert(c.title.trim()&&c.body.trim()&&c.title.length<=160);
      assert.doesNotMatch(c.body,/[\u0000\u200b\ufffd\ue000-\uf8ff]|END OF THE PROJECT GUTENBERG|<script|<ref\b|<noinclude|\{\{|\[\[/iu);
    }
    for(const piece of original.frontMatter||[])assert(chapters[0].body.includes(piece.body));
    assert.equal(await cinemaManuscriptId({chapters},entry.title),entry.bookId);
  }
});

test('classics open from both knowledge views and survive sign-in without another book or a manuscript prompt', async()=>{
  const shelf={workspace:'user',books:[]};
  const filters={shelf,sources:[],area:'knowledge',category:'classics',term:'',paging:{}};
  const html=pickerResults(filters);
  const writer=classicShelf(classics,[],true);
  for(const row of classics){
    const url=classicHref(row);
    assert.equal(knowledgeCinemaHref(row.id,'other'),url);
    assert(html.includes(url)&&writer.includes(url));
    const params=cinemaSelection(url.split('?')[1]+'&book=other&work=ignored');
    assert.deepEqual(Object.fromEntries(params),{classic:row.id});
    const login=welcome(true,params,'',row);
    assert(login.includes('classic='+row.id));
    assert(!login.includes('other'));
    assert.deepEqual(filterLibrary({...filters,term:row.author}).originals,[row]);
    const requests=[];
    const request=async (path,opt)=>{
      requests.push(path);
      assert.equal(opt.method,'POST');
      assert.deepEqual(JSON.parse(opt.body),{workspace:'user'});
      return Response.json({id:row.bookId});
    };
    const other={id:'something',title:row.title};
    assert.equal(await selectClassic({...shelf,books:[other]},row,request),row.bookId);
    assert.equal(await selectClassic({...shelf,books:[{id:row.bookId}]},row,request),row.bookId);
    assert.deepEqual(requests,['/api/drama/cinema-classics/'+row.id]);
    await assert.rejects(selectClassic(shelf,row,async()=>Response.json({id:'unrelated'})));
  }
  assert.equal(filterLibrary({...filters,area:'shelf'}).originals.length,0);
  assert.deepEqual(filterLibrary({...filters,term:'西遊記'}).originals.map(x=>x.title),['西游记']);
  assert.doesNotMatch(html,/导入全文|参考书目|未命名|undefined/);
});

test('Postgres keeps four originals separate from private drafts and opens only the selected copy, safely on retry',
  {skip:!process.env.TEST_DATABASE_URL,timeout:120000},async t=>{
    const pool=openDatabase(process.env.TEST_DATABASE_URL);
    t.after(()=>pool.end());
    await migrate(pool,{vector:false});
    await migrate(pool,{vector:false});
    const origin='http://localhost:5173';
    const {app}=createApi({pool,env:{APP_ORIGIN:origin},queue:null,storage:null});
    t.after(()=>app.close());
    async function account() {
      const r=await app.inject({method:'POST',url:'/api/v1/auth/register',headers:{origin},payload:{
        username:'c_'+randomUUID().replaceAll('-','').slice(0,16),password:randomUUID()}});
      assert.equal(r.statusCode,201);
      const headers={origin,authorization:'Bearer '+r.json().accessToken};
      const {user:{workspace}}=(await app.inject({url:'/api/v1/session',headers})).json();
      const open=(id,ws=workspace)=>app.inject({headers,url:'/api/drama/cinema-classics/'+id,method:'POST',payload:{workspace:ws}});
      const get=async(id='')=>{
        const r=await app.inject({headers,url:'/api/drama/cinema'+(id?'/'+id:'')+'?workspace='+workspace});
        assert.equal(r.statusCode,200);
        return r.json();
      };
      return {open,get,workspace};
    }
    const a=await account(),b=await account();
    const state=await pool.query('SELECT id,chapter_count,characters FROM cinema_classics');
    assert.equal(state.rowCount,4);
    assert.equal((await a.get()).books.length,0);
    assert.equal((await a.open('missing')).statusCode,404);
    assert.equal((await a.open(classics[0].id,b.workspace)).statusCode,409);
    const repeated=await Promise.all([a.open(classics[0].id),a.open(classics[0].id)]);
    assert(repeated.every(r=>r.statusCode===200&&r.json().id===classics[0].bookId));
    assert.equal((await a.get()).books.length,1);
    for(const row of classics){
      const r=await a.open(row.id);
      assert.equal(r.statusCode,200);
      assert.equal(r.json().id,row.bookId);
      const record=await a.get(row.bookId);
      assert.equal(record.book.title,row.title);
      assert.equal(record.job,null);
      assert.equal(record.book.chapters.length,row.count);
      const chapters=record.book.chapters.map(({title,body})=>({title,body}));
      assert.equal(await cinemaManuscriptId({chapters},row.title),row.bookId);
    }
    assert.equal((await a.get()).books.length,4);
    assert.equal((await b.get()).books.length,0);
    const first=classics[0];
    await transaction(pool,a.workspace,c=>c.query('UPDATE chapters SET body=$3 WHERE workspace_id=$1 AND book_id=$2 AND position=0',
      [a.workspace,first.bookId,'工作区独立改稿']));
    await a.open(first.id);
    assert.equal((await a.get(first.bookId)).book.chapters[0].body,'工作区独立改稿');
    assert.equal((await b.open(first.id)).statusCode,200);
    assert.equal((await b.get(first.bookId)).book.chapters[0].body,classicChapters(await read(first))[0].body);
    assert.equal((await b.get()).books.length,1);
  });
