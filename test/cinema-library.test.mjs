import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createApi } from '../apps/api.mjs';
import { openDatabase, migrate } from '../apps/database.mjs';
import { readCinemaFile } from '../public/drama/cinema-import.js';
import { cinemaManuscript, importManuscript } from '../public/drama/cinema-library.js';

test('identical book import retries are stable, and a changed login prevents upload', async () => {
  const source = {chapters:[{title:'越冬',body:'窗外下雪了。'}]};
  const book = await cinemaManuscript(source,' 长冬 ');
  assert.deepEqual(book, await cinemaManuscript(source,'长冬'));
  assert.equal(book.active,book.chapters[0].id);
  assert.notEqual(book.id,(await cinemaManuscript(source,'副本')).id);
  await assert.rejects(importManuscript('a',book,async path=>{
    assert.equal(path,'/api/v1/session');
    return Response.json({user:{workspace:'b'}});
  }), /书房已变更/);
});

test('cinema file imports into a new bookshelf book exactly once, with no analysis job or model call',
  {skip:!process.env.TEST_DATABASE_URL,timeout:120000}, async t=>{
    const pool=openDatabase(process.env.TEST_DATABASE_URL);
    t.after(()=>pool.end());
    await migrate(pool,{vector:false});
    const origin='http://localhost:5173';
    const {app}=createApi({pool,env:{APP_ORIGIN:origin},queue:{},storage:null});
    t.after(()=>app.close());
    const auth=await app.inject({method:'POST',url:'/api/v1/auth/register',headers:{origin},
      payload:{username:'m_'+randomUUID().slice(0,8),password:randomUUID()}});
    const headers={origin,authorization:'Bearer '+auth.json().accessToken};
    const request=async (url,opts={})=>{
      const res=await app.inject({url,headers:{...headers,...opts.headers},method:opts.method||'GET',payload:opts.body});
      assert.equal(res.statusCode,200,res.body.slice(0,120));
      return {ok:true,json:async()=>res.json()};
    };
    const {user:{workspace}}=await (await request('/api/v1/session')).json();
    const n=process.env.TEST_LONG_CINEMA_IMPORT ? 2000 : 9;
    const text='城中星河落'.repeat(500);
    const raw=Array.from({length:n},(_,i)=>'第'+(i+1)+'章 春夜\n'+text).join('\n\n');
    const file=await readCinemaFile(new File([raw],'城中.txt'));
    const book=await cinemaManuscript(file,file.title);
    assert.equal(book.chapters.length,n);
    assert.equal(file.characters,n*text.length);
    const id=await importManuscript(workspace,book,request);
    assert.equal(id,book.id);
    assert.equal(await importManuscript(workspace,book,request),id);
    const get=async suffix=>(await request('/api/drama/cinema'+suffix+'?workspace='+workspace)).json();
    const shelf=await get('');
    assert.equal(shelf.books.length,1);
    assert.equal(shelf.books[0].count,n);
    const current=await get('/'+id);
    assert.equal(current.job,null);
    assert.equal(current.book.chapters.at(-1).body,text);
  });
